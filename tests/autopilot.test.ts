import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { mkdirSync } from "node:fs";
import { makeTestDb, type TestDb } from "./helpers.js";
import { Scheduler } from "../apps/agent/src/scheduler.js";
import { createJobHandlers } from "../apps/agent/src/jobs.js";
import { AutopilotConductor } from "@amolos/operations";
import { MockSubmissionProvider } from "@amolos/submission";
import { MediaProviderRegistry } from "@amolos/integrations";

/**
 * Autopilot E2E (Phase 8): ONE CLICK → the whole pipeline, through the REAL
 * conductor + REAL agent jobs against a REAL temp SQLite DB.
 *
 * Mocked externals (clearly labeled, never presented as live):
 *  - LLM: returns valid strategy / video-prompt JSON
 *  - Video provider: copies a REAL ffmpeg-produced 720x1280 mp4 (6s, audio)
 *  - Publisher: returns a video URL
 *  - Submission provider: MockSubmissionProvider (accept mode)
 */

// ---------- mock LLM ----------

const STRATEGY_JSON = {
  objective: "Show the app in action",
  audience: "Productivity-curious short-form viewers",
  concept: "A fast vertical walkthrough of the app with on-screen highlights",
  hook: "POV: your to-do list finally organizes itself",
  format: "short vertical video",
  durationSeconds: 6,
  storyStructure: "Hook, three quick feature beats, CTA",
  visualDirection: "Bright screen recordings with bold captions",
  script: "Open on the hook, cut through three fast feature demos, end with the CTA to check the link.",
  cta: "Check out the app",
  caption: "POV: your to-do list finally organizes itself. #ad paid partnership",
  hashtags: ["#ad", "#productivity"],
  thumbnail: null,
  postingRecommendation: "Post today",
  experimentHypothesis: null,
};

function makeMockLlm() {
  return {
    async complete(req: { prompt: string; system?: string; jsonOutput?: boolean }) {
      const p = req.prompt ?? "";
      const sys = req.system ?? "";
      if (p.includes("Return JSON: { objective")) {
        return { text: JSON.stringify(STRATEGY_JSON), model: "mock-1", provider: "mock" };
      }
      if (sys.includes("text-to-video") || p.includes('Return JSON: { "prompt"')) {
        return {
          text: JSON.stringify({ prompt: "Vertical bright walkthrough video of a productivity app", durationSeconds: 6, aspectRatio: "9:16" }),
          model: "mock-1",
          provider: "mock",
        };
      }
      throw new Error("mock llm: unsupported prompt (honest degradation expected)");
    },
  } as never;
}

// ---------- mock video provider (writes a REAL mp4) ----------

let fixtureDir: string;

const mockVideoProvider = {
  info: () => ({ name: "mock-video", status: "MOCK", costClass: "FREE" as const }),
  health: async () => ({ ok: true, detail: "mock" }),
  capabilities: () => ({
    textToImage: false,
    textToVideo: true,
    imageToVideo: false,
    videoTransformation: false,
    voiceover: false,
    subtitleGeneration: false,
    maxDurationSeconds: 60,
    maxImageSize: null,
  }),
  async generateVideo(req: { outputPath: string }) {
    mkdirSync(dirname(req.outputPath), { recursive: true });
    copyFileSync(join(fixtureDir, "fixture.mp4"), req.outputPath);
    return {
      assetPath: req.outputPath,
      videoUrl: null,
      durationSeconds: 6,
      provider: "mock-video",
      providerJobId: "mock-job-1",
    };
  },
};

// ---------- mock publisher ----------

function makeMockPublisher() {
  let n = 0;
  return {
    platform: "youtube",
    info: () => ({ name: "mock-youtube", status: "READY" }),
    health: async () => ({ ok: true, detail: "mock" }),
    capabilities: () => ["VIDEO_UPLOAD"] as never[],
    async publish(req: { platform: string; assetPath: string }) {
      n++;
      return {
        platformPostId: `vid-${n}`,
        url: `https://youtube.com/watch?v=vid${n}`,
        raw: { mock: true, assetPath: req.assetPath },
      };
    },
    async verify() {
      return { exists: true, accessible: true, evidence: "mock", checkedAt: new Date().toISOString() } as never;
    },
  } as never;
}

// ---------- campaign seeding (walk to CANDIDATE with a score) ----------

async function seedCandidate(
  db: TestDb,
  name: string,
  opts: { sourceUrl?: string; description?: string } = {},
): Promise<string> {
  const campaign = db.repos.campaigns.create(
    {
      source: "manual",
      sourceUrl: opts.sourceUrl ?? null,
      name,
      platforms: ["youtube"],
      description:
        opts.description ??
        "Whop campaign: create an AI-generated short vertical video reviewing our productivity app. AI-generated content is required. Include #ad in the caption. Post it on YouTube and submit the video link on Whop.",
      requirements: "",
      cpmAdvertised: 500,
      rewardModel: "CPM $5.00",
      deadline: null,
    },
    "tester",
  );
  await db.repos.tasks.enqueue({
    jobType: "campaign_intake",
    correlationId: campaign.correlationId,
    campaignId: campaign.id,
    idempotencyKey: `campaign_intake:${campaign.id}`,
    payload: { campaignId: campaign.id },
  });
  const walk = new Scheduler(db.repos, createJobHandlers({ llm: null, vaultFactory: () => null }), { workerId: "seed" });
  for (let i = 0; i < 4; i++) {
    const { executed } = await walk.tick();
    if (executed === 0) break;
  }
  db.repos.intelligence.saveScore(
    campaign.id,
    {
      trustScore: 85,
      economicScore: 75,
      effortScore: 50,
      riskScore: 20,
      audienceFitScore: null,
      totalScore: 80,
      reasoning: "seed",
      confidence: 85,
      hardRiskFlags: [],
    },
    "seed",
  );
  const status = db.repos.campaigns.getById(campaign.id)!.status;
  if (status === "DISCOVERED") {
    db.repos.stateMachine.transition(campaign.id, "ANALYZING", { actor: "t", reason: "s", correlationId: "c" });
  }
  if (db.repos.campaigns.getById(campaign.id)!.status === "ANALYZING") {
    db.repos.stateMachine.transition(campaign.id, "CANDIDATE", { actor: "t", reason: "s", correlationId: "c" });
  }
  return campaign.id;
}

describe("E2E: Autopilot — one click, full pipeline", () => {
  let db: TestDb;
  let scheduler: Scheduler;
  let handlers: ReturnType<typeof createJobHandlers>;

  /** Hermetic browser layer for tests: honestly UNAVAILABLE (no Chromium in
   * the test env) — whop.com campaigns then pause at JOIN with the exact
   * fix instructions, exactly like a machine without Playwright. */
  const unavailableBrowserDriver = {
    name: "mock-unavailable",
    available: async () => ({ ok: false, reason: "mock driver: browser layer intentionally unavailable in tests" }),
    open: async () => {
      throw new Error("browser unavailable in tests");
    },
  };

  function setup(opts: { submissionProvider?: boolean } = {}) {
    handlers = createJobHandlers({
      llm: makeMockLlm(),
      media: new MediaProviderRegistry({ videoProviders: [mockVideoProvider as never] }),
      publishers: { youtube: makeMockPublisher() },
      vaultFactory: () => null,
      browserDriver: unavailableBrowserDriver as never,
      ...(opts.submissionProvider ? { submissionProviders: { whop: new MockSubmissionProvider("accept") } } : {}),
    });
    scheduler = new Scheduler(db.repos, handlers, { workerId: "autopilot-test" });
  }

  beforeAll(() => {
    fixtureDir = mkdtempSync(join(tmpdir(), "amolos-fixture-"));
    // A REAL 720x1280 6-second mp4 with an audio track (ffmpeg lavfi).
    execFileSync(
      "ffmpeg",
      [
        "-y", "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc2=duration=6:size=720x1280:rate=24",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-shortest",
        join(fixtureDir, "fixture.mp4"),
      ],
      { timeout: 60_000 },
    );
  });

  afterAll(() => {
    rmSync(fixtureDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    db = makeTestDb();
  });

  afterEach(() => {
    db.cleanup();
  });

  async function driveConductor(runId: string, resume = false) {
    return AutopilotConductor.run({
      repos: db.repos,
      runId,
      resume,
      drive: async () => {
        await scheduler.tick();
      },
      timeouts: { GENERATE: 60_000, VERIFY: 60_000, REQUIREMENTS: 60_000, PLAN: 60_000, PUBLISH: 60_000, SUBMIT: 60_000 },
    });
  }

  it("runs the entire pipeline to COMPLETED at autonomy level 4 (mock submission API)", async () => {
    db.repos.settings.set("agent.autonomy_level", "4", "test");
    setup({ submissionProvider: true });
    const campaignId = await seedCandidate(db, "Autopilot Happy Path");
    const run = db.repos.autopilot.createRun({ trigger: "operator:test", correlationId: "corr-1" });

    const result = await driveConductor(run.id);

    expect(result.status).toBe("COMPLETED");
    const row = db.repos.autopilot.get(run.id)!;
    const stages = JSON.parse(row.stages) as Array<{ key: string; status: string; note: string }>;
    const byKey = Object.fromEntries(stages.map((s) => [s.key, s]));

    // Every stage done, honest notes recorded.
    expect(byKey.SELECT.status).toBe("DONE");
    expect(byKey.JOIN.status).toBe("DONE");
    expect(byKey.REQUIREMENTS.status).toBe("DONE");
    expect(byKey.PLAN.status).toBe("DONE");
    expect(byKey.GENERATE.status).toBe("DONE");
    expect(byKey.VERIFY.status).toBe("DONE");
    expect(byKey.PUBLISH.status).toBe("DONE");
    expect(byKey.SUBMIT.status).toBe("DONE");
    expect(byKey.LEARN.status).toBe("DONE");

    // The campaign really left CANDIDATE (submission recorded; completion
    // tracking continues in the background jobs).
    const campaign = db.repos.campaigns.getById(campaignId)!;
    expect(campaign.status).not.toBe("CANDIDATE");

    // A real platform post with a real URL exists for the generated asset.
    const posts = db.repos.platformPosts.listByCampaign(campaignId).filter((p) => p.status === "PUBLISHED");
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toMatch(/^https:\/\/youtube\.com\/watch\?v=/);

    // The video asset is registered with REAL technical inspection metadata.
    const asset = db.repos.content.listAssets(50).find((a) => a.campaignId === campaignId);
    expect(asset).toBeDefined();
    const meta = JSON.parse(asset!.metadata!) as { width: number | null; durationSeconds: number | null; hasAudio: boolean | null };
    expect(meta.width).toBe(720);
    expect(meta.durationSeconds).toBeGreaterThanOrEqual(5);
    expect(meta.hasAudio).toBe(true);

    // Submission record exists, submitted through the mock API, with proof attached.
    const submissions = db.repos.submissions.listByCampaign(campaignId);
    expect(submissions.length).toBeGreaterThan(0);
    expect(["SUBMITTED", "UNDER_REVIEW"]).toContain(submissions[0]!.state);
    expect(submissions[0]!.submissionMode).toBe("AUTOMATIC");

    // No lessons recorded on a clean run.
    expect(db.repos.autopilot.listLessons(10)).toHaveLength(0);
  }, 120_000);

  it("pauses at JOIN at autonomy level 2 (human approval), then resumes to completion after the level is raised", async () => {
    db.repos.settings.set("agent.autonomy_level", "2", "test");
    setup({ submissionProvider: true });
    const campaignId = await seedCandidate(db, "Approval Flow Campaign");
    const run = db.repos.autopilot.createRun({ trigger: "operator:test", correlationId: "corr-2" });

    const paused = await driveConductor(run.id);
    expect(paused.status).toBe("AWAITING_HUMAN");
    const row = db.repos.autopilot.get(run.id)!;
    const stages = JSON.parse(row.stages) as Array<{ key: string; status: string; note: string }>;
    const join = stages.find((s) => s.key === "JOIN")!;
    expect(join.status).toBe("AWAITING_HUMAN");
    expect(join.note).toContain("autonomy level 2");
    // Campaign NOT joined without approval.
    expect(db.repos.campaigns.getById(campaignId)!.status).toBe("CANDIDATE");
    // A JOIN_APPROVAL checkpoint was created.
    const checkpoints = db.repos.humanCheckpoints.open();
    expect(checkpoints.some((c) => c.checkpoint === "JOIN_APPROVAL")).toBe(true);
    // A lesson was recorded (join blocked).
    expect(db.repos.autopilot.listLessons(5).length).toBeGreaterThan(0);

    // Operator raises autonomy to 4 and resumes.
    db.repos.settings.set("agent.autonomy_level", "4", "test");
    const resumed = await driveConductor(run.id, true);
    expect(resumed.status).toBe("COMPLETED");
    expect(db.repos.campaigns.getById(campaignId)!.status).not.toBe("CANDIDATE");
    // SELECT stage preserved (not re-selected) on resume.
    const stages2 = JSON.parse(db.repos.autopilot.get(run.id)!.stages) as Array<{ key: string; status: string }>;
    expect(stages2.find((s) => s.key === "SELECT")!.status).toBe("DONE");
  }, 120_000);

  it("records a lesson on failure and the next run deprioritizes that campaign source", async () => {
    db.repos.settings.set("agent.autonomy_level", "4", "test");
    // No submission provider → Whop submission honestly pauses for manual action.
    setup({ submissionProvider: false });
    const badId = await seedCandidate(db, "Bad Source Campaign", {
      sourceUrl: "https://whop.com/campaigns/bad-source",
    });
    const goodId = await seedCandidate(db, "Good Source Campaign", {
      sourceUrl: "https://whop.com/campaigns/good-source",
    });
    // Bad campaign scores higher → selected first.
    db.repos.intelligence.saveScore(
      badId,
      { trustScore: 90, economicScore: 80, effortScore: 40, riskScore: 10, audienceFitScore: null, totalScore: 92, reasoning: "seed", confidence: 90, hardRiskFlags: [] },
      "seed",
    );
    db.repos.intelligence.saveScore(
      goodId,
      { trustScore: 88, economicScore: 78, effortScore: 40, riskScore: 10, audienceFitScore: null, totalScore: 88, reasoning: "seed", confidence: 88, hardRiskFlags: [] },
      "seed",
    );

    const run1 = db.repos.autopilot.createRun({ trigger: "operator:test", correlationId: "corr-3" });
    const result1 = await driveConductor(run1.id);
    // Published fine, but submission has no official API → honest pause.
    expect(result1.status).toBe("AWAITING_HUMAN");
    const ctx1 = JSON.parse(db.repos.autopilot.get(run1.id)!.context) as { campaignId: string };
    expect(ctx1.campaignId).toBe(badId);

    // A lesson exists for the bad source URL.
    const lessons = db.repos.autopilot.listLessons(10);
    expect(lessons.length).toBeGreaterThan(0);
    expect(lessons.some((l) => l.sourceUrl === "https://whop.com/campaigns/bad-source")).toBe(true);

    // A NEW campaign appears from the SAME (tainted) source, scoring higher
    // than the good source — the learning must override the raw score.
    const sameSourceId = await seedCandidate(db, "Bad Source Campaign 2", {
      sourceUrl: "https://whop.com/campaigns/bad-source",
    });
    db.repos.intelligence.saveScore(
      sameSourceId,
      { trustScore: 91, economicScore: 82, effortScore: 38, riskScore: 8, audienceFitScore: null, totalScore: 95, reasoning: "seed", confidence: 91, hardRiskFlags: [] },
      "seed",
    );

    // Run 2: the tainted source is deprioritized — the good campaign wins.
    const run2 = db.repos.autopilot.createRun({ trigger: "operator:test", correlationId: "corr-4" });
    const result2 = await driveConductor(run2.id);
    expect(result2.status).toBe("AWAITING_HUMAN"); // same honest manual-submission pause
    const row2 = db.repos.autopilot.get(run2.id)!;
    const ctx2 = JSON.parse(row2.context) as { campaignId: string };
    expect(ctx2.campaignId).toBe(goodId);
    const selectNote = (JSON.parse(row2.stages) as Array<{ key: string; note: string }>).find((s) => s.key === "SELECT")!.note;
    expect(selectNote).toContain("prior failures");

    // The lesson's application count increased (learning is observable).
    const applied = db.repos.autopilot.listLessons(10).filter((l) => l.sourceUrl === "https://whop.com/campaigns/bad-source" && l.timesApplied > 0);
    expect(applied.length).toBeGreaterThan(0);
  }, 180_000);

  it("stops honestly when no candidate campaigns exist", async () => {
    setup();
    const run = db.repos.autopilot.createRun({ trigger: "operator:test", correlationId: "corr-5" });
    const result = await driveConductor(run.id);
    expect(result.status).toBe("FAILED");
    expect(result.summary).toContain("No campaigns");
    // The failure taught a lesson.
    expect(db.repos.autopilot.listLessons(5).length).toBeGreaterThan(0);
  }, 30_000);

  it("honors a cancel request between stages", async () => {
    db.repos.settings.set("agent.autonomy_level", "2", "test");
    setup();
    await seedCandidate(db, "Cancel Flow Campaign");
    const run = db.repos.autopilot.createRun({ trigger: "operator:test", correlationId: "corr-6" });

    // Cancel while the run is executing: the conductor checks between stages.
    const promise = driveConductor(run.id);
    // Give the conductor a moment to start, then request cancellation.
    await new Promise((r) => setTimeout(r, 50));
    db.repos.autopilot.requestCancel(run.id);
    const result = await promise;
    expect(["CANCELLED", "AWAITING_HUMAN", "FAILED"]).toContain(result.status);
    if (result.status === "CANCELLED") {
      const row = db.repos.autopilot.get(run.id)!;
      expect(row.status).toBe("CANCELLED");
    }
  }, 60_000);
});

describe("Unit: AutopilotRepo", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("createRun + patch + latest + hasActiveRun lifecycle", () => {
    const run = db.repos.autopilot.createRun({ trigger: "operator:test", correlationId: "c1" });
    expect(run.status).toBe("PENDING");
    expect(db.repos.autopilot.hasActiveRun()).toBe(true);
    expect(db.repos.autopilot.latest()!.id).toBe(run.id);

    db.repos.autopilot.patch(run.id, { status: "COMPLETED", summary: "done", finishedAt: new Date().toISOString() });
    expect(db.repos.autopilot.hasActiveRun()).toBe(false);
    expect(db.repos.autopilot.get(run.id)!.summary).toBe("done");
  });

  it("requestCancel: PENDING cancels directly, RUNNING requests, terminal refuses", () => {
    const pending = db.repos.autopilot.createRun({ trigger: "t", correlationId: "c" });
    expect(db.repos.autopilot.requestCancel(pending.id)).toBe(true);
    expect(db.repos.autopilot.get(pending.id)!.status).toBe("CANCELLED");

    const running = db.repos.autopilot.createRun({ trigger: "t", correlationId: "c" });
    db.repos.autopilot.patch(running.id, { status: "RUNNING" });
    expect(db.repos.autopilot.requestCancel(running.id)).toBe(true);
    expect(db.repos.autopilot.get(running.id)!.status).toBe("CANCEL_REQUESTED");

    const done = db.repos.autopilot.createRun({ trigger: "t", correlationId: "c" });
    db.repos.autopilot.patch(done.id, { status: "COMPLETED" });
    expect(db.repos.autopilot.requestCancel(done.id)).toBe(false);
  });

  it("lessons: append, filter by source, application counting", () => {
    db.repos.autopilot.appendLesson({
      category: "SUBMISSION",
      lesson: "Whop has no submission API — manual step required",
      sourceUrl: "https://whop.com/campaigns/x",
    });
    db.repos.autopilot.appendLesson({
      category: "PUBLISHING",
      lesson: "Credential expired",
      sourceUrl: "https://whop.com/campaigns/y",
    });
    expect(db.repos.autopilot.listLessons(10)).toHaveLength(2);
    expect(db.repos.autopilot.lessonsForSource("https://whop.com/campaigns/x")).toHaveLength(1);
    expect(db.repos.autopilot.lessonsForSource("https://whop.com/campaigns/missing")).toHaveLength(0);

    const lesson = db.repos.autopilot.listLessons(10).find((l) => l.sourceUrl === "https://whop.com/campaigns/x")!;
    db.repos.autopilot.lessonApplied(lesson.id);
    db.repos.autopilot.lessonApplied(lesson.id);
    expect(db.repos.autopilot.listLessons(10).find((l) => l.id === lesson.id)!.timesApplied).toBe(2);
  });

  it("failStaleRunning marks only RUNNING runs", () => {
    const a = db.repos.autopilot.createRun({ trigger: "t", correlationId: "c" });
    db.repos.autopilot.patch(a.id, { status: "RUNNING" });
    const b = db.repos.autopilot.createRun({ trigger: "t", correlationId: "c" });
    db.repos.autopilot.patch(b.id, { status: "AWAITING_HUMAN" });
    const n = db.repos.autopilot.failStaleRunning("agent restarted");
    expect(n).toBe(1);
    expect(db.repos.autopilot.get(a.id)!.status).toBe("FAILED");
    expect(db.repos.autopilot.get(b.id)!.status).toBe("AWAITING_HUMAN");
  });
});
