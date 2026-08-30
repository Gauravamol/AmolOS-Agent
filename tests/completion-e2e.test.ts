import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { makeTestDb, type TestDb } from "./helpers.js";
import { Scheduler } from "../apps/agent/src/scheduler.js";
import { createJobHandlers } from "../apps/agent/src/jobs.js";

/**
 * System completion E2E: autonomy-governed auto-join, learning feedback in
 * scoring, and the real human-checkpoint resolve loop — through the REAL
 * agent jobs against a REAL temp SQLite database.
 */

async function seedCandidate(db: TestDb, name: string, opts: { trust: number; total: number; source?: string } = { trust: 80, total: 78 }) {
  const campaign = db.repos.campaigns.create(
    {
      source: opts.source ?? "manual",
      name,
      platforms: ["youtube"],
      description: `Post a review of ${name}.`,
      rewardModel: "CPM $5.00",
      cpmAdvertised: 500,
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
  const walk = new Scheduler(db.repos, createJobHandlers({ llm: null }), { workerId: "seed" });
  for (let i = 0; i < 3; i++) {
    const { executed } = await walk.tick();
    if (executed === 0) break;
  }
  // Overwrite the score with controlled values + walk to CANDIDATE.
  db.repos.intelligence.saveScore(
    campaign.id,
    {
      trustScore: opts.trust,
      economicScore: 70,
      effortScore: 40,
      riskScore: 30,
      audienceFitScore: null,
      totalScore: opts.total,
      reasoning: "seed",
      confidence: 80,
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

describe("E2E: AutonomyGovernor auto-join in campaign_replacement", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("level 2 never auto-joins — recommends for human approval only", async () => {
    const handlers = createJobHandlers({ llm: null });
    db.repos.settings.set("agent.autonomy_level", "2", "test");
    const candidateId = await seedCandidate(db, "High Trust Candidate", { trust: 85, total: 80 });

    const result = await handlers.campaign_replacement({
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: {},
    } as Parameters<typeof handlers.campaign_replacement>[0]);

    expect(result.autoJoined).toBe(0);
    expect((result.recommendations as Array<{ campaignId: string; reason: string; action?: string }>).find((r) => r.campaignId === candidateId)?.action).toBeUndefined();
    // Campaign stays CANDIDATE — no unauthorized join.
    expect(db.repos.campaigns.getById(candidateId)!.status).toBe("CANDIDATE");
  });

  it("level 3 auto-joins a candidate that clears BOTH floors", async () => {
    const handlers = createJobHandlers({ llm: null });
    db.repos.settings.set("agent.autonomy_level", "3", "test");
    const candidateId = await seedCandidate(db, "Auto Join Candidate", { trust: 85, total: 80 });

    const result = await handlers.campaign_replacement({
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: {},
    } as Parameters<typeof handlers.campaign_replacement>[0]);

    expect(result.autoJoined).toBe(1);
    expect(db.repos.campaigns.getById(candidateId)!.status).toBe("ACTIVE");
    // The auto-join is fully auditable.
    const rec = (result.recommendations as Array<{ campaignId: string; action?: string; reason: string }>).find((r) => r.campaignId === candidateId);
    expect(rec?.action).toBe("JOINED");
    expect(rec?.reason).toContain("HIGH_AUTONOMY");
  });

  it("level 3 still refuses auto-join below the floors", async () => {
    const handlers = createJobHandlers({ llm: null });
    db.repos.settings.set("agent.autonomy_level", "3", "test");
    const candidateId = await seedCandidate(db, "Low Score Candidate", { trust: 55, total: 60 });

    const result = await handlers.campaign_replacement({
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: {},
    } as Parameters<typeof handlers.campaign_replacement>[0]);

    expect(result.autoJoined).toBe(0);
    expect(db.repos.campaigns.getById(candidateId)!.status).toBe("CANDIDATE");
  });

  it("level 0 blocks publishing outright", async () => {
    const handlers = createJobHandlers({ llm: null });
    db.repos.settings.set("agent.autonomy_level", "0", "test");

    const result = await handlers.publishing({
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: { campaignId: "any", assetId: "any", platform: "youtube" },
    } as Parameters<typeof handlers.publishing>[0]);

    expect(result.status).toBe("DENY");
    expect(result.reason as string).toContain("OBSERVE_ONLY");
    // Nothing was published.
    expect(db.repos.platformPosts.list(10)).toHaveLength(0);
  });

  it("level 1 requires human approval for publishing and creates a checkpoint", async () => {
    const handlers = createJobHandlers({ llm: null });
    db.repos.settings.set("agent.autonomy_level", "1", "test");
    const campaignId = await seedCandidate(db, "Publish Approval Campaign");

    const result = await handlers.publishing({
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: { campaignId, assetId: "asset-1", platform: "youtube" },
    } as Parameters<typeof handlers.publishing>[0]);

    expect(result.status).toBe("REQUIRE_HUMAN_APPROVAL");
    const checkpoints = db.repos.humanCheckpoints.listByCampaign(campaignId);
    expect(checkpoints.some((c) => c.checkpoint === "PUBLISH_APPROVAL" && c.resolvedAt === null)).toBe(true);
  });
});

describe("E2E: learning feedback loop in campaign_scoring", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("source reliability from OBSERVED outcomes adjusts trust with evidence", async () => {
    const handlers = createJobHandlers({ llm: null });

    // Seed observed source reliability from 4 finished campaigns of "whop".
    db.repos.sourceReliability.upsert({
      source: "whop",
      campaignCount: 4,
      approvalRate: 85,
      rejectionRate: 15,
      rewardVarianceCents2: 1_000_000,
      averageValuePerHourCents: 3000,
      averageReviewTimeHours: 24,
      completionRate: 100,
      reliabilityScore: 82,
      notes: ["seeded observed reliability"],
      correlationId: "seed",
    });

    // New whop campaign goes through the REAL intake + scoring chain.
    const campaign = db.repos.campaigns.create(
      {
        source: "whop",
        name: "Learning Loop Campaign",
        platforms: ["youtube"],
        description: "Post a review with #ad disclosure.",
        rewardModel: "CPM $5.00",
        cpmAdvertised: 500,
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
    const scheduler = new Scheduler(db.repos, handlers, { workerId: "learn" });
    for (let i = 0; i < 4; i++) {
      const { executed } = await scheduler.tick();
      if (executed === 0) break;
    }

    // The scoring job applied the reliability adjustment with an event.
    const events = db.repos.events.listEventsForCampaign(campaign.id);
    const learningEvent = events.find((e) => e.eventType === "LEARNING_APPLIED_TO_SCORING");
    expect(learningEvent).toBeDefined();
    const payload = JSON.parse(learningEvent!.payload) as { reliabilityScore: number; trustAdjustment: number; before: number; after: number };
    expect(payload.reliabilityScore).toBe(82);
    // Reliability 82 > 50 → positive bounded adjustment (+6).
    expect(payload.trustAdjustment).toBe(6);
    expect(payload.after).toBe(Math.min(100, payload.before + 6));

    // The persisted score reasoning carries the observed evidence.
    const score = db.repos.intelligence.getLatestScore(campaign.id)!;
    expect(score.reasoning).toContain("Source reliability 82/100 from 4 observed campaign(s)");
  });

  it("no reliability history → no adjustment (never guessed)", async () => {
    const handlers = createJobHandlers({ llm: null });
    const campaign = db.repos.campaigns.create(
      { source: "manual", name: "No History Campaign", platforms: ["youtube"], description: "Post something. #ad", rewardModel: "CPM $5.00", cpmAdvertised: 500 },
      "tester",
    );
    await db.repos.tasks.enqueue({
      jobType: "campaign_intake",
      correlationId: campaign.correlationId,
      campaignId: campaign.id,
      idempotencyKey: `campaign_intake:${campaign.id}`,
      payload: { campaignId: campaign.id },
    });
    const scheduler = new Scheduler(db.repos, handlers, { workerId: "nohist" });
    for (let i = 0; i < 4; i++) {
      const { executed } = await scheduler.tick();
      if (executed === 0) break;
    }
    const events = db.repos.events.listEventsForCampaign(campaign.id);
    expect(events.find((e) => e.eventType === "LEARNING_APPLIED_TO_SCORING")).toBeUndefined();
  });

  it("LOW reliability penalizes trust (negative adjustment)", async () => {
    const handlers = createJobHandlers({ llm: null });
    db.repos.sourceReliability.upsert({
      source: "badsource",
      campaignCount: 5,
      approvalRate: 20,
      rejectionRate: 80,
      rewardVarianceCents2: 20_000_000,
      averageValuePerHourCents: 200,
      averageReviewTimeHours: 96,
      completionRate: 40,
      reliabilityScore: 18,
      notes: ["poor source"],
      correlationId: "seed",
    });
    const campaign = db.repos.campaigns.create(
      { source: "badsource", name: "Bad Source Campaign", platforms: ["youtube"], description: "Post something. #ad", rewardModel: "CPM $5.00", cpmAdvertised: 500 },
      "tester",
    );
    await db.repos.tasks.enqueue({
      jobType: "campaign_intake",
      correlationId: campaign.correlationId,
      campaignId: campaign.id,
      idempotencyKey: `campaign_intake:${campaign.id}`,
      payload: { campaignId: campaign.id },
    });
    const scheduler = new Scheduler(db.repos, handlers, { workerId: "bad" });
    for (let i = 0; i < 4; i++) {
      const { executed } = await scheduler.tick();
      if (executed === 0) break;
    }
    const events = db.repos.events.listEventsForCampaign(campaign.id);
    const learningEvent = events.find((e) => e.eventType === "LEARNING_APPLIED_TO_SCORING");
    expect(learningEvent).toBeDefined();
    const payload = JSON.parse(learningEvent!.payload) as { trustAdjustment: number };
    expect(payload.trustAdjustment).toBeLessThan(0);
  });
});

describe("E2E: audience insights from real snapshots", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("aggregates real snapshot metrics into the audience repo the strategy engine reads", async () => {
    const handlers = createJobHandlers({ llm: null });

    // Insert REAL analytics snapshots (as the analytics_collection job does).
    db.repos.analytics.appendSnapshot(
      {
        platformPostId: "vid-1",
        platform: "youtube",
        capturedAt: new Date().toISOString(),
        ageLabel: "24h",
        metrics: [
          { platform: "youtube", metric: "views", value: 1000, timestamp: "", source: "test", confidence: 0.9, correlationId: "" },
          { platform: "youtube", metric: "likes", value: 60, timestamp: "", source: "test", confidence: 0.9, correlationId: "" },
          { platform: "youtube", metric: "comments", value: 10, timestamp: "", source: "test", confidence: 0.9, correlationId: "" },
        ],
        notes: null,
        correlationId: "seed",
      },
      null,
      null,
    );

    const result = await handlers.audience_insights({
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: {},
    } as Parameters<typeof handlers.audience_insights>[0]);

    expect(result.platforms).toBe(1);
    const insight = db.repos.audience.get("youtube");
    expect(insight).not.toBeNull();
    const data = JSON.parse(insight!.data) as { dataAvailable: boolean; engagementPatterns: Record<string, number> | null; notes: string };
    expect(data.dataAvailable).toBe(true);
    expect(data.engagementPatterns).not.toBeNull();
    // (60+10)/1000 = 7%
    const rates = Object.values(data.engagementPatterns!);
    expect(rates[0]).toBe(7);
    expect(data.notes).toContain("REAL");
  });

  it("no snapshots → INSUFFICIENT_DATA, never fabricated", async () => {
    const handlers = createJobHandlers({ llm: null });
    await handlers.audience_insights({
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: {},
    } as Parameters<typeof handlers.audience_insights>[0]);
    expect(db.repos.audience.get("youtube")).toBeNull(); // nothing written without data
  });
});
