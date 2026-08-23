import { describe, it, expect } from "vitest";
import {
  ContentStrategyEngine,
  ComplianceEngine,
  ContentQualityScorer,
  RequirementCompiler,
  ContentModeClassifier,
  RuleExtractionEngine,
  ExecutionPlanBuilder,
  emptyRequirements,
  type ContentRequirements,
} from "@amolos/content";
import { MockLLMProvider } from "@amolos/integrations";
import { RuleExtractionEngine } from "@amolos/intelligence";

const complianceEngine = new ComplianceEngine();
const qualityScorer = new ContentQualityScorer();

function requirements(over: Partial<ContentRequirements> = {}): ContentRequirements {
  return {
    ...emptyRequirements(),
    contentMode: "ORIGINAL_CONTENT",
    newContentRequired: true,
    originalContentRequired: true,
    aiAllowed: null,
    aiRequired: false,
    providedAssetsRequired: null,
    requiredHashtags: ["#ad", "#brand"],
    requiredMentions: ["@brand"],
    platforms: ["instagram"],
    ...over,
  };
}

function validStrategyJson(): string {
  return JSON.stringify({
    objective: "Drive awareness for the sunset lamp",
    audience: "Cozy home decor enthusiasts aged 18-34",
    concept: "A day-in-the-life wind-down routine featuring the sunset lamp",
    hook: "POV: your 9pm wind-down just got an upgrade",
    format: "reel",
    durationSeconds: 30,
    storyStructure: "Hook (0-3s), routine montage (3-20s), product glow moment (20-27s), CTA (27-30s)",
    visualDirection: "Warm tones, soft focus, evening ambience, lamp as the hero light source",
    script: "POV: your 9pm wind-down just got an upgrade. [routine shots] The sunset lamp turns any corner into golden hour. [glow moment] Tap the link to get yours. #ad",
    cta: "Tap the link in bio",
    caption: "Golden hour, anytime. #ad #brand @brand",
    hashtags: ["#ad", "#brand", "#sunsetlamp"],
    thumbnail: "warm glow frame",
    postingRecommendation: "Post 19:00-21:00 local time on Thursday or Sunday",
    experimentHypothesis: "POV-style hooks outperform question hooks for this audience",
  });
}

describe("ContentStrategyEngine", () => {
  it("generates a validated strategy via LLM with all §35 fields", async () => {
    const mock = new MockLLMProvider();
    mock.enqueue(() => validStrategyJson());
    const engine = new ContentStrategyEngine(mock, complianceEngine, qualityScorer);
    const result = await engine.generate({
      campaignId: "c1",
      campaignName: "Sunset Lamp",
      campaignText: "Create original content. Include #ad and #brand, tag @brand.",
      mode: "ORIGINAL_CONTENT",
      requirements: requirements(),
      plan: {
        campaignId: "c1",
        contentMode: "ORIGINAL_CONTENT",
        status: "ACTIVE",
        workflow: ["AUDIENCE", "STRATEGY", "CONCEPT", "SCRIPT", "ASSET_PLAN", "GENERATION/PRODUCTION", "COMPLIANCE", "READY_TO_PUBLISH"],
        platforms: ["instagram"],
        requiredAssets: [],
        optionalAssets: [],
        generationRequired: false,
        generationProvider: null,
        generationProviderStatus: "NOT_APPLICABLE",
        strategyRequired: true,
        editingRequired: false,
        captionPlan: [],
        hashtagPlan: ["#ad", "#brand"],
        mentionPlan: ["@brand"],
        ctaPlan: [],
        postingSchedule: null,
        submissionPlan: [],
        complianceRequirements: [],
        humanActions: [],
        unknowns: [],
        confidence: 80,
        reasoning: "test",
      },
      audienceInsight: null,
    });

    expect(result.status).toBe("DRAFT");
    expect(result.strategy?.hook).toContain("POV");
    expect(result.strategy?.caption).toContain("#ad");
    expect(result.compliance?.status).toBe("PASS");
    expect(result.quality?.total).not.toBeNull();
    expect(result.llmProvider).toBe("mock");
  });

  it("without an LLM it reports REQUIRES_EXTERNAL_SERVICE — never fabricates", async () => {
    const engine = new ContentStrategyEngine(null, complianceEngine, qualityScorer);
    const result = await engine.generate({
      campaignId: "c1",
      campaignName: "X",
      campaignText: "create original content",
      mode: "ORIGINAL_CONTENT",
      requirements: requirements(),
      plan: {} as never,
      audienceInsight: null,
    });
    expect(result.status).toBe("REQUIRES_EXTERNAL_SERVICE");
    expect(result.strategy).toBeNull();
    expect(result.reasoning).toContain("No LLM provider");
  });

  it("regenerates on compliance failure and stops at the limit (§33)", async () => {
    const mock = new MockLLMProvider();
    // Every draft contains FORBIDDEN content — the deterministic merge cannot
    // remove words from the LLM caption, so compliance keeps failing.
    const bad = JSON.parse(validStrategyJson()) as Record<string, unknown> & { caption: string };
    bad.caption = "amazing medical claims — this cures everything #ad #brand";
    for (let i = 0; i < 3; i++) mock.enqueue(() => JSON.stringify(bad));
    const engine = new ContentStrategyEngine(mock, complianceEngine, qualityScorer);
    const result = await engine.generate({
      campaignId: "c1",
      campaignName: "X",
      campaignText: "Include #ad",
      mode: "ORIGINAL_CONTENT",
      requirements: requirements({ forbiddenContent: ["no medical claims"] }),
      plan: {} as never,
      audienceInsight: null,
    });

    expect(result.status).toBe("HUMAN_ACTION_REQUIRED");
    expect(result.attempts).toBe(3);
    expect(result.generationAttempts).toEqual([1, 2, 3]);
    expect(result.reasoning).toContain("does not endlessly regenerate");
    expect(mock.recordedCalls.length).toBe(3); // exactly 3 LLM calls, no more
  });

  it("repairs on the second attempt when feedback is applied", async () => {
    const mock = new MockLLMProvider();
    mock.enqueue(() => {
      const bad = JSON.parse(validStrategyJson()) as Record<string, unknown> & { caption: string };
      bad.caption = "shocking medical claims inside #ad #brand @brand";
      return JSON.stringify(bad);
    });
    mock.enqueue(() => validStrategyJson());
    const engine = new ContentStrategyEngine(mock, complianceEngine, qualityScorer);
    const result = await engine.generate({
      campaignId: "c1",
      campaignName: "X",
      campaignText: "Include #ad",
      mode: "ORIGINAL_CONTENT",
      requirements: requirements({ forbiddenContent: ["no medical claims"] }),
      plan: {} as never,
      audienceInsight: null,
    });
    expect(result.status).toBe("DRAFT");
    expect(result.attempts).toBe(2);
  });
});

describe("ComplianceEngine (§31–§32)", () => {
  it("FAILs when a required hashtag is missing, with a full explanation", () => {
    const result = complianceEngine.check(
      {
        label: "draft",
        caption: "Great product! #ad",
        hashtags: ["#ad", "#wronghashtag"],
        mentions: ["@brand"],
        script: "the script",
        durationSeconds: 30,
        assetSources: [],
        platform: "instagram",
      },
      requirements(),
    );
    expect(result.status).toBe("FAIL");
    const failing = result.checks.find((c) => c.status === "FAIL");
    expect(failing).toBeDefined();
    expect(failing?.rule).toContain("#brand");
    expect(failing?.observed).toContain("#brand missing");
    expect(failing?.expected).toContain("#brand must appear");
    expect(failing?.fix).toContain("Add #brand");
    expect(failing?.severity).toBe("high");
  });

  it("passes when all requirements are met", () => {
    const result = complianceEngine.check(
      {
        label: "draft",
        caption: "Golden hour anytime #ad #brand @brand",
        hashtags: ["#ad", "#brand"],
        mentions: ["@brand"],
        script: "script with #ad mention",
        durationSeconds: 30,
        assetSources: [],
        platform: "instagram",
      },
      requirements(),
    );
    expect(result.status).toBe("PASS");
  });

  it("UNKNOWN does not automatically pass", () => {
    const result = complianceEngine.check(
      {
        label: "draft",
        contentMode: "HYBRID", // mode implies supplied assets…
        caption: "#ad #brand @brand fine",
        hashtags: ["#ad", "#brand"],
        mentions: ["@brand"],
        script: null,
        durationSeconds: 30,
        assetSources: [],
        platform: "instagram",
      },
      requirements({ providedAssetsRequired: null }), // …but the requirement is undetermined
    );
    // providedAssetsRequired UNKNOWN → an UNKNOWN check exists and blocks PASS.
    expect(result.checks.some((c) => c.status === "UNKNOWN")).toBe(true);
    expect(result.status).toBe("UNKNOWN");
    expect(result.status).not.toBe("PASS");
  });

  it("FAILs when AI-prohibited campaign uses AI-generated assets", () => {
    const result = complianceEngine.check(
      {
        label: "draft",
        caption: "#ad #brand @brand",
        hashtags: ["#ad", "#brand"],
        mentions: ["@brand"],
        script: null,
        durationSeconds: null,
        assetSources: ["AI_GENERATED"],
        platform: "instagram",
      },
      requirements({ aiAllowed: false }),
    );
    const aiCheck = result.checks.find((c) => c.rule.includes("prohibits AI"));
    expect(aiCheck?.status).toBe("FAIL");
    expect(result.status).toBe("FAIL");
  });

  it("FAILs when provided-assets campaign lacks the supplied asset", () => {
    const result = complianceEngine.check(
      {
        label: "draft",
        caption: "#ad #brand @brand",
        hashtags: ["#ad", "#brand"],
        mentions: ["@brand"],
        script: null,
        durationSeconds: null,
        assetSources: ["AI_GENERATED"],
        platform: "instagram",
      },
      requirements({ providedAssetsRequired: true, aiAllowed: null }),
    );
    const assetCheck = result.checks.find((c) => c.rule.includes("campaign-supplied"));
    expect(assetCheck?.status).toBe("FAIL");
    expect(assetCheck?.fix).toContain("do not substitute");
  });

  it("detects forbidden content in the caption", () => {
    const result = complianceEngine.check(
      {
        label: "draft",
        caption: "#ad #brand @brand medical claims cure everything",
        hashtags: ["#ad", "#brand"],
        mentions: ["@brand"],
        script: null,
        durationSeconds: null,
        assetSources: [],
        platform: null,
      },
      requirements({ forbiddenContent: ["no medical claims"] }),
    );
    const check = result.checks.find((c) => c.rule.includes("medical"));
    expect(check?.status).toBe("FAIL");
  });
});

describe("ContentQualityScorer", () => {
  it("produces an explainable score with INSUFFICIENT_DATA factors", () => {
    const result = qualityScorer.score({
      label: "x",
      compliance: { status: "PASS", checks: [], summary: "ok" },
      hook: "POV: your evening glow-up",
      caption: "some caption",
      script: null,
      platform: "instagram",
      hasAsset: false,
      provenanceClean: true,
    });
    expect(result.total).not.toBeNull();
    expect(result.factors.length).toBeGreaterThanOrEqual(7);
    // audienceFit is honestly unavailable:
    const fit = result.factors.find((f) => f.name === "audienceFit");
    expect(fit?.score).toBeNull();
    expect(fit?.explanation).toContain("INSUFFICIENT_DATA");
    expect(result.reasoning).toBeTruthy();
  });
});

describe("Execution plan builder regression with real compiler output", () => {
  const ruleExtractor = new RuleExtractionEngine();
  const compiler = new RequirementCompiler();
  const classifier = new ContentModeClassifier();
  const planBuilder = new ExecutionPlanBuilder();

  function planFor(description: string, requirementsText: string | null) {
    const campaign = {
      name: "Test",
      description,
      requirements: requirementsText,
      rewardModel: null,
      platforms: ["instagram"],
      deadline: null,
      sourceUrl: "https://x.example.com",
    };
    const rules = ruleExtractor
      .extract({ ...campaign, cpmAdvertised: null })
      .map((r) => ({ ruleKey: r.ruleKey, value: r.value, evidence: r.evidence }));
    const compiled = compiler.compile({ campaign, rules });
    const classification = classifier.classifyDeterministic({
      compiled,
      campaignText: `${description}\n${requirementsText ?? ""}`,
    });
    const plan = planBuilder.build({
      campaignId: "c1",
      mode: classification.mode,
      modeReasoning: classification.reasoning,
      modeConfidence: classification.confidence,
      requirements: compiled.requirements,
      humanActionRequired: classification.humanActionRequired,
      humanActionReason: classification.humanActionReason,
      hasHighSeverityConflict: compiled.conflicts.some((c) => c.severity === "high"),
      sourceUrl: campaign.sourceUrl,
    });
    return { plan, classification, compiled };
  }

  it("PROVIDED_CONTENT plan: no generation, no strategy, campaign-provided asset tracked", () => {
    const { plan } = planFor(
      "Download these five videos and upload them to Instagram using #Example.",
      "Use only the videos we provide. Do not modify the assets.",
    );
    expect(plan.contentMode).toBe("PROVIDED_CONTENT");
    expect(plan.generationRequired).toBe(false);
    expect(plan.strategyRequired).toBe(false);
    expect(plan.requiredAssets[0]?.type).toBe("CAMPAIGN_PROVIDED");
    expect(plan.humanActions.join(" ")).toContain("do NOT generate");
    expect(plan.workflow).toContain("CAMPAIGN_ASSETS");
  });

  it("ORIGINAL_CONTENT plan: strategy required, generation not", () => {
    const { plan } = planFor("Create original videos explaining why Product X is useful.", null);
    expect(plan.contentMode).toBe("ORIGINAL_CONTENT");
    expect(plan.strategyRequired).toBe(true);
    expect(plan.generationRequired).toBe(false);
  });

  it("AI_GENERATED_CONTENT plan: generation required with REQUIRES_EXTERNAL_SERVICE provider status", () => {
    const { plan } = planFor("Generate a 15-second AI video featuring Product X.", "The video must be AI-generated.");
    expect(plan.contentMode).toBe("AI_GENERATED_CONTENT");
    expect(plan.generationRequired).toBe(true);
    expect(plan.generationProviderStatus).toBe("REQUIRES_EXTERNAL_SERVICE");
    expect(plan.requiredAssets[0]?.type).toBe("AI_GENERATED");
  });

  it("HYBRID plan tracks BOTH asset tracks with provenance", () => {
    const { plan } = planFor("Use our product footage and add your own narration.", null);
    expect(plan.contentMode).toBe("HYBRID");
    const types = plan.requiredAssets.map((a) => a.type);
    expect(types).toContain("CAMPAIGN_PROVIDED");
    expect(types).toContain("CREATOR_PRODUCED");
  });

  it("conflicting campaign plan is blocked (RULE_CONFLICT, no content work)", () => {
    const { plan, classification } = planFor(
      "Only use the videos we provide.",
      "Create an original introduction for each video.",
    );
    expect(classification.mode).toBe("UNKNOWN");
    expect(plan.status).toBe("RULE_CONFLICT");
    expect(plan.generationRequired).toBe(false);
    expect(plan.humanActions.length).toBeGreaterThan(0);
  });

  it("AI-prohibited campaign can never request AI generation (defensive check)", () => {
    const { plan } = planFor(
      "Create an original video review. AI-generated content is not allowed.",
      null,
    );
    expect(plan.generationRequired).toBe(false);
    expect(plan.complianceRequirements.join(" ")).toContain("PROHIBITED");
  });
});
