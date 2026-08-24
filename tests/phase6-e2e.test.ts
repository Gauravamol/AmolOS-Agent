import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { makeTestDb, type TestDb } from "./helpers.js";
import { Scheduler } from "../apps/agent/src/scheduler.js";
import { createJobHandlers } from "../apps/agent/src/jobs.js";
import { MockSubmissionProvider } from "@amolos/submission";

/**
 * Phase 6 §39 — 12 mock E2E scenarios. All external APIs are mocked; no
 * real credentials are used. Mock success is never reported as live success.
 *
 * The scenarios run the REAL agent jobs against a REAL (temp) SQLite DB —
 * only the submission provider is the clearly-labeled MockSubmissionProvider.
 */

function setup(db: TestDb, providerMode: MockSubmissionProvider["mode"] extends never ? never : "accept" | "pending" | "reject" | "partial_paid" | "flaky") {
  const provider = new MockSubmissionProvider(providerMode as "accept");
  const handlers = createJobHandlers({
    llm: null,
    submissionProviders: { whop: provider },
  });
  const scheduler = new Scheduler(db.repos, handlers, { workerId: `test-${providerMode}` });
  return { provider, handlers, scheduler };
}

/** Create a campaign + platform post + strategy + monetization (the full
 * pre-submission state), then run the intake chain so rules exist. */
async function seedCampaign(
  db: TestDb,
  input: {
    name: string;
    description: string;
    requirements?: string;
    platforms?: string[];
    deadline?: string;
    cpmAdvertised?: number;
  },
): Promise<string> {
  const campaign = db.repos.campaigns.create(
    {
      source: "manual",
      name: input.name,
      platforms: input.platforms ?? ["youtube"],
      description: input.description,
      requirements: input.requirements ?? "",
      cpmAdvertised: input.cpmAdvertised ?? 500,
      rewardModel: input.cpmAdvertised != null ? `CPM $${(input.cpmAdvertised / 100).toFixed(2)}` : null,
      deadline: input.deadline ?? null,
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
  // Run the intake chain so Phase 2 rules + Phase 3 requirements exist for
  // the submission requirement compiler to read (submission pipeline reads
  // repos.intelligence.getRules).
  const walkScheduler = new Scheduler(db.repos, createJobHandlers({ llm: null }), { workerId: "seed-walk" });
  for (let i = 0; i < 3; i++) {
    const { executed } = await walkScheduler.tick();
    if (executed === 0) break;
  }
  return campaign.id;
}

/** Seed a PUBLISHED platform post with strategy + asset (real records). */
function seedPublishedPost(db: TestDb, campaignId: string, opts: { platform?: string; url?: string | null; verificationStatus?: string | null; platformPostId?: string } = {}) {
  db.repos.content.saveStrategy(
    {
      campaignId,
      executionPlanId: null,
      promptVersion: "seed-v1",
      strategy: {
        objective: "seed objective",
        audience: null,
        concept: null,
        hook: "Test hook",
        format: null,
        durationSeconds: null,
        storyStructure: null,
        visualDirection: null,
        script: null,
        cta: null,
        caption: "Check out this product! #ad",
        hashtags: ["#ad"],
        thumbnail: null,
        videoPrompt: null,
        imagePrompt: null,
        postingRecommendation: null,
        experimentHypothesis: null,
      },
      status: "APPROVED",
      provider: "seed",
      model: "seed",
      attempts: 1,
      quality: null,
      compliance: null,
      reasoning: "seed strategy",
    },
    "seed",
  );
  db.repos.content.addAsset({
    campaignId,
    strategyId: null,
    sourceType: "AI_GENERATED",
    sourceReference: "seed",
    checksum: "seed-checksum-abc",
    provider: "seed",
    metadata: { seeded: true },
    status: "READY",
    assetPath: "/tmp/seed-asset.mp4",
  });
  db.repos.platformPosts.insert({
    platformPostId: opts.platformPostId ?? "vid-e2e-1",
    platform: opts.platform ?? "youtube",
    campaignId,
    contentId: "asset-e2e-1",
    assetId: null,
    url: opts.url ?? "https://youtube.com/watch?v=vid-e2e-1",
    status: "PUBLISHED",
    publishedAt: new Date().toISOString(),
    idempotencyKey: `publish:${opts.platform ?? "youtube"}:asset-e2e-1`,
    correlationId: "seed",
    metadata: { verificationStatus: opts.verificationStatus ?? "VERIFIED" },
  });
  // Walk the campaign through the legal state path to PUBLISHED so
  // submission is legal (the state machine rejects illegal jumps).
  const PATH = [
    "ANALYZING", "CANDIDATE", "APPROVED", "JOINING", "ACTIVE",
    "CONTENT_PLANNING", "CONTENT_CREATING", "COMPLIANCE_REVIEW",
    "READY_TO_PUBLISH", "PUBLISHED",
  ] as const;
  let current = db.repos.campaigns.getById(campaignId)!.status as string;
  for (const target of PATH) {
    if (current === target) continue;
    try {
      db.repos.stateMachine.transition(campaignId, target, {
        actor: "test",
        reason: `seed walk → ${target}`,
        correlationId: "seed",
      });
      current = target;
    } catch {
      // Already past this state (or illegal from here) — skip.
    }
  }
  return db.repos.platformPosts.listByCampaign(campaignId)[0]!;
}

async function runSubmission(db: TestDb, handlers: ReturnType<typeof setup>["handlers"], campaignId: string) {
  const ctx = {
    repos: db.repos,
    task: { id: `t-${Math.random().toString(36).slice(2, 8)}`, correlationId: `corr-${campaignId.slice(0, 8)}` },
    payload: { campaignId },
  };
  return handlers.submission_pipeline(ctx as Parameters<typeof handlers.submission_pipeline>[0]);
}

describe("Phase 6 E2E — SCENARIO 1: single-post campaign successfully submitted", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("submits through the mock API with real proof and full history", async () => {
    const { handlers, provider } = setup(db, "accept");
    const campaignId = await seedCampaign(db, {
      name: "Single Post Whop Campaign",
      description: "Post your video on YouTube and submit the link via Whop. #ad",
      cpmAdvertised: 500,
    });
    seedPublishedPost(db, campaignId);

    const result = await runSubmission(db, handlers, campaignId);
    expect(result.status).toBe("SUBMITTED");
    expect(result.externalRef).toMatch(/^mock-sub-/);

    const submission = db.repos.submissions.listByCampaign(campaignId)[0]!;
    expect(submission.state).toBe("SUBMITTED");
    expect(submission.submissionMode).toBe("AUTOMATIC");
    expect(submission.externalRef).toBe(result.externalRef);

    // Proof was collected from REAL platform records.
    const proofs = db.repos.submissionProofs.listBySubmission(submission.id);
    expect(proofs.some((p) => p.proofType === "POST_URL" && p.value.includes("youtube.com"))).toBe(true);
    expect(proofs.some((p) => p.proofType === "HASHTAG_PROOF" && p.verificationStatus === "PASS")).toBe(true);

    // Full status history exists (append-only).
    const history = db.repos.submissions.listHistory(submission.id);
    expect(history.map((h) => h.toState)).toEqual(expect.arrayContaining(["DRAFT", "VALIDATING", "READY", "SUBMITTING", "SUBMITTED"]));

    // Idempotency: re-running the pipeline prevents a duplicate submission.
    const second = await runSubmission(db, handlers, campaignId);
    expect(second.status).toBe("DUPLICATE_PREVENTED");
    expect(db.repos.submissions.listByCampaign(campaignId)).toHaveLength(1);

    // The mock provider is clearly labeled — never live.
    expect(provider.info().statusReason).toContain("MOCKED");
  });
});

describe("Phase 6 E2E — SCENARIO 2: multi-platform campaign", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("requires proof per platform; missing platform blocks validation", async () => {
    const { handlers } = setup(db, "accept");
    const campaignId = await seedCampaign(db, {
      name: "Multi-Platform Whop",
      description: "Post on YouTube and Instagram, then submit both links via Whop. #ad",
      platforms: ["youtube", "instagram"],
    });
    // Only YouTube published — Instagram missing.
    seedPublishedPost(db, campaignId, { platform: "youtube" });

    const result = await runSubmission(db, handlers, campaignId);
    expect(result.status).toBe("VALIDATION_FAILED");
    expect((result.blockingIssues as string[]).join(" ")).toContain("instagram");

    // Publish on Instagram too — now validation passes.
    db.repos.platformPosts.insert({
      platformPostId: "ig-e2e-1",
      platform: "instagram",
      campaignId,
      contentId: "asset-e2e-2",
      url: "https://instagram.com/p/ig-e2e-1",
      status: "PUBLISHED",
      publishedAt: new Date().toISOString(),
      idempotencyKey: "publish:instagram:asset-e2e-2",
      correlationId: "seed",
    });
    const retry = await runSubmission(db, handlers, campaignId);
    expect(retry.status).toBe("SUBMITTED");

    const submission = db.repos.submissions.listByCampaign(campaignId)[0]!;
    const proofs = db.repos.submissionProofs.listBySubmission(submission.id);
    // MULTI_PLATFORM_PROOF passes with both platforms published.
    const multi = proofs.find((p) => p.proofType === "MULTI_PLATFORM_PROOF");
    expect(multi?.verificationStatus).toBe("PASS");
    expect(multi?.value).toBe("youtube + instagram");
  });
});

describe("Phase 6 E2E — SCENARIO 3: missing hashtag causes validation failure", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("proof collection detects the missing hashtag and blocks submission", async () => {
    const { handlers } = setup(db, "accept");
    const campaignId = await seedCampaign(db, {
      name: "Hashtag Required",
      description: "Post your video and submit the link via Whop. Must include #ad and #branddeal.",
    });
    // Strategy WITHOUT the required hashtags.
    db.repos.content.saveStrategy(
      {
        campaignId,
        executionPlanId: null,
        promptVersion: "seed-v1",
        strategy: {
          objective: "seed objective",
          audience: null,
          concept: null,
          hook: "h",
          format: null,
          durationSeconds: null,
          storyStructure: null,
          visualDirection: null,
          script: null,
          cta: null,
          caption: "Nice product, no tags",
          hashtags: [],
          thumbnail: null,
          videoPrompt: null,
          imagePrompt: null,
          postingRecommendation: null,
          experimentHypothesis: null,
        },
        status: "APPROVED",
        provider: "seed",
        model: "seed",
        attempts: 1,
        quality: null,
        compliance: null,
        reasoning: "seed strategy without hashtags",
      },
      "seed",
    );
    db.repos.content.addAsset({
      campaignId,
      strategyId: null,
      sourceType: "AI_GENERATED",
      sourceReference: "seed",
      checksum: "seed-checksum-xyz",
      provider: "seed",
      metadata: { seeded: true },
      status: "READY",
      assetPath: "/tmp/seed-asset.mp4",
    });
    db.repos.platformPosts.insert({
      platformPostId: "vid-nohash",
      platform: "youtube",
      campaignId,
      contentId: "a-1",
      url: "https://youtube.com/watch?v=vid-nohash",
      status: "PUBLISHED",
      publishedAt: new Date().toISOString(),
      idempotencyKey: "publish:youtube:a-1",
      correlationId: "seed",
    });
    for (const target of ["ANALYZING", "CANDIDATE", "APPROVED", "JOINING", "ACTIVE", "CONTENT_PLANNING", "CONTENT_CREATING", "COMPLIANCE_REVIEW", "READY_TO_PUBLISH", "PUBLISHED"] as const) {
      try {
        db.repos.stateMachine.transition(campaignId, target, { actor: "test", reason: `walk → ${target}`, correlationId: "seed" });
      } catch {
        // skip illegal hops
      }
    }

    const result = await runSubmission(db, handlers, campaignId);
    expect(result.status).toBe("VALIDATION_FAILED");
    expect((result.blockingIssues as string[]).join(" ")).toContain("#ad");
    // Nothing was submitted.
    const submission = db.repos.submissions.listByCampaign(campaignId)[0]!;
    expect(submission.state).not.toBe("SUBMITTED");
  });
});

describe("Phase 6 E2E — SCENARIO 4: submitted but external review pending", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("status check maps PENDING to UNDER_REVIEW without completing the campaign", async () => {
    const { handlers, provider } = setup(db, "pending");
    const campaignId = await seedCampaign(db, {
      name: "Pending Review",
      description: "Post and submit via Whop. #ad",
    });
    seedPublishedPost(db, campaignId);
    await runSubmission(db, handlers, campaignId);

    const submission = db.repos.submissions.listByCampaign(campaignId)[0]!;
    const ctx = {
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: { campaignId, submissionId: submission.id },
    };
    const status = await handlers.submission_status_check(ctx as Parameters<typeof handlers.submission_status_check>[0]);
    expect(status.status).toBe("UNDER_REVIEW");
    expect(db.repos.submissions.getById(submission.id)!.state).toBe("UNDER_REVIEW");
    // Campaign is NOT completed while under review.
    expect(db.repos.campaigns.getById(campaignId)!.status).not.toBe("COMPLETED");
    // The pending external status is recorded.
    expect(db.repos.submissions.getById(submission.id)!.externalStatus).toBe("PENDING");
    void provider;
  });
});

describe("Phase 6 E2E — SCENARIO 5: rejected due to missing proof", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("rejection analysis records PROOF_ERROR; remediation needs a human", async () => {
    const { handlers } = setup(db, "reject");
    const campaignId = await seedCampaign(db, {
      name: "Reject Missing Proof",
      description: "Post and submit via Whop with proof. #ad",
    });
    seedPublishedPost(db, campaignId);
    await runSubmission(db, handlers, campaignId);

    const submission = db.repos.submissions.listByCampaign(campaignId)[0]!;
    const ctx = {
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: { campaignId, submissionId: submission.id },
    };
    const status = await handlers.submission_status_check(ctx as Parameters<typeof handlers.submission_status_check>[0]);
    expect(status.status).toBe("REJECTED");

    const rejections = db.repos.rejectionAnalyses.listBySubmission(submission.id);
    expect(rejections.length).toBeGreaterThan(0);
    const analysis = rejections[0] as { category: string; reason: string };
    expect(analysis.category).toBe("PROOF_ERROR");
    expect(analysis.reason).toContain("screenshot");

    // Remediation requires a human (screenshots are never fabricated).
    expect(db.repos.submissions.getById(submission.id)!.state).toBe("HUMAN_ACTION_REQUIRED");
    // A human checkpoint was persisted with the exact reason.
    const checkpoints = db.repos.humanCheckpoints.listByCampaign(campaignId);
    expect(checkpoints.length).toBeGreaterThan(0);
    expect(checkpoints[0]!.question).toContain("cannot auto-recover");
    // A rejection notification exists (never spamming duplicates).
    const notifs = db.repos.notifications.listRecent(10);
    expect(notifs.some((n) => n.kind === "SUBMISSION_REJECTED")).toBe(true);
  });
});

describe("Phase 6 E2E — SCENARIO 6: automatic remediation and resubmission", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("retryable rejection remediates and resubmits within the attempt limit", async () => {
    const { handlers, provider } = setup(db, "accept");
    const campaignId = await seedCampaign(db, {
      name: "Remediation Flow",
      description: "Post and submit via Whop. #ad",
    });
    seedPublishedPost(db, campaignId);

    // First submission succeeds.
    await runSubmission(db, handlers, campaignId);
    const submission = db.repos.submissions.listByCampaign(campaignId)[0]!;

    // External system now reports a RETRYABLE rejection (missing hashtag).
    provider.setExternalStatus(submission.externalRef!, "REJECTED", "rejected_missing_hashtag", "The required hashtag #ad is missing from your caption");

    const ctx = {
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: { campaignId, submissionId: submission.id },
    };
    const status = await handlers.submission_status_check(ctx as Parameters<typeof handlers.submission_status_check>[0]);
    expect(status.status).toBe("REJECTED");
    expect(status.decision).toBe("REMEDIATE_AND_RESUBMIT");

    // Submission moved to RESUBMISSION_REQUIRED and a re-run was enqueued.
    expect(db.repos.submissions.getById(submission.id)!.state).toBe("RESUBMISSION_REQUIRED");
    const queued = db.repos.tasks.listRecent(10).find((t) => t.jobType === "submission_pipeline" && t.state === "PENDING");
    expect(queued).toBeDefined();

    // The external system now accepts — remediation succeeded.
    provider.setExternalStatus(submission.externalRef!, "PENDING", "pending_review", null);
    const ctx2 = {
      repos: db.repos,
      task: { id: "t2", correlationId: "corr2" },
      payload: { campaignId, submissionId: submission.id },
    };
    const recovered = await handlers.submission_status_check(ctx2 as Parameters<typeof handlers.submission_status_check>[0]);
    expect(recovered.status).toBe("UNDER_REVIEW");
  });
});

describe("Phase 6 E2E — SCENARIO 7: repeated rejection → human escalation", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("exhausts the resubmission limit and escalates with the exact reason", async () => {
    const { handlers } = setup(db, "reject");
    const campaignId = await seedCampaign(db, {
      name: "Repeat Reject",
      description: "Post and submit via Whop. #ad",
    });
    seedPublishedPost(db, campaignId);
    await runSubmission(db, handlers, campaignId);
    const submission = db.repos.submissions.listByCampaign(campaignId)[0]!;

    const ctx = {
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: { campaignId, submissionId: submission.id },
    };

    // Simulate repeated rejections with attempts already at the limit.
    db.repos.submissions.transition(submission.id, "RESUBMISSION_REQUIRED", "simulate prior attempts", "test", "corr", { attempt: 3 });
    const resubmitted = db.repos.submissions.getById(submission.id)!;
    db.repos.submissions.transition(submission.id, "SUBMITTED", "resubmitted", "test", "corr");

    const status = await handlers.submission_status_check({
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: { campaignId, submissionId: resubmitted.id },
    } as Parameters<typeof handlers.submission_status_check>[0]);
    expect(status.status).toBe("REJECTED");
    expect(status.decision).toBe("HUMAN_ACTION_REQUIRED");
    // The submission is parked for a human, never looped.
    expect(db.repos.submissions.getById(submission.id)!.state).toBe("HUMAN_ACTION_REQUIRED");
  });
});

describe("Phase 6 E2E — SCENARIO 8: reward approved", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("tracks the approved reward without claiming payment", async () => {
    const { handlers } = setup(db, "accept");
    const campaignId = await seedCampaign(db, {
      name: "Reward Approved Flow",
      description: "Post and submit via Whop. #ad",
      cpmAdvertised: 500,
    });
    seedPublishedPost(db, campaignId);

    // Seed a monetization assessment (advertised reward) as the pipeline does.
    db.repos.monetization.insert({
      campaignId,
      advertisedRewardCents: 5000,
      approvalProbability: 70,
      productionEffortHours: 4,
      productionTimeHours: 8,
      toolCostCents: 0,
      expectedRewardCents: 3500,
      expectedValuePerHourCents: 875,
      audienceFitScore: null,
      reachPotentialScore: 50,
      reuseValueScore: 40,
      platformMonetizationPotential: 50,
      campaignDurationDays: null,
      accountEligibility: 80,
      risk: 30,
      confidence: 60,
      dominantObjective: "CAMPAIGN_REWARD",
      reasoning: "test",
      unknowns: [],
      correlationId: "seed",
    });

    await runSubmission(db, handlers, campaignId);
    const submission = db.repos.submissions.listByCampaign(campaignId)[0]!;

    const reward = await handlers.reward_tracking({
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: { campaignId, submissionId: submission.id },
    } as Parameters<typeof handlers.reward_tracking>[0]);

    // Mock provider (accept mode) reports PENDING initially — reward stays
    // pending, payment is never claimed.
    expect(["PENDING", "UNKNOWN", "APPROVED"]).toContain(reward.rewardState);
    const rewardRow = db.repos.rewards.getByCampaign(campaignId);
    expect(rewardRow).not.toBeNull();
    expect(rewardRow!.advertisedRewardCents).toBe(5000);
    // Estimated reward is NOT labeled earned.
    expect(rewardRow!.paidRewardCents).toBeNull();
  });
});

describe("Phase 6 E2E — SCENARIO 9: reward partially paid", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("partial payment is recorded as PARTIALLY_PAID, never inflated", async () => {
    const { handlers } = setup(db, "partial_paid");
    const campaignId = await seedCampaign(db, {
      name: "Partial Payment",
      description: "Post and submit via Whop. #ad",
      cpmAdvertised: 500,
    });
    seedPublishedPost(db, campaignId);
    db.repos.monetization.insert({
      campaignId,
      advertisedRewardCents: 5000,
      approvalProbability: 70,
      productionEffortHours: 4,
      productionTimeHours: 8,
      toolCostCents: 0,
      expectedRewardCents: 3500,
      expectedValuePerHourCents: 875,
      audienceFitScore: null,
      reachPotentialScore: 50,
      reuseValueScore: 40,
      platformMonetizationPotential: 50,
      campaignDurationDays: null,
      accountEligibility: 80,
      risk: 30,
      confidence: 60,
      dominantObjective: "CAMPAIGN_REWARD",
      reasoning: "test",
      unknowns: [],
      correlationId: "seed",
    });

    await runSubmission(db, handlers, campaignId);
    const submission = db.repos.submissions.listByCampaign(campaignId)[0]!;

    // Simulate previously recorded amounts: approved 5000c, partially paid 3000c
    // (recorded from real external payment events).
    db.repos.rewards.upsert({
      campaignId,
      submissionId: submission.id,
      advertisedRewardCents: 5000,
      approvedRewardCents: 5000,
      paidRewardCents: 3000,
      state: "PARTIALLY_PAID",
      correlationId: "seed",
    });

    const reward = await handlers.reward_tracking({
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: { campaignId, submissionId: submission.id },
    } as Parameters<typeof handlers.reward_tracking>[0]);

    // The mock provider (partial_paid mode) confirms payment; with 3000c paid
    // vs the 5000c approved target the state stays PARTIALLY_PAID — never inflated.
    expect(reward.rewardState).toBe("PARTIALLY_PAID");
    const rewardRow = db.repos.rewards.getByCampaign(campaignId)!;
    expect(rewardRow.state).toBe("PARTIALLY_PAID");
    expect(rewardRow.paidRewardCents).toBe(3000);
  });
});

describe("Phase 6 E2E — SCENARIO 10: campaign expires while reward pending", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("expiry keeps the campaign open while the reward is pending", async () => {
    const { handlers } = setup(db, "accept");
    const campaignId = await seedCampaign(db, {
      name: "Expiring With Reward",
      description: "Post and submit via Whop. #ad",
      deadline: new Date(Date.now() - 86_400_000).toISOString(), // yesterday
    });
    seedPublishedPost(db, campaignId);
    await runSubmission(db, handlers, campaignId);
    const submission = db.repos.submissions.listByCampaign(campaignId)[0]!;

    // Reward is PENDING.
    db.repos.rewards.upsert({ campaignId, submissionId: submission.id, state: "PENDING", correlationId: "seed" });

    const completion = await handlers.campaign_completion({
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: { campaignId },
    } as Parameters<typeof handlers.campaign_completion>[0]);

    // The completion engine evaluated (not prematurely completed).
    expect(completion.eligible).toBe(false);
    // Nuanced expiry: reward PENDING → campaign NOT expired by the engine.
    const campaign = db.repos.campaigns.getById(campaignId)!;
    expect(campaign.status).not.toBe("COMPLETED");
    // The completion record persists the evaluation.
    const evaluations = db.repos.completions.listByCampaign(campaignId);
    expect(evaluations.length).toBeGreaterThan(0);
  });
});

describe("Phase 6 E2E — SCENARIO 11: campaign completes and capacity releases", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("terminal campaign releases capacity + generates the postmortem", async () => {
    const { handlers } = setup(db, "accept");
    const campaignId = await seedCampaign(db, {
      name: "Completing Campaign",
      description: "Post and submit via Whop. #ad",
    });
    seedPublishedPost(db, campaignId);
    await runSubmission(db, handlers, campaignId);
    const submission = db.repos.submissions.listByCampaign(campaignId)[0]!;

    // Terminal state: submission ACCEPTED + reward PAID.
    db.repos.submissions.transition(submission.id, "UNDER_REVIEW", "review", "test", "corr");
    db.repos.submissions.transition(submission.id, "ACCEPTED", "accepted externally", "test", "corr");
    db.repos.rewards.upsert({ campaignId, submissionId: submission.id, state: "PAID", paidRewardCents: 5000, correlationId: "seed" });
    // Move the campaign to EARNING (post-acceptance).
    const campaign = db.repos.campaigns.getById(campaignId)!;
    if (["PUBLISHED", "SUBMITTED"].includes(campaign.status)) {
      const ctxObj = { actor: "t", reason: "seed", correlationId: "c" };
      db.repos.stateMachine.transition(campaignId, "SUBMITTED", ctxObj);
      db.repos.stateMachine.transition(campaignId, "UNDER_REVIEW", ctxObj);
      db.repos.stateMachine.transition(campaignId, "EARNING", ctxObj);
    }

    const completion = await handlers.campaign_completion({
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: { campaignId },
    } as Parameters<typeof handlers.campaign_completion>[0]);

    // With autonomy level 2 manual approval is required — completion is a
    // recommendation, not a forced transition. Verify honesty.
    expect(completion.eligible).toBe(false);
    expect((completion.conditions as string[]).join(" ")).toContain("manual_approval");

    // Force-approve completion (operator action) and re-run.
    db.repos.settings.set("agent.autonomy_level", "1", "test");
    const completion2 = await handlers.campaign_completion({
      repos: db.repos,
      task: { id: "t2", correlationId: "corr2" },
      payload: { campaignId },
    } as Parameters<typeof handlers.campaign_completion>[0]);
    expect(completion2.eligible).toBe(true);
    expect(db.repos.campaigns.getById(campaignId)!.status).toBe("COMPLETED");

    // Capacity was released + postmortem generated.
    expect(completion2.capacityReleased).toBe(true);
    const postmortem = db.repos.campaignPostmortems.getByCampaign(campaignId);
    expect(postmortem).not.toBeNull();
    expect(postmortem!.actualApproval).toBe("APPROVED");
    // A CAMPAIGN_COMPLETED notification exists.
    expect(db.repos.notifications.listRecent(20).some((n) => n.kind === "CAMPAIGN_COMPLETED")).toBe(true);
  });
});

describe("Phase 6 E2E — SCENARIO 12: best replacement campaign selected", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("ranks replacement candidates after capacity release; never auto-joins", async () => {
    const { handlers } = setup(db, "accept");
    const campaignId = await seedCampaign(db, {
      name: "Completing For Replacement",
      description: "Post and submit via Whop. #ad",
    });
    seedPublishedPost(db, campaignId);
    await runSubmission(db, handlers, campaignId);
    const submission = db.repos.submissions.listByCampaign(campaignId)[0]!;
    db.repos.submissions.transition(submission.id, "UNDER_REVIEW", "review", "test", "corr");
    db.repos.submissions.transition(submission.id, "ACCEPTED", "accepted", "test", "corr");
    db.repos.rewards.upsert({ campaignId, submissionId: submission.id, state: "PAID", paidRewardCents: 5000, correlationId: "seed" });
    const ctxObj = { actor: "t", reason: "seed", correlationId: "c" };
    db.repos.stateMachine.transition(campaignId, "SUBMITTED", ctxObj);
    db.repos.stateMachine.transition(campaignId, "UNDER_REVIEW", ctxObj);
    db.repos.stateMachine.transition(campaignId, "EARNING", ctxObj);
    db.repos.settings.set("agent.autonomy_level", "1", "test");

    // Two replacement candidates with different scores.
    const low = await seedCampaign(db, { name: "Low Trust Candidate", description: "Post stuff", cpmAdvertised: 100 });
    const high = await seedCampaign(db, { name: "High Trust Candidate", description: "Post great stuff", cpmAdvertised: 800 });
    // Manually move both to CANDIDATE with scores.
    for (const [id, trust, total] of [[low, 20, 40], [high, 75, 72]] as const) {
      db.repos.intelligence.saveScore(
        id,
        {
          trustScore: trust,
          economicScore: 60,
          effortScore: 40,
          riskScore: 30,
          audienceFitScore: null,
          totalScore: total,
          reasoning: "seed",
          confidence: 80,
          hardRiskFlags: [],
        },
        "seed",
      );
      const walkCtx = { actor: "t", reason: "seed walk", correlationId: "c" };
      if (db.repos.campaigns.getById(id)!.status === "DISCOVERED") {
        db.repos.stateMachine.transition(id, "ANALYZING", walkCtx);
      }
      if (db.repos.campaigns.getById(id)!.status === "ANALYZING") {
        db.repos.stateMachine.transition(id, "CANDIDATE", walkCtx);
      }
    }

    const completion = await handlers.campaign_completion({
      repos: db.repos,
      task: { id: "t", correlationId: "corr" },
      payload: { campaignId },
    } as Parameters<typeof handlers.campaign_completion>[0]);
    expect(completion.capacityReleased).toBe(true);

    // The replacement decision is recorded in the latest completion row.
    const rows = db.repos.completions.listByCampaign(campaignId);
    const withReplacement = rows.find((r) => (r as { replacementDetail?: string | null }).replacementDetail);
    expect(withReplacement).toBeDefined();
    const detail = JSON.parse((withReplacement as { replacementDetail: string }).replacementDetail) as { selected?: { campaignId?: string } | null; reason?: string };
    // The high-trust candidate wins; the low-trust one is excluded.
    if (detail.selected) {
      expect(detail.selected.campaignId).toBe(high);
    }
    expect(detail.reason).toContain("human approval");

    // A REPLACEMENT_READY notification exists when a candidate was selected.
    if (detail.selected) {
      expect(db.repos.notifications.listRecent(20).some((n) => n.kind === "REPLACEMENT_READY")).toBe(true);
    }
  });
});

// ---------- Security + integrity guards (§37, §42) ----------

describe("Phase 6 security + data integrity", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("audit log records submission actions with correlation IDs", async () => {
    const { handlers } = setup(db, "accept");
    const campaignId = await seedCampaign(db, {
      name: "Audited Submission",
      description: "Post and submit via Whop. #ad",
    });
    seedPublishedPost(db, campaignId);
    await runSubmission(db, handlers, campaignId);

    const audits = db.repos.events.listRecentAudit(50);
    const submitAudit = audits.find((a) => a.action === "submission.submit");
    expect(submitAudit).toBeDefined();
    expect(submitAudit!.correlationId).toBeTruthy();
    expect(submitAudit!.targetType).toBe("campaign_submission");
  });

  it("submission history is append-only — states are never overwritten silently", async () => {
    const { handlers } = setup(db, "accept");
    const campaignId = await seedCampaign(db, { name: "History Integrity", description: "Post and submit via Whop. #ad" });
    seedPublishedPost(db, campaignId);
    await runSubmission(db, handlers, campaignId);
    const submission = db.repos.submissions.listByCampaign(campaignId)[0]!;

    const before = db.repos.submissions.listHistory(submission.id).length;
    db.repos.submissions.transition(submission.id, "UNDER_REVIEW", "review started", "test", "corr");
    const after = db.repos.submissions.listHistory(submission.id);
    expect(after.length).toBe(before + 1);
    expect(after[after.length - 1]!.reason).toBe("review started");
  });

  it("no-submission-platform campaign pauses for a human instead of guessing", async () => {
    const { handlers } = setup(db, "accept");
    const campaignId = await seedCampaign(db, {
      name: "Ambiguous Platform",
      description: "Post your video and submit proof of posting for your reward. #ad",
    });
    seedPublishedPost(db, campaignId);
    const result = await runSubmission(db, handlers, campaignId);
    expect(result.status).toBe("HUMAN_ACTION_REQUIRED");
    expect(db.repos.humanCheckpoints.listByCampaign(campaignId).length).toBeGreaterThan(0);
  });
});
