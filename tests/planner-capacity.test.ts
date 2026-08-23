import { describe, it, expect } from "vitest";
import {
  ContentPriorityEngine,
  CapacityChecker,
  DailyOperationsPlanner,
  DEFAULT_CAPACITY_LIMITS,
  EMPTY_CAPACITY_USAGE,
  MemeStrategy,
  StoryStrategy,
  OrganicContentEngine,
  insufficientAudienceInsight,
  type AudienceInsight,
} from "@amolos/content";
import { MockLLMProvider } from "@amolos/integrations";

const priorityEngine = new ContentPriorityEngine();

function campaignTask(over: Partial<Parameters<ContentPriorityEngine["prioritize"]>[0][number]> = {}) {
  return {
    campaignId: "c1",
    campaignName: "Campaign",
    deadline: null,
    trustScore: 60,
    economicScore: 60,
    effortScore: 50,
    providedAssets: false,
    taskLabel: "content production",
    ...over,
  };
}

describe("ContentPriorityEngine (§14)", () => {
  it("ranks a near-deadline provided-asset campaign above a far-deadline AI campaign", () => {
    const soon = campaignTask({
      campaignId: "soon",
      campaignName: "Supplied Asset Campaign",
      deadline: new Date(Date.now() + 20 * 3600_000).toISOString(), // 20h left
      providedAssets: true,
      economicScore: 70,
    });
    const later = campaignTask({
      campaignId: "later",
      campaignName: "AI Video Campaign",
      deadline: new Date(Date.now() + 14 * 24 * 3600_000).toISOString(), // 2 weeks
      effortScore: 90, // heavy production
      economicScore: 70,
    });
    const ranked = priorityEngine.prioritize([later, soon]);
    expect(ranked[0]?.campaignId).toBe("soon");
    expect(ranked[0]?.reason).toContain("deadline");
    expect(ranked[0]?.reason).toContain("supplies assets");
  });

  it("treats a passed deadline as highest urgency", () => {
    const ranked = priorityEngine.prioritize([
      campaignTask({ campaignId: "normal", deadline: new Date(Date.now() + 5 * 86400_000).toISOString() }),
      campaignTask({ campaignId: "late", deadline: new Date(Date.now() - 86400_000).toISOString() }),
    ]);
    expect(ranked[0]?.campaignId).toBe("late");
    expect(ranked[0]?.reason).toContain("passed");
  });

  it("lower effort ranks earlier per unit of value (cheapest reliable path)", () => {
    const ranked = priorityEngine.prioritize([
      campaignTask({ campaignId: "heavy", effortScore: 95 }),
      campaignTask({ campaignId: "light", effortScore: 10 }),
    ]);
    expect(ranked[0]?.campaignId).toBe("light");
  });
});

describe("CapacityChecker (§40)", () => {
  it("blocks content items once MAX_DAILY_CONTENT is reached", () => {
    const checker = new CapacityChecker({ ...DEFAULT_CAPACITY_LIMITS, maxDailyContent: 2 });
    const usage = { ...EMPTY_CAPACITY_USAGE, contentItems: 2 };
    const decision = checker.checkAddContent(usage, "other");
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("MAX_DAILY_CONTENT (2)");
  });

  it("blocks stories and memes at their own limits", () => {
    const checker = new CapacityChecker({ ...DEFAULT_CAPACITY_LIMITS, maxDailyStories: 1, maxDailyMemes: 1 });
    expect(checker.checkAddContent({ ...EMPTY_CAPACITY_USAGE, stories: 1 }, "STORY").allowed).toBe(false);
    expect(checker.checkAddContent({ ...EMPTY_CAPACITY_USAGE, memes: 1 }, "MEME").allowed).toBe(false);
    expect(checker.checkAddContent(EMPTY_CAPACITY_USAGE, "MEME").allowed).toBe(true);
  });

  it("blocks generations by kind (video/image) and overall", () => {
    const checker = new CapacityChecker({ ...DEFAULT_CAPACITY_LIMITS, maxDailyGenerations: 5, maxDailyVideos: 1, maxDailyImages: 1 });
    expect(checker.checkGeneration({ ...EMPTY_CAPACITY_USAGE, videos: 1 }, "video").allowed).toBe(false);
    expect(checker.checkGeneration({ ...EMPTY_CAPACITY_USAGE, images: 1 }, "image").allowed).toBe(false);
    expect(checker.checkGeneration({ ...EMPTY_CAPACITY_USAGE, generations: 5 }, "video").allowed).toBe(false);
    expect(checker.checkGeneration(EMPTY_CAPACITY_USAGE, "video").allowed).toBe(true);
  });

  it("blocks AI requests past MAX_DAILY_AI_REQUESTS", () => {
    const checker = new CapacityChecker({ ...DEFAULT_CAPACITY_LIMITS, maxDailyAiRequests: 10 });
    expect(checker.checkAiRequest({ ...EMPTY_CAPACITY_USAGE, aiRequests: 10 }).allowed).toBe(false);
    expect(checker.checkAiRequest({ ...EMPTY_CAPACITY_USAGE, aiRequests: 9 }).allowed).toBe(true);
  });
});

describe("DailyOperationsPlanner (§38–§39)", () => {
  const planner = new DailyOperationsPlanner();

  it("prioritizes campaign obligations before organic content with explainable reasons", () => {
    const plan = planner.plan({
      date: new Date("2026-08-24T00:00:00Z"),
      prioritizedCampaignTasks: [
        {
          campaignId: "c1",
          campaignName: "Brand Deal",
          taskLabel: "supplied asset upload preparation",
          priorityScore: 90,
          reason: "deadline in 6h; campaign supplies assets",
        },
      ],
      pendingCalendarItems: [],
      organicTasks: [{ description: "Meme: lamp POV", reason: "fits audience", priority: 40 }],
      analyticsTask: true,
      communityTask: true,
      dayStartHour: 8,
      dayEndHour: 22,
    });
    expect(plan.tasks[0]?.type).toBe("CAMPAIGN");
    expect(plan.tasks[0]?.description).toContain("Brand Deal");
    // Times derive from the configurable window, never hard-coded:
    expect(plan.tasks[0]?.time).toBe("08:00");
    expect(plan.tasks.some((t) => t.type === "ORGANIC")).toBe(true);
    expect(plan.notes.join(" ")).toContain("deadline-aware");
  });

  it("respects the configured planner window (not hard-coded times)", () => {
    const plan = planner.plan({
      prioritizedCampaignTasks: [
        { campaignId: "c1", campaignName: "X", taskLabel: "work", priorityScore: 80, reason: "r" },
      ],
      pendingCalendarItems: [],
      organicTasks: [],
      analyticsTask: false,
      communityTask: false,
      dayStartHour: 10,
      dayEndHour: 12,
    });
    expect(plan.tasks[0]?.time).toBe("10:00");
    expect(plan.notes.join(" ")).toContain("10:00–12:00");
  });

  it("produces an honest empty plan with a note when there is nothing to do", () => {
    const plan = planner.plan({
      prioritizedCampaignTasks: [],
      pendingCalendarItems: [],
      organicTasks: [],
      analyticsTask: false,
      communityTask: false,
      dayStartHour: 8,
      dayEndHour: 22,
    });
    expect(plan.tasks).toHaveLength(0);
    expect(plan.notes.join(" ")).toContain("No tasks today");
  });
});

describe("OrganicContentEngine (§18)", () => {
  const engine = new OrganicContentEngine();

  it("reserves all capacity for campaign obligations first", () => {
    const result = engine.balance({ campaignTaskCount: 5, maxDailyContent: 5, organicBacklog: 0 });
    expect(result.organicSlots).toBe(0);
    expect(result.reason).toContain("reserved for campaign obligations");
  });

  it("grants organic slots only from spare capacity", () => {
    const result = engine.balance({ campaignTaskCount: 2, maxDailyContent: 10, organicBacklog: 0 });
    expect(result.organicSlots).toBe(2);
    expect(result.reason).toContain("organic slot");
  });
});

describe("MemeStrategy (§16)", () => {
  it("defers honestly without audience insights (INSUFFICIENT_DATA)", async () => {
    const engine = new MemeStrategy(new MockLLMProvider());
    const decision = await engine.decide({ audienceInsight: null, campaignRestrictions: [], themes: [] });
    expect(decision.shouldCreate).toBe(false);
    expect(decision.reason).toContain("INSUFFICIENT_DATA");
    expect(decision.ideas).toHaveLength(0);
  });

  it("requires an LLM for original concepts — no template fallback", async () => {
    const engine = new MemeStrategy(null);
    const insight: AudienceInsight = {
      ...insufficientAudienceInsight("instagram"),
      dataAvailable: true,
    };
    const decision = await engine.decide({ audienceInsight: insight, campaignRestrictions: [], themes: [] });
    expect(decision.shouldCreate).toBe(false);
    expect(decision.reason).toContain("REQUIRES_EXTERNAL_SERVICE");
  });

  it("generates original concepts when data + LLM exist", async () => {
    const mock = new MockLLMProvider();
    mock.enqueue(() =>
      JSON.stringify({
        concepts: [
          { concept: "POV: your lamp understands golden hour better than you", rationale: "cozy-home audience engages with relatable humor", caption: "not me buying a third lamp" },
        ],
      }),
    );
    const engine = new MemeStrategy(mock);
    const insight: AudienceInsight = { ...insufficientAudienceInsight("instagram"), dataAvailable: true };
    const decision = await engine.decide({ audienceInsight: insight, campaignRestrictions: [], themes: [] });
    expect(decision.shouldCreate).toBe(true);
    expect(decision.ideas[0]?.source).toBe("meme-engine");
    expect(decision.ideas[0]?.concept).toContain("lamp");
  });

  it("never forces a meme when campaign restrictions forbid humor", async () => {
    const mock = new MockLLMProvider();
    const engine = new MemeStrategy(mock);
    const insight: AudienceInsight = { ...insufficientAudienceInsight("instagram"), dataAvailable: true };
    const decision = await engine.decide({
      audienceInsight: insight,
      campaignRestrictions: ["no memes or humor"],
      themes: [],
    });
    expect(decision.shouldCreate).toBe(false);
    expect(decision.reason).toContain("restrictions");
    expect(mock.recordedCalls).toHaveLength(0);
  });
});

describe("StoryStrategy (§17)", () => {
  it("defers without audience insights; never posts for a quota", async () => {
    const engine = new StoryStrategy(new MockLLMProvider());
    const decision = await engine.decide({ audienceInsight: null, activeCampaignNames: [], restrictions: [] });
    expect(decision.shouldCreate).toBe(false);
    expect(decision.reason).toContain("INSUFFICIENT_DATA");
  });

  it("generates value-carrying story concepts with data + LLM", async () => {
    const mock = new MockLLMProvider();
    mock.enqueue(() =>
      JSON.stringify({
        stories: [{ type: "product-education", concept: "3 lamp settings you never tried", rationale: "education stories hold attention" }],
      }),
    );
    const engine = new StoryStrategy(mock);
    const insight: AudienceInsight = { ...insufficientAudienceInsight("instagram"), dataAvailable: true };
    const decision = await engine.decide({ audienceInsight: insight, activeCampaignNames: ["Lamp Co"], restrictions: [] });
    expect(decision.shouldCreate).toBe(true);
    expect(decision.ideas[0]?.rationale).toContain("product-education");
  });
});
