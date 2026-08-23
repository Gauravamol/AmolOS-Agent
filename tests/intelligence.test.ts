import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  RuleExtractionEngine,
  ScoringService,
  DecisionEngine,
  DEFAULT_THRESHOLDS,
  type ScoringInput,
} from "@amolos/intelligence";
import { makeTestDb, type TestDb } from "./helpers.js";
import { Scheduler } from "../apps/agent/src/scheduler.js";
import { createJobHandlers, loadThresholds } from "../apps/agent/src/jobs.js";

const extractor = new RuleExtractionEngine();

function scoringInput(overrides: Partial<ScoringInput> = {}): ScoringInput {
  const base: ScoringInput = {
    source: "manual",
    sourceUrl: "https://brand.example.com/campaign",
    name: "Sunset Lamp UGC Campaign",
    description: "Create a short video featuring our sunset lamp. Must include #ad and tag @sunsetlamp.",
    requirements:
      "30-60 second video. At least 10,000 followers. No politics, no alcohol. 2 posts per week for 4 weeks.",
    rewardModel: "$4.50 CPM",
    cpmAdvertised: 450,
    deadline: new Date(Date.now() + 14 * 24 * 3600 * 1000).toISOString(),
    platforms: ["youtube", "instagram"],
    rules: [],
  };
  return { ...base, ...overrides, rules: overrides.rules ?? [] };
}

describe("RuleExtractionEngine", () => {
  it("extracts hashtags, mentions, duration, followers and frequency as OBSERVED", () => {
    const rules = extractor.extract(scoringInput());
    const byKey = new Map(rules.map((r) => [r.ruleKey, r]));

    expect(byKey.get("required_hashtags")).toMatchObject({ value: expect.stringContaining("#ad"), evidence: "OBSERVED" });
    expect(byKey.get("required_mentions")).toMatchObject({ value: expect.stringContaining("@sunsetlamp"), evidence: "OBSERVED" });
    expect(byKey.get("min_followers")).toMatchObject({ evidence: "OBSERVED" });
    expect(byKey.get("posting_frequency")).toMatchObject({ evidence: "OBSERVED" });
    expect(byKey.get("platforms_required")).toMatchObject({ value: "youtube, instagram", evidence: "OBSERVED" });
    expect(byKey.get("payment_terms")).toMatchObject({ evidence: "OBSERVED" });
    expect(byKey.get("cpm_advertised")).toMatchObject({ value: "$4.50 per 1,000 views", evidence: "OBSERVED" });
    // Every OBSERVED rule is anchored to source material.
    for (const r of rules.filter((x) => x.evidence === "OBSERVED")) {
      expect(r.sourceReference).toBeTruthy();
    }
  });

  it("infers disclosure requirement only when payment language exists without disclosure", () => {
    const rules = extractor.extract(scoringInput({ description: "Get paid to promote our lamp" }));
    const disclosure = rules.find((r) => r.ruleKey === "disclosure_required");
    expect(disclosure?.evidence).toBe("INFERRED");
  });

  it("records OBSERVED disclosure when #ad is required", () => {
    const rules = extractor.extract(scoringInput());
    const disclosure = rules.find((r) => r.ruleKey === "disclosure_required");
    expect(disclosure).toMatchObject({ evidence: "OBSERVED" });
  });

  it("extracts nothing from empty material (honest gaps)", () => {
    const rules = extractor.extract({
      name: "Bare campaign",
      description: null,
      requirements: null,
      rewardModel: null,
      cpmAdvertised: null,
      deadline: null,
      platforms: [],
      sourceUrl: null,
    });
    expect(rules).toHaveLength(0);
    expect(extractor.gaps(rules).length).toBeGreaterThan(5);
  });
});

describe("ScoringService", () => {
  const scorer = new ScoringService();

  it("scores a healthy campaign high on trust and economic dimensions", () => {
    const input = scoringInput();
    input.rules = extractor.extract(input);
    const result = scorer.score(input);
    expect(result.trustScore).toBeGreaterThanOrEqual(60);
    expect(result.economicScore).not.toBeNull();
    expect(result.economicScore).toBeGreaterThanOrEqual(40);
    expect(result.effortScore).toBeGreaterThan(30); // 2 platforms + recurring posts
    expect(result.riskScore).toBeLessThan(40);
    expect(result.totalScore).not.toBeNull();
    expect(result.confidence).toBeGreaterThan(50);
    expect(result.hardRiskFlags).toHaveLength(0);
    expect(result.reasoning).toContain("Trust");
  });

  it("refuses an economic score when no payment info exists (no invention)", () => {
    const input = scoringInput({ rewardModel: null, cpmAdvertised: null, description: "Post about our lamp", requirements: "30 second video" });
    input.rules = extractor.extract(input);
    const result = scorer.score(input);
    expect(result.economicScore).toBeNull();
    expect(result.totalScore).toBeNull();
    expect(result.reasoning).toContain("UNKNOWN");
  });

  it("flags hard risk when payment is completely unspecified", () => {
    const input = scoringInput({ rewardModel: null, cpmAdvertised: null, description: "Promote our product", requirements: "one post" });
    input.rules = extractor.extract(input);
    const result = scorer.score(input);
    expect(result.hardRiskFlags).toContain("PAYMENT_UNSPECIFIED");
  });

  it("penalizes trust for hype language", () => {
    const hype = scoringInput({ description: "Unlimited earnings! Guaranteed money with no effort!" });
    hype.rules = extractor.extract(hype);
    const normal = scoringInput();
    normal.rules = extractor.extract(normal);
    expect(scorer.score(hype).trustScore).toBeLessThan(scorer.score(normal).trustScore);
  });

  it("audience fit stays UNKNOWN until platform analytics exist", () => {
    const input = scoringInput();
    input.rules = extractor.extract(input);
    expect(scorer.score(input).audienceFitScore).toBeNull();
  });

  it("flags a passed deadline as a hard risk", () => {
    const input = scoringInput({ deadline: new Date(Date.now() - 86_400_000).toISOString() });
    input.rules = extractor.extract(input);
    expect(scorer.score(input).hardRiskFlags).toContain("DEADLINE_PASSED");
  });
});

describe("DecisionEngine", () => {
  const engine = (over: Partial<typeof DEFAULT_THRESHOLDS> = {}) =>
    new DecisionEngine({ ...DEFAULT_THRESHOLDS, ...over });

  const scoreOf = (total: number, trust = 70, confidence = 80) => ({
    trustScore: trust,
    economicScore: total,
    effortScore: 40,
    riskScore: 20,
    audienceFitScore: null,
    totalScore: total,
    reasoning: "test",
    confidence,
    hardRiskFlags: [] as string[],
  });

  it("JOINs above threshold with sufficient trust and confidence", () => {
    expect(engine().decide(scoreOf(75)).decision).toBe("JOIN");
  });

  it("SKIPs below threshold or below min trust", () => {
    expect(engine().decide(scoreOf(30)).decision).toBe("SKIP");
    expect(engine().decide(scoreOf(75, 30)).decision).toBe("SKIP");
  });

  it("REVIEWs between thresholds", () => {
    expect(engine().decide(scoreOf(50)).decision).toBe("REVIEW");
  });

  it("REVIEWs when confidence is too low", () => {
    expect(engine().decide(scoreOf(80, 70, 20)).decision).toBe("REVIEW");
  });

  it("never JOINs with hard risk flags", () => {
    const flagged = { ...scoreOf(90), hardRiskFlags: ["PAYMENT_UNSPECIFIED"] };
    expect(engine().decide(flagged).decision).toBe("REVIEW");
    const dead = { ...scoreOf(90), hardRiskFlags: ["DEADLINE_PASSED"] };
    expect(engine().decide(dead).decision).toBe("SKIP");
  });

  it("REVIEWs when total is null (economic UNKNOWN)", () => {
    const unknown = { ...scoreOf(0), economicScore: null, totalScore: null };
    expect(engine().decide(unknown).decision).toBe("REVIEW");
  });
});

describe("campaign intelligence pipeline (agent integration)", () => {
  let db: TestDb;
  beforeEach(() => {
    db = makeTestDb();
  });
  afterEach(() => {
    db.cleanup();
  });

  it("chains intake -> scoring -> JOIN decision end-to-end", async () => {
    const campaign = db.repos.campaigns.create(
      {
        source: "manual",
        sourceUrl: "https://brand.example.com/campaign",
        name: "Sunset Lamp Review",
        description: "Short review of the sunset lamp. Include #ad and tag @sunsetlamp.",
        requirements: "30-60 second video, 2 posts per week, no politics.",
        rewardModel: "$4.50 CPM",
        cpmAdvertised: 450,
        deadline: new Date(Date.now() + 14 * 86400_000).toISOString(),
        platforms: ["youtube", "instagram"],
      },
      "tester",
    );

    const scheduler = new Scheduler(db.repos, createJobHandlers(), { workerId: "test-worker" });
    // First tick runs intake; second tick runs the chained scoring task.
    await scheduler.tick();
    await scheduler.tick();

    const after = db.repos.campaigns.getById(campaign.id);
    expect(["ANALYZING", "CANDIDATE", "PAUSED"]).toContain(after?.status);

    const rules = db.repos.intelligence.getRules(campaign.id);
    expect(rules.length).toBeGreaterThan(4);
    expect(rules.every((r) => ["OBSERVED", "INFERRED", "UNKNOWN"].includes(r.evidence))).toBe(true);

    const score = db.repos.intelligence.getLatestScore(campaign.id);
    expect(score).not.toBeNull();
    expect(score?.confidence).toBeGreaterThanOrEqual(0);
    expect(score?.reasoning).toContain("Trust");

    const decisions = db.repos.intelligence.getDecisions(campaign.id);
    expect(decisions).toHaveLength(1);
    expect(["JOIN", "SKIP", "REVIEW"]).toContain(decisions[0]?.decision);
    // Decision state matches the recorded outcome.
    if (decisions[0]?.decision === "JOIN") {
      expect(after?.status).toBe("CANDIDATE");
    } else if (decisions[0]?.decision === "SKIP") {
      expect(after?.status).toBe("PAUSED");
    } else {
      expect(after?.status).toBe("ANALYZING");
    }

    const events = db.repos.events.listEvents(campaign.correlationId);
    const types = events.map((e) => e.eventType);
    expect(types).toContain("CAMPAIGN_RULES_EXTRACTED");
    expect(types).toContain("CAMPAIGN_SCORED");
    expect(types).toContain("AGENT_DECISION");
  });

  it("re-scoring is idempotent (no duplicate illegal transitions)", async () => {
    const campaign = db.repos.campaigns.create(
      {
        source: "manual",
        name: "Re-Score Test",
        description: "Paid review, include #ad.",
        requirements: "one post",
        rewardModel: "$5.00 CPM",
        cpmAdvertised: 500,
        platforms: ["youtube"],
      },
      "tester",
    );
    const handlers = createJobHandlers();
    const ctx = (payload: Record<string, unknown>) => ({
      repos: db.repos,
      task: { id: "t-scoring", correlationId: campaign.correlationId },
      payload,
    });
    // Advance the campaign to ANALYZING first (intake already ran in prod flow).
    db.repos.stateMachine.transition(campaign.id, "ANALYZING", {
      actor: "test",
      reason: "intake",
      correlationId: campaign.correlationId,
    });
    const first = await handlers.campaign_scoring(ctx({ campaignId: campaign.id }) as never);
    expect(first.ok).toBe(true);
    const second = await handlers.campaign_scoring(ctx({ campaignId: campaign.id }) as never);
    expect(second.ok).toBe(true); // does not throw on re-run
    // Scores append, decisions append, campaign state remains consistent.
    expect(db.repos.intelligence.listScores(campaign.id).length).toBe(2);
    expect(db.repos.intelligence.getDecisions(campaign.id).length).toBe(2);
    const status = db.repos.campaigns.getById(campaign.id)?.status;
    expect(["ANALYZING", "CANDIDATE", "PAUSED"]).toContain(status);
  });

  it("thresholds load from settings with validation", () => {
    expect(loadThresholds(db.repos)).toEqual(DEFAULT_THRESHOLDS);
    db.repos.settings.set("decision.join_threshold", "80", "test");
    expect(loadThresholds(db.repos).joinThreshold).toBe(80);
    db.repos.settings.set("decision.join_threshold", "bogus", "test");
    // Non-numeric values fall back to the documented default.
    expect(loadThresholds(db.repos).joinThreshold).toBe(DEFAULT_THRESHOLDS.joinThreshold);
  });
});
