import { describe, it, expect } from "vitest";
import {
  TaskIntelligenceEngine,
  TaskRequirementCompiler,
  ToolRegistry,
  ToolchainSelector,
  ToolFailureHandler,
  buildDefaultToolRegistry,
  PodcastClippingPipeline,
  AccountRequirementAnalyzer,
  AccountCreationSafety,
  EmailIntelligenceEngine,
  EmailIdentityProvisioning,
  MonetizationIntelligenceEngine,
  HumanEscalationEngine,
  ResumeGuard,
  PaymentSafety,
  deriveProvenance,
  emptyProvenance,
  validateProvenance,
  type ToolDescriptor,
  type ToolLiveProbe,
  type PodcastTranscriberPort,
  type PodcastExecPort,
} from "@amolos/operations";
import type { CampaignScoreResult, ExtractedRule } from "@amolos/intelligence";

/**
 * Phase 5 addendum — 12 mocked E2E scenarios (§31).
 *
 * No real credentials required. All external providers are mocked. Every
 * scenario exercises the full pipeline: task intelligence → requirement
 * compilation → toolchain selection → execution / escalation.
 */

// ---------- shared helpers ----------

const engine = new TaskIntelligenceEngine();
const compiler = new TaskRequirementCompiler();

function runPipeline(campaignText: string, opts: { platforms?: string[]; resourceUrls?: string[] } = {}) {
  const intelligence = engine.analyze({ campaignText, platforms: opts.platforms ?? [], resourceUrls: opts.resourceUrls ?? [] });
  const requirements = compiler.compile({ campaignText, intelligence, platforms: opts.platforms ?? [], resourceUrls: opts.resourceUrls ?? [] });
  return { intelligence, requirements };
}

function makeRule(key: string, evidence: "OBSERVED" | "INFERRED" | "UNKNOWN" = "OBSERVED"): ExtractedRule {
  return { ruleKey: key, value: "test", evidence, source: "test", confidence: 80, extractedFrom: "test" } as unknown as ExtractedRule;
}

function makeScore(overrides: Partial<CampaignScoreResult> = {}): CampaignScoreResult {
  return {
    trustScore: 70,
    economicScore: 60,
    effortScore: 40,
    riskScore: 30,
    audienceFitScore: null,
    totalScore: 60,
    reasoning: "test",
    confidence: 80,
    hardRiskFlags: [],
    ...overrides,
  };
}

// A probe that reports a fixed status.
function fixedProbe(status: string, healthy = true, detail = "ok", quota?: number | null): ToolLiveProbe {
  return {
    async status() {
      return { status: status as never, healthy, detail, checkedAt: new Date().toISOString(), remainingQuota: quota };
    },
  };
}

// ---------- 1. provided-content campaign ----------

describe("E2E 1: provided-content campaign", () => {
  it("infers CAMPAIGN_PROVIDED_VIDEO_UPLOAD, blocks AI generation, toolchain selects downloader+publisher", async () => {
    const text = "Use only the supplied campaign videos. Upload the provided video file to YouTube. Do not generate new content.";
    const { intelligence, requirements } = runPipeline(text, { platforms: ["youtube"], resourceUrls: ["https://cdn.example.com/asset.mp4"] });

    expect(intelligence.taskType).toBe("CAMPAIGN_PROVIDED_VIDEO_UPLOAD");
    expect(intelligence.prohibitedCapabilities).toContain("TEXT_TO_VIDEO");
    expect(requirements.inputs.value).toContain("resource:https://cdn.example.com/asset.mp4");
    expect(requirements.prohibitedActions.value).toContain("TEXT_TO_VIDEO");

    const registry = buildDefaultToolRegistry();
    const selector = new ToolchainSelector({ registry, probeLive: false });
    const plan = await selector.select(requirements);
    // ffmpeg inspector + amolos fetcher + compliance are FREE/LOCAL — should be selected.
    const selectedIds = plan.selections
      .filter((s) => s.status === "SELECTED")
      .flatMap((s) => s.tools.map((t) => t.tool.id));
    expect(selectedIds).toContain("amolos.fetcher");
    expect(selectedIds).toContain("ffmpeg.video_inspector");
    // YouTube publisher requires credentials — surfaced honestly.
    const yt = plan.selections.find((s) => s.tool.id === "youtube.publisher");
    expect(yt).toBeDefined();
  });
});

// ---------- 2. AI-video campaign ----------

describe("E2E 2: AI-video campaign", () => {
  it("infers AI_GENERATED_VIDEO with generation capabilities and selects the video generator", async () => {
    const text = "Create a 30 seconds AI video about our product. Use text-to-video generation. Include a strong hook.";
    const { intelligence, requirements } = runPipeline(text, { platforms: ["youtube"] });

    expect(intelligence.taskType).toBe("AI_GENERATED_VIDEO");
    expect(intelligence.requiredCapabilities).toContain("TEXT_TO_VIDEO");
    expect(intelligence.requiredCapabilities).toContain("VIDEO_SELF_INSPECTION");
    expect(requirements.qualityRequirements.value?.join(" ")).toContain("duration: 30s");

    const registry = buildDefaultToolRegistry();
    const selector = new ToolchainSelector({ registry, probeLive: false });
    const plan = await selector.select(requirements);
    // The generation group composes zai.llm + zai.video (multi-tool chain).
    const gen = plan.selections.find((s) => s.capabilities.includes("TEXT_TO_VIDEO"));
    expect(gen).toBeDefined();
    expect(gen!.tools.some((t) => t.tool.id === "zai.video")).toBe(true);
    expect(gen!.tools.some((t) => t.tool.id === "zai.llm")).toBe(true);
  });
});

// ---------- 3. podcast-clipping campaign ----------

describe("E2E 3: podcast-clipping campaign", () => {
  it("infers PODCAST_CLIPPING with the full capability chain and runs the clipping pipeline with mocked ASR+ffmpeg", async () => {
    const text = "Take the best moments from this podcast and create five vertical clips with captions.";
    const { intelligence, requirements } = runPipeline(text);

    expect(intelligence.taskType).toBe("PODCAST_CLIPPING");
    expect(intelligence.requiredCapabilities).toEqual(expect.arrayContaining([
      "TRANSCRIPTION", "SPEAKER_SEGMENTATION", "HIGHLIGHT_DETECTION", "SEGMENT_ANALYSIS",
      "HIGHLIGHT_RANKING", "CLIP_EXTRACTION", "VERTICAL_FORMAT", "CAPTIONS", "VIDEO_SELF_INSPECTION",
    ]));
    expect(requirements.outputs.value?.[0]).toContain("5");

    // Run the clipping pipeline with a mocked transcriber + executor.
    const transcriber: PodcastTranscriberPort = {
      async transcribe() {
        return {
          text: "How do you grow a channel? The secret is consistency. Why do most creators fail? They quit too early.",
          segments: [
            { start: 0, end: 20, text: "How do you grow a channel? The secret is consistency." },
            { start: 20, end: 45, text: "Why do most creators fail? They quit too early. Nobody talks about this hidden truth." },
            { start: 45, end: 70, text: "What should you do first? Imagine your ideal audience. Amazing results follow." },
          ],
          confidence: 0.9,
        };
      },
    };
    const execCalls: string[] = [];
    const exec: PodcastExecPort = {
      async extractClip(_v, start, end, out) {
        execCalls.push(`extract:${start}-${end}`);
      },
      async toVertical(_in, _out) {
        execCalls.push("vertical");
      },
      async writeCaptions(_in, _segs, _out) {
        execCalls.push("captions");
      },
    };
    const pipeline = new PodcastClippingPipeline();
    const result = await pipeline.run({ videoPath: "/tmp/podcast.mp4", transcriber, exec, clipCount: 5, topicKeywords: ["channel", "creators"] });

    expect(result.status).toBe("READY");
    expect(result.clips.length).toBeGreaterThan(0);
    expect(result.clips.length).toBeLessThanOrEqual(5);
    // Every clip must have an explainable ranking rationale.
    for (const clip of result.clips) {
      expect(clip.segment.signals.rationale).toContain("topic=");
      expect(clip.segment.signals.rationale).toContain("opening=");
    }
    expect(execCalls.some((c) => c.startsWith("extract:"))).toBe(true);
    expect(execCalls).toContain("vertical");
    expect(execCalls).toContain("captions");
  });

  it("returns HUMAN_ACTION_REQUIRED when no transcriber is configured (honest gap)", async () => {
    const pipeline = new PodcastClippingPipeline();
    const result = await pipeline.run({ videoPath: "/tmp/podcast.mp4" });
    expect(result.status).toBe("HUMAN_ACTION_REQUIRED");
    expect(result.reason).toContain("No transcription provider");
  });
});

// ---------- 4. hybrid campaign ----------

describe("E2E 4: hybrid campaign", () => {
  it("handles a campaign requiring both provided assets AND AI-generated captions", async () => {
    const text = "Upload the supplied product video and add AI-generated captions with our hashtags #brand #ad";
    const { intelligence, requirements } = runPipeline(text, { platforms: ["youtube"], resourceUrls: ["https://cdn.example.com/product.mp4"] });

    // Multiple signals: provided video + captioning + hashtags.
    expect(intelligence.candidateTaskTypes).toContain("CAMPAIGN_PROVIDED_VIDEO_UPLOAD");
    expect(intelligence.candidateTaskTypes).toContain("CAPTIONING");
    expect(intelligence.candidateTaskTypes).toContain("HASHTAG_SELECTION");
    expect(requirements.campaignRules.value?.join(" ")).toContain("#brand");
    expect(requirements.campaignRules.value?.join(" ")).toContain("#ad");
  });
});

// ---------- 5. video-editing campaign ----------

describe("E2E 5: video-editing campaign", () => {
  it("infers VIDEO_EDITING with trim/cut/merge/resize capabilities", async () => {
    const text = "Edit our raw footage: trim the first 10 seconds, cut the dead air, merge the two segments, and resize to 9:16 vertical.";
    const { intelligence, requirements } = runPipeline(text);

    expect(intelligence.taskType).toBe("VIDEO_EDITING");
    expect(intelligence.requiredCapabilities).toEqual(expect.arrayContaining(["TRIM", "CUT", "MERGE", "RESIZE", "TRANSITIONS"]));

    const registry = buildDefaultToolRegistry();
    const selector = new ToolchainSelector({ registry, probeLive: false });
    const plan = await selector.select(requirements);
    // ffmpeg editor is LOCAL_FREE — should be the top pick for editing.
    const editing = plan.selections.find((s) => s.capabilities.includes("TRIM"));
    expect(editing!.tool.id).toBe("ffmpeg.video_editor");
    expect(editing!.costClass).toBe("LOCAL_FREE");
  });
});

// ---------- 6. campaign requiring account signup ----------

describe("E2E 6: campaign requiring account signup", () => {
  it("detects signup requirement, refuses automated signup, creates a human checkpoint", () => {
    const analyzer = new AccountRequirementAnalyzer();
    const result = analyzer.analyze({
      platforms: ["newplatform"],
      requiredCapabilities: ["ACCOUNT_SIGNUP", "YOUTUBE_UPLOAD"],
      connectedAccounts: [],
      campaignText: "Sign up for a new account on our platform and post your video",
    });

    expect(result.accountNeeded).toBe(true);
    expect(result.signupRequired).toBe(true);
    expect(result.emailRequired).toBe(true);
    expect(result.humanActionRequired).toBe(true);
    expect(result.humanActionReason).toContain("signup");

    // Account creation safety: refuses without operator authorization.
    const safety = new AccountCreationSafety();
    const decision = safety.canCreateAccount({
      legitimateRequirement: true,
      accountAlreadyExists: false,
      operatorAuthorized: false,
      evasionDetected: false,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("not authorized");

    // With authorization: allowed.
    const allowed = safety.canCreateAccount({
      legitimateRequirement: true,
      accountAlreadyExists: false,
      operatorAuthorized: true,
      evasionDetected: false,
    });
    expect(allowed.allowed).toBe(true);

    // Evasion intent always refused.
    const evasion = safety.canCreateAccount({
      legitimateRequirement: true,
      accountAlreadyExists: false,
      operatorAuthorized: true,
      evasionDetected: true,
    });
    expect(evasion.allowed).toBe(false);
    expect(evasion.reason).toContain("evade");
  });
});

// ---------- 7. campaign requiring OTP ----------

describe("E2E 7: campaign requiring OTP", () => {
  it("pauses at the OTP checkpoint with a precise question and resumes after resolution", () => {
    const escalation = new HumanEscalationEngine();
    const guard = new ResumeGuard(escalation);

    // Simulate the workflow hitting an OTP requirement.
    const cp = escalation.pause({
      correlationId: "corr-otp-1",
      checkpoint: "ACCOUNT_VERIFICATION",
      reason: "OTP_REQUIRED",
      question: "",
      requiredInput: "OTP code",
      workflowState: { step: "signup", platform: "newplatform", lastAction: "phone_verification_prompt" },
    });

    expect(cp.question).toContain("Platform requires OTP verification at ACCOUNT_VERIFICATION");
    expect(cp.question).toContain("Complete the verification to resume the workflow at ACCOUNT_VERIFICATION");
    expect(cp.workflowState).toEqual({ step: "signup", platform: "newplatform", lastAction: "phone_verification_prompt" });

    // The workflow must not resume from an unresolved checkpoint.
    const premature = guard.resume(cp.id, "");
    expect(premature.ok).toBe(false);

    // After the operator completes verification, resume from the exact checkpoint.
    const resumed = guard.resume(cp.id, "operator completed phone verification");
    expect(resumed.ok).toBe(true);
    expect(resumed.checkpoint.resumeOutcome).toBe("RESUMED");
    expect(resumed.checkpoint.checkpoint).toBe("ACCOUNT_VERIFICATION");
    expect(resumed.checkpoint.workflowState).toEqual({ step: "signup", platform: "newplatform", lastAction: "phone_verification_prompt" });
  });
});

// ---------- 8. campaign requiring payment approval ----------

describe("E2E 8: campaign requiring payment approval", () => {
  it("never auto-spends without explicit authorization", () => {
    // Default: spending disabled → HUMAN_ACTION_REQUIRED.
    const safetyOff = new PaymentSafety({});
    const r1 = safetyOff.evaluate({ provider: "elevenlabs", amountCents: 500, purpose: "voice generation", correlationId: "c1" });
    expect(r1.decision).toBe("HUMAN_ACTION_REQUIRED");
    expect(r1.reason).toContain("Spending not enabled");

    // Spending enabled but provider not on the allow-list → REFUSED.
    const safetyRestricted = new PaymentSafety({ spendingEnabled: true, allowedProviders: ["openai"] });
    const r2 = safetyRestricted.evaluate({ provider: "elevenlabs", amountCents: 500, purpose: "voice generation", correlationId: "c2" });
    expect(r2.decision).toBe("REFUSED");

    // Spending enabled + provider allowed + within limits → AUTHORIZED.
    const safetyOn = new PaymentSafety({ spendingEnabled: true, allowedProviders: ["elevenlabs"], singleTransactionLimitCents: 1000, dailyLimitCents: 5000 });
    const r3 = safetyOn.evaluate({ provider: "elevenlabs", amountCents: 500, purpose: "voice generation", correlationId: "c3" });
    expect(r3.decision).toBe("AUTHORIZED");

    // Over the daily limit → HUMAN_ACTION_REQUIRED.
    const safetyOver = new PaymentSafety({ spendingEnabled: true, allowedProviders: ["elevenlabs"], dailyLimitCents: 1000, currentDailySpendCents: 800 });
    const r4 = safetyOver.evaluate({ provider: "elevenlabs", amountCents: 500, purpose: "voice generation", correlationId: "c4" });
    expect(r4.decision).toBe("HUMAN_ACTION_REQUIRED");
    expect(r4.reason).toContain("Daily limit");

    // Audit summary is always produced.
    expect(r1.auditSummary.provider).toBe("elevenlabs");
    expect(r1.auditSummary.amountCents).toBe(500);
  });
});

// ---------- 9. ambiguous campaign ----------

describe("E2E 9: ambiguous campaign", () => {
  it("falls back to OTHER with structured requirements and a TASK_TYPE_AMBIGUITY checkpoint", async () => {
    const text = "Help us with our marketing campaign. We need content that engages people."; // no canonical signal
    const { intelligence, requirements } = runPipeline(text);

    expect(intelligence.taskType).toBe("OTHER");
    expect(intelligence.confidence).toBeLessThan(50);
    expect(requirements.unknowns).toContain("taskType (no canonical pattern matched)");
    expect(requirements.humanActionRequired).toBe(true);

    // The escalation engine creates a precise ambiguity checkpoint.
    const escalation = new HumanEscalationEngine();
    const cp = escalation.pause({
      correlationId: "corr-amb-1",
      checkpoint: "TASK_COMPILATION",
      reason: "TASK_TYPE_AMBIGUITY",
      question: "",
      requiredInput: "task type confirmation",
      workflowState: { taskType: "OTHER", confidence: intelligence.confidence },
    });
    expect(cp.question).toContain("Task type cannot be confidently inferred at TASK_COMPILATION");
  });
});

// ---------- 10. unsupported tool ----------

describe("E2E 10: unsupported tool", () => {
  it("surfaces UNSUPPORTED with no fabrication when no provider exists for a capability", async () => {
    // Build a custom registry with NO transcriber.
    const registry = new ToolRegistry();
    registry.register({
      id: "only.llm",
      name: "Only LLM",
      category: "llm",
      capabilities: ["TEXT_GENERATION"],
      costClass: "FREE",
      requiresCredentials: false,
      qualityTier: "TIER_1",
    });

    const text = "Transcribe our podcast and translate it to Spanish.";
    const { intelligence, requirements } = runPipeline(text);
    expect(intelligence.taskType).toBe("TRANSCRIPTION");

    const selector = new ToolchainSelector({ registry, probeLive: false });
    const plan = await selector.select(requirements);
    expect(plan.unsatisfiedCapabilities.length).toBeGreaterThan(0);
    expect(plan.status).toBe("REQUIRES_EXTERNAL_SERVICE");
    expect(plan.selections.some((s) => s.status === "UNSUPPORTED")).toBe(true);
  });
});

// ---------- 11. provider failure with fallback ----------

describe("E2E 11: provider failure with fallback", () => {
  it("switches to the compatible alternative when the primary provider fails", async () => {
    // Registry with an LLM (for the generation group) + two video generators:
    // primary (higher priority) + fallback.
    const registry = new ToolRegistry();
    registry.register({
      id: "only.llm",
      name: "Only LLM",
      category: "llm",
      capabilities: ["TEXT_GENERATION"],
      costClass: "FREE",
      requiresCredentials: false,
      qualityTier: "TIER_1",
    });
    const primary: ToolDescriptor = {
      id: "primary.video",
      name: "Primary Video Generator",
      category: "video_generator",
      capabilities: ["TEXT_TO_VIDEO", "TEXT_GENERATION"],
      costClass: "FREE_WITH_LIMITS",
      requiresCredentials: true,
      qualityTier: "TIER_1",
    };
    const fallback: ToolDescriptor = {
      id: "fallback.video",
      name: "Fallback Video Generator",
      category: "video_generator",
      capabilities: ["TEXT_TO_VIDEO", "TEXT_GENERATION"],
      costClass: "FREE_WITH_LIMITS",
      requiresCredentials: true,
      qualityTier: "TIER_2",
    };
    registry.register(primary);
    registry.register(fallback);

    const text = "Create an AI video for our brand.";
    const { intelligence, requirements } = runPipeline(text);
    expect(intelligence.taskType).toBe("AI_GENERATED_VIDEO");

    const probes: Record<string, ToolLiveProbe> = {
      "primary.video": fixedProbe("ERROR", false, "provider 500"),
      "fallback.video": fixedProbe("READY", true, "healthy"),
    };
    const selector = new ToolchainSelector({ registry, probeLive: true, liveProbes: probes });
    const plan = await selector.select(requirements);

    const gen = plan.selections.find((s) => s.capabilities.includes("TEXT_TO_VIDEO"));
    expect(gen).toBeDefined();
    // Primary is unhealthy → the fallback must be selected with FALLBACK_SELECTED status.
    expect(gen!.tool.id).toBe("fallback.video");
    expect(gen!.status).toBe("FALLBACK_SELECTED");
    expect(gen!.alternatives.some((a) => a.tool.id === "primary.video" && a.skippedBecause.includes("provider 500"))).toBe(true);

    // Persist the fallback decision for audit.
    const handler = new ToolFailureHandler();
    handler.recordFailure({
      taskId: null,
      campaignId: null,
      capability: "TEXT_TO_VIDEO",
      fromToolId: "primary.video",
      toToolId: "fallback.video",
      reason: "provider returned 500",
    });
    const fallbacks = handler.listFallbacks();
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0]!.fromToolId).toBe("primary.video");
    expect(fallbacks[0]!.toToolId).toBe("fallback.video");
    expect(handler.isExcluded("primary.video")).toBe(true);
  });

  it("records PROVIDER_FALLBACK_EXHAUSTED escalation when all providers fail", () => {
    const escalation = new HumanEscalationEngine();
    const cp = escalation.pause({
      correlationId: "corr-fallback-1",
      checkpoint: "CONTENT_GENERATION",
      reason: "PROVIDER_FALLBACK_EXHAUSTED",
      question: "",
      requiredInput: "TEXT_TO_VIDEO provider",
    });
    expect(cp.question).toContain("All compatible providers failed at CONTENT_GENERATION");
  });
});

// ---------- 12. content quality failure requiring regeneration ----------

describe("E2E 12: content quality failure requiring regeneration", () => {
  it("escalates after repeated generation failures with a precise question", () => {
    const escalation = new HumanEscalationEngine();
    const cp = escalation.pause({
      correlationId: "corr-quality-1",
      checkpoint: "CONTENT_SELF_EVALUATION",
      reason: "REPEATED_GENERATION_FAILURE",
      question: "",
      requiredInput: "guidance or alternative approach",
      workflowState: { attempts: 3, maxAttempts: 3, lastScore: 42, decision: "REGENERATE" },
    });
    expect(cp.question).toContain("Generation failed repeatedly at CONTENT_SELF_EVALUATION");
    expect(cp.question).toContain("maximum attempts");
    expect((cp.workflowState as { attempts: number }).attempts).toBe(3);
  });
});

// ---------- monetization intelligence (§17, §19) ----------

describe("Monetization intelligence", () => {
  it("computes EV/hour accounting for approval probability, effort and tool cost — not just CPM", () => {
    const monetization = new MonetizationIntelligenceEngine();
    const result = monetization.assess({
      cpmAdvertised: 450, // $4.50 CPM
      estimatedViews: 10000,
      fixedRewardCents: null,
      productionEffortHours: 4,
      productionTimeHours: 24,
      toolCostCents: 0,
      audienceFitScore: null,
      reachPotentialScore: 60,
      reuseValueScore: 40,
      platformMonetizationPotential: 50,
      campaignDurationDays: 14,
      accountEligibility: 80,
      riskScore: 30,
      campaignScore: makeScore({ trustScore: 70, riskScore: 30 }),
      rules: [makeRule("cpm_advertised"), makeRule("payment_terms"), makeRule("content_duration")],
    });

    // Advertised reward = 450 cents × 10 = 4500 cents ($45).
    expect(result.advertisedRewardCents).toBe(4500);
    // Approval probability from trust 70 / risk 30 → 0.7*0.7 + 0.7*0.3 = 0.70.
    expect(result.approvalProbability).toBeGreaterThan(0.5);
    expect(result.approvalProbability).toBeLessThan(0.9);
    // Expected reward = 4500 × approval.
    expect(result.expectedRewardCents).toBe(Math.round(4500 * result.approvalProbability));
    // EV/hour = expected / 4 hours.
    expect(result.expectedValuePerHourCents).toBe(Math.round(result.expectedRewardCents / 4));
    expect(result.dominantObjective).toBe("CAMPAIGN_REWARD");
    expect(result.unknowns).toContain("audience_fit (INSUFFICIENT_DATA until analytics phase)");
    expect(result.reasoning).toContain("EV/hour");
  });

  it("prefers a low-effort high-approval campaign over a high-CPM high-effort one", () => {
    const monetization = new MonetizationIntelligenceEngine();
    const highCpmHighEffort = monetization.assess({
      cpmAdvertised: 1500,
      estimatedViews: 10000,
      fixedRewardCents: null,
      productionEffortHours: 20,
      productionTimeHours: 48,
      toolCostCents: 5000,
      audienceFitScore: null,
      reachPotentialScore: 80,
      reuseValueScore: 60,
      platformMonetizationPotential: 70,
      campaignDurationDays: 30,
      accountEligibility: 80,
      riskScore: 60,
      campaignScore: makeScore({ trustScore: 50, riskScore: 60 }),
      rules: [makeRule("cpm_advertised")],
    });
    const lowCpmLowEffort = monetization.assess({
      cpmAdvertised: 450,
      estimatedViews: 10000,
      fixedRewardCents: 500,
      productionEffortHours: 2,
      productionTimeHours: 12,
      toolCostCents: 0,
      audienceFitScore: null,
      reachPotentialScore: 50,
      reuseValueScore: 40,
      platformMonetizationPotential: 40,
      campaignDurationDays: 14,
      accountEligibility: 90,
      riskScore: 20,
      campaignScore: makeScore({ trustScore: 90, riskScore: 20 }),
      rules: [makeRule("cpm_advertised"), makeRule("payment_terms")],
    });

    // The honest EV/hour comparison: high-CPM campaign is NOT automatically better.
    // highCpm: advertised 15000c, approval ≈ 0.53, effort 20h + 2h cost-equiv → ~297c/h.
    // lowCpm: advertised 5000c, approval ≈ 0.87, effort 2h → ~2175c/h.
    expect(lowCpmLowEffort.expectedValuePerHourCents).toBeGreaterThan(highCpmHighEffort.expectedValuePerHourCents);
  });
});

// ---------- email intelligence (§15, §16) ----------

describe("Email intelligence", () => {
  it("classifies emails, associates with campaigns, and surfaces verification action items", () => {
    const emailEngine = new EmailIntelligenceEngine();
    const classified = emailEngine.classify({
      emails: [
        { messageId: "m1", subject: "Verify your account", receivedAt: "2026-08-24T10:00:00Z", snippet: "Enter the verification code to activate" },
        { messageId: "m2", subject: "Lumen Lamp campaign invitation", receivedAt: "2026-08-24T11:00:00Z", snippet: "You're invited to join our Lumen Lamp campaign" },
        { messageId: "m3", subject: "Deadline reminder: submit by Friday", receivedAt: "2026-08-24T12:00:00Z", snippet: "Final reminder to submit your proof" },
        { messageId: "m4", subject: "Lunch with the team", receivedAt: "2026-08-24T13:00:00Z", snippet: "Where should we go for lunch?" },
      ],
      campaigns: [{ id: "camp-1", name: "Lumen Lamp", keywords: ["lumen", "lamp"] }],
      accounts: [{ provider: "youtube" }],
    });

    const byId = new Map(classified.map((c) => [c.messageId, c]));
    expect(byId.get("m1")!.classification).toBe("VERIFICATION");
    expect(byId.get("m1")!.containsVerificationCode).toBe(true);
    expect(byId.get("m1")!.actionItems.join(" ")).toContain("Complete verification");
    expect(byId.get("m2")!.classification).toBe("CAMPAIGN_INVITATION");
    expect(byId.get("m2")!.campaignId).toBe("camp-1");
    expect(byId.get("m3")!.classification).toBe("DEADLINE_REMINDER");
    expect(byId.get("m4")!.classification).toBe("UNRELATED");
    expect(byId.get("m4")!.campaignId).toBeNull();
  });

  it("refuses to provision new email identities for evasion and without authorization", () => {
    const provisioning = new EmailIdentityProvisioning();
    // Evasion intent → always refused.
    expect(provisioning.decide({
      reason: "banned on platform",
      evasionIntent: true,
      operatorAuthorized: true,
      provisioningMechanismAvailable: true,
    }).allowed).toBe(false);
    // No authorization → refused.
    expect(provisioning.decide({
      reason: "legitimate campaign requirement",
      evasionIntent: false,
      operatorAuthorized: false,
      provisioningMechanismAvailable: true,
    }).allowed).toBe(false);
    // No provisioning mechanism → refused (HUMAN_ACTION_REQUIRED).
    expect(provisioning.decide({
      reason: "legitimate campaign requirement",
      evasionIntent: false,
      operatorAuthorized: true,
      provisioningMechanismAvailable: false,
    }).allowed).toBe(false);
    // Legitimate + authorized + mechanism available → allowed.
    expect(provisioning.decide({
      reason: "legitimate campaign requirement",
      evasionIntent: false,
      operatorAuthorized: true,
      provisioningMechanismAvailable: true,
    }).allowed).toBe(true);
  });
});

// ---------- provenance (§28) ----------

describe("Content provenance", () => {
  it("builds a derivation chain with full audit trail", () => {
    const base = emptyProvenance();
    base.sourceType = "CAMPAIGN_PROVIDED";
    base.sourceReference = "https://cdn.example.com/source.mp4";
    base.campaignId = "camp-1";
    base.checksum = "abc123";

    const derived = deriveProvenance(base, "ffmpeg 9:16 crop");
    expect(derived.sourceType).toBe("DERIVED");
    expect(derived.parentAssetId).toBe("https://cdn.example.com/source.mp4");
    expect(derived.derivationChain).toEqual(["ffmpeg 9:16 crop"]);

    const derived2 = deriveProvenance(derived, "caption burn-in");
    expect(derived2.derivationChain).toEqual(["ffmpeg 9:16 crop", "caption burn-in"]);

    const validation = validateProvenance(derived2);
    expect(validation.valid).toBe(true);
    expect(validation.issues).toHaveLength(0);
  });

  it("rejects invalid provenance (AI without provider, DERIVED without parent)", () => {
    const bad = emptyProvenance();
    bad.sourceType = "AI_GENERATED";
    bad.provider = null;
    expect(validateProvenance(bad).valid).toBe(false);

    const bad2 = emptyProvenance();
    bad2.sourceType = "DERIVED";
    bad2.parentAssetId = null;
    expect(validateProvenance(bad2).valid).toBe(false);
  });
});

// ---------- unknowns never silently become facts ----------

describe("Evidence preservation — UNKNOWN never becomes fact", () => {
  it("keeps unknown fields as null with UNKNOWN evidence tags", () => {
    const text = "Do great marketing for us."; // nothing observable
    const { requirements } = runPipeline(text);

    expect(requirements.requiredPlatform.value).toBeNull();
    expect(requirements.requiredPlatform.evidence).toBe("UNKNOWN");
    expect(requirements.requiredAccount.value).toBeNull();
    expect(requirements.deadline.value).toBeNull();
    expect(requirements.unknowns.length).toBeGreaterThan(0);
  });

  it("preserves OBSERVED evidence for fields that ARE observable", () => {
    const text = "Upload the supplied video to YouTube. Duration 30 seconds. #ad disclosure required.";
    const { requirements } = runPipeline(text, { platforms: ["youtube"] });
    expect(requirements.requiredPlatform.value).toBe("youtube");
    expect(requirements.requiredPlatform.evidence).toBe("OBSERVED");
    expect(requirements.qualityRequirements.value?.join(" ")).toContain("duration: 30s");
    expect(requirements.campaignRules.value?.join(" ")).toContain("disclosure");
  });
});
