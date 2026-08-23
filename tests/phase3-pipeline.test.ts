import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { makeTestDb, type TestDb } from "./helpers.js";
import { Scheduler } from "../apps/agent/src/scheduler.js";
import { createJobHandlers } from "../apps/agent/src/jobs.js";
import { MockLLMProvider } from "@amolos/integrations";

/**
 * Phase 3 end-to-end pipeline tests (§46): every campaign archetype flows
 * through intake → scoring → requirement compilation → execution plan →
 * (human approval) → content planning, with a scripted LLM.
 */

function validStrategyJson(): string {
  return JSON.stringify({
    objective: "Drive awareness with authentic creator content",
    audience: "The campaign's target audience on the required platform",
    concept: "An authentic day-in-the-life concept built around the product",
    hook: "The hook that stops the scroll",
    format: "reel",
    durationSeconds: 30,
    storyStructure: "Hook, context, product moment, payoff, call to action",
    visualDirection: "Natural light, handheld authenticity, product as hero",
    script: "Hook line. Context beats. Product moment. Payoff. CTA line.",
    cta: "Check the link in bio",
    caption: "Loved this. #ad #brand @brand",
    hashtags: ["#ad", "#brand"],
    thumbnail: "bright frame",
    postingRecommendation: "Evening posting window",
    experimentHypothesis: null,
  });
}

function makeMockLlm(): MockLLMProvider {
  const mock = new MockLLMProvider();
  mock.enqueue(() => validStrategyJson()); // strategy drafts (used repeatedly)
  return mock;
}

interface NewCampaign {
  name: string;
  description: string | null;
  requirements?: string | null;
  rewardModel?: string | null;
  platforms?: string[];
  cpm?: number;
}

async function runPipeline(db: TestDb, campaign: NewCampaign, mock: MockLLMProvider) {
  const created = db.repos.campaigns.create(
    {
      source: "manual",
      name: campaign.name,
      description: campaign.description,
      requirements: campaign.requirements ?? null,
      rewardModel: campaign.rewardModel ?? "$4.00 CPM",
      cpmAdvertised: campaign.cpm ?? 400,
      platforms: campaign.platforms ?? ["instagram"],
    },
    "tester",
  );
  const scheduler = new Scheduler(db.repos, createJobHandlers({ llm: mock }), { workerId: "test-worker" });
  // intake → scoring → requirement_compilation all run in one tick pass
  // (each tick claims up to 10 tasks).
  for (let i = 0; i < 4; i++) {
    await scheduler.tick();
  }
  return created;
}

function humanApprove(db: TestDb, campaignId: string) {
  const status = db.repos.campaigns.getById(campaignId)!.status;
  if (status === "ANALYZING" || status === "CANDIDATE") {
    if (status === "ANALYZING") {
      db.repos.stateMachine.transition(campaignId, "CANDIDATE", {
        actor: "human:test",
        reason: "human promotion",
        correlationId: "test",
      });
    }
    db.repos.stateMachine.transition(campaignId, "APPROVED", {
      actor: "human:test",
      reason: "human approved",
      correlationId: "test",
    });
  }
  db.repos.stateMachine.transition(campaignId, "JOINING", {
    actor: "human:test",
    reason: "joined externally",
    correlationId: "test",
  });
  db.repos.stateMachine.transition(campaignId, "ACTIVE", {
    actor: "human:test",
    reason: "active",
    correlationId: "test",
  });
}

describe("Phase 3 pipeline — content mode matrix (§46)", () => {
  let db: TestDb;
  let mock: MockLLMProvider;
  beforeEach(() => {
    db = makeTestDb();
    mock = makeMockLlm();
  });
  afterEach(() => db.cleanup());

  it("provided-content campaign: PROVIDED_CONTENT, no generation, no strategy", async () => {
    const campaign = await runPipeline(
      db,
      {
        name: "Supplied Asset Upload",
        description: "Download these five videos and upload them to Instagram using #Example.",
        requirements: "Use only the videos we provide. Do not modify the assets.",
      },
      mock,
    );

    const reqRow = db.repos.requirements.getByCampaignId(campaign.id);
    expect(reqRow?.contentMode).toBe("PROVIDED_CONTENT");
    const planRow = db.repos.executionPlans.getByCampaignId(campaign.id);
    expect(planRow?.generationRequired).toBe(false);
    expect(planRow?.strategyRequired).toBe(false);
    expect(JSON.parse(planRow!.requiredAssets)[0]?.type).toBe("CAMPAIGN_PROVIDED");

    // Even after human approval + planning scan: no strategy is generated.
    humanApprove(db, campaign.id);
    const scheduler = new Scheduler(db.repos, createJobHandlers({ llm: mock }), { workerId: "w2" });
    await scheduler.tick(); // hmm — content_planning is not enqueued by default in tests
    const result = await createJobHandlers({ llm: mock }).content_planning({
      repos: db.repos,
      task: { correlationId: "plan" } as never,
      payload: { campaignId: campaign.id },
    });
    const planResult = (result as { planned: Array<Record<string, unknown>> }).planned[0]!;
    expect(planResult).toMatchObject({ mode: "PROVIDED_CONTENT", strategy: "not required" });
    expect(db.repos.content.getLatestStrategy(campaign.id)).toBeNull(); // NO strategy
    // And no LLM call was consumed for content generation:
    expect(mock.recordedCalls.length).toBe(0);

    const events = db.repos.events.listEventsForCampaign(campaign.id);
    const types = events.map((e) => e.eventType);
    expect(types).toContain("CAMPAIGN_RULES_COMPILED");
    expect(types).toContain("CONTENT_MODE_DETERMINED");
    expect(types).toContain("EXECUTION_PLAN_CREATED");
    expect(types).toContain("CONTENT_READY");
    expect(types).not.toContain("CONTENT_GENERATION_REQUESTED");
  });

  it("original-content campaign: strategy generated after human approval", async () => {
    const campaign = await runPipeline(
      db,
      {
        name: "Original Review Campaign",
        description: "Create original videos explaining why Product X is useful.",
        requirements: "Include #ad and #brand, mention @brand. No medical claims.",
      },
      mock,
    );

    const reqRow = db.repos.requirements.getByCampaignId(campaign.id);
    expect(reqRow?.contentMode).toBe("ORIGINAL_CONTENT");
    const planRow = db.repos.executionPlans.getByCampaignId(campaign.id);
    expect(planRow?.strategyRequired).toBe(true);
    expect(planRow?.generationRequired).toBe(false);

    // Before approval: no strategy work.
    expect(db.repos.content.getLatestStrategy(campaign.id)).toBeNull();

    humanApprove(db, campaign.id);
    const handlers = createJobHandlers({ llm: mock });
    await handlers.content_planning({
      repos: db.repos,
      task: { correlationId: "plan" } as never,
      payload: { campaignId: campaign.id },
    });

    const strategy = db.repos.content.getLatestStrategy(campaign.id);
    expect(strategy).not.toBeNull();
    expect(strategy?.status).toBe("DRAFT");
    expect(strategy?.provider).toBe("mock");
    expect(strategy?.complianceStatus).toBe("PASS");
    // Campaign moved into CONTENT_PLANNING.
    expect(db.repos.campaigns.getById(campaign.id)?.status).toBe("CONTENT_PLANNING");

    const events = db.repos.events.listEventsForCampaign(campaign.id);
    const types = events.map((e) => e.eventType);
    expect(types).toContain("CONTENT_STRATEGY_CREATED");
    expect(types).toContain("COMPLIANCE_PASSED");

    // Calendar item created for the campaign content.
    const calendar = db.repos.content.listCalendar(10);
    expect(calendar.some((c) => c.campaignId === campaign.id)).toBe(true);
  });

  it("AI-required campaign: AI_GENERATED_CONTENT with generation plan (REQUIRES_EXTERNAL_SERVICE)", async () => {
    const campaign = await runPipeline(
      db,
      {
        name: "AI Video Campaign",
        description: "Generate a 15-second AI video featuring Product X.",
        requirements: "The video must be AI-generated. Include #ad.",
      },
      mock,
    );

    const reqRow = db.repos.requirements.getByCampaignId(campaign.id);
    expect(reqRow?.contentMode).toBe("AI_GENERATED_CONTENT");
    const planRow = db.repos.executionPlans.getByCampaignId(campaign.id);
    expect(planRow?.generationRequired).toBe(true);
    expect(planRow?.generationProviderStatus).toBe("REQUIRES_EXTERNAL_SERVICE");

    const events = db.repos.events.listEventsForCampaign(campaign.id);
    const types = events.map((e) => e.eventType);
    expect(types).toContain("CONTENT_GENERATION_REQUESTED");
    // Honest: Phase 4 executes generation; Phase 3 only plans it.
    const genEvent = events.find((e) => e.eventType === "CONTENT_GENERATION_REQUESTED");
    expect(genEvent?.payload).toContain("Phase 4");
  });

  it("hybrid campaign: both asset tracks planned", async () => {
    const campaign = await runPipeline(
      db,
      {
        name: "Hybrid Narration Campaign",
        description: "Use our product footage and add your own narration.",
        requirements: "Include #ad.",
      },
      mock,
    );

    const reqRow = db.repos.requirements.getByCampaignId(campaign.id);
    expect(reqRow?.contentMode).toBe("HYBRID");
    const planRow = db.repos.executionPlans.getByCampaignId(campaign.id);
    const assetTypes = (JSON.parse(planRow!.requiredAssets) as Array<{ type: string }>).map((a) => a.type);
    expect(assetTypes).toContain("CAMPAIGN_PROVIDED");
    expect(assetTypes).toContain("CREATOR_PRODUCED");
    expect(planRow?.strategyRequired).toBe(true);
  });

  it("repost campaign: REPOST_WITH_REQUIREMENTS, no generation", async () => {
    const campaign = await runPipeline(
      db,
      {
        name: "Official Repost Campaign",
        description: "You may repost our official launch video with the caption provided.",
        requirements: "Keep the caption exactly as given. Include #ad.",
      },
      mock,
    );
    expect(db.repos.requirements.getByCampaignId(campaign.id)?.contentMode).toBe("REPOST_WITH_REQUIREMENTS");
    const planRow = db.repos.executionPlans.getByCampaignId(campaign.id);
    expect(planRow?.generationRequired).toBe(false);
    expect(planRow?.strategyRequired).toBe(false);
    expect(JSON.parse(planRow!.workflow).join("→")).toContain("VERIFY_REPOST_PERMISSION");
  });

  it("no-content campaign: NO_CONTENT_REQUIRED, nothing generated", async () => {
    const campaign = await runPipeline(
      db,
      {
        name: "Registration Only Campaign",
        description: "No content required. Just sign up and place our link in your bio.",
        requirements: "Payout monthly for active referrals.",
      },
      mock,
    );
    expect(db.repos.requirements.getByCampaignId(campaign.id)?.contentMode).toBe("NO_CONTENT_REQUIRED");
    const planRow = db.repos.executionPlans.getByCampaignId(campaign.id);
    expect(planRow?.generationRequired).toBe(false);
    expect(planRow?.strategyRequired).toBe(false);
    expect(mock.recordedCalls.length).toBe(0); // zero LLM usage
  });

  it("ambiguous campaign: UNKNOWN mode + HUMAN_ACTION_REQUIRED, never guessed", async () => {
    const campaign = await runPipeline(
      db,
      {
        name: "Vague Campaign",
        description: "Create engaging content. Use our product creatively. Post regularly.",
        requirements: "Include #ad.",
      },
      mock,
    );
    const reqRow = db.repos.requirements.getByCampaignId(campaign.id);
    expect(reqRow?.contentMode).toBe("UNKNOWN");
    expect(reqRow?.humanActionRequired).toBe(true);
    const planRow = db.repos.executionPlans.getByCampaignId(campaign.id);
    expect(planRow?.status).toBe("HUMAN_ACTION_REQUIRED");
    expect(planRow?.strategyRequired).toBe(false);

    // Even after approval, content planning refuses to plan an UNKNOWN campaign.
    humanApprove(db, campaign.id);
    const handlers = createJobHandlers({ llm: mock });
    const result = await handlers.content_planning({
      repos: db.repos,
      task: { correlationId: "plan" } as never,
      payload: { campaignId: campaign.id },
    });
    const planResult = (result as { planned: Array<Record<string, unknown>> }).planned[0]!;
    expect(planResult).toMatchObject({ skipped: true });
    expect(db.repos.content.getLatestStrategy(campaign.id)).toBeNull();
    // Exactly ONE LLM call was made: the classification assist. It could not
    // fabricate evidence, so the campaign stays UNKNOWN + human action.
    expect(mock.recordedCalls.length).toBe(1);
    expect(mock.recordedCalls[0]?.system).toContain("UNTRUSTED");

    const events = db.repos.events.listEventsForCampaign(campaign.id);
    expect(events.map((e) => e.eventType)).toContain("HUMAN_ACTION_REQUIRED");
  });

  it("conflicting campaign: RULE_CONFLICT, execution blocked", async () => {
    const campaign = await runPipeline(
      db,
      {
        name: "Contradictory Campaign",
        description: "Only use the videos we provide.",
        requirements: "Create an original introduction for each video.",
      },
      mock,
    );
    const reqRow = db.repos.requirements.getByCampaignId(campaign.id);
    expect(reqRow?.contentMode).toBe("UNKNOWN");
    expect(JSON.parse(reqRow!.conflicts)).toHaveLength(1);
    const planRow = db.repos.executionPlans.getByCampaignId(campaign.id);
    expect(planRow?.status).toBe("RULE_CONFLICT");

    const events = db.repos.events.listEventsForCampaign(campaign.id);
    const types = events.map((e) => e.eventType);
    expect(types).toContain("RULE_CONFLICT_DETECTED");
    expect(types).toContain("HUMAN_ACTION_REQUIRED");

    // Content planning refuses to execute a conflicted plan even if approved.
    humanApprove(db, campaign.id);
    const handlers = createJobHandlers({ llm: mock });
    const result = await handlers.content_planning({
      repos: db.repos,
      task: { correlationId: "plan" } as never,
      payload: { campaignId: campaign.id },
    });
    const planResult = (result as { planned: Array<Record<string, unknown>> }).planned[0]!;
    expect(planResult).toMatchObject({ skipped: true, reason: expect.stringContaining("RULE_CONFLICT") });
    expect(db.repos.content.getLatestStrategy(campaign.id)).toBeNull();
  });

  it("AI-prohibited campaign: AI generation is never requested", async () => {
    const campaign = await runPipeline(
      db,
      {
        name: "Human-Made Only Campaign",
        description: "Create an original video review. AI-generated content is not allowed.",
        requirements: "Human-created content only. Include #ad.",
      },
      mock,
    );
    const reqRow = db.repos.requirements.getByCampaignId(campaign.id);
    expect(reqRow?.contentMode).toBe("ORIGINAL_CONTENT");
    const parsed = JSON.parse(reqRow!.requirements);
    expect(parsed.aiAllowed).toBe(false);
    expect(parsed.aiRequired).toBe(false);
    const planRow = db.repos.executionPlans.getByCampaignId(campaign.id);
    expect(planRow?.generationRequired).toBe(false);
    expect(JSON.parse(planRow!.complianceRequirements).join(" ")).toContain("PROHIBITED");

    const events = db.repos.events.listEventsForCampaign(campaign.id);
    expect(events.map((e) => e.eventType)).not.toContain("CONTENT_GENERATION_REQUESTED");
  });
});

describe("Phase 3 pipeline — content planning scan behavior", () => {
  let db: TestDb;
  let mock: MockLLMProvider;
  beforeEach(() => {
    db = makeTestDb();
    mock = makeMockLlm();
  });
  afterEach(() => db.cleanup());

  it("scan backfills requirement compilation for pre-Phase-3 campaigns", async () => {
    // Create a campaign and run only intake (no scoring/compilation chain).
    const campaign = db.repos.campaigns.create(
      { source: "manual", name: "Legacy Campaign", description: "Create an original video about tea.", platforms: ["youtube"] },
      "tester",
    );
    const handlers = createJobHandlers({ llm: mock });
    const result = (await handlers.content_planning({
      repos: db.repos,
      task: { correlationId: "scan" } as never,
      payload: {},
    })) as { planned: Array<{ campaignId: string; compiled?: { mode: string } }> };

    const mine = result.planned.find((p) => p.campaignId === campaign.id);
    expect(mine?.compiled?.mode).toBe("ORIGINAL_CONTENT");
    expect(db.repos.requirements.getByCampaignId(campaign.id)).not.toBeNull();
  });

  it("daily planning produces a prioritized plan with honest organic decisions", async () => {
    const campaign = await runPipeline(
      db,
      {
        name: "Active Brand Deal",
        description: "Create an original video about our snack box.",
        requirements: "Include #ad.",
      },
      mock,
    );
    humanApprove(db, campaign.id);

    const handlers = createJobHandlers({ llm: mock });
    const result = (await handlers.daily_planning({
      repos: db.repos,
      task: { correlationId: "daily" } as never,
      payload: {},
    })) as { tasks: number; memeDecision: string; storyDecision: string; organicBalance: string };

    expect(result.tasks).toBeGreaterThan(0);
    // No audience insights connected → organic engines defer honestly.
    expect(result.memeDecision).toContain("INSUFFICIENT_DATA");
    expect(result.storyDecision).toContain("INSUFFICIENT_DATA");
    expect(result.organicBalance).toBeTruthy();

    const events = db.repos.events.listRecentEvents(20);
    expect(events.map((e) => e.eventType)).toContain("DAILY_PLAN_CREATED");
  });
});
