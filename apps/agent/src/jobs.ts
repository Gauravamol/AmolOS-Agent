import type { Repos } from "@amolos/db";
import type { TaskRow } from "@amolos/db";
import { SETTING_KEYS } from "@amolos/db";
import { toAppError } from "@amolos/core";
import {
  RuleExtractionEngine,
  ScoringService,
  DecisionEngine,
  DEFAULT_THRESHOLDS,
  type ScoringThresholds,
} from "@amolos/intelligence";
import {
  RequirementCompiler,
  ContentModeClassifier,
  ExecutionPlanBuilder,
  ContentStrategyEngine,
  ComplianceEngine,
  ContentQualityScorer,
  MemeStrategy,
  StoryStrategy,
  OrganicContentEngine,
  ContentPriorityEngine,
  CapacityChecker,
  DailyOperationsPlanner,
  DEFAULT_CAPACITY_LIMITS,
  EMPTY_CAPACITY_USAGE,
  insufficientAudienceInsight,
  type LlmClient,
  type PrioritizableCampaignTask,
} from "@amolos/content";
import type { LlmRegistry } from "@amolos/integrations";
import {
  ZaiVisionAnalyzer,
  MediaProviderRegistry,
  YouTubeProvider,
  InstagramProvider,
  YouTubeAnalyticsAdapter,
  InstagramAnalyticsAdapter,
  GmailReader,
  buildSnapshot,
  type PublishingProvider,
  type AnalyticsAdapter,
} from "@amolos/integrations";
import {
  CampaignResearchAgent,
  WhopCampaignResearchProvider,
  type ResearchReport,
} from "@amolos/research";
import {
  ContentSelfEvaluator,
  ContentGenerationWorkflow,
  inspectImage,
  inspectVideo,
  dhash,
  detectDuplicate,
  validateDownloadedFile,
  ResourceFetcher,
  VideoSelfInspector,
  aggregateVideoScores,
  type VideoVisionPort,
  type VideoAsrPort,
} from "@amolos/content";
import {
  TaskIntelligenceEngine,
  TaskRequirementCompiler,
  ToolchainSelector,
  buildDefaultToolRegistry,
  MonetizationIntelligenceEngine,
  EmailIntelligenceEngine,
  HumanEscalationEngine,
} from "@amolos/operations";
import type { CampaignScoreResult } from "@amolos/intelligence";
import { readFile } from "node:fs/promises";

export interface JobContext {
  repos: Repos;
  task: TaskRow;
  payload: Record<string, unknown>;
}

export type JobHandler = (ctx: JobContext) => Promise<Record<string, unknown>>;

export interface JobDeps {
  /** LLM registry (Z.AI primary, Ollama fallback); null disables LLM features. */
  llm: LlmRegistry | null;
  /** Media generation/analysis stack (Phase 4). */
  media?: MediaProviderRegistry;
  vision?: ZaiVisionAnalyzer | null;
  /** Phase 5 publishing providers by platform. */
  publishers?: Record<string, PublishingProvider>;
  /** Phase 5 analytics adapters by platform. */
  analytics?: Record<string, AnalyticsAdapter>;
}

/** Read decision thresholds from system_settings (validated, with defaults). */
export function loadThresholds(repos: Repos): ScoringThresholds {
  const num = (key: string, fallback: number, min: number, max: number): number => {
    const v = repos.settings.getNumber(key);
    if (v === null || Number.isNaN(v)) return fallback;
    return Math.max(min, Math.min(max, v));
  };
  return {
    joinThreshold: num(SETTING_KEYS.joinThreshold, DEFAULT_THRESHOLDS.joinThreshold, 0, 100),
    skipThreshold: num(SETTING_KEYS.skipThreshold, DEFAULT_THRESHOLDS.skipThreshold, 0, 100),
    minTrust: num(SETTING_KEYS.minTrust, DEFAULT_THRESHOLDS.minTrust, 0, 100),
    minConfidence: num(SETTING_KEYS.minConfidence, DEFAULT_THRESHOLDS.minConfidence, 0, 100),
  };
}

/** Read capacity limits from settings (§40). */
export function loadCapacityLimits(repos: Repos) {
  const num = (key: string, fallback: number): number => {
    const v = repos.settings.getNumber(key);
    if (v === null || Number.isNaN(v) || v < 0) return fallback;
    return Math.floor(v);
  };
  return {
    maxDailyContent: num("capacity.max_daily_content", DEFAULT_CAPACITY_LIMITS.maxDailyContent),
    maxDailyGenerations: num("capacity.max_daily_generations", DEFAULT_CAPACITY_LIMITS.maxDailyGenerations),
    maxDailyVideos: num("capacity.max_daily_videos", DEFAULT_CAPACITY_LIMITS.maxDailyVideos),
    maxDailyImages: num("capacity.max_daily_images", DEFAULT_CAPACITY_LIMITS.maxDailyImages),
    maxDailyStories: num("capacity.max_daily_stories", DEFAULT_CAPACITY_LIMITS.maxDailyStories),
    maxDailyMemes: num("capacity.max_daily_memes", DEFAULT_CAPACITY_LIMITS.maxDailyMemes),
    maxDailyAiRequests: num("capacity.max_daily_ai_requests", DEFAULT_CAPACITY_LIMITS.maxDailyAiRequests),
  };
}

const NON_TERMINAL_STATES = new Set([
  "DISCOVERED",
  "ANALYZING",
  "ELIGIBILITY_CHECK",
  "CANDIDATE",
  "APPROVED",
  "JOINING",
  "ACTIVE",
  "CONTENT_PLANNING",
  "CONTENT_CREATING",
  "COMPLIANCE_REVIEW",
  "READY_TO_PUBLISH",
  "PUBLISHED",
  "SUBMITTED",
  "UNDER_REVIEW",
  "EARNING",
  "PAUSED",
]);

function campaignText(c: {
  name: string;
  description: string | null;
  requirements: string | null;
  rewardModel: string | null;
}): string {
  return [c.name, c.description ?? "", c.requirements ?? "", c.rewardModel ?? ""].filter(Boolean).join("\n");
}

/**
 * Phase 2 + Phase 3 job handlers.
 *
 * Pipeline: campaign_intake → campaign_scoring → requirement_compilation
 * → (human approves) → content_planning (strategy only when required).
 * daily_planning builds the daily operations plan with capacity limits.
 *
 * The Content Generation Agent is NEVER invoked merely because a campaign
 * exists — only execution plans with strategyRequired/generationRequired
 * trigger content work, exactly per their CONTENT_MODE.
 */
export function createJobHandlers(deps: JobDeps = { llm: null }): Record<string, JobHandler> {
  const extractor = new RuleExtractionEngine();
  const scorer = new ScoringService();
  const compiler = new RequirementCompiler();
  const llmRecorder = (rec: {
    taskType: string;
    promptVersion: string;
    provider: string;
    model: string;
    inputHash: string;
    inputPreview: string;
    output: string | null;
    durationMs: number;
    success: boolean;
    error: string | null;
  }) => {
    // Repos are available per-job (ctx.repos) — recorded lazily by the handler.
    lastLlmRecords.push({ ...rec, createdAt: new Date().toISOString() });
    if (lastLlmRecords.length > 50) lastLlmRecords.shift();
  };
  const lastLlmRecords: Array<Record<string, unknown> & { correlationId?: string; campaignId?: string | null }> = [];
  const classifier = new ContentModeClassifier(llmRecorder);
  const planBuilder = new ExecutionPlanBuilder();
  const complianceEngine = new ComplianceEngine();
  const qualityScorer = new ContentQualityScorer();
  const llmClient: LlmClient | null = deps.llm;
  const strategyEngine = new ContentStrategyEngine(llmClient, complianceEngine, qualityScorer, llmRecorder);
  const memeEngine = new MemeStrategy(llmClient);
  const storyEngine = new StoryStrategy(llmClient);
  const organicEngine = new OrganicContentEngine();
  const priorityEngine = new ContentPriorityEngine();
  const planner = new DailyOperationsPlanner();
  const researchAgent = new CampaignResearchAgent();
  const selfEvaluator = new ContentSelfEvaluator(complianceEngine, deps.vision ?? null);
  const media = deps.media ?? new MediaProviderRegistry();
  const selectedImageProvider = media.selectImageProvider();
  // Phase 5: SSRF-safe resource fetcher + video self-inspector.
  const resourceFetcher = new ResourceFetcher();
  const videoVisionPort: VideoVisionPort | null = deps.vision ?? null;
  // ASR port: a thin adapter around the SDK audio.asr module (optional).
  const asrPort: VideoAsrPort | null = null; // wired when the SDK is reachable
  const videoInspector = new VideoSelfInspector(videoVisionPort, asrPort);
  const publishers = deps.publishers ?? {
    youtube: new YouTubeProvider({
      accessToken: process.env.YOUTUBE_ACCESS_TOKEN,
    }),
    instagram: new InstagramProvider({
      accessToken: process.env.INSTAGRAM_ACCESS_TOKEN,
      igUserId: process.env.INSTAGRAM_USER_ID,
    }),
  };
  const analyticsAdapters = deps.analytics ?? {
    youtube: new YouTubeAnalyticsAdapter({ accessToken: process.env.YOUTUBE_ACCESS_TOKEN }),
    instagram: new InstagramAnalyticsAdapter({ accessToken: process.env.INSTAGRAM_ACCESS_TOKEN, igUserId: process.env.INSTAGRAM_USER_ID }),
  };
  const selectedVideoCandidate = media.selectVideoProvider();
  const selectedVideoProvider =
    selectedVideoCandidate && selectedVideoCandidate.capabilities().textToVideo && "generateVideo" in selectedVideoCandidate
      ? (selectedVideoCandidate as import("@amolos/content").VideoProvider)
      : null;
  const generationWorkflow = new ContentGenerationWorkflow(selectedImageProvider, selectedVideoProvider);
  // Phase 5 addendum: open-ended task intelligence + dynamic toolchain + monetization.
  const taskEngine = new TaskIntelligenceEngine();
  const taskCompiler = new TaskRequirementCompiler();
  const toolRegistry = buildDefaultToolRegistry();
  const toolchainSelector = new ToolchainSelector({ registry: toolRegistry, probeLive: false });
  const monetizationEngine = new MonetizationIntelligenceEngine();
  const emailEngine = new EmailIntelligenceEngine();
  const escalationEngine = new HumanEscalationEngine();

  /** Compile requirements + classify mode + build execution plan for a campaign. */
  const compileCampaignRequirements = async (
    repos: Repos,
    campaignId: string,
    correlationId: string,
  ): Promise<{ mode: string; status: string; conflicts: number; unknowns: number; planId: string }> => {
    const campaign = repos.campaigns.getById(campaignId);
    if (!campaign) {
      throw toAppError(
        new Error(`Campaign ${campaignId} not found`),
        "agent.jobs.requirement_compilation",
        correlationId,
      );
    }
    const platforms = JSON.parse(campaign.platforms) as string[];
    const text = campaignText(campaign);

    // Phase 2 rules feed the structured fields (hashtags, mentions, ...).
    const rules = extractor.extract({
      name: campaign.name,
      description: campaign.description,
      requirements: campaign.requirements,
      rewardModel: campaign.rewardModel,
      cpmAdvertised: campaign.cpmAdvertised,
      deadline: campaign.deadline,
      platforms,
      sourceUrl: campaign.sourceUrl,
    });

    const compiled = compiler.compile({
      campaign: {
        name: campaign.name,
        description: campaign.description,
        requirements: campaign.requirements,
        rewardModel: campaign.rewardModel,
        platforms,
        deadline: campaign.deadline,
        sourceUrl: campaign.sourceUrl,
      },
      rules,
    });
    const flushLlmRecords = () => {
      for (const rec of lastLlmRecords.splice(0)) {
        repos.llmExecutions.record({
          ...rec,
          costClass: rec.provider === "zai" ? "FREE_WITH_LIMITS" : "LOCAL_FREE",
          correlationId,
          campaignId,
        } as Parameters<typeof repos.llmExecutions.record>[0]);
      }
    };

    // Classification (LLM-assisted only when the deterministic layer is unsure).
    const classification = await classifier.classify({ compiled, campaignText: text }, llmClient);
    flushLlmRecords();
    compiled.contentMode = classification.mode;
    compiled.candidates = classification.candidates;
    compiled.modeReasoning = classification.reasoning;
    compiled.humanActionRequired =
      compiled.humanActionRequired ||
      classification.humanActionRequired ||
      compiled.ambiguities.length > 0;
    compiled.humanActionReason =
      compiled.humanActionReason ??
      (compiled.ambiguities.length > 0
        ? "RULE_AMBIGUITY: the campaign material is materially ambiguous — a human must confirm the intended workflow."
        : classification.humanActionReason);
    compiled.compiledBy = classification.usedLlm ? "deterministic+llm" : "deterministic";
    compiled.requirements.contentMode = classification.mode;
    compiled.requirements.confidence = classification.confidence;

    repos.requirements.save(campaignId, compiled, correlationId);
    repos.events.emitEvent({
      eventType: "CAMPAIGN_RULES_COMPILED",
      actor: "agent:requirement_compilation",
      correlationId,
      campaignId,
      payload: {
        evidenceCount: compiled.evidence.length,
        unknownFields: compiled.requirements.unknownRequirements.length,
      },
    });
    repos.events.emitEvent({
      eventType: "CONTENT_MODE_DETERMINED",
      actor: "agent:requirement_compilation",
      correlationId,
      campaignId,
      payload: {
        mode: classification.mode,
        confidence: classification.confidence,
        candidates: classification.candidates,
        aiRequired: compiled.requirements.aiRequired,
        providedAssetsRequired: compiled.requirements.providedAssetsRequired,
        originalContentRequired: compiled.requirements.originalContentRequired,
      },
    });

    if (compiled.conflicts.length > 0) {
      repos.events.emitEvent({
        eventType: "RULE_CONFLICT_DETECTED",
        actor: "agent:requirement_compilation",
        correlationId,
        campaignId,
        payload: { conflicts: compiled.conflicts },
      });
    }

    const plan = planBuilder.build({
      campaignId,
      mode: classification.mode as typeof plan.contentMode,
      modeReasoning: classification.reasoning,
      modeConfidence: classification.confidence,
      requirements: compiled.requirements,
      humanActionRequired: compiled.humanActionRequired,
      humanActionReason: compiled.humanActionReason,
      hasHighSeverityConflict: compiled.conflicts.some((c) => c.severity === "high"),
      sourceUrl: campaign.sourceUrl,
    });
    const planRow = repos.executionPlans.save(campaignId, plan, correlationId);
    repos.events.emitEvent({
      eventType: "EXECUTION_PLAN_CREATED",
      actor: "agent:requirement_compilation",
      correlationId,
      campaignId,
      payload: {
        contentMode: plan.contentMode,
        status: plan.status,
        generationRequired: plan.generationRequired,
        strategyRequired: plan.strategyRequired,
        generationProviderStatus: plan.generationProviderStatus,
        workflow: plan.workflow,
      },
    });

    // Phase 4 chain: campaign research runs after compilation (§2 pipeline).
    await repos.tasks.enqueue({
      jobType: "campaign_research",
      correlationId,
      campaignId,
      idempotencyKey: `campaign_research:${campaignId}`,
      payload: { campaignId },
    });

    // Phase 5 addendum chain: open-ended task intelligence + toolchain selection.
    await repos.tasks.enqueue({
      jobType: "task_intelligence",
      correlationId,
      campaignId,
      idempotencyKey: `task_intelligence:${campaignId}`,
      payload: { campaignId },
    });

    if (plan.generationRequired) {
      // Phase 4 executes generation when the plan requires it.
      await repos.tasks.enqueue({
        jobType: "content_generation",
        correlationId,
        campaignId,
        idempotencyKey: `content_generation:${campaignId}`,
        payload: { campaignId },
      });
      repos.events.emitEvent({
        eventType: "CONTENT_GENERATION_REQUESTED",
        actor: "agent:requirement_compilation",
        correlationId,
        campaignId,
        payload: {
          providerStatus: plan.generationProviderStatus,
          note: "AI generation required by campaign rules; execution happens in the Phase 4 asset pipeline (no generation is faked here).",
        },
      });
    }

    if (plan.status !== "ACTIVE") {
      repos.events.emitEvent({
        eventType: "HUMAN_ACTION_REQUIRED",
        actor: "agent:requirement_compilation",
        correlationId,
        campaignId,
        payload: {
          planStatus: plan.status,
          reason: plan.humanActions[0] ?? compiled.humanActionReason,
          conflicts: compiled.conflicts,
        },
      });
    }

    return {
      mode: classification.mode,
      status: plan.status,
      conflicts: compiled.conflicts.length,
      unknowns: compiled.requirements.unknownRequirements.length,
      planId: planRow.id,
    };
  };

  /** Plan content for one ACTIVE campaign per its execution plan. */
  const planCampaignContent = async (
    repos: Repos,
    campaignId: string,
    correlationId: string,
  ): Promise<Record<string, unknown>> => {
    const campaign = repos.campaigns.getById(campaignId);
    if (!campaign) return { ok: true, skipped: true, reason: "campaign not found" };
    const planRow = repos.executionPlans.getByCampaignId(campaignId);
    if (!planRow) return { ok: true, skipped: true, reason: "no execution plan (requirements not compiled)" };
    if (planRow.status !== "ACTIVE") {
      return { ok: true, skipped: true, reason: `plan status ${planRow.status} — no content work` };
    }
    const reqRow = repos.requirements.getByCampaignId(campaignId);
    if (!reqRow) return { ok: true, skipped: true, reason: "requirements missing" };
    const requirements = JSON.parse(reqRow.requirements) as {
      contentMode: string;
      aiAllowed: boolean | null;
      aiRequired: boolean | null;
      platforms: string[];
      unknownRequirements: string[];
    };

    // Already planned? Idempotent: skip if a DRAFT strategy exists.
    const existing = repos.content.getLatestStrategy(campaignId);
    if (existing && existing.status === "DRAFT") {
      return { ok: true, skipped: true, reason: "strategy already drafted" };
    }

    // Move the campaign into CONTENT_PLANNING when strategy work starts.
    if (campaign.status === "ACTIVE") {
      repos.stateMachine.transition(campaignId, "CONTENT_PLANNING", {
        actor: "agent:content_planning",
        reason: `Execution plan (${planRow.contentMode}) requires a content strategy — strategy generation starting.`,
        correlationId,
      });
    }

    if (!planRow.strategyRequired) {
      // PROVIDED/REPOST/NO_CONTENT: no strategy needed — record readiness.
      repos.events.emitEvent({
        eventType: "CONTENT_READY",
        actor: "agent:content_planning",
        correlationId,
        campaignId,
        payload: {
          note:
            planRow.contentMode === "PROVIDED_CONTENT"
              ? "No content generation requested: the campaign supplies the assets. Waiting on the Phase 4 asset import."
              : `No strategy required for mode ${planRow.contentMode}.`,
        },
      });
      return { ok: true, mode: planRow.contentMode, strategy: "not required" };
    }

    // ORIGINAL / AI / HYBRID: strategy generation (LLM, honest degradation).
    const audienceRow = requirements.platforms[0]
      ? repos.audience.get(requirements.platforms[0])
      : null;
    const audienceInsight = audienceRow
      ? (JSON.parse(audienceRow.data) as ReturnType<typeof insufficientAudienceInsight>)
      : null;

    const result = await strategyEngine.generate({
      campaignId,
      campaignName: campaign.name,
      campaignText: campaignText(campaign),
      mode: planRow.contentMode as "PROVIDED_CONTENT" | "ORIGINAL_CONTENT" | "AI_GENERATED_CONTENT" | "HYBRID" | "REPOST_WITH_REQUIREMENTS" | "NO_CONTENT_REQUIRED" | "UNKNOWN",
      requirements: JSON.parse(reqRow.requirements),
      plan: {
        campaignId,
        contentMode: planRow.contentMode as "PROVIDED_CONTENT" | "ORIGINAL_CONTENT" | "AI_GENERATED_CONTENT" | "HYBRID" | "REPOST_WITH_REQUIREMENTS" | "NO_CONTENT_REQUIRED" | "UNKNOWN",
        status: planRow.status as "ACTIVE" | "HUMAN_ACTION_REQUIRED" | "RULE_CONFLICT",
        workflow: JSON.parse(planRow.workflow) as string[],
        platforms: JSON.parse(planRow.platforms) as string[],
        requiredAssets: [],
        optionalAssets: [],
        generationRequired: planRow.generationRequired,
        generationProvider: planRow.generationProvider,
        generationProviderStatus: planRow.generationProviderStatus as "NOT_APPLICABLE" | "REQUIRES_EXTERNAL_SERVICE" | "PLANNED",
        strategyRequired: planRow.strategyRequired,
        editingRequired: planRow.editingRequired,
        captionPlan: [],
        hashtagPlan: [],
        mentionPlan: [],
        ctaPlan: [],
        postingSchedule: planRow.postingSchedule,
        submissionPlan: [],
        complianceRequirements: JSON.parse(planRow.complianceRequirements) as string[],
        humanActions: JSON.parse(planRow.humanActions) as string[],
        unknowns: JSON.parse(planRow.unknowns) as string[],
        confidence: planRow.confidence,
        reasoning: planRow.reasoning,
      },
      audienceInsight,
    });

    for (const rec of lastLlmRecords.splice(0)) {
      repos.llmExecutions.record({
        ...rec,
        costClass: rec.provider === "zai" ? "FREE_WITH_LIMITS" : "LOCAL_FREE",
        correlationId,
        campaignId,
      } as Parameters<typeof repos.llmExecutions.record>[0]);
    }
    const strategyRow = repos.content.saveStrategy(
      {
        campaignId,
        executionPlanId: planRow.id,
        promptVersion: "content-strategy-v1",
        strategy: result.strategy
          ? {
              objective: result.strategy.objective,
              audience: result.strategy.audience,
              concept: result.strategy.concept,
              hook: result.strategy.hook,
              format: result.strategy.format,
              durationSeconds: result.strategy.durationSeconds,
              storyStructure: result.strategy.storyStructure,
              visualDirection: result.strategy.visualDirection,
              script: result.strategy.script,
              cta: result.strategy.cta,
              caption: result.strategy.caption,
              hashtags: result.strategy.hashtags,
              thumbnail: result.strategy.thumbnail,
              videoPrompt: result.strategy.videoPrompt ?? null,
              imagePrompt: result.strategy.imagePrompt ?? null,
              postingRecommendation: result.strategy.postingRecommendation,
              experimentHypothesis: result.strategy.experimentHypothesis,
            }
          : {
              objective: null,
              audience: null,
              concept: null,
              hook: null,
              format: null,
              durationSeconds: null,
              storyStructure: null,
              visualDirection: null,
              script: null,
              cta: null,
              caption: null,
              hashtags: [],
              thumbnail: null,
              videoPrompt: null,
              imagePrompt: null,
              postingRecommendation: null,
              experimentHypothesis: null,
            },
        status: result.status,
        provider: result.llmProvider,
        model: result.llmModel,
        attempts: result.attempts,
        quality: result.quality,
        compliance: result.compliance,
        reasoning: result.reasoning,
      },
      correlationId,
    );

    repos.events.emitEvent({
      eventType: "CONTENT_STRATEGY_CREATED",
      actor: "agent:content_planning",
      correlationId,
      campaignId,
      payload: {
        status: result.status,
        strategyId: strategyRow.id,
        attempts: result.attempts,
        provider: result.llmProvider,
        model: result.llmModel,
      },
    });

    // Phase 4 chain: once a DRAFT strategy with a generation prompt exists,
    // start the (real) generation workflow when the plan requires it.
    if (result.status === "DRAFT" && planRow.generationRequired && (strategyRow.videoPrompt || strategyRow.imagePrompt)) {
      await repos.tasks.enqueue({
        jobType: "content_generation",
        correlationId,
        campaignId,
        idempotencyKey: `content_generation:${campaignId}`,
        payload: { campaignId },
      });
    }
    if (result.compliance) {
      repos.events.emitEvent({
        eventType: result.compliance.status === "PASS" ? "COMPLIANCE_PASSED" : "COMPLIANCE_FAILED",
        actor: "agent:content_planning",
        correlationId,
        campaignId,
        payload: { strategyId: strategyRow.id, summary: result.compliance.summary },
      });
    }
    if (result.status === "HUMAN_ACTION_REQUIRED") {
      repos.events.emitEvent({
        eventType: "HUMAN_ACTION_REQUIRED",
        actor: "agent:content_planning",
        correlationId,
        campaignId,
        payload: { reason: result.reasoning },
      });
    }

    // Calendar item for the planned content (capacity-checked).
    const today = new Date().toISOString().slice(0, 10);
    const limits = loadCapacityLimits(repos);
    const checker = new CapacityChecker(limits);
    const usage = { ...EMPTY_CAPACITY_USAGE, contentItems: repos.content.calendarItemsOnDate(today).length };
    const capacity = checker.checkAddContent(usage, "other");
    if (capacity.allowed) {
      repos.content.addCalendarItem({
        type: "CAMPAIGN",
        platform: requirements.platforms[0] ?? null,
        campaignId,
        strategyId: strategyRow.id,
        scheduledAt: null,
        status: result.status === "DRAFT" ? "DRAFT" : "IDEA",
        priority: 70,
        reason: `Campaign content (${planRow.contentMode}) — ${result.status}`,
        executionPlanId: planRow.id,
      });
    } else {
      repos.events.emitEvent({
        eventType: "HUMAN_ACTION_REQUIRED",
        actor: "agent:content_planning",
        correlationId,
        campaignId,
        payload: { reason: `Capacity limit reached: ${capacity.reason}` },
      });
    }

    return {
      ok: true,
      mode: planRow.contentMode,
      strategyStatus: result.status,
      attempts: result.attempts,
      compliance: result.compliance?.status ?? null,
      quality: result.quality?.total ?? null,
    };
  };

  return {
    health_check: async ({ repos, task }): Promise<Record<string, unknown>> => {
      const counts = repos.tasks.countByState();
      return {
        ok: true,
        taskCounts: counts,
        checkedAt: new Date().toISOString(),
        workerTaskId: task.id,
      };
    },

    campaign_intake: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const campaignId = String(payload.campaignId ?? "");
      if (!campaignId) {
        throw toAppError(
          new Error("campaign_intake requires payload.campaignId"),
          "agent.jobs.campaign_intake",
          task.correlationId,
        );
      }
      const campaign = repos.campaigns.getById(campaignId);
      if (!campaign) {
        throw toAppError(
          new Error(`Campaign ${campaignId} not found`),
          "agent.jobs.campaign_intake",
          task.correlationId,
        );
      }
      if (campaign.status !== "DISCOVERED") {
        return { ok: true, skipped: true, status: campaign.status };
      }
      const platforms: string[] = JSON.parse(campaign.platforms) as string[];
      const normalized = platforms.map((p) => p.trim().toLowerCase()).filter(Boolean);
      repos.stateMachine.transition(
        campaignId,
        "ANALYZING",
        {
          actor: "agent:campaign_intake",
          reason:
            "Campaign normalized (source, platforms, deadline recorded). Rule extraction and scoring follow immediately.",
          correlationId: task.correlationId,
        },
      );
      await repos.tasks.enqueue({
        jobType: "campaign_scoring",
        correlationId: task.correlationId,
        campaignId,
        idempotencyKey: `campaign_scoring:${campaignId}`,
        payload: { campaignId },
      });
      return { ok: true, platforms: normalized, status: "ANALYZING", chained: "campaign_scoring" };
    },

    campaign_scoring: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const campaignId = String(payload.campaignId ?? "");
      if (!campaignId) {
        throw toAppError(
          new Error("campaign_scoring requires payload.campaignId"),
          "agent.jobs.campaign_scoring",
          task.correlationId,
        );
      }
      const campaign = repos.campaigns.getById(campaignId);
      if (!campaign) {
        throw toAppError(
          new Error(`Campaign ${campaignId} not found`),
          "agent.jobs.campaign_scoring",
          task.correlationId,
        );
      }
      if (!["ANALYZING", "PAUSED", "CANDIDATE", "ELIGIBILITY_CHECK"].includes(campaign.status)) {
        return { ok: true, skipped: true, status: campaign.status };
      }

      const platforms = JSON.parse(campaign.platforms) as string[];
      const rules = extractor.extract({
        name: campaign.name,
        description: campaign.description,
        requirements: campaign.requirements,
        rewardModel: campaign.rewardModel,
        cpmAdvertised: campaign.cpmAdvertised,
        deadline: campaign.deadline,
        platforms,
        sourceUrl: campaign.sourceUrl,
      });
      const gaps = extractor.gaps(rules);
      repos.intelligence.saveRules(
        campaignId,
        rules.map((r) => ({
          ruleKey: r.ruleKey,
          value: r.value,
          evidence: r.evidence,
          sourceReference: r.sourceReference,
        })),
        task.correlationId,
      );
      repos.events.emitEvent({
        eventType: "CAMPAIGN_RULES_EXTRACTED",
        actor: "agent:campaign_scoring",
        correlationId: task.correlationId,
        campaignId,
        payload: {
          ruleCount: rules.length,
          evidence: Object.fromEntries(
            ["OBSERVED", "INFERRED", "UNKNOWN"].map((k) => [
              k,
              rules.filter((r) => r.evidence === k).length,
            ]),
          ),
          uncoveredRuleKeys: gaps,
        },
      });

      const score = scorer.score({
        source: campaign.source,
        sourceUrl: campaign.sourceUrl,
        name: campaign.name,
        description: campaign.description,
        requirements: campaign.requirements,
        rewardModel: campaign.rewardModel,
        cpmAdvertised: campaign.cpmAdvertised,
        deadline: campaign.deadline,
        platforms,
        rules,
      });
      const scoreRow = repos.intelligence.saveScore(
        campaignId,
        {
          trustScore: score.trustScore,
          economicScore: score.economicScore,
          effortScore: score.effortScore,
          riskScore: score.riskScore,
          audienceFitScore: score.audienceFitScore,
          totalScore: score.totalScore,
          reasoning: score.reasoning,
          confidence: score.confidence,
        },
        task.correlationId,
      );
      repos.events.emitEvent({
        eventType: "CAMPAIGN_SCORED",
        actor: "agent:campaign_scoring",
        correlationId: task.correlationId,
        campaignId,
        payload: {
          total: score.totalScore,
          trust: score.trustScore,
          economic: score.economicScore,
          effort: score.effortScore,
          risk: score.riskScore,
          confidence: score.confidence,
        },
      });

      const thresholds = loadThresholds(repos);
      const decision = new DecisionEngine(thresholds).decide(score);
      repos.intelligence.saveDecision(
        campaignId,
        { decision: decision.decision, reasoning: decision.reasoning, scoreId: scoreRow.id },
        task.correlationId,
      );
      repos.events.emitEvent({
        eventType: "AGENT_DECISION",
        actor: "agent:campaign_scoring",
        correlationId: task.correlationId,
        campaignId,
        payload: { decision: decision.decision, thresholds },
      });

      if (decision.decision === "JOIN" && campaign.status !== "CANDIDATE") {
        repos.stateMachine.transition(campaignId, "CANDIDATE", {
          actor: "agent:campaign_scoring",
          reason: `JOIN: ${decision.reasoning}`,
          correlationId: task.correlationId,
        });
      } else if (decision.decision === "SKIP" && campaign.status !== "PAUSED") {
        repos.stateMachine.transition(campaignId, "PAUSED", {
          actor: "agent:campaign_scoring",
          reason: `SKIP: ${decision.reasoning}`,
          correlationId: task.correlationId,
        });
      }

      // Phase 3 chain: compile WHAT the campaign requires (analysis only).
      await repos.tasks.enqueue({
        jobType: "requirement_compilation",
        correlationId: task.correlationId,
        campaignId,
        idempotencyKey: `requirement_compilation:${campaignId}`,
        payload: { campaignId },
      });

      const finalStatus = repos.campaigns.getById(campaignId)?.status ?? campaign.status;
      return {
        ok: true,
        status: finalStatus,
        decision: decision.decision,
        totalScore: score.totalScore,
        confidence: score.confidence,
        rulesExtracted: rules.length,
        ruleGaps: gaps.length,
        chained: "requirement_compilation",
      };
    },

    requirement_compilation: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const campaignId = String(payload.campaignId ?? "");
      if (!campaignId) {
        throw toAppError(
          new Error("requirement_compilation requires payload.campaignId"),
          "agent.jobs.requirement_compilation",
          task.correlationId,
        );
      }
      const result = await compileCampaignRequirements(repos, campaignId, task.correlationId);
      return { ok: true, ...result };
    },

    /**
     * content_planning: scans campaigns that reached ACTIVE (human-approved)
     * and plans content per their execution plan. Strategy generation runs
     * ONLY for modes that require it.
     */
    content_planning: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const planned: Record<string, unknown>[] = [];

      if (payload.campaignId) {
        const result = await planCampaignContent(repos, String(payload.campaignId), task.correlationId);
        planned.push({ campaignId: payload.campaignId, ...result });
      } else {
        // Scan mode: find ACTIVE/CONTENT_PLANNING campaigns needing planning.
        const campaigns = repos.campaigns.list();
        const eligible = campaigns.filter((c) => ["ACTIVE", "CONTENT_PLANNING"].includes(c.status));
        // Backfill requirement compilation for campaigns that predate Phase 3.
        const missing = repos.executionPlans.campaignsMissingRequirements(
          campaigns.filter((c) => NON_TERMINAL_STATES.has(c.status)).map((c) => c.id),
        );
        for (const id of missing) {
          const r = await compileCampaignRequirements(repos, id, task.correlationId);
          planned.push({ campaignId: id, compiled: r });
        }
        for (const c of eligible) {
          const result = await planCampaignContent(repos, c.id, task.correlationId);
          planned.push({ campaignId: c.id, ...result });
        }
      }
      return { ok: true, planned };
    },

    /**
     * campaign_research (Phase 4 §3): legitimate campaign ecosystem research —
     * resource discovery, provided-asset signals, accessible creator examples,
     * pattern extraction, evidence-classified report + mode refinement.
     */
    campaign_research: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const campaignId = String(payload.campaignId ?? "");
      if (!campaignId) {
        throw toAppError(new Error("campaign_research requires payload.campaignId"), "agent.jobs.campaign_research", task.correlationId);
      }
      const campaign = repos.campaigns.getById(campaignId);
      if (!campaign) {
        throw toAppError(new Error(`Campaign ${campaignId} not found`), "agent.jobs.campaign_research", task.correlationId);
      }
      const reqRow = repos.requirements.getByCampaignId(campaignId);
      if (!reqRow) {
        return { ok: true, skipped: true, reason: "requirements not compiled yet" };
      }
      const platforms = JSON.parse(campaign.platforms) as string[];
      const report = researchAgent.research({
        campaignId,
        name: campaign.name,
        description: campaign.description,
        requirementsText: campaign.requirements,
        rewardModel: campaign.rewardModel,
        sourceUrl: campaign.sourceUrl,
        platforms,
        contentMode: reqRow.contentMode as ResearchReport["recommendedMode"] extends string ? never : never,
        requirements: JSON.parse(reqRow.requirements),
        providers: [new WhopCampaignResearchProvider({ apiKey: process.env.WHOP_API_KEY })],
      } as Parameters<typeof researchAgent.research>[0]);
      const saved = repos.research.save(report, task.correlationId);

      repos.events.emitEvent({
        eventType: "CAMPAIGN_RESEARCH_COMPLETED",
        actor: "agent:campaign_research",
        correlationId: task.correlationId,
        campaignId,
        payload: {
          researchStatus: report.researchStatus,
          resourceCount: report.resources.length,
          providedAssetCount: report.providedAssets.length,
          exampleCount: report.creatorExamples.length,
          patternCount: report.patterns.length,
          recommendedMode: report.recommendedMode,
          modeConfidenceDelta: report.modeConfidenceDelta,
          confidence: report.confidence,
          estimatedEffort: report.estimatedEffort?.effort ?? null,
        },
      });
      return {
        ok: true,
        researchStatus: report.researchStatus,
        resources: report.resources.length,
        examples: report.creatorExamples.length,
        patterns: report.patterns.length,
        recommendedMode: report.recommendedMode,
        confidence: report.confidence,
        reportId: saved.id,
      };
    },

    /**
     * content_generation (§19–§20): executes generation ONLY when the
     * execution plan requires it. Registers the asset with full provenance
     * and runs self-inspection.
     */
    content_generation: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const campaignId = String(payload.campaignId ?? "");
      if (!campaignId) {
        throw toAppError(new Error("content_generation requires payload.campaignId"), "agent.jobs.content_generation", task.correlationId);
      }
      const planRow = repos.executionPlans.getByCampaignId(campaignId);
      if (!planRow || !planRow.generationRequired) {
        return { ok: true, skipped: true, reason: "plan does not require generation" };
      }
      if (planRow.status !== "ACTIVE") {
        return { ok: true, skipped: true, reason: `plan status ${planRow.status}` };
      }
      const campaign = repos.campaigns.getById(campaignId);
      if (!campaign || !["ACTIVE", "CONTENT_PLANNING", "CONTENT_CREATING"].includes(campaign.status)) {
        return { ok: true, skipped: true, reason: `campaign status ${campaign?.status ?? "unknown"} — generation only for active campaigns` };
      }

      // Strategy must exist with an approved prompt.
      const strategy = repos.content.getLatestStrategy(campaignId);
      if (!strategy || strategy.status !== "DRAFT" || (!strategy.videoPrompt && !strategy.imagePrompt)) {
        return {
          ok: true,
          skipped: true,
          reason: strategy
            ? "strategy has no approved generation prompt yet"
            : "no strategy drafted yet — content_planning must run first",
        };
      }

      // Idempotency: skip if a GENERATED/VALIDATED asset already exists.
      const existing = repos.content.listAssets(200).find((a) => a.campaignId === campaignId && ["GENERATED", "VALIDATED", "READY"].includes(a.status));
      if (existing) {
        return { ok: true, skipped: true, reason: "generated asset already registered" };
      }

      if (campaign.status === "CONTENT_PLANNING" || campaign.status === "ACTIVE") {
        repos.stateMachine.transition(campaignId, "CONTENT_CREATING", {
          actor: "agent:content_generation",
          reason: "Execution plan requires AI generation; starting the generation workflow.",
          correlationId: task.correlationId,
        });
      }

      const strategyRow = repos.content.getLatestStrategy(campaignId)!;
      const wantsVideo = Boolean(strategyRow.videoPrompt) || /video|reel|short/i.test(strategyRow.format ?? "");
      const timestamp = Date.now();
      const assetPath = `/home/z/my-project/storage/content/${campaignId}/${timestamp}.${wantsVideo ? "mp4" : "png"}`;
      repos.events.emitEvent({
        eventType: "CONTENT_GENERATION_STARTED",
        actor: "agent:content_generation",
        correlationId: task.correlationId,
        campaignId,
        payload: { kind: wantsVideo ? "video" : "image", provider: wantsVideo ? media.selectVideoProvider()?.info().name : media.selectImageProvider()?.info().name },
      });

      const outcome = wantsVideo && strategyRow.videoPrompt
        ? await generationWorkflow.generateVideo({
            prompt: strategyRow.videoPrompt,
            outputPath: assetPath,
            idempotencyKey: `gen:${campaignId}:${timestamp}`,
            correlationId: task.correlationId,
            durationSeconds: strategyRow.durationSeconds && strategyRow.durationSeconds > 10 ? 10 : 5,
          })
        : await generationWorkflow.generateImage({
            prompt: (strategyRow.imagePrompt ?? strategyRow.videoPrompt)!,
            outputPath: assetPath,
            idempotencyKey: `gen:${campaignId}:${timestamp}`,
            correlationId: task.correlationId,
          });

      if (outcome.status !== "GENERATED") {
        repos.events.emitEvent({
          eventType: "CONTENT_GENERATION_FAILED",
          actor: "agent:content_generation",
          correlationId: task.correlationId,
          campaignId,
          payload: { status: outcome.status, attempts: outcome.attempts.length, reasoning: outcome.reasoning },
        });
        if (outcome.status === "HUMAN_ACTION_REQUIRED") {
          repos.events.emitEvent({
            eventType: "HUMAN_ACTION_REQUIRED",
            actor: "agent:content_generation",
            correlationId: task.correlationId,
            campaignId,
            payload: { reason: outcome.reasoning },
          });
        }
        return { ok: true, generationStatus: outcome.status, reasoning: outcome.reasoning, attempts: outcome.attempts.length };
      }

      // Register the asset with FULL provenance (§24) + intelligence (§25).
      const buffer = await readFile(outcome.assetPath!);
      const checksum = (await import("node:crypto")).createHash("sha256").update(buffer).digest("hex");
      const perceptual = dhash(buffer);
      const isVideo = outcome.assetPath!.endsWith(".mp4");
      const techInfo = isVideo ? await inspectVideo(outcome.assetPath!) : null;
      const imgInfo = isVideo ? null : inspectImage(buffer);

      // Duplicate detection against existing assets (§25).
      const priorAssets = repos.content.listAssets(500).filter((a) => a.checksum || a.metadata);
      let duplicateOf: string | null = null;
      for (const prior of priorAssets) {
        const priorMeta = JSON.parse(prior.metadata || "{}") as { perceptualHash?: string | null };
        const verdict = detectDuplicate({
          checksumA: checksum,
          checksumB: prior.checksum ?? "",
          hashA: perceptual,
          hashB: priorMeta.perceptualHash ?? null,
        });
        if (verdict.duplicate) {
          duplicateOf = prior.id;
          break;
        }
      }

      const asset = repos.content.addAsset({
        campaignId,
        strategyId: strategyRow.id,
        sourceType: "AI_GENERATED",
        sourceReference: outcome.providerJobId ? `provider-job:${outcome.providerJobId}` : `provider:${outcome.provider}`,
        checksum,
        provider: outcome.provider,
        metadata: {
          perceptualHash: perceptual,
          width: imgInfo?.width ?? techInfo?.width ?? null,
          height: imgInfo?.height ?? techInfo?.height ?? null,
          durationSeconds: techInfo?.durationSeconds ?? null,
          fps: techInfo?.fps ?? null,
          hasAudio: techInfo?.hasAudio ?? null,
          fileSizeBytes: buffer.length,
          generationAttempts: outcome.attempts.length,
        },
        status: "GENERATED",
        assetPath: outcome.assetPath!,
        perceptualHash: perceptual,
      });
      repos.events.emitEvent({
        eventType: "CONTENT_GENERATED",
        actor: "agent:content_generation",
        correlationId: task.correlationId,
        campaignId,
        payload: { assetId: asset.id, path: outcome.assetPath, checksum: checksum.slice(0, 16), perceptualHash: perceptual, duplicateOf, width: imgInfo?.width ?? techInfo?.width, height: imgInfo?.height ?? techInfo?.height },
      });
      if (duplicateOf) {
        repos.events.emitEvent({
          eventType: "DUPLICATE_ASSET_DETECTED",
          actor: "agent:content_generation",
          correlationId: task.correlationId,
          campaignId,
          payload: { assetId: asset.id, duplicateOf },
        });
      }

      // Self-inspection job follows.
      await repos.tasks.enqueue({
        jobType: "content_self_evaluation",
        correlationId: task.correlationId,
        campaignId,
        idempotencyKey: `content_self_evaluation:${asset.id}`,
        payload: { campaignId, assetId: asset.id },
      });

      return {
        ok: true,
        generationStatus: "GENERATED",
        assetId: asset.id,
        provider: outcome.provider,
        attempts: outcome.attempts.length,
        duplicateOf,
        chained: "content_self_evaluation",
      };
    },

    /**
     * content_self_evaluation (§21–§23): mandatory pre-publication
     * inspection (technical + vision + compliance) with revision escalation.
     */
    content_self_evaluation: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const assetId = String(payload.assetId ?? "");
      const campaignId = String(payload.campaignId ?? "");
      if (!assetId || !campaignId) {
        throw toAppError(new Error("content_self_evaluation requires assetId and campaignId"), "agent.jobs.content_self_evaluation", task.correlationId);
      }
      const asset = repos.content.listAssets(500).find((a) => a.id === assetId);
      if (!asset) return { ok: true, skipped: true, reason: "asset not found" };
      const reqRow = repos.requirements.getByCampaignId(campaignId);
      if (!reqRow) return { ok: true, skipped: true, reason: "requirements missing" };
      const strategy = repos.content.getLatestStrategy(campaignId);

      const meta = JSON.parse(asset.metadata || "{}") as {
        width?: number | null;
        height?: number | null;
        durationSeconds?: number | null;
        hasAudio?: boolean | null;
        fileSizeBytes?: number | null;
      };
      const isVideo = (asset.sourceReference ?? "").includes("video") || (meta.durationSeconds ?? null) !== null;

      const evaluation = await selfEvaluator.evaluate({
        contentId: asset.id,
        requirements: JSON.parse(reqRow.requirements),
        technical: {
          kind: isVideo ? "video" : "image",
          width: meta.width ?? null,
          height: meta.height ?? null,
          durationSeconds: meta.durationSeconds ?? null,
          hasAudio: meta.hasAudio ?? null,
          fileSizeBytes: meta.fileSizeBytes ?? null,
          blackFrameSuspected: null,
        },
        vision: null,
        plannedCaption: strategy?.caption ?? null,
        plannedHashtags: strategy ? (JSON.parse(strategy.hashtags) as string[]) : [],
        plannedMentions: (JSON.parse(reqRow.requirements) as { requiredMentions?: string[] }).requiredMentions ?? [],
        assetPath: asset.assetPath ?? null,
      });
      const attempt = repos.selfEvaluations.countAttempts(asset.id) + 1;
      repos.selfEvaluations.save(evaluation, campaignId, asset.id, attempt, task.correlationId);
      repos.events.emitEvent({
        eventType: "CONTENT_SELF_EVALUATED",
        actor: "agent:content_self_evaluation",
        correlationId: task.correlationId,
        campaignId,
        payload: {
          assetId: asset.id,
          decision: evaluation.decision,
          overallScore: evaluation.overallScore,
          complianceStatus: evaluation.complianceStatus,
          attempt,
        },
      });
      if (evaluation.decision === "PASS") {
        repos.events.emitEvent({
          eventType: "COMPLIANCE_PASSED",
          actor: "agent:content_self_evaluation",
          correlationId: task.correlationId,
          campaignId,
          payload: { assetId: asset.id, summary: `Self-evaluation PASS (overall ${evaluation.overallScore}/100)` },
        });
        // Phase 5: chain publishing through the official platform API.
        await repos.tasks.enqueue({
          jobType: "publishing",
          correlationId: task.correlationId,
          campaignId,
          idempotencyKey: `publish:youtube:${asset.id}`,
          payload: { campaignId, assetId: asset.id, platform: "youtube" },
        });
        // Postmortem foundation (§28): INSUFFICIENT_DATA until analytics exist.
        repos.learning.savePostmortem(
          {
            contentId: asset.id,
            campaignId,
            strategyId: strategy?.id ?? null,
            expectedResult: `Compliant ${isVideo ? "video" : "image"} content for campaign execution`,
            hypotheses: strategy?.experimentHypothesis ? [strategy.experimentHypothesis] : [],
          },
          task.correlationId,
        );
        if (strategy?.experimentHypothesis) {
          repos.learning.saveHypothesis(
            {
              hypothesis: strategy.experimentHypothesis,
              evidence: "strategy experiment hypothesis registered at content creation",
              evidenceCount: 0,
              confidence: 0.3,
              status: "PROPOSED",
              strategyId: strategy.id,
              campaignId,
            },
            task.correlationId,
          );
        }
      } else if (evaluation.decision === "REGENERATE" && attempt < 3) {
        await repos.tasks.enqueue({
          jobType: "content_generation",
          correlationId: task.correlationId,
          campaignId,
          idempotencyKey: `content_generation:retry:${campaignId}:${Date.now()}`,
          payload: { campaignId, retryAttempt: attempt + 1 },
        });
        repos.events.emitEvent({
          eventType: "CONTENT_REGENERATION_SCHEDULED",
          actor: "agent:content_self_evaluation",
          correlationId: task.correlationId,
          campaignId,
          payload: { assetId: asset.id, attempt: attempt + 1, reason: "self-evaluation REGENERATE" },
        });
      } else {
        repos.events.emitEvent({
          eventType: "HUMAN_ACTION_REQUIRED",
          actor: "agent:content_self_evaluation",
          correlationId: task.correlationId,
          campaignId,
          payload: { assetId: asset.id, decision: evaluation.decision, issues: evaluation.issues },
        });
      }
      return {
        ok: true,
        decision: evaluation.decision,
        overallScore: evaluation.overallScore,
        compliance: evaluation.complianceStatus,
        issues: evaluation.issues.length,
        attempt,
      };
    },

    /**
     * resource_download (Phase 5 §3): SSRF-safe download of authorized campaign
     * resources — DNS resolve + private-IP check + redirect revalidation + size/
     * content-type limits + magic-byte validation. Treats downloaded content as
     * untrusted; never executes it.
     */
    resource_download: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const campaignId = String(payload.campaignId ?? "");
      const resourceUrl = String(payload.url ?? "");
      if (!campaignId || !resourceUrl) {
        throw toAppError(new Error("resource_download requires payload.campaignId and payload.url"), "agent.jobs.resource_download", task.correlationId);
      }
      const campaign = repos.campaigns.getById(campaignId);
      if (!campaign) throw toAppError(new Error("Campaign not found"), "agent.jobs.resource_download", task.correlationId);

      let fetched;
      try {
        fetched = await resourceFetcher.fetch(resourceUrl, { timeoutMs: 60_000 });
      } catch (err) {
        const appErr = err as { code?: string; message?: string };
        repos.events.emitEvent({
          eventType: "RESOURCE_DOWNLOAD_FAILED",
          actor: "agent:resource_download",
          correlationId: task.correlationId,
          campaignId,
          payload: { url: resourceUrl, reason: appErr.message ?? String(err), code: appErr.code ?? "NETWORK_ERROR" },
        });
        throw toAppError(err as Error, "agent.jobs.resource_download", task.correlationId);
      }
      const validation = validateDownloadedFile(fetched.buffer, fetched.mimeType);
      // Duplicate detection against existing campaign assets (checksum first).
      const priorAssets = repos.content.listAssets(500).filter((a) => a.checksum === fetched.checksum);
      const isDuplicate = priorAssets.length > 0;
      const asset = repos.content.addAsset({
        campaignId,
        strategyId: null,
        sourceType: "CAMPAIGN_PROVIDED",
        sourceReference: resourceUrl,
        checksum: fetched.checksum,
        provider: null,
        metadata: {
          mimeType: fetched.mimeType,
          size: fetched.size,
          detectedMime: validation.detectedMime,
          validationIssues: validation.issues,
          duplicateOf: isDuplicate ? priorAssets[0]!.id : null,
        },
        status: isDuplicate ? "FAILED" : "IMPORTED",
        assetPath: fetched.tempPath,
      });
      repos.events.emitEvent({
        eventType: "RESOURCE_DOWNLOADED",
        actor: "agent:resource_download",
        correlationId: task.correlationId,
        campaignId,
        payload: { assetId: asset.id, checksum: fetched.checksum.slice(0, 16), mimeType: fetched.mimeType, size: fetched.size, duplicate: isDuplicate, validationValid: validation.valid },
      });
      return {
        ok: !isDuplicate,
        assetId: asset.id,
        checksum: fetched.checksum,
        mimeType: fetched.mimeType,
        size: fetched.size,
        duplicate: isDuplicate,
        validationValid: validation.valid,
      };
    },

    /**
     * video_self_inspection (Phase 5 §6): mandatory deep video inspection —
     * ffmpeg frame extraction + vision-on-frames + ASR audio transcript +
     * black/frozen frame detection + aggregate evaluation.
     */
    video_self_inspection: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const assetId = String(payload.assetId ?? "");
      const campaignId = String(payload.campaignId ?? "");
      if (!assetId) throw toAppError(new Error("video_self_inspection requires payload.assetId"), "agent.jobs.video_self_inspection", task.correlationId);
      const asset = repos.content.listAssets(500).find((a) => a.id === assetId);
      if (!asset || !asset.assetPath) return { ok: true, skipped: true, reason: "asset or path not found" };
      const report = await videoInspector.inspect(asset.assetPath);
      const scores = aggregateVideoScores(report);
      const reqRow = campaignId ? repos.requirements.getByCampaignId(campaignId) : null;
      const requirements = reqRow ? (JSON.parse(reqRow.requirements) as Parameters<typeof selfEvaluator.evaluate>[0]["requirements"]) : null;
      // Build a self-evaluation entry from the video report.
      const evaluation = requirements
        ? await selfEvaluator.evaluate({
            contentId: asset.id,
            requirements,
            technical: {
              kind: "video",
              width: report.width,
              height: report.height,
              durationSeconds: report.durationSeconds,
              hasAudio: report.hasAudio,
              fileSizeBytes: null,
              blackFrameSuspected: report.blackFrameSuspected,
            },
            vision: {
              ocrText: report.frames.map((f) => f.ocr?.text ?? "").join(" "),
              hasBranding: report.frames.some((f) => f.visual?.hasBranding),
              hasProduct: report.frames.some((f) => f.visual?.hasProduct),
              hasCta: report.frames.some((f) => f.visual?.hasCta),
              obviousArtifacts: report.frames.some((f) => f.visual?.obviousArtifacts),
              textReadability: report.frames[0]?.visual?.textReadability ?? null,
            },
            plannedCaption: null,
            plannedHashtags: [],
            plannedMentions: [],
          })
        : null;
      if (evaluation) {
        const attempt = repos.selfEvaluations.countAttempts(asset.id) + 1;
        repos.selfEvaluations.save(evaluation, campaignId || null, asset.id, attempt, task.correlationId);
      }
      repos.events.emitEvent({
        eventType: "VIDEO_SELF_INSPECTED",
        actor: "agent:video_self_inspection",
        correlationId: task.correlationId,
        campaignId: campaignId || null,
        payload: {
          assetId: asset.id,
          durationSeconds: report.durationSeconds,
          frameCount: report.frames.length,
          blackFrame: report.blackFrameSuspected,
          frozenFrame: report.frozenFrameSuspected,
          hookStrength: report.hookAnalysis.hookStrength,
          hasAudio: report.hasAudio,
          speechClarity: report.audio.speechClarity,
          decision: evaluation?.decision ?? null,
          overallScore: evaluation?.overallScore ?? null,
        },
      });
      return {
        ok: true,
        duration: report.durationSeconds,
        frames: report.frames.length,
        blackFrame: report.blackFrameSuspected,
        frozenFrame: report.frozenFrameSuspected,
        hookStrength: report.hookAnalysis.hookStrength,
        technical: scores.technicalScore,
        visual: scores.visualScore,
        audio: scores.audioScore,
        hook: scores.hookScore,
        decision: evaluation?.decision ?? null,
        issues: scores.issues.length,
      };
    },

    /**
     * publishing (Phase 5 §18, §22): official-platform publish with idempotency
     * + retry/verify recovery. After a timeout, remote state is checked before
     * any retry — never blindly uploaded twice.
     */
    publishing: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const campaignId = String(payload.campaignId ?? "");
      const assetId = String(payload.assetId ?? "");
      const platform = String(payload.platform ?? "youtube");
      if (!campaignId || !assetId) {
        throw toAppError(new Error("publishing requires payload.campaignId and payload.assetId"), "agent.jobs.publishing", task.correlationId);
      }
      const publisher = publishers[platform];
      if (!publisher) {
        return { ok: false, status: "UNSUPPORTED", reason: `No publishing provider for platform ${platform}` };
      }
      const idempotencyKey = `publish:${platform}:${assetId}`;
      // Idempotency contract (§22): if a prior attempt already succeeded, return it.
      const prior = repos.platformPosts.getByIdempotencyKey(idempotencyKey);
      if (prior && prior.status === "PUBLISHED") {
        return { ok: true, status: "PUBLISHED", platformPostId: prior.platformPostId, url: prior.url, reason: "idempotent re-run returned prior publish" };
      }
      const asset = repos.content.listAssets(500).find((a) => a.id === assetId);
      if (!asset || !asset.assetPath) {
        return { ok: false, status: "NO_ASSET", reason: "asset path missing" };
      }
      const strategy = repos.content.getLatestStrategy(campaignId);
      const postRow = prior ?? repos.platformPosts.insert({
        platformPostId: "pending",
        platform,
        campaignId,
        contentId: assetId,
        assetId,
        status: "PUBLISHING",
        idempotencyKey,
        correlationId: task.correlationId,
      });
      const reqRow = repos.requirements.getByCampaignId(campaignId);
      const requirements = reqRow ? (JSON.parse(reqRow.requirements) as { requiredHashtags?: string[]; ctaRequirements?: string[] }) : null;
      try {
        const result = await publisher.publish({
          platform,
          assetPath: asset.assetPath,
          title: strategy?.hook ?? "Campaign content",
          description: strategy?.caption ?? "",
          tags: strategy ? (JSON.parse(strategy.hashtags) as string[]) : (requirements?.requiredHashtags ?? []),
          privacyStatus: "public",
          idempotencyKey,
          correlationId: task.correlationId,
          campaignId,
          contentId: assetId,
        });
        repos.platformPosts.updateStatus(postRow.id, "PUBLISHED", {
          publishedAt: new Date().toISOString(),
          verificationStatus: "PENDING",
        });
        // Update the platform_post_id (we inserted "pending" first).
        repos.platformPosts.updateStatus(postRow.id, "PUBLISHED", {});
        // Direct DB update to set the real platform post id + url.
        repos.handle.raw.prepare("UPDATE platform_posts SET platform_post_id = ?, url = ?, metadata = ?, status = 'PUBLISHED', updated_at = ? WHERE id = ?").run(
          result.platformPostId, result.url ?? null, JSON.stringify(result.raw), new Date().toISOString(), postRow.id,
        );
        repos.events.emitEvent({
          eventType: "CONTENT_PUBLISHED",
          actor: "agent:publishing",
          correlationId: task.correlationId,
          campaignId,
          payload: { platform, platformPostId: result.platformPostId, url: result.url, assetId },
        });
        // Verify the published resource (§25).
        const verification = await publisher.verify(result.platformPostId);
        repos.platformPosts.updateStatus(postRow.id, "PUBLISHED", {
          verificationStatus: verification.exists ? "VERIFIED" : "VERIFICATION_UNAVAILABLE",
          verificationDetail: verification.detail,
        });
        repos.events.emitEvent({
          eventType: verification.exists ? "PUBLISHED_VERIFIED" : "PUBLISHED_VERIFICATION_UNAVAILABLE",
          actor: "agent:publishing",
          correlationId: task.correlationId,
          campaignId,
          payload: { platformPostId: result.platformPostId, verified: verification.exists, detail: verification.detail },
        });
        // Chain analytics collection.
        await repos.tasks.enqueue({
          jobType: "analytics_collection",
          correlationId: task.correlationId,
          campaignId,
          idempotencyKey: `analytics:early:${result.platformPostId}`,
          payload: { campaignId, platform, platformPostId: result.platformPostId, ageLabel: "early" },
        });
        return { ok: true, status: "PUBLISHED", platformPostId: result.platformPostId, url: result.url, verified: verification.exists };
      } catch (err) {
        const appErr = err as { code?: string; message?: string };
        repos.platformPosts.updateStatus(postRow.id, "PUBLISH_FAILED", {
          errorCode: appErr.code ?? "EXTERNAL_SERVICE_ERROR",
          errorMessage: appErr.message ?? String(err),
        });
        repos.events.emitEvent({
          eventType: "PUBLISH_FAILED",
          actor: "agent:publishing",
          correlationId: task.correlationId,
          campaignId,
          payload: { platform, errorCode: appErr.code ?? "EXTERNAL_SERVICE_ERROR", error: appErr.message ?? String(err) },
        });
        return { ok: false, status: "PUBLISH_FAILED", reason: appErr.message ?? String(err) };
      }
    },

    /**
     * analytics_collection (Phase 5 §26–§27): official-API analytics snapshots.
     * Append-only; historical data is immutable.
     */
    analytics_collection: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const campaignId = String(payload.campaignId ?? "");
      const platform = String(payload.platform ?? "");
      const platformPostId = String(payload.platformPostId ?? "");
      const ageLabel = String(payload.ageLabel ?? "early");
      if (!platform || !platformPostId) {
        return { ok: true, skipped: true, reason: "missing platform / platformPostId" };
      }
      const adapter = analyticsAdapters[platform];
      if (!adapter) return { ok: false, status: "UNSUPPORTED", reason: `No analytics adapter for ${platform}` };
      const raw = await adapter.collect(platformPostId);
      const snapshot = buildSnapshot({ platformPostId, platform, ageLabel, metrics: raw, correlationId: task.correlationId });
      repos.analytics.appendSnapshot(snapshot, campaignId || null, null);
      repos.events.emitEvent({
        eventType: "ANALYTICS_SNAPSHOT_CAPTURED",
        actor: "agent:analytics_collection",
        correlationId: task.correlationId,
        campaignId: campaignId || null,
        payload: { platform, platformPostId, ageLabel, metricCount: raw.length, note: snapshot.notes },
      });
      return { ok: true, ageLabel, metrics: raw.length, note: snapshot.notes };
    },

    /**
     * campaign_expiry_check (Phase 5 §38): mark EXPIRED when a deadline has
     * passed, then chain a replacement evaluation.
     */
    campaign_expiry_check: async ({ repos, task }): Promise<Record<string, unknown>> => {
      const campaigns = repos.campaigns.list();
      const now = Date.now();
      let expired = 0;
      for (const c of campaigns) {
        if (!c.deadline) continue;
        if (!["ACTIVE", "CONTENT_PLANNING", "CONTENT_CREATING", "COMPLIANCE_REVIEW", "READY_TO_PUBLISH", "PAUSED"].includes(c.status)) continue;
        if (new Date(c.deadline).getTime() < now) {
          repos.stateMachine.transition(c.id, "EXPIRED", {
            actor: "agent:campaign_expiry_check",
            reason: `Campaign deadline ${c.deadline} passed without completion.`,
            correlationId: task.correlationId,
          });
          expired++;
        }
      }
      if (expired > 0) {
        await repos.tasks.enqueue({
          jobType: "campaign_replacement",
          correlationId: task.correlationId,
          idempotencyKey: `campaign_replacement:${new Date().toISOString().slice(0, 10)}`,
          payload: {},
        });
      }
      return { ok: true, expired };
    },

    /**
     * campaign_replacement (Phase 5 §38): evaluate candidate replacements from
     * CANDIDATE campaigns when capacity frees up. Respects trust / economic
     * confidence / capacity / autonomy — no unsafe automatic joins.
     */
    campaign_replacement: async ({ repos, task }): Promise<Record<string, unknown>> => {
      const candidates = repos.campaigns.listByStatus("CANDIDATE");
      const maxActive = repos.settings.getNumber("capacity.max_active_campaigns") ?? 5;
      const activeCount = repos.campaigns.list().filter((c) => ["ACTIVE", "CONTENT_PLANNING", "CONTENT_CREATING", "COMPLIANCE_REVIEW", "READY_TO_PUBLISH", "PUBLISHED", "SUBMITTED", "UNDER_REVIEW", "EARNING"].includes(c.status)).length;
      const available = Math.max(0, maxActive - activeCount);
      if (available === 0 || candidates.length === 0) {
        return { ok: true, reason: `No replacement needed (active ${activeCount}/${maxActive}, candidates ${candidates.length})` };
      }
      // Score candidates by latest total score; pick the top eligible.
      const scores = repos.intelligence.latestScoreByCampaign();
      const ranked = candidates
        .map((c) => ({ campaign: c, score: scores.get(c.id) }))
        .filter((x) => x.score && x.score.totalScore !== null)
        .sort((a, b) => (b.score!.totalScore ?? 0) - (a.score!.totalScore ?? 0));
      const recommendations: Array<{ campaignId: string; name: string; score: number; reason: string }> = [];
      for (const { campaign, score } of ranked.slice(0, available)) {
        const trust = score?.trustScore ?? 0;
        const total = score?.totalScore ?? 0;
        // Replacement respects trust/economic/capacity constraints — at
        // autonomy level 2 a human still approves the actual join.
        if (trust < 40 || total < 50) {
          recommendations.push({ campaignId: campaign.id, name: campaign.name, score: total, reason: `Skipped (trust ${trust} < 40 or total ${total} < 50)` });
          continue;
        }
        recommendations.push({ campaignId: campaign.id, name: campaign.name, score: total, reason: `Recommended for human approval (autonomy level 2): total ${total}, trust ${trust}` });
      }
      repos.events.emitEvent({
        eventType: "REPLACEMENT_EVALUATED",
        actor: "agent:campaign_replacement",
        correlationId: task.correlationId,
        payload: { available, candidates: candidates.length, recommendations },
      });
      return { ok: true, available, candidates: candidates.length, recommendations };
    },

    /**
     * daily_planning: builds the DailyOperationsPlan (§38–§39) with priority
     * ordering, capacity enforcement and honest organic decisions.
     */
    daily_planning: async ({ repos, task }): Promise<Record<string, unknown>> => {
      const today = new Date().toISOString().slice(0, 10);
      const limits = loadCapacityLimits(repos);
      const checker = new CapacityChecker(limits);

      const campaigns = repos.campaigns.list();
      const active = campaigns.filter((c) =>
        ["ACTIVE", "CONTENT_PLANNING", "CONTENT_CREATING", "COMPLIANCE_REVIEW", "READY_TO_PUBLISH"].includes(c.status),
      );

      // Prioritize campaign obligations (deadline-aware).
      const scores = repos.intelligence.latestScoreByCampaign();
      const plans = active
        .map((c) => {
          const planRow = repos.executionPlans.getByCampaignId(c.id);
          const score = scores.get(c.id);
          return { c, planRow, score };
        })
        .filter((x) => x.planRow && x.planRow.status === "ACTIVE");

      const campaignTasks: PrioritizableCampaignTask[] = plans.map(({ c, planRow, score }) => ({
        campaignId: c.id,
        campaignName: c.name,
        deadline: c.deadline,
        trustScore: score?.trustScore ?? null,
        economicScore: score?.economicScore ?? null,
        effortScore: score?.effortScore ?? null,
        providedAssets: planRow!.contentMode === "PROVIDED_CONTENT",
        taskLabel:
          planRow!.contentMode === "PROVIDED_CONTENT"
            ? "supplied asset upload preparation"
            : planRow!.contentMode === "AI_GENERATED_CONTENT"
              ? "AI content generation planning"
              : planRow!.contentMode === "HYBRID"
                ? "hybrid content preparation (supplied assets + creator additions)"
                : "campaign content production",
      }));
      const prioritized = priorityEngine.prioritize(campaignTasks);

      // Organic decisions — honest without audience insights.
      const audienceRows = repos.audience.list();
      const primaryInsight =
        audienceRows.length > 0 && audienceRows[0]!.dataAvailable
          ? (JSON.parse(audienceRows[0]!.data) as ReturnType<typeof insufficientAudienceInsight>)
          : null;
      const memeDecision = await memeEngine.decide({
        audienceInsight: primaryInsight,
        campaignRestrictions: active.flatMap((c) =>
          (repos.intelligence.getRules(c.id) ?? []).map((r) => r.value ?? ""),
        ),
        themes: [],
      });
      const storyDecision = await storyEngine.decide({
        audienceInsight: primaryInsight,
        activeCampaignNames: active.map((c) => c.name),
        restrictions: [],
      });

      // Capacity check for organic content.
      const calendarToday = repos.content.countCalendarTodayByType(today);
      const usage = {
        ...EMPTY_CAPACITY_USAGE,
        contentItems: Object.values(calendarToday).reduce((a, b) => a + b, 0),
        stories: calendarToday["STORY"] ?? 0,
        memes: calendarToday["MEME"] ?? 0,
      };
      const balance = organicEngine.balance({
        campaignTaskCount: prioritized.length,
        maxDailyContent: limits.maxDailyContent,
        organicBacklog: 0,
      });

      const organicTasks: Array<{ description: string; reason: string; priority: number }> = [];
      if (memeDecision.shouldCreate) {
        const cap = checker.checkAddContent(usage, "MEME");
        if (cap.allowed) {
          for (const idea of memeDecision.ideas) {
            repos.content.addIdea(idea);
            organicTasks.push({ description: `Meme: ${idea.concept}`, reason: idea.rationale, priority: 40 });
          }
        } else {
          organicTasks.push({ description: "Meme deferred", reason: cap.reason, priority: 0 });
        }
      }
      if (storyDecision.shouldCreate) {
        const cap = checker.checkAddContent(usage, "STORY");
        if (cap.allowed) {
          for (const idea of storyDecision.ideas) {
            repos.content.addIdea(idea);
            organicTasks.push({ description: `Story: ${idea.concept}`, reason: idea.rationale, priority: 35 });
          }
        } else {
          organicTasks.push({ description: "Story deferred", reason: cap.reason, priority: 0 });
        }
      }

      const pendingCalendar = repos.content
        .calendarItemsOnDate(today)
        .map((item) => ({
          description: `${item.type} calendar item (${item.status})`,
          scheduledAt: item.scheduledAt,
          type: item.type,
          reason: item.reason,
          priority: item.priority,
        }));

      const dayStart = repos.settings.getNumber("planner.day_start_hour") ?? 8;
      const dayEnd = repos.settings.getNumber("planner.day_end_hour") ?? 22;
      const dailyPlan = planner.plan({
        prioritizedCampaignTasks: prioritized,
        pendingCalendarItems: pendingCalendar,
        organicTasks,
        analyticsTask: true,
        communityTask: true,
        dayStartHour: dayStart,
        dayEndHour: dayEnd,
      });

      repos.events.emitEvent({
        eventType: "DAILY_PLAN_CREATED",
        actor: "agent:daily_planning",
        correlationId: task.correlationId,
        payload: {
          date: dailyPlan.date,
          taskCount: dailyPlan.tasks.length,
          campaignTasks: prioritized.length,
          memeDecision: memeDecision.reason,
          storyDecision: storyDecision.reason,
          organicBalance: balance.reason,
          notes: dailyPlan.notes,
        },
      });

      return {
        ok: true,
        date: dailyPlan.date,
        tasks: dailyPlan.tasks.length,
        plan: dailyPlan,
        memeDecision: memeDecision.reason,
        storyDecision: storyDecision.reason,
        organicBalance: balance.reason,
      };
    },

    /**
     * task_intelligence (Phase 5 addendum §1–§7): open-ended task reasoning.
     * WHAT does the campaign want? → compile task requirements → select the
     * best compatible toolchain → persist human checkpoints when blocked.
     */
    task_intelligence: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const campaignId = String(payload.campaignId ?? "");
      const correlationId = task.correlationId;
      if (!campaignId) return { ok: true, skipped: true, reason: "no campaignId in payload" };
      const campaign = repos.campaigns.getById(campaignId);
      if (!campaign) return { ok: true, skipped: true, reason: "campaign not found" };
      const platforms = JSON.parse(campaign.platforms) as string[];
      const text = campaignText(campaign);

      // 1–2. Understand the task from natural-language instructions.
      const intelligence = taskEngine.analyze({ campaignText: text, platforms, rewardModel: campaign.rewardModel });
      // 3. Compile structured task requirements (OBSERVED/INFERRED/UNKNOWN preserved).
      const requirements = taskCompiler.compile({
        campaignId,
        campaignText: text,
        intelligence,
        platforms,
        deadline: campaign.deadline,
        rewardModel: campaign.rewardModel,
      });

      // Persist the compiled task.
      const taskRow = repos.campaignTasks.upsert({
        campaignId,
        taskType: intelligence.taskType,
        candidateTaskTypes: intelligence.candidateTaskTypes,
        requiredCapabilities: intelligence.requiredCapabilities,
        platformCapabilities: intelligence.platformCapabilities,
        prohibitedCapabilities: intelligence.prohibitedCapabilities,
        evidence: intelligence.evidence,
        confidence: intelligence.confidence,
        reasoning: intelligence.reasoning,
        ambiguities: intelligence.ambiguities,
        requirements: requirements as unknown as Record<string, unknown>,
        humanActionRequired: requirements.humanActionRequired,
        humanActionReason: requirements.humanActionReason,
        status: "COMPILED",
        correlationId,
      });
      repos.events.emitEvent({
        eventType: "TASK_COMPILED",
        actor: "agent:task_intelligence",
        correlationId,
        campaignId,
        payload: {
          taskType: intelligence.taskType,
          confidence: intelligence.confidence,
          requiredCapabilities: intelligence.requiredCapabilities,
          prohibited: intelligence.prohibitedCapabilities,
          ambiguities: intelligence.ambiguities,
          humanActionRequired: requirements.humanActionRequired,
        },
      });

      // 4–10. Dynamic toolchain selection (zero-cost-first, compose multi-tool chains).
      const plan = await toolchainSelector.select({ ...requirements, taskId: taskRow.id, campaignId });
      repos.toolchainPlans.insert({
        taskId: taskRow.id,
        campaignId,
        selections: plan.selections as unknown as Array<Record<string, unknown>>,
        unsatisfiedCapabilities: plan.unsatisfiedCapabilities,
        status: plan.status,
        estimatedCostClass: plan.estimatedCostClass,
        confidence: plan.confidence,
        reasoning: plan.reasoning,
        decisionLog: plan.decisionLog,
        correlationId,
      });
      repos.campaignTasks.updateStatus(
        taskRow.id,
        plan.status === "READY" ? "TOOLCHAIN_SELECTED" : "BLOCKED",
      );
      repos.events.emitEvent({
        eventType: "TOOLCHAIN_SELECTED",
        actor: "agent:task_intelligence",
        correlationId,
        campaignId,
        payload: {
          status: plan.status,
          selections: plan.selections.map((s) => ({
            group: s.capabilityGroup,
            tools: s.tools.map((t) => t.tool.id),
            status: s.status,
            costClass: s.costClass,
          })),
          unsatisfied: plan.unsatisfiedCapabilities,
          estimatedCostClass: plan.estimatedCostClass,
        },
      });

      // Human escalation for ambiguous tasks (§20–§21): persist a checkpoint
      // so the workflow resumes from the exact pause point after the user acts.
      if (requirements.humanActionRequired) {
        const cp = escalationEngine.pause({
          campaignId,
          taskId: taskRow.id,
          correlationId,
          checkpoint: "TASK_COMPILATION",
          reason: intelligence.ambiguities.length > 0 ? "TASK_TYPE_AMBIGUITY" : "LOW_CONFIDENCE",
          question: intelligence.reasoning,
          requiredInput: "task type / workflow confirmation",
          workflowState: { taskType: intelligence.taskType, candidates: intelligence.candidateTaskTypes, confidence: intelligence.confidence },
        });
        repos.humanCheckpoints.pause({
          campaignId,
          taskId: taskRow.id,
          correlationId,
          checkpoint: cp.checkpoint,
          reason: cp.reason,
          question: cp.question,
          requiredInput: cp.requiredInput,
          workflowState: cp.workflowState,
        });
        repos.events.emitEvent({
          eventType: "HUMAN_ACTION_REQUIRED",
          actor: "agent:task_intelligence",
          correlationId,
          campaignId,
          payload: { checkpoint: "TASK_COMPILATION", reason: cp.reason, question: cp.question },
        });
      }

      // Chain monetization assessment (§17) — honest EV/hour, not just CPM.
      await repos.tasks.enqueue({
        jobType: "monetization_assessment",
        correlationId,
        campaignId,
        idempotencyKey: `monetization_assessment:${campaignId}`,
        payload: { campaignId },
      });

      return {
        ok: true,
        taskType: intelligence.taskType,
        confidence: intelligence.confidence,
        toolchainStatus: plan.status,
        selectedTools: plan.selections.flatMap((s) => s.tools.map((t) => t.tool.id)),
        unsatisfied: plan.unsatisfiedCapabilities.length,
        humanActionRequired: requirements.humanActionRequired,
      };
    },

    /**
     * monetization_assessment (Phase 5 addendum §17, §19): EV/hour evaluation
     * with approval probability, effort and tool cost. Campaign reward and
     * platform monetization are separate objectives; CPM is not guaranteed income.
     */
    monetization_assessment: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const campaignId = String(payload.campaignId ?? "");
      const correlationId = task.correlationId;
      if (!campaignId) return { ok: true, skipped: true, reason: "no campaignId in payload" };
      const campaign = repos.campaigns.getById(campaignId);
      if (!campaign) return { ok: true, skipped: true, reason: "campaign not found" };

      // Reuse the Phase 2 score when available (trust/risk feed approval probability).
      const scoreRow = repos.intelligence.getLatestScore(campaignId);
      const rules = repos.intelligence.getRules(campaignId).map((r) => ({
        ruleKey: r.ruleKey,
        value: r.value ?? "",
        evidence: r.evidence as "OBSERVED" | "INFERRED" | "UNKNOWN",
        sourceReference: r.sourceReference,
      }));
      const campaignScore: CampaignScoreResult | null = scoreRow
        ? {
            trustScore: scoreRow.trustScore ?? 50,
            economicScore: scoreRow.economicScore,
            effortScore: scoreRow.effortScore ?? 50,
            riskScore: scoreRow.riskScore ?? 50,
            audienceFitScore: scoreRow.audienceFitScore,
            totalScore: scoreRow.totalScore,
            reasoning: scoreRow.reasoning ?? "",
            confidence: scoreRow.confidence ?? 50,
            hardRiskFlags: [],
          }
        : null;

      // Effort estimate from the Phase 2 effort score (0..100 → 0.5..20 hours).
      const effortHours = scoreRow?.effortScore != null ? Math.max(0.5, (scoreRow.effortScore / 100) * 20) : 4;
      const campaignDurationDays = campaign.deadline
        ? Math.max(1, Math.round((new Date(campaign.deadline).getTime() - new Date(campaign.createdAt).getTime()) / 86_400_000))
        : null;

      const assessment = monetizationEngine.assess({
        cpmAdvertised: campaign.cpmAdvertised,
        estimatedViews: null, // honest: no analytics history yet — unknown stays unknown
        fixedRewardCents: null,
        productionEffortHours: effortHours,
        productionTimeHours: effortHours * 2,
        toolCostCents: 0, // zero-cost-first: only free/local providers selected
        audienceFitScore: null, // INSUFFICIENT_DATA until analytics phase accumulates
        reachPotentialScore: 50,
        reuseValueScore: 40,
        platformMonetizationPotential: 50,
        campaignDurationDays,
        accountEligibility: 80,
        riskScore: scoreRow?.riskScore ?? 50,
        campaignScore,
        rules,
      });

      repos.monetization.insert({
        campaignId,
        advertisedRewardCents: assessment.advertisedRewardCents,
        approvalProbability: Math.round(assessment.approvalProbability * 100),
        productionEffortHours: Math.round(assessment.productionEffortHours),
        productionTimeHours: Math.round(assessment.productionTimeHours),
        toolCostCents: assessment.toolCostCents,
        expectedRewardCents: assessment.expectedRewardCents,
        expectedValuePerHourCents: assessment.expectedValuePerHourCents,
        audienceFitScore: assessment.audienceFitScore,
        reachPotentialScore: assessment.reachPotentialScore,
        reuseValueScore: assessment.reuseValueScore,
        platformMonetizationPotential: assessment.platformMonetizationPotential,
        campaignDurationDays: assessment.campaignDurationDays,
        accountEligibility: assessment.accountEligibility,
        risk: assessment.risk,
        confidence: assessment.confidence,
        dominantObjective: assessment.dominantObjective,
        reasoning: assessment.reasoning,
        unknowns: assessment.unknowns,
        correlationId,
      });
      repos.events.emitEvent({
        eventType: "MONETIZATION_ASSESSED",
        actor: "agent:monetization_assessment",
        correlationId,
        campaignId,
        payload: {
          expectedValuePerHourCents: assessment.expectedValuePerHourCents,
          approvalProbability: assessment.approvalProbability,
          dominantObjective: assessment.dominantObjective,
          unknowns: assessment.unknowns,
        },
      });

      return {
        ok: true,
        evPerHourCents: assessment.expectedValuePerHourCents,
        approvalProbability: assessment.approvalProbability,
        dominantObjective: assessment.dominantObjective,
        unknowns: assessment.unknowns,
      };
    },

    /**
     * email_classification (Phase 5 addendum §15): classify campaign-relevant
     * emails and associate them with campaigns/accounts. Runs only when a
     * Gmail connection is READY; otherwise reports REQUIRES_CREDENTIALS
     * honestly and exits without fabricating data.
     */
    email_classification: async ({ repos, task }): Promise<Record<string, unknown>> => {
      const correlationId = task.correlationId;
      const gmail = repos.oauth.list().find((c) => c.provider === "gmail");
      if (!gmail || gmail.status !== "CONNECTED") {
        return {
          ok: true,
          skipped: true,
          reason: `gmail connection status=${gmail?.status ?? "NOT_CONNECTED"} — email intelligence requires credentials`,
        };
      }
      // Gmail is connected: fetch real campaign-relevant emails and classify.
      // GmailReader reports its own honest status when credentials are absent.
      const reader = new GmailReader();
      const health = await reader.health();
      if (!health.healthy) {
        return { ok: true, skipped: true, reason: `gmail reader unhealthy: ${health.detail}` };
      }
      const fetched = await reader.fetchCampaignEmails();
      // GmailMessageSummary has no messageId — synthesize a stable id per message.
      const emails = fetched.map((m, i) => ({
        messageId: `gmail:${m.receivedAt}:${i}:${m.subject.slice(0, 40)}`,
        subject: m.subject,
        receivedAt: m.receivedAt,
        snippet: m.snippet,
      }));
      const campaigns = repos.campaigns.list().map((c) => ({
        id: c.id,
        name: c.name,
        keywords: (JSON.parse(c.platforms) as string[]).map((p) => p.toLowerCase()),
      }));
      const accounts = repos.oauth.list().map((c) => ({ provider: c.provider, accountName: c.accountName ?? undefined }));
      const classified = emailEngine.classify({ emails, campaigns, accounts });
      for (const c of classified) {
        repos.emailClassifications.upsert({
          messageId: c.messageId,
          subject: c.subject,
          receivedAt: c.receivedAt,
          snippet: c.snippet,
          classification: c.classification,
          campaignId: c.campaignId,
          accountProvider: c.accountProvider,
          confidence: c.confidence,
          reasoning: c.reasoning,
          actionItems: c.actionItems,
          containsVerificationCode: c.containsVerificationCode,
          correlationId,
        });
      }
      repos.events.emitEvent({
        eventType: "EMAILS_CLASSIFIED",
        actor: "agent:email_classification",
        correlationId,
        payload: {
          fetched: emails.length,
          classified: classified.length,
          verificationEmails: classified.filter((c) => c.classification === "VERIFICATION").length,
        },
      });
      return { ok: true, fetched: emails.length, classified: classified.length };
    },
  };
}
