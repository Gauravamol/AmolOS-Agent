import type { Repos } from "@amolos/db";
import type { TaskRow } from "@amolos/db";
import { SETTING_KEYS } from "@amolos/db";
import { toAppError, newCorrelationId } from "@amolos/core";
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
  ZaiAudioProvider,
  MediaProviderRegistry,
  YouTubeProvider,
  InstagramProvider,
  TikTokProvider,
  XProvider,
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
  AutonomyGovernor,
  loadAutonomyLevel,
  autonomyLevelName,
  AutopilotConductor,
  CampaignDiscoveryService,
  publishPlatformOrder,
  aggregateAudienceInsight,
} from "@amolos/operations";
import {
  SubmissionRequirementCompiler,
  ProofEngine,
  DeadlineEngine,
  CampaignCompletionEngine,
  buildSubmissionPackage,
  idempotencyDecision,
  validateBeforeSubmission,
  classifyRejection,
  resubmissionDecision,
  externalToSubmissionState,
  mapExternalRewardSignal,
  reconcileReward,
  computeRewardEconomics,
  buildCampaignPostmortem,
  extractCampaignLearning,
  computeSourceReliability,
  selectReplacementCampaign,
  isLegalSubmissionTransition,
  isLegalRewardTransition,
  type SubmissionProvider,
  type SubmissionPackage,
  type CompiledSubmissionRequirements,
  type RewardState,
} from "@amolos/submission";
import type { CampaignScoreResult } from "@amolos/intelligence";
import {
  PlaywrightDriver,
  BrowserSessionManager,
  BrowserPageRenderer,
  BrowserWhopSubmissionProvider,
  whopJoin,
  type BrowserDriver,
  type LoginCredential,
} from "@amolos/browser";
import { readFile } from "node:fs/promises";
import {
  CredentialVault,
  resolvePublisher,
  resolveAnalyticsAdapter,
  isAuthFailure,
  vaultFromEnv,
} from "@amolos/credentials";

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
  /** Phase 6 submission providers by platform (mock in tests; none live yet). */
  submissionProviders?: Record<string, SubmissionProvider>;
  /** Real Z.AI audio provider (ASR + TTS); defaults to the SDK session. */
  audio?: ZaiAudioProvider;
  /**
   * Credential Vault factory (runtime platform credentials). Called per job
   * run with that run's repos; null (the default when no DB_ENCRYPTION_KEY is
   * configured) keeps env-based providers. Tests inject a vault with a test
   * cipher + mocked fetch.
   */
  vaultFactory?: (repos: Repos) => CredentialVault | null;
  /**
   * Phase 10: real browser automation driver (persistent profiles, the
   * operator's own logins). Defaults to the Playwright driver; tests inject
   * a scripted driver.
   */
  browserDriver?: BrowserDriver;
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
 * Join a CANDIDATE campaign through the legal state path
 * (CANDIDATE → APPROVED → JOINING → ACTIVE). Returns true when the campaign
 * reached ACTIVE. Used by the AutonomyGovernor-approved auto-join path and
 * reusable by human-approval flows. Every hop is validated atomically by the
 * state-machine service; an illegal hop stops the join honestly.
 */
function joinCampaign(
  repos: Repos,
  campaignId: string,
  actor: string,
  reason: string,
  correlationId: string,
): boolean {
  try {
    const before = repos.campaigns.getById(campaignId)?.status;
    if (before !== "CANDIDATE") return false;
    for (const step of ["APPROVED", "JOINING", "ACTIVE"] as const) {
      repos.stateMachine.transition(campaignId, step, {
        actor,
        reason: `${reason} (autonomy join → ${step})`,
        correlationId,
      });
    }
    return repos.campaigns.getById(campaignId)?.status === "ACTIVE";
  } catch {
    return false;
  }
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
  /**
   * Default vault factory: a Credential Vault backed by DB_ENCRYPTION_KEY.
   * Returns null (env-credential fallback) when the key is absent/invalid —
   * tests inject their own factory with a test cipher + mocked fetch.
   */
  const defaultVaultFactory = (repos: Repos): CredentialVault | null =>
    vaultFromEnv({ DB_ENCRYPTION_KEY: process.env.DB_ENCRYPTION_KEY }, repos);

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
  // REAL ASR port (live-verified round-trip: TTS → WAV → ASR transcript).
  // The SDK audio session provides genuine transcription for video
  // self-inspection; when unavailable the inspector degrades honestly to
  // transcript UNKNOWN.
  const zaiAudio = deps.audio ?? new ZaiAudioProvider();
  const asrPort: VideoAsrPort | null = {
    transcribe: (audioPath: string) => zaiAudio.transcribe(audioPath),
  };
  const videoInspector = new VideoSelfInspector(videoVisionPort, asrPort);
  const publishers = deps.publishers ?? {
    youtube: new YouTubeProvider({
      accessToken: process.env.YOUTUBE_ACCESS_TOKEN,
    }),
    instagram: new InstagramProvider({
      accessToken: process.env.INSTAGRAM_ACCESS_TOKEN,
      igUserId: process.env.INSTAGRAM_USER_ID,
    }),
    tiktok: new TikTokProvider({
      accessToken: process.env.TIKTOK_ACCESS_TOKEN,
    }),
    x: new XProvider({
      accessToken: process.env.X_ACCESS_TOKEN,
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
  // Autonomy governor: the agent.autonomy_level setting enforced for real
  // on every consequential action (join / publish / submit / account / spend).
  const autonomyGovernor = new AutonomyGovernor();
  // Phase 6: submission + proof + reward + completion engines.
  const submissionCompiler = new SubmissionRequirementCompiler();
  const proofEngine = new ProofEngine();
  const deadlineEngine = new DeadlineEngine();
  const completionEngine = new CampaignCompletionEngine();
  /** Submission providers by platform. The Whop browser provider performs a
   * REAL submission through the operator's logged-in session (READY only
   * when the session is LOGGED_IN — otherwise the pipeline keeps the honest
   * manual-assisted fallback); injected providers (tests: a clearly-labeled
   * mock) always win. */
  const submissionProviders: Record<string, SubmissionProvider> =
    deps.submissionProviders ?? {};

  // ---------------------------------------------------------------------
  // Phase 10: the REAL browser automation layer (the operator's own logins).
  // One driver per worker process; persistent per-platform profiles keep a
  // single successful login (including one manual CAPTCHA/OTP solve) alive.
  // ---------------------------------------------------------------------
  const browserDriver: BrowserDriver = deps.browserDriver ?? new PlaywrightDriver({ headless: true });
  /** The scheduler passes one Repos instance to every job; renderer probes
   * read live session state through this reference (hot value per job). */
  let browserRepos: Repos | null = null;
  const browserEnabled = (): boolean => browserRepos?.settings.get(SETTING_KEYS.browserEnabled) !== "false";
  const browserRenderer = new BrowserPageRenderer({
    driver: browserDriver,
    isLoggedIn: (platform) => browserRepos?.browserSessions.isLoggedIn(platform) ?? false,
    enabled: browserEnabled,
  });
  /** Vault-backed username_password resolution (decrypted in-process only). */
  const loginCredentialResolver = (repos: Repos) => {
    const vault = (deps.vaultFactory ?? defaultVaultFactory)(repos);
    return (platform: string): LoginCredential | null => {
      if (!vault) return null;
      const resolved = vault.resolve(platform, { kind: "username_password" });
      if (!resolved) return null;
      const username = resolved.fields.username ?? "";
      const password = resolved.fields.password ?? "";
      return username && password ? { credentialId: resolved.id, username, password } : null;
    };
  };
  /** Session manager per job run (lightweight; the driver is shared). */
  const sessionManagerFor = (repos: Repos): BrowserSessionManager =>
    new BrowserSessionManager({
      repos,
      driver: browserDriver,
      resolveCredential: loginCredentialResolver(repos),
    });
  /** Submission providers resolved for THIS job's repos: injected providers
   * win; otherwise the Whop browser-session provider (honest status). */
  const providersFor = (repos: Repos): Record<string, SubmissionProvider> => {
    if (deps.submissionProviders) return deps.submissionProviders;
    const manager = sessionManagerFor(repos);
    return {
      whop: new BrowserWhopSubmissionProvider({
        repos,
        driver: browserDriver,
        resolveCredential: loginCredentialResolver(repos),
        ensureLogin: (platform, opts) => manager.ensureLogin(platform, opts),
      }),
    };
  };
  /** Campaigns whose sourceUrl lives on a platform with a browser flow. */
  const browserJoinEligible = (campaign: { source: string; sourceUrl: string | null }): boolean => {
    if (!campaign.sourceUrl) return false;
    try {
      const host = new URL(campaign.sourceUrl).hostname.toLowerCase();
      return /(^|\.)whop\.com$/.test(host);
    } catch {
      return false;
    }
  };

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

      // LEARNING FEEDBACK LOOP (real closed loop): source reliability is
      // computed from OBSERVED campaign outcomes (approval/rejection rates,
      // reward variance, value/hour — Phase 6 §30). When enough history
      // exists (>= 3 campaigns), it adjusts the trust score — bounded to
      // ±10 — with explicit observed evidence in the reasoning. This is how
      // the system actually learns from results instead of re-guessing.
      const reliability = repos.sourceReliability.get(campaign.source);
      let trustAdjustment = 0;
      let reliabilityNote = "";
      if (reliability?.reliabilityScore != null && reliability.campaignCount >= 3) {
        // Bounded linear adjustment: reliability 50 = neutral; 100 = +10; 0 = -10.
        trustAdjustment = Math.round(((reliability.reliabilityScore - 50) / 50) * 10);
        reliabilityNote = ` Source reliability ${reliability.reliabilityScore}/100 from ${reliability.campaignCount} observed campaign(s) (approval ${reliability.approvalRate ?? "?"}%, rejection ${reliability.rejectionRate ?? "?"}%) adjusts trust by ${trustAdjustment >= 0 ? "+" : ""}${trustAdjustment}.`;
      }
      const adjustedTrust = Math.max(0, Math.min(100, score.trustScore + trustAdjustment));
      const adjustedTotal = score.totalScore != null
        ? Math.max(0, Math.min(100, Math.round(score.totalScore + (trustAdjustment / 2))))
        : null;
      if (trustAdjustment !== 0) {
        repos.events.emitEvent({
          eventType: "LEARNING_APPLIED_TO_SCORING",
          actor: "agent:campaign_scoring",
          correlationId: task.correlationId,
          campaignId,
          payload: {
            source: campaign.source,
            reliabilityScore: reliability?.reliabilityScore,
            campaignCount: reliability?.campaignCount,
            trustAdjustment,
            before: score.trustScore,
            after: adjustedTrust,
          },
        });
      }
      const scoreWithFeedback: typeof score = {
        ...score,
        trustScore: adjustedTrust,
        totalScore: adjustedTotal,
        reasoning: score.reasoning + reliabilityNote,
      };

      const scoreRow = repos.intelligence.saveScore(
        campaignId,
        {
          trustScore: scoreWithFeedback.trustScore,
          economicScore: scoreWithFeedback.economicScore,
          effortScore: scoreWithFeedback.effortScore,
          riskScore: scoreWithFeedback.riskScore,
          audienceFitScore: scoreWithFeedback.audienceFitScore,
          totalScore: scoreWithFeedback.totalScore,
          reasoning: scoreWithFeedback.reasoning,
          confidence: scoreWithFeedback.confidence,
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
      const decision = new DecisionEngine(thresholds).decide(scoreWithFeedback);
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
        // Vault-first Whop API key (runtime credential), env as fallback.
        providers: [
          new WhopCampaignResearchProvider({
            apiKey:
              (() => {
                const vault = (deps.vaultFactory ?? defaultVaultFactory)(repos);
                const credential = vault?.resolve("whop");
                return credential?.fields.api_key ?? process.env.WHOP_API_KEY;
              })() ?? undefined,
          }),
        ],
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
        // Phase 9: chain publishing for EVERY campaign platform (real
        // providers first: youtube → instagram → tiktok → x; "other" lets the
        // publishing job report its honest UNSUPPORTED/credential status).
        const campaignForPlatforms = repos.campaigns.getById(campaignId);
        const campaignPlatforms = campaignForPlatforms
          ? (JSON.parse(campaignForPlatforms.platforms) as string[])
          : ["youtube"];
        for (const platform of publishPlatformOrder(campaignPlatforms)) {
          await repos.tasks.enqueue({
            jobType: "publishing",
            correlationId: task.correlationId,
            campaignId,
            idempotencyKey: `publish:${platform}:${asset.id}`,
            payload: { campaignId, assetId: asset.id, platform },
          });
        }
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
      // Credential Vault FIRST: when a runtime credential exists for the
      // platform the publisher is rebuilt from the vault on every run, so a
      // credential updated in the dashboard takes effect immediately. An
      // existing-but-unusable vault credential takes over the platform — no
      // silent fallback to legacy env providers.
      const vault = (deps.vaultFactory ?? defaultVaultFactory)(repos);
      let publisher: PublishingProvider | undefined = (publishers as Record<string, PublishingProvider | undefined>)[platform];
      let vaultCredentialId: string | null = null;
      if (vault) {
        const resolution = await resolvePublisher(vault, platform);
        if (resolution && "publisher" in resolution) {
          publisher = resolution.publisher;
          vaultCredentialId = resolution.credentialId;
        } else if (resolution && "unavailable" in resolution) {
          return { ok: false, status: "REQUIRES_CREDENTIALS", reason: resolution.unavailable };
        }
      }
      if (!publisher) {
        return { ok: false, status: "UNSUPPORTED", reason: `No publishing provider for platform ${platform}` };
      }
      // AutonomyGovernor: publishing is gated by the autonomy level. At
      // levels 0-1 publishing requires human approval (a checkpoint is
      // created); at level 3 it always requires approval; 2 and 4 allow it.
      // A checkpoint resolved by the operator (humanApproved) explicitly
      // authorizes this specific publish.
      const humanApproved = payload.humanApproved === true;
      const pubAutonomy = loadAutonomyLevel(repos.settings.getNumber("agent.autonomy_level"));
      const pubVerdict = humanApproved
        ? { decision: "ALLOW" as const, reason: "Explicitly approved by the operator via a resolved human checkpoint.", effectiveLevel: pubAutonomy }
        : autonomyGovernor.evaluate({ level: pubAutonomy, action: "PUBLISH_CONTENT" });
      if (pubVerdict.decision !== "ALLOW") {
        repos.events.emitEvent({
          eventType: "PUBLISH_BLOCKED_BY_AUTONOMY",
          actor: "agent:publishing",
          correlationId: task.correlationId,
          campaignId,
          payload: { level: pubAutonomy, decision: pubVerdict.decision, reason: pubVerdict.reason },
        });
        if (pubVerdict.decision === "REQUIRE_HUMAN_APPROVAL") {
          repos.humanCheckpoints.pause({
            campaignId,
            taskId: null,
            correlationId: task.correlationId,
            checkpoint: "PUBLISH_APPROVAL",
            reason: "CAMPAIGN_AMBIGUITY",
            question: `Publishing to ${platform} requires your approval (autonomy level ${pubAutonomy}, ${autonomyLevelName(pubAutonomy)}). Approve to publish asset ${assetId}.`,
            requiredInput: "publish approval",
            workflowState: { campaignId, assetId, platform },
          });
        }
        return { ok: false, status: pubVerdict.decision, reason: pubVerdict.reason };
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
          payload: { platform, platformPostId: result.platformPostId, url: result.url, assetId, viaVault: vaultCredentialId !== null },
        });
        if (vault && vaultCredentialId) {
          vault.recordUsage(vaultCredentialId, {
            ok: true,
            detail: `Published ${result.platformPostId} to ${platform}`,
            actor: "agent:publishing",
          });
        }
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
        // Phase 6: chain the submission pipeline after a verified publish.
        await repos.tasks.enqueue({
          jobType: "submission_pipeline",
          correlationId: task.correlationId,
          campaignId,
          idempotencyKey: `submission_pipeline:${campaignId}`,
          payload: { campaignId },
        });
        return { ok: true, status: "PUBLISHED", platformPostId: result.platformPostId, url: result.url, verified: verification.exists };
      } catch (err) {
        const appErr = err as { code?: string; message?: string };
        repos.platformPosts.updateStatus(postRow.id, "PUBLISH_FAILED", {
          errorCode: appErr.code ?? "EXTERNAL_SERVICE_ERROR",
          errorMessage: appErr.message ?? String(err),
        });
        // A real 401/403 from the platform means the credential itself was
        // rejected — mark it INVALID so the operator sees it on the
        // Credentials page (and gets a notification) instead of silent retries.
        if (vault && vaultCredentialId && isAuthFailure(err)) {
          vault.recordUsage(vaultCredentialId, {
            ok: false,
            detail: `Platform rejected the credential during publishing: ${appErr.message ?? String(err)}`,
            actor: "agent:publishing",
          });
          repos.notifications.notify({
            kind: "CREDENTIAL_INVALID",
            campaignId,
            title: `Credential rejected by ${platform}`,
            body: `The stored ${platform} credential was rejected (401/403) during publishing and is now marked INVALID. Open the Credentials page and paste the updated token/password — it takes effect immediately.`,
            severity: "critical",
            correlationId: task.correlationId,
          });
        }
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
      // Vault-first: rebuild the analytics adapter from the runtime
      // credential when one exists (updates apply immediately).
      const vault = (deps.vaultFactory ?? defaultVaultFactory)(repos);
      let adapter = analyticsAdapters[platform];
      let vaultCredentialId: string | null = null;
      if (vault) {
        const resolution = await resolveAnalyticsAdapter(vault, platform);
        if (resolution) {
          adapter = resolution.adapter;
          vaultCredentialId = resolution.credentialId;
        }
      }
      if (!adapter) return { ok: false, status: "UNSUPPORTED", reason: `No analytics adapter for ${platform}` };
      let raw: Awaited<ReturnType<AnalyticsAdapter["collect"]>>;
      try {
        raw = await adapter.collect(platformPostId);
      } catch (err) {
        if (vault && vaultCredentialId && isAuthFailure(err)) {
          vault.recordUsage(vaultCredentialId, {
            ok: false,
            detail: `Platform rejected the credential during analytics collection: ${err instanceof Error ? err.message : String(err)}`,
            actor: "agent:analytics_collection",
          });
        }
        throw err;
      }
      if (vault && vaultCredentialId) {
        vault.recordUsage(vaultCredentialId, { ok: true, detail: `Collected ${raw.length} metric(s) for ${platformPostId}`, actor: "agent:analytics_collection" });
      }
      const snapshot = buildSnapshot({ platformPostId, platform, ageLabel, metrics: raw, correlationId: task.correlationId });
      repos.analytics.appendSnapshot(snapshot, campaignId || null, null);
      // Chain audience insight aggregation after every real snapshot.
      if (raw.length > 0) {
        await repos.tasks.enqueue({
          jobType: "audience_insights",
          correlationId: task.correlationId,
          idempotencyKey: `audience_insights:${Math.floor(Date.now() / 60_000)}`,
          payload: {},
        });
      }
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
      const recommendations: Array<{ campaignId: string; name: string; score: number; reason: string; action?: string }> = [];
      const autonomyLevel = loadAutonomyLevel(repos.settings.getNumber("agent.autonomy_level"));
      let autoJoined = 0;
      for (const { campaign, score } of ranked.slice(0, available)) {
        const trust = score?.trustScore ?? 0;
        const total = score?.totalScore ?? 0;
        // Replacement respects trust/economic/capacity constraints.
        if (trust < 40 || total < 50) {
          recommendations.push({ campaignId: campaign.id, name: campaign.name, score: total, reason: `Skipped (trust ${trust} < 40 or total ${total} < 50)` });
          continue;
        }
        // The AutonomyGovernor decides: level 3+ with cleared floors may
        // auto-join; below that the join is recommended for human approval.
        const verdict = autonomyGovernor.evaluate({
          level: autonomyLevel,
          action: "JOIN_CAMPAIGN",
          trustScore: trust,
          totalScore: total,
        });
        if (verdict.decision === "ALLOW" && campaign.status === "CANDIDATE") {
          const joined = joinCampaign(repos, campaign.id, "agent:campaign_replacement", verdict.reason, task.correlationId);
          if (joined) {
            autoJoined++;
            recommendations.push({ campaignId: campaign.id, name: campaign.name, score: total, reason: `AUTO-JOINED (${autonomyLevelName(autonomyLevel)}): ${verdict.reason}`, action: "JOINED" });
            continue;
          }
        }
        recommendations.push({ campaignId: campaign.id, name: campaign.name, score: total, reason: `Recommended (${verdict.decision}, ${autonomyLevelName(autonomyLevel)}): ${verdict.reason}` });
      }
      repos.events.emitEvent({
        eventType: "REPLACEMENT_EVALUATED",
        actor: "agent:campaign_replacement",
        correlationId: task.correlationId,
        payload: { available, candidates: candidates.length, recommendations, autonomyLevel, autoJoined },
      });
      return { ok: true, available, candidates: candidates.length, autonomyLevel, autoJoined, recommendations };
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
      // Vault-first: a stored gmail credential (OAuth refresh token) is the
      // real connection signal — the reader gets a freshly refreshed access
      // token, so updating the credential in the UI is enough to connect.
      const vault = (deps.vaultFactory ?? defaultVaultFactory)(repos);
      let reader = new GmailReader();
      let gmailCredentialId: string | null = null;
      if (vault) {
        const credential = vault.resolve("gmail");
        if (credential) {
          const accessToken = await vault.getFreshAccessToken(credential);
          if (accessToken) {
            reader = new GmailReader({
              accessToken,
              clientId: credential.fields.client_id,
              clientSecret: credential.fields.client_secret,
              fetchImpl: vault.fetch,
            });
            gmailCredentialId = credential.id;
          } else {
            return { ok: true, skipped: true, reason: "gmail credential in the vault was rejected — replace it on the Credentials page" };
          }
        }
      }
      const gmail = repos.oauth.list().find((c) => c.provider === "gmail");
      if (!gmailCredentialId && (!gmail || gmail.status !== "CONNECTED")) {
        return {
          ok: true,
          skipped: true,
          reason: `gmail connection status=${gmail?.status ?? "NOT_CONNECTED"} — add a Gmail credential on the Credentials page`,
        };
      }
      // Gmail is connected: fetch real campaign-relevant emails and classify.
      // GmailReader reports its own honest status when credentials are absent.
      const health = await reader.health();
      if (!health.healthy) {
        return { ok: true, skipped: true, reason: `gmail reader unhealthy: ${health.detail}` };
      }
      const fetched = await reader.fetchCampaignEmails();
      if (gmailCredentialId && vault) {
        vault.recordUsage(gmailCredentialId, { ok: true, detail: `Fetched ${fetched.length} email(s)`, actor: "agent:email_classification" });
      }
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

    /**
     * submission_pipeline (Phase 6 §1–§16): the autonomous campaign
     * completion workflow for one campaign.
     *
     *   compile submission requirements → determine mode → collect proof →
     *   verify proof → build package → validate → submit (idempotent) →
     *   record external status → rejection analysis → remediation →
     *   resubmission (bounded) → reward tracking.
     *
     * Never submits knowingly incomplete proof. Never fabricates anything.
     */
    submission_pipeline: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const campaignId = String(payload.campaignId ?? "");
      const correlationId = task.correlationId;
      if (!campaignId) return { ok: true, skipped: true, reason: "no campaignId in payload" };
      const campaign = repos.campaigns.getById(campaignId);
      if (!campaign) return { ok: true, skipped: true, reason: "campaign not found" };
      const platforms = JSON.parse(campaign.platforms) as string[];
      const text = campaignText(campaign);

      // 1. Compile submission requirements (§3) from Phase 2 rules.
      const rules = repos.intelligence.getRules(campaignId).map((r) => ({
        ruleKey: r.ruleKey,
        value: r.value ?? "",
        evidence: r.evidence as "OBSERVED" | "INFERRED" | "UNKNOWN",
        sourceReference: r.sourceReference,
      }));
      const submissionPlatformName = /\bwhop\b/i.test(text) ? "whop" : null;
      browserRepos = repos;
      const jobProviders = providersFor(repos);
      const provider = submissionPlatformName ? jobProviders[submissionPlatformName] : undefined;
      const requirements = submissionCompiler.compile({
        campaignId,
        campaignText: text,
        rules,
        platforms,
        deadline: campaign.deadline,
        rewardModel: campaign.rewardModel,
        submissionApiAvailable: !!provider && provider.info().status === "READY",
        submissionCredentialsConfigured: !!provider && provider.info().status === "READY",
      });

      // Early exit: no submission step at all.
      if (requirements.submissionRequired.value !== true) {
        return { ok: true, skipped: true, reason: "campaign requires no submission step (posting completes the obligation)" };
      }

      // 2. Deadline assessment (§17).
      const deadlineAssessment = deadlineEngine.assess(campaign.deadline, { includeReviewBuffer: true });

      // 3. Collect proof from REAL records (§6).
      const publishedPosts = repos.platformPosts.listByCampaign(campaignId).filter((p) => p.status === "PUBLISHED");
      const assets = repos.content.listAssets(500).filter((a) => a.campaignId === campaignId);
      const strategy = repos.content.getLatestStrategy(campaignId);
      const proofData = {
        platformPosts: publishedPosts.map((p) => ({
          id: p.id,
          platformPostId: p.platformPostId,
          platform: p.platform,
          campaignId: p.campaignId,
          contentId: p.contentId,
          url: p.url,
          status: p.status,
          verificationStatus: p.verificationStatus,
          publishedAt: p.publishedAt,
        })),
        strategies: strategy ? [{ campaignId, caption: strategy.caption, hashtags: strategy.hashtags }] : [],
        analyticsSnapshots: repos.analytics.listByCampaign(campaignId, 50).map((s) => ({
          platformPostId: s.platformPostId,
          platform: s.platform,
          metrics: s.metrics,
        })),
        assets: assets.map((a) => ({ id: a.id, campaignId: a.campaignId, checksum: a.checksum })),
      };
      const proofCollection = proofEngine.collect({
        campaignId,
        submissionId: null,
        correlationId,
        requirements,
        data: proofData,
      });
      repos.submissionProofs.upsertMany(proofCollection.proofs.map((p) => ({
        proofId: p.proofId,
        campaignId: p.campaignId,
        submissionId: p.submissionId,
        contentId: p.contentId,
        proofType: p.proofType,
        source: p.source,
        sourceReference: p.sourceReference,
        value: p.value,
        checksum: p.checksum,
        capturedAt: p.capturedAt,
        verificationStatus: p.verificationStatus,
        verificationDetail: p.verificationDetail,
        confidence: p.confidence,
        correlationId,
      })));

      // 4. Build the submission package (§9) — deterministic + reproducible.
      const pkg = buildSubmissionPackage({
        campaignId,
        submissionId: "pending",
        correlationId,
        requirements,
        contentIds: assets.map((a) => a.id),
        platformPosts: publishedPosts.map((p) => ({
          platform: p.platform,
          platformPostId: p.platformPostId,
          url: p.url,
          publishedAt: p.publishedAt,
          verificationStatus: p.verificationStatus,
        })),
        proofs: proofCollection.proofs,
        complianceStatus: "UNKNOWN",
        proofStatus: proofCollection.status,
      });

      // 5. Pre-submission validation (§10).
      const complianceRows = repos.content.listCompliance(200).filter((c) => c.campaignId === campaignId);
      const validation = validateBeforeSubmission({
        pkg: { ...pkg, submissionId: "pending" },
        proofCollection: { status: proofCollection.status, missing: proofCollection.missing },
        deadlineAssessment,
        campaignStatus: campaign.status,
        complianceChecks: complianceRows.map((c: { status: string }) => ({ status: c.status })),
      });

      // 6. Idempotency (§11): the exact package is never submitted twice.
      const prior = repos.submissions.getBySubmissionHash(pkg.submissionHash);
      const idemDecision = idempotencyDecision(prior ? { idempotencyKey: prior.idempotencyKey, submissionHash: prior.submissionHash, status: prior.state, externalRef: prior.externalRef, submittedAt: prior.submittedAt } : null);
      if (idemDecision.action === "RETURN_PRIOR") {
        return { ok: true, status: "DUPLICATE_PREVENTED", reason: idemDecision.reason, submissionId: prior?.id };
      }

      // Persist / update the submission record.
      let submissionRow = prior ?? repos.submissions.listByCampaign(campaignId)[0] ?? null;
      if (!submissionRow) {
        submissionRow = repos.submissions.insert({
          campaignId,
          state: "DRAFT",
          submissionMode: requirements.submissionMode,
          submissionPlatform: requirements.submissionPlatform.value,
          submissionHash: pkg.submissionHash,
          idempotencyKey: pkg.idempotencyKey,
          contentIds: assets.map((a) => a.id),
          packageData: pkg as unknown as Record<string, unknown>,
          requirements: requirements as unknown as Record<string, unknown>,
          deadlineAssessment: deadlineAssessment as unknown as Record<string, unknown>,
          validation: validation as unknown as Record<string, unknown>,
          confidence: requirements.confidence,
          correlationId,
        });
      }

      // Associate the collected proofs with this submission.
      repos.submissionProofs.upsertMany(proofCollection.proofs.map((p) => ({
        proofId: p.proofId,
        campaignId: p.campaignId,
        submissionId: submissionRow!.id,
        contentId: p.contentId,
        proofType: p.proofType,
        source: p.source,
        sourceReference: p.sourceReference,
        value: p.value,
        checksum: p.checksum,
        capturedAt: p.capturedAt,
        verificationStatus: p.verificationStatus,
        verificationDetail: p.verificationDetail,
        confidence: p.confidence,
        correlationId,
      })));

      repos.events.emitEvent({
        eventType: "SUBMISSION_PACKAGE_BUILT",
        actor: "agent:submission_pipeline",
        correlationId,
        campaignId,
        payload: {
          mode: requirements.submissionMode,
          proofStatus: proofCollection.status,
          validationVerdict: validation.verdict,
          proofCount: proofCollection.proofs.length,
          missingProofs: proofCollection.missing.filter((m) => m.required).map((m) => m.proofType),
        },
      });

      // 7. Validation gate: never submit incomplete proof (§10).
      if (validation.verdict === "HUMAN_ACTION_REQUIRED") {
        const blocking = validation.blockingIssues[0] ?? "human action required";
        repos.submissions.transition(submissionRow.id, "HUMAN_ACTION_REQUIRED", blocking, "agent:submission_pipeline", correlationId);
        repos.humanCheckpoints.pause({
          campaignId,
          taskId: null,
          correlationId,
          checkpoint: "SUBMISSION_PROOF_COLLECTION",
          reason: blocking.includes("screenshot") ? "MISSING_CREDENTIAL" : "CAMPAIGN_AMBIGUITY",
          question: `Campaign submission requires manual action: ${blocking}`,
          requiredInput: "screenshot proof / manual submission confirmation",
          workflowState: { submissionId: submissionRow.id, packageHash: pkg.submissionHash },
        });
        repos.notifications.notify({
          kind: "HUMAN_ACTION_REQUIRED",
          campaignId,
          submissionId: submissionRow.id,
          title: "Submission needs your action",
          body: blocking,
          severity: "critical",
          correlationId,
        });
        return { ok: true, status: "HUMAN_ACTION_REQUIRED", reason: blocking, submissionId: submissionRow.id };
      }
      if (validation.verdict === "FAIL") {
        repos.submissions.transition(submissionRow.id, "DRAFT", `validation failed: ${validation.blockingIssues.join("; ")}`, "agent:submission_pipeline", correlationId);
        return { ok: true, status: "VALIDATION_FAILED", blockingIssues: validation.blockingIssues, submissionId: submissionRow.id };
      }

      // 8. READY → submit per the mode (§4).
      repos.submissions.transition(submissionRow.id, "VALIDATING", "pre-submission validation PASS", "agent:submission_pipeline", correlationId);
      repos.submissions.transition(submissionRow.id, "READY", "package validated and ready", "agent:submission_pipeline", correlationId);

      const mode = requirements.submissionMode;
      if (mode === "HUMAN_ACTION_REQUIRED") {
        // Critical unknowns (e.g. submission platform undeterminable) block
        // even a draft — the operator must confirm where/how to submit.
        repos.submissions.transition(submissionRow.id, "HUMAN_ACTION_REQUIRED", requirements.submissionModeReason, "agent:submission_pipeline", correlationId);
        repos.humanCheckpoints.pause({
          campaignId,
          taskId: null,
          correlationId,
          checkpoint: "SUBMISSION_PLATFORM_DETERMINATION",
          reason: "CAMPAIGN_AMBIGUITY",
          question: `Submission for "${campaign.name}" is blocked: ${requirements.submissionModeReason}`,
          requiredInput: "submission platform / method confirmation",
          workflowState: { submissionId: submissionRow.id, packageHash: pkg.submissionHash },
        });
        repos.notifications.notify({
          kind: "HUMAN_ACTION_REQUIRED",
          campaignId,
          submissionId: submissionRow.id,
          title: "Submission needs platform confirmation",
          body: requirements.submissionModeReason,
          severity: "critical",
          correlationId,
        });
        return { ok: true, status: "HUMAN_ACTION_REQUIRED", reason: requirements.submissionModeReason, submissionId: submissionRow.id };
      }
      if (mode === "MANUAL_ASSISTED" || mode === "DRAFT_ONLY" || !provider) {
        // No official submission API: the package is prepared for the
        // operator. NEVER a browser workaround.
        repos.submissions.transition(
          submissionRow.id,
          "HUMAN_ACTION_REQUIRED",
          mode === "DRAFT_ONLY"
            ? "No submission step required — package archived as draft."
            : `No official submission API for platform ${requirements.submissionPlatform.value ?? "unknown"} — complete package prepared for MANUAL submission by the operator.`,
          "agent:submission_pipeline",
          correlationId,
        );
        repos.humanCheckpoints.pause({
          campaignId,
          taskId: null,
          correlationId,
          checkpoint: "MANUAL_SUBMISSION",
          reason: "UNSUPPORTED_TOOL",
          question: `Submission package ready (hash ${pkg.submissionHash.slice(0, 12)}). Submit it through the campaign's official channel and record the external reference to resume tracking.`,
          requiredInput: "external submission reference / confirmation",
          workflowState: { submissionId: submissionRow.id, packageHash: pkg.submissionHash, mode },
        });
        repos.notifications.notify({
          kind: "HUMAN_ACTION_REQUIRED",
          campaignId,
          submissionId: submissionRow.id,
          title: "Submission package ready for manual submission",
          body: `A complete, validated submission package is prepared for campaign "${campaign.name}". Submit it via the official channel.`,
          severity: "warning",
          correlationId,
        });
        return {
          ok: true,
          status: "MANUAL_ASSISTED",
          submissionId: submissionRow.id,
          packageHash: pkg.submissionHash,
          proofCount: proofCollection.proofs.length,
        };
      }

      // AUTOMATIC mode: submit through the official provider API.
      if (idemDecision.action === "CHECK_EXTERNAL_FIRST") {
        // A prior attempt may have timed out — check external status first.
        const check = await provider.checkStatus(prior?.externalRef ?? "");
        if (check.externalStatus !== "UNKNOWN") {
          const internalState = externalToSubmissionState(check.externalStatus);
          const targetState = internalState === "EXPIRED" ? "SUBMITTED" : internalState;
          repos.submissions.transition(submissionRow.id, targetState, `external status recovered: ${check.externalStatus}`, "agent:submission_pipeline", correlationId, {
            externalRef: check.externalRef,
            externalStatus: check.externalStatus,
            externalStatusRaw: check.rawStatus ?? null,
          });
          return { ok: true, status: "EXTERNAL_STATUS_RECOVERED", externalStatus: check.externalStatus, submissionId: submissionRow.id };
        }
      }

      repos.submissions.transition(submissionRow.id, "SUBMITTING", `attempt ${(submissionRow.attempt ?? 0) + 1} via official API`, "agent:submission_pipeline", correlationId, {
        attempt: (submissionRow.attempt ?? 0) + 1,
      });
      try {
        const result = await provider.submit(pkg);
        repos.submissions.transition(submissionRow.id, "SUBMITTED", `submitted via ${provider.platform} API (externalRef=${result.externalRef})`, "agent:submission_pipeline", correlationId, {
          externalRef: result.externalRef,
          externalStatus: result.externalStatus,
          externalStatusRaw: result.externalStatus,
        });
        repos.events.emitEvent({
          eventType: "SUBMISSION_SUCCEEDED",
          actor: "agent:submission_pipeline",
          correlationId,
          campaignId,
          payload: { externalRef: result.externalRef, externalStatus: result.externalStatus, provider: provider.platform },
        });
        repos.events.audit({
          action: "submission.submit",
          actor: "agent:submission_pipeline",
          targetType: "campaign_submission",
          targetId: submissionRow.id,
          correlationId,
          details: { externalRef: result.externalRef, provider: provider.platform, hash: pkg.submissionHash },
        });
        repos.notifications.notify({
          kind: "SUBMISSION_SUCCEEDED",
          campaignId,
          submissionId: submissionRow.id,
          title: "Campaign submission sent",
          body: `Submission for "${campaign.name}" was sent via ${provider.platform} (ref ${result.externalRef}). External status: ${result.externalStatus}.`,
          correlationId,
        });
        // Chain reward tracking + status check.
        await repos.tasks.enqueue({
          jobType: "submission_status_check",
          correlationId,
          campaignId,
          idempotencyKey: `submission_status_check:${submissionRow.id}:1`,
          payload: { campaignId, submissionId: submissionRow.id },
        });
        await repos.tasks.enqueue({
          jobType: "reward_tracking",
          correlationId,
          campaignId,
          idempotencyKey: `reward_tracking:${campaignId}:1`,
          payload: { campaignId, submissionId: submissionRow.id },
        });
        return { ok: true, status: "SUBMITTED", externalRef: result.externalRef, submissionId: submissionRow.id };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        repos.submissions.transition(submissionRow.id, "RETRY_WAIT", `submission failed: ${message}`, "agent:submission_pipeline", correlationId);
        repos.events.emitEvent({
          eventType: "SUBMISSION_FAILED",
          actor: "agent:submission_pipeline",
          correlationId,
          campaignId,
          payload: { error: message, attempt: (submissionRow.attempt ?? 0) + 1 },
        });
        // Resubmission limit (§15): escalate after max attempts.
        const decision = resubmissionDecision({
          attemptCount: (submissionRow.attempt ?? 0) + 1,
          maxAttempts: submissionRow.maxAttempts,
          analysis: classifyRejection({ rawReason: message, source: "EXTERNAL_PROVIDER" }),
        });
        if (decision.decision === "HUMAN_ACTION_REQUIRED") {
          repos.submissions.transition(submissionRow.id, "HUMAN_ACTION_REQUIRED", decision.reason, "agent:submission_pipeline", correlationId);
        }
        return { ok: false, status: "SUBMISSION_FAILED", error: message, decision: decision.decision, submissionId: submissionRow.id };
      }
    },

    /**
     * submission_status_check (Phase 6 §13): poll the external status where
     * the provider supports it, normalize into internal states, run rejection
     * analysis + remediation when rejected.
     */
    submission_status_check: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const campaignId = String(payload.campaignId ?? "");
      const submissionId = String(payload.submissionId ?? "");
      const correlationId = task.correlationId;
      if (!submissionId) return { ok: true, skipped: true, reason: "no submissionId" };
      const submission = repos.submissions.getById(submissionId);
      if (!submission) return { ok: true, skipped: true, reason: "submission not found" };
      if (["ACCEPTED", "CANCELLED"].includes(submission.state)) {
        return { ok: true, skipped: true, reason: `submission terminal: ${submission.state}` };
      }

      const campaign = repos.campaigns.getById(submission.campaignId);
      if (!campaign) return { ok: true, skipped: true, reason: "campaign not found" };
      browserRepos = repos;
      const jobProviders = providersFor(repos);
      const provider = submission.submissionPlatform ? jobProviders[submission.submissionPlatform] : undefined;
      if (!provider || !provider.supportsStatusLookup() || !submission.externalRef) {
        return { ok: true, skipped: true, reason: `status lookup unavailable (provider=${submission.submissionPlatform ?? "none"}, externalRef=${submission.externalRef ? "present" : "absent"}) — VERIFICATION_UNAVAILABLE, never guessed` };
      }

      const check = await provider.checkStatus(submission.externalRef);
      const externalStatus = check.externalStatus;

      // Normalize external → internal (§13). CLOSED is handled by expiry.
      if (externalStatus === "UNKNOWN") {
        repos.submissions.transition(submissionId, "VERIFICATION_UNAVAILABLE", `external status unknown (raw=${check.rawStatus ?? "none"})`, "agent:submission_status_check", correlationId, {
          externalStatus: "UNKNOWN",
          externalStatusRaw: check.rawStatus ?? null,
        });
        return { ok: true, status: "VERIFICATION_UNAVAILABLE" };
      }
      if (externalStatus === "CLOSED") {
        return { ok: true, status: "CLOSED", note: "External system closed — campaign expiry evaluation handles this." };
      }

      const internalState = externalToSubmissionState(externalStatus);
      if (internalState === "REJECTED") {
        // Rejection analysis (§14).
        const analysis = classifyRejection({
          rawReason: check.rawExternalReason ?? check.rawStatus,
          source: "EXTERNAL_PROVIDER",
        });
        repos.rejectionAnalyses.insert({
          submissionId,
          campaignId: submission.campaignId,
          reason: analysis.reason,
          source: analysis.source,
          rawExternalReason: analysis.rawExternalReason,
          campaignRuleReference: analysis.campaignRuleReference,
          affectedContent: analysis.affectedContent,
          affectedProof: analysis.affectedProof,
          severity: analysis.severity,
          category: analysis.category,
          retryable: analysis.retryable,
          recommendedFix: analysis.recommendedFix,
          remediation: analysis.remediation as unknown as Record<string, unknown> | null,
          confidence: analysis.confidence,
          correlationId,
        });
        repos.submissions.transition(submissionId, "REJECTED", `external rejection: ${analysis.reason}`, "agent:submission_status_check", correlationId, {
          externalStatus,
          externalStatusRaw: check.rawStatus ?? null,
          rejectionAnalysis: analysis as unknown as Record<string, unknown>,
          remediation: analysis.remediation as unknown as Record<string, unknown> | null,
        });
        repos.notifications.notify({
          kind: "SUBMISSION_REJECTED",
          campaignId,
          submissionId,
          title: "Campaign submission rejected",
          body: `${analysis.category}: ${analysis.reason}. Recommended fix: ${analysis.recommendedFix ?? "none"}.`,
          severity: "warning",
          correlationId,
        });
        repos.events.emitEvent({
          eventType: "SUBMISSION_REJECTED",
          actor: "agent:submission_status_check",
          correlationId,
          campaignId,
          payload: { category: analysis.category, retryable: analysis.retryable, reason: analysis.reason },
        });

        // Resubmission decision (§15, §16).
        const decision = resubmissionDecision({ attemptCount: submission.attempt, maxAttempts: submission.maxAttempts, analysis });
        if (decision.decision === "REMEDIATE_AND_RESUBMIT") {
          repos.submissions.transition(submissionId, "RESUBMISSION_REQUIRED", decision.reason, "agent:submission_status_check", correlationId);
          repos.notifications.notify({
            kind: "RESUBMISSION_NEEDED",
            campaignId,
            submissionId,
            title: "Resubmission scheduled",
            body: decision.reason,
            correlationId,
          });
          // Re-run the pipeline after remediation (bounded by attempt limits).
          await repos.tasks.enqueue({
            jobType: "submission_pipeline",
            correlationId,
            campaignId,
            idempotencyKey: `submission_pipeline:${campaignId}:resubmit:${submission.attempt + 1}`,
            payload: { campaignId },
          });
        } else {
          repos.submissions.transition(submissionId, "HUMAN_ACTION_REQUIRED", decision.reason, "agent:submission_status_check", correlationId);
          repos.humanCheckpoints.pause({
            campaignId,
            taskId: null,
            correlationId,
            checkpoint: "SUBMISSION_REJECTION_RECOVERY",
            reason: "REPEATED_GENERATION_FAILURE",
            question: `Submission for "${campaign.name}" cannot auto-recover: ${decision.reason}`,
            requiredInput: "remediation guidance or manual resolution",
            workflowState: { submissionId, attempts: submission.attempt, category: analysis.category },
          });
        }
        return { ok: true, status: "REJECTED", category: analysis.category, decision: decision.decision };
      }

      // PENDING / APPROVED / PAID.
      repos.submissions.transition(submissionId, internalState, `external status: ${externalStatus}`, "agent:submission_status_check", correlationId, {
        externalStatus,
        externalStatusRaw: check.rawStatus ?? null,
      });
      repos.events.emitEvent({
        eventType: externalStatus === "APPROVED" || externalStatus === "PAID" ? "SUBMISSION_ACCEPTED" : "SUBMISSION_UNDER_REVIEW",
        actor: "agent:submission_status_check",
        correlationId,
        campaignId,
        payload: { externalStatus, rawStatus: check.rawStatus },
      });
      if (externalStatus === "APPROVED" || externalStatus === "PAID") {
        // Move the campaign state machine forward.
        if (campaign.status === "SUBMITTED" || campaign.status === "UNDER_REVIEW") {
          repos.stateMachine.transition(campaignId, "EARNING", {
            actor: "agent:submission_status_check",
            reason: `Submission accepted externally (${externalStatus}).`,
            correlationId,
          });
        }
        await repos.tasks.enqueue({
          jobType: "reward_tracking",
          correlationId,
          campaignId,
          idempotencyKey: `reward_tracking:${campaignId}:after-accept`,
          payload: { campaignId, submissionId },
        });
        await repos.tasks.enqueue({
          jobType: "campaign_completion",
          correlationId,
          campaignId,
          idempotencyKey: `campaign_completion:${campaignId}:after-accept`,
          payload: { campaignId },
        });
      }
      return { ok: true, status: internalState, externalStatus };
    },

    /**
     * reward_tracking (Phase 6 §20–§23): map external reward signals into the
     * conservative reward state machine, reconcile advertised/approved/paid,
     * and compute actual value/hour vs the Phase 5 expectation.
     */
    reward_tracking: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const campaignId = String(payload.campaignId ?? "");
      const submissionId = payload.submissionId ? String(payload.submissionId) : null;
      const correlationId = task.correlationId;
      if (!campaignId) return { ok: true, skipped: true, reason: "no campaignId" };
      const campaign = repos.campaigns.getById(campaignId);
      if (!campaign) return { ok: true, skipped: true, reason: "campaign not found" };
      const submission = submissionId ? repos.submissions.getById(submissionId) : (repos.submissions.listByCampaign(campaignId)[0] ?? null);

      // External signal (where a provider exists and a submission was made).
      let externalRewardStatus: string | null = null;
      let externalReason: string | null = null;
      if (submission?.submissionPlatform && submission.externalRef) {
        browserRepos = repos;
        const provider = providersFor(repos)[submission.submissionPlatform];
        if (provider && provider.supportsStatusLookup()) {
          const check = await provider.checkStatus(submission.externalRef);
          externalRewardStatus = check.externalStatus;
          externalReason = check.rawExternalReason;
        }
      }

      // Advertised reward: from the Phase 5 monetization assessment (honest
      // null when unknown — estimatedViews was unknown).
      const monetization = repos.monetization.listByCampaign(campaignId)[0] ?? null;
      const advertisedCents = monetization?.advertisedRewardCents ?? null;
      const expectedCents = monetization?.expectedRewardCents ?? null;
      const expectedPerHour = monetization?.expectedValuePerHourCents ?? null;
      const expectedApprovalP = monetization ? (monetization.approvalProbability / 100) : null;

      // Reuse persisted amounts when present (append-only reward events are
      // the source of truth for amounts).
      const existing = repos.rewards.getByCampaign(campaignId);
      const approvedCents = existing?.approvedRewardCents ?? null;
      const paidCents = existing?.paidRewardCents ?? null;

      // Map the external signal (§21) — UNKNOWN when no signal. Persisted
      // amounts feed the partial-payment logic so PAID is only claimed when
      // the paid amount actually covers the target.
      const mapped = externalRewardStatus
        ? mapExternalRewardSignal({
            externalStatus: externalRewardStatus,
            approvedCents,
            paidCents,
            advertisedCents,
          })
        : { state: "UNKNOWN" as const, reason: "no external reward signal available" };

      // Reconciliation (§22).
      const reconciliation = reconcileReward({
        advertisedCents,
        approvedCents,
        paidCents,
        externalReason,
      });

      // §21/§42 — conservative state machine: a stale external reading may
      // NEVER regress a reward that already reached a more advanced state
      // (e.g. PAID → PENDING is illegal and is refused).
      const currentState = (existing?.state ?? "UNKNOWN") as RewardState;
      const mappedState = mapped.state as RewardState;
      const appliedState = isLegalRewardTransition(currentState, mappedState) || currentState === "UNKNOWN"
        ? mappedState
        : currentState;

      // Economics (§23): actual value/hour from REAL figures only.
      const effortHours = monetization?.productionEffortHours ?? null;
      const economics = computeRewardEconomics({
        expectedValuePerHourCents: expectedPerHour,
        expectedApprovalProbability: expectedApprovalP,
        actualEffortHours: effortHours,
        paidRewardCents: paidCents,
        approvedRewardCents: approvedCents,
        toolCostCents: monetization?.toolCostCents ?? 0,
        approvalState: appliedState,
      });

      repos.rewards.upsert({
        campaignId,
        submissionId: submission?.id ?? null,
        advertisedRewardCents: advertisedCents,
        expectedRewardCents: expectedCents,
        approvedRewardCents: approvedCents,
        paidRewardCents: paidCents,
        state: appliedState,
        rewardSource: submission?.submissionPlatform ?? null,
        reconciliation: reconciliation as unknown as Record<string, unknown>,
        economics: economics as unknown as Record<string, unknown>,
        confidence: monetization?.confidence ?? 0,
        correlationId,
      });
      if (appliedState !== mappedState) {
        repos.events.emitEvent({
          eventType: "REWARD_STATE_REGRESSION_REFUSED",
          actor: "agent:reward_tracking",
          correlationId,
          campaignId,
          payload: {
            note: `External signal ${mappedState} would regress the confirmed reward state ${currentState} — refused (conservative state machine).`,
          },
        });
      }

      // Reward events for meaningful transitions (append-only §42).
      if (externalRewardStatus && appliedState !== existing?.state) {
        repos.rewards.appendEvent({
          campaignId,
          submissionId: submission?.id ?? null,
          eventType: appliedState,
          amountCents: paidCents ?? approvedCents ?? advertisedCents,
          rewardSource: submission?.submissionPlatform ?? null,
          externalReference: submission?.externalRef ?? null,
          correlationId,
        });
        if (appliedState === "APPROVED") {
          repos.notifications.notify({ kind: "REWARD_APPROVED", campaignId, submissionId: submission?.id ?? null, title: "Reward approved", body: `Reward for "${campaign.name}" was approved${approvedCents != null ? ` (${approvedCents}c)` : ""}. Payment not yet confirmed.`, correlationId });
        }
        if (appliedState === "PAID" || appliedState === "PARTIALLY_PAID") {
          repos.notifications.notify({ kind: "REWARD_PAID", campaignId, submissionId: submission?.id ?? null, title: appliedState === "PAID" ? "Reward paid" : "Reward partially paid", body: `Reward for "${campaign.name}": ${appliedState}${paidCents != null ? ` (${paidCents}c)` : ""}.`, correlationId });
        }
      }

      repos.events.emitEvent({
        eventType: "REWARD_TRACKED",
        actor: "agent:reward_tracking",
        correlationId,
        campaignId,
        payload: {
          state: mapped.state,
          reason: mapped.reason,
          advertisedCents,
          approvedCents,
          paidCents,
          actualValuePerHourCents: economics.actualValuePerHourCents,
          expectedValuePerHourCents: expectedPerHour,
        },
      });

      return {
        ok: true,
        rewardState: appliedState,
        reason: appliedState === mappedState ? mapped.reason : `${mapped.reason} (regression to ${mappedState} refused; state stays ${currentState})`,
        actualValuePerHourCents: economics.actualValuePerHourCents,
        expectedValuePerHourCents: expectedPerHour,
        performanceDelta: economics.performanceDelta,
      };
    },

    /**
     * campaign_completion (Phase 6 §24–§30): evaluate completion conditions,
     * handle nuanced expiry, release capacity at terminal states, build the
     * campaign postmortem, update source reliability, and trigger
     * replacement analysis.
     */
    campaign_completion: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const campaignId = String(payload.campaignId ?? "");
      const correlationId = task.correlationId;
      if (!campaignId) return { ok: true, skipped: true, reason: "no campaignId" };
      const campaign = repos.campaigns.getById(campaignId);
      if (!campaign) return { ok: true, skipped: true, reason: "campaign not found" };

      const submissions = repos.submissions.listByCampaign(campaignId);
      const publishedPosts = repos.platformPosts.listByCampaign(campaignId).filter((p) => p.status === "PUBLISHED");
      const reward = repos.rewards.getByCampaign(campaignId);
      const reqRow = repos.requirements.getByCampaignId(campaignId);
      const requiredPostCount = reqRow
        ? (() => {
            try {
              const parsed = JSON.parse(reqRow.requirements) as { requiredPostCount?: { value?: number | null } };
              return parsed.requiredPostCount?.value ?? null;
            } catch {
              return null;
            }
          })()
        : null;

      const deadlinePassed = campaign.deadline ? new Date(campaign.deadline).getTime() < Date.now() : false;
      const autonomyLevel = repos.settings.getNumber("agent.autonomy_level") ?? 2;

      // §24 completion evaluation.
      const evaluation = completionEngine.evaluate({
        campaignId,
        campaignStatus: campaign.status,
        submissions: submissions.map((s) => ({ submissionId: s.id, state: s.state, required: true })),
        publishedPostCount: publishedPosts.length,
        requiredPostCount,
        rewardState: reward?.state ?? null,
        deadlinePassed,
        performanceThresholdMet: null,
        manualApprovalRequired: autonomyLevel >= 2,
        manualApprovalGiven: null,
      });
      repos.completions.insert({
        campaignId,
        eligible: evaluation.eligible,
        recommendation: evaluation.recommendation,
        conditions: evaluation.conditions as unknown as Array<Record<string, unknown>>,
        reasons: evaluation.reasons,
        correlationId,
      });

      // §25 nuanced expiry — only when the deadline has actually passed.
      if (deadlinePassed) {
        const expiry = completionEngine.evaluateExpiry({
          campaignId,
          deadline: campaign.deadline,
          now: new Date().toISOString(),
          submissions: submissions.map((s) => ({ submissionId: s.id, state: s.state })),
          rewardState: reward?.state ?? null,
          resubmissionWindowDays: null,
        });
        if (expiry.action === "EXPIRE_NOW" || expiry.action === "EXPIRE_FINAL") {
          if (!["COMPLETED", "EXPIRED", "REJECTED", "FAILED"].includes(campaign.status)) {
            repos.stateMachine.transition(campaignId, "EXPIRED", {
              actor: "agent:campaign_completion",
              reason: expiry.detail,
              correlationId,
            });
          }
        }
      }

      // §24 COMPLETE transition when eligible.
      if (evaluation.eligible && evaluation.recommendation === "COMPLETE" && !["COMPLETED", "EXPIRED", "REJECTED", "FAILED"].includes(campaign.status)) {
        const allowedFrom = ["PUBLISHED", "SUBMITTED", "UNDER_REVIEW", "EARNING", "ACTIVE"];
        if (allowedFrom.includes(campaign.status)) {
          repos.stateMachine.transition(campaignId, "COMPLETED", {
            actor: "agent:campaign_completion",
            reason: evaluation.note,
            correlationId,
          });
          repos.notifications.notify({
            kind: "CAMPAIGN_COMPLETED",
            campaignId,
            title: "Campaign completed",
            body: `"${campaign.name}" satisfied all completion conditions: ${evaluation.conditions.map((c) => `${c.condition}=${c.status}`).join(", ")}.`,
            correlationId,
          });
        }
      }

      // §26 capacity release at genuine terminal states.
      const release = completionEngine.capacityReleaseDecision({ campaignStatus: repos.campaigns.getById(campaignId)?.status ?? campaign.status });
      if (release.release) {
        // §28 campaign postmortem.
        const monetization = repos.monetization.listByCampaign(campaignId)[0] ?? null;
        const rejectionRows = repos.rejectionAnalyses.listByCampaign(campaignId);
        const analytics = repos.analytics.listByCampaign(campaignId, 100);
        const performance: Record<string, number> = {};
        for (const snap of analytics) {
          try {
            const metrics = JSON.parse(snap.metrics) as Array<{ metric: string; value: number }>;
            for (const m of metrics) performance[`${snap.platform}.${m.metric}`] = m.value;
          } catch {
            // skip malformed
          }
        }
        const actualApproval = submissions.some((s) => s.state === "ACCEPTED")
          ? "APPROVED"
          : submissions.some((s) => s.state === "REJECTED")
            ? "REJECTED"
            : reward
              ? (reward.state === "APPROVED" || reward.state === "PAID" || reward.state === "PARTIALLY_PAID" ? "APPROVED" : reward.state === "REJECTED" ? "REJECTED" : "PENDING")
              : "UNKNOWN";
        const actualReward = reward?.paidRewardCents ?? reward?.approvedRewardCents ?? null;
        const postmortem = buildCampaignPostmortem({
          campaignId,
          planned: {
            effortHours: monetization?.productionEffortHours ?? null,
            rewardCents: monetization?.advertisedRewardCents ?? null,
            approvalProbability: monetization ? monetization.approvalProbability / 100 : null,
          },
          actual: {
            effortHours: monetization?.productionEffortHours ?? null,
            rewardCents: actualReward,
            approval: actualApproval as "APPROVED" | "REJECTED" | "PENDING" | "UNKNOWN",
            submissionAttempts: submissions.reduce((max, s) => Math.max(max, s.attempt), 0),
            rejectionReasons: rejectionRows.map((r) => String((r as { reason: string }).reason)),
            toolCostCents: monetization?.toolCostCents ?? 0,
            timeCostHours: null,
          },
          contentPerformance: Object.keys(performance).length > 0 ? performance : null,
        });
        const planRow = repos.executionPlans.getByCampaignId(campaignId);
        const learning = extractCampaignLearning(postmortem, {
          campaignType: planRow?.contentMode ?? null,
          contentMode: planRow?.contentMode ?? null,
          toolsUsed: [],
          platform: (JSON.parse(campaign.platforms) as string[])[0] ?? null,
          source: campaign.source,
        });
        repos.campaignPostmortems.upsert({
          campaignId,
          plannedEffortHours: postmortem.plannedEffortHours,
          plannedRewardCents: postmortem.plannedRewardCents,
          plannedApprovalProbability: postmortem.plannedApprovalProbability != null ? Math.round(postmortem.plannedApprovalProbability * 100) : null,
          actualEffortHours: postmortem.actualEffortHours,
          actualRewardCents: postmortem.actualRewardCents,
          actualApproval: postmortem.actualApproval,
          contentPerformance: postmortem.contentPerformance,
          submissionAttempts: postmortem.submissionAttempts,
          rejectionReasons: postmortem.rejectionReasons,
          toolCostCents: postmortem.toolCostCents,
          timeCostHours: postmortem.timeCostHours,
          lessons: postmortem.lessons,
          learningEntries: learning as unknown as Array<Record<string, unknown>>,
          confidence: postmortem.confidence,
          notes: postmortem.notes,
          correlationId,
        });

        // §30 source reliability (aggregate across campaigns of this source).
        const sourceCampaigns = repos.campaigns.list().filter((c) => c.source === campaign.source);
        const reliabilityInput = sourceCampaigns.map((c) => {
          const cReward = repos.rewards.getByCampaign(c.id);
          const cPostmortem = repos.campaignPostmortems.getByCampaign(c.id);
          const cSubmissions = repos.submissions.listByCampaign(c.id);
          const approval = cSubmissions.some((s) => s.state === "ACCEPTED")
            ? "APPROVED" as const
            : cSubmissions.some((s) => s.state === "REJECTED")
              ? "REJECTED" as const
              : cReward
                ? (cReward.state === "APPROVED" || cReward.state === "PAID" || cReward.state === "PARTIALLY_PAID" ? "APPROVED" as const : cReward.state === "REJECTED" ? "REJECTED" as const : "PENDING" as const)
                : "UNKNOWN" as const;
          return {
            approval,
            actualRewardCents: cReward?.paidRewardCents ?? cReward?.approvedRewardCents ?? null,
            advertisedRewardCents: cReward?.advertisedRewardCents ?? null,
            actualValuePerHourCents: cReward?.economics ? (JSON.parse(cReward.economics) as { actualValuePerHourCents?: number | null }).actualValuePerHourCents ?? null : null,
            reviewTimeHours: null,
            completed: ["COMPLETED", "EXPIRED", "REJECTED", "FAILED"].includes(c.status),
          };
        });
        const reliability = computeSourceReliability({ source: campaign.source, campaigns: reliabilityInput });
        repos.sourceReliability.upsert({
          source: reliability.source,
          campaignCount: reliability.campaignCount,
          approvalRate: reliability.approvalRate,
          rejectionRate: reliability.rejectionRate,
          rewardVarianceCents2: reliability.rewardVarianceCents2,
          averageValuePerHourCents: reliability.averageValuePerHourCents,
          averageReviewTimeHours: reliability.averageReviewTimeHours,
          completionRate: reliability.completionRate,
          reliabilityScore: reliability.reliabilityScore,
          notes: reliability.notes,
          correlationId,
        });

        // §27 replacement analysis after terminal completion.
        const candidates = repos.campaigns.listByStatus("CANDIDATE");
        const maxActive = repos.settings.getNumber("capacity.max_active_campaigns") ?? 5;
        const activeCount = repos.campaigns.list().filter((c) => ["ACTIVE", "CONTENT_PLANNING", "CONTENT_CREATING", "COMPLIANCE_REVIEW", "READY_TO_PUBLISH", "PUBLISHED", "SUBMITTED", "UNDER_REVIEW", "EARNING"].includes(c.status)).length;
        const scores = repos.intelligence.latestScoreByCampaign();
        const rewardByCampaign = new Map(repos.rewards.listRecent(200).map((r) => [r.campaignId, r]));
        const replacement = selectReplacementCampaign({
          candidates: candidates.map((c) => {
            const cReward = rewardByCampaign.get(c.id);
            const econ = cReward?.economics ? (JSON.parse(cReward.economics) as { actualValuePerHourCents?: number | null }) : null;
            const score = scores.get(c.id);
            return {
              campaignId: c.id,
              name: c.name,
              trustScore: score?.trustScore ?? null,
              economicScore: score?.economicScore ?? null,
              actualValuePerHourCents: econ?.actualValuePerHourCents ?? null,
              sourceReliability: reliability.reliabilityScore,
              totalScore: score?.totalScore ?? null,
            };
          }),
          capacityAvailable: activeCount < maxActive,
        });
        repos.completions.insert({
          campaignId,
          eligible: evaluation.eligible,
          recommendation: "REPLACEMENT_EVALUATED",
          conditions: evaluation.conditions as unknown as Array<Record<string, unknown>>,
          reasons: [`capacity released: ${release.reason}`],
          capacityReleased: true,
          replacementCampaignId: replacement.selected?.campaignId ?? null,
          replacementDetail: replacement as unknown as Record<string, unknown>,
          correlationId,
        });
        if (replacement.selected) {
          repos.notifications.notify({
            kind: "REPLACEMENT_READY",
            campaignId: replacement.selected.campaignId,
            title: "Replacement campaign recommended",
            body: replacement.reason,
            correlationId,
          });
        }
        repos.events.emitEvent({
          eventType: "CAPACITY_RELEASED",
          actor: "agent:campaign_completion",
          correlationId,
          campaignId,
          payload: { reason: release.reason, replacement: replacement.selected?.name ?? null, postmortemLessons: postmortem.lessons.length },
        });
      }

      return {
        ok: true,
        eligible: evaluation.eligible,
        recommendation: evaluation.recommendation,
        capacityReleased: release.release,
        conditions: evaluation.conditions.map((c) => `${c.condition}=${c.status}`),
      };
    },

    /**
     * submission_scan (Phase 6 §13, §24): periodic dispatch over all
     * in-flight submissions and near-terminal campaigns. Chains a status
     * check per awaiting submission and a completion evaluation per
     * campaign with submissions.
     */
    submission_scan: async ({ repos, task }): Promise<Record<string, unknown>> => {
      const correlationId = task.correlationId;
      const awaiting = repos.submissions.listAwaitingExternal();
      let chained = 0;
      for (const submission of awaiting) {
        await repos.tasks.enqueue({
          jobType: "submission_status_check",
          correlationId,
          campaignId: submission.campaignId,
          idempotencyKey: `submission_status_check:${submission.id}:${Math.floor(Date.now() / 300_000)}`,
          payload: { campaignId: submission.campaignId, submissionId: submission.id },
        });
        chained++;
      }
      // Completion evaluation for campaigns that have submissions and are
      // past publishing (PUBLISHED/SUBMITTED/UNDER_REVIEW/EARNING).
      const campaignsWithSubmissions = new Set(repos.submissions.listRecent(200).map((s) => s.campaignId));
      let completions = 0;
      for (const campaignId of campaignsWithSubmissions) {
        const campaign = repos.campaigns.getById(campaignId);
        if (!campaign) continue;
        if (!["PUBLISHED", "SUBMITTED", "UNDER_REVIEW", "EARNING"].includes(campaign.status)) continue;
        await repos.tasks.enqueue({
          jobType: "campaign_completion",
          correlationId,
          campaignId,
          idempotencyKey: `campaign_completion:${campaignId}:${Math.floor(Date.now() / 300_000)}`,
          payload: { campaignId },
        });
        completions++;
      }
      return { ok: true, awaitingStatus: awaiting.length, chainedStatusChecks: chained, completionEvaluations: completions };
    },

    /**
     * audience_insights (system completion): aggregate REAL analytics
     * snapshots into per-platform audience insights. The strategy engine
     * reads these — with data, generation becomes audience-aware; without
     * data the insight honestly stays INSUFFICIENT_DATA.
     */
    audience_insights: async ({ repos, task }): Promise<Record<string, unknown>> => {
      const correlationId = task.correlationId;
      const platforms = new Set<string>();
      for (const snap of repos.analytics.listRecent(500)) platforms.add(snap.platform);

      const updated: Array<{ platform: string; dataAvailable: boolean; notes: string }> = [];
      for (const platform of platforms) {
        const snapshots = repos.analytics
          .listRecent(500)
          .filter((s) => s.platform === platform)
          .map((s) => {
            let metrics: Array<{ platform: string; metric: string; value: number; timestamp: string }> = [];
            try {
              metrics = JSON.parse(s.metrics) as typeof metrics;
            } catch {
              metrics = [];
            }
            return { capturedAt: s.capturedAt, metrics };
          });
        const insight = aggregateAudienceInsight(platform, snapshots);
        // Persist into the audience repo the strategy engine already reads.
        repos.audience.upsert({
          platform,
          dataAvailable: insight.dataAvailable,
          ageBuckets: null,
          geography: null,
          activeTimes: null,
          contentPreferences: null,
          topics: null,
          retentionPatterns: null,
          engagementPatterns: insight.engagementPatterns,
          followerGrowth: null,
          notes: insight.notes,
        });
        updated.push({ platform, dataAvailable: insight.dataAvailable, notes: insight.notes });
        repos.events.emitEvent({
          eventType: "AUDIENCE_INSIGHT_UPDATED",
          actor: "agent:audience_insights",
          correlationId,
          payload: { platform, dataAvailable: insight.dataAvailable, derivedFrom: insight.derivedFrom },
        });
      }
      return { ok: true, platforms: [...platforms].length, updated };
    },

    /**
     * autopilot_start (Phase 8): ONE CLICK end-to-end run. Spawns the
     * AutopilotConductor as a background coroutine and returns immediately —
     * the conductor enqueues the real pipeline jobs (same idempotency keys
     * as the natural chain) and this worker stays free to execute them.
     */
    autopilot_start: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const runId = String(payload.runId ?? "");
      const resume = payload.resume === true;
      if (!runId) {
        throw toAppError(
          new Error("autopilot_start requires payload.runId"),
          "agent.jobs.autopilot_start",
          task.correlationId,
        );
      }
      const run = repos.autopilot.get(runId);
      if (!run) {
        throw toAppError(
          new Error(`Autopilot run ${runId} not found`),
          "agent.jobs.autopilot_start",
          task.correlationId,
        );
      }
      if (["RUNNING", "CANCEL_REQUESTED"].includes(run.status)) {
        return { ok: true, skipped: true, reason: `run already ${run.status}` };
      }
      // Traceability: remember which task drove this run.
      repos.autopilot.patch(runId, { taskId: task.id });
      repos.events.emitEvent({
        eventType: "AUTOPILOT_TASK_RECEIVED",
        actor: "agent:autopilot_start",
        correlationId: task.correlationId,
        campaignId: run.campaignId,
        payload: { runId, resume },
      });
      // Fire-and-forget coroutine: the scheduler must return to processing
      // the stage tasks the conductor enqueues.
      void AutopilotConductor.run({ repos, runId, resume }).catch((err: unknown) => {
        const appErr = toAppError(err, "agent.autopilot", task.correlationId);
        repos.autopilot.patch(runId, {
          status: "FAILED",
          error: appErr.message,
          finishedAt: new Date().toISOString(),
          currentStage: null,
        });
        repos.events.logError(appErr, "agent.autopilot", task.correlationId);
      });
      return { ok: true, runId, resume, spawned: true };
    },

    /**
     * campaign_discovery (Phase 9 + Phase 10): the agent finds campaigns
     * itself. Scans the operator-configured listing sources; when a source is
     * a JavaScript-rendered app (static fetch extracts nothing — e.g.
     * whop.com/discover), the page is re-rendered in the REAL browser (the
     * operator's logged-in Whop profile when connected) and the SAME
     * extraction + LLM-validation pipeline runs on the rendered DOM.
     * robots.txt is always respected; nothing is fabricated.
     */
    campaign_discovery: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const force = payload.force === true;
      const enabled = repos.settings.get(SETTING_KEYS.discoveryEnabled) !== "false";
      if (!enabled) {
        return { ok: true, skipped: true, reason: "discovery disabled (discovery.enabled=false)" };
      }
      const sources = repos.discovery.listEnabled();
      if (sources.length === 0) {
        return { ok: true, skipped: true, reason: "No discovery sources configured — add one on the Discovery page (any public listing page or JSON API)." };
      }
      // Interval gating (a "Scan Now" force run bypasses it).
      const intervalMin = Math.max(10, repos.settings.getNumber(SETTING_KEYS.discoveryInterval) ?? 60);
      if (!force) {
        const lastScan = repos.settings.get("discovery.last_scan_at");
        if (lastScan) {
          const elapsedMin = (Date.now() - Date.parse(lastScan)) / 60_000;
          if (Number.isFinite(elapsedMin) && elapsedMin < intervalMin) {
            return { ok: true, skipped: true, reason: `Not due yet — last scan ${Math.max(0, Math.round(elapsedMin))}m ago, interval ${intervalMin}m.` };
          }
        }
      }
      const maxCandidates = Math.max(1, Math.min(20, repos.settings.getNumber(SETTING_KEYS.discoveryMaxCandidates) ?? 5));
      browserRepos = repos;
      const browserLayerOn = repos.settings.get(SETTING_KEYS.browserEnabled) !== "false";
      const discovery = new CampaignDiscoveryService({
        llm: llmClient,
        renderer: browserLayerOn ? browserRenderer : null,
      });
      const result = await discovery.scanAll(repos, { maxCandidates });
      await browserRenderer.closeAll().catch(() => undefined);
      repos.settings.set("discovery.last_scan_at", new Date().toISOString(), "agent:campaign_discovery");
      repos.events.emitEvent({
        eventType: "DISCOVERY_SCAN_COMPLETED",
        actor: "agent:campaign_discovery",
        correlationId: task.correlationId,
        payload: {
          scanned: result.scanned,
          created: result.created,
          duplicates: result.duplicates,
          sources: result.perSource.map((s) => ({ url: s.sourceUrl, status: s.status, created: s.summary.created, duplicates: s.summary.duplicates })),
        },
      });
      return {
        ok: true,
        scanned: result.scanned,
        created: result.created,
        duplicates: result.duplicates,
        perSource: result.perSource.map((s) => ({
          url: s.sourceUrl,
          status: s.status,
          summary: s.summary,
        })),
        campaignIds: result.perSource.flatMap((s) => s.createdCampaignIds),
      };
    },

    /**
     * autopilot_loop (Phase 9): CONTINUOUS operation — when the previous run
     * has ended and candidates exist, start the next run automatically so the
     * operator never presses RUN twice. Honesty rules:
     *  - An AWAITING_HUMAN run is respected until it is resolved (resumed /
     *    cancelled) or older than autopilot.loop_stale_await_hours.
     *  - The loop never approves anything itself — autonomy gates still apply.
     *  - A cooldown (autopilot.loop_interval_minutes) separates runs.
     */
    autopilot_loop: async ({ repos, task }): Promise<Record<string, unknown>> => {
      const enabled = repos.settings.get(SETTING_KEYS.autopilotLoopEnabled) !== "false";
      if (!enabled) {
        return { ok: true, skipped: true, reason: "autopilot loop disabled (autopilot.loop_enabled=false)" };
      }
      if (repos.autopilot.hasActiveRun()) {
        return { ok: true, skipped: true, reason: "A run is already active." };
      }
      const latest = repos.autopilot.latest();
      if (latest) {
        if (latest.status === "AWAITING_HUMAN") {
          const staleHours = Math.max(1, repos.settings.getNumber(SETTING_KEYS.autopilotLoopStaleAwait) ?? 24);
          const ageMs = Date.now() - Date.parse(latest.finishedAt ?? latest.updatedAt ?? latest.createdAt);
          const ageHours = Number.isFinite(ageMs) ? ageMs / 3_600_000 : Infinity;
          if (ageHours < staleHours) {
            return {
              ok: true,
              skipped: true,
              reason: `Last run is waiting for you (AWAITING_HUMAN, ${Math.max(0, Math.round(ageHours))}h old) — resolve it (Resume after fixing, or Cancel) so the loop can continue. It will be auto-cancelled after ${staleHours}h.`,
            };
          }
          // Stale await: cancel it honestly so the loop can try a fresh run
          // (the fresh run consults lessons from the failed attempt).
          repos.autopilot.patch(latest.id, {
            status: "CANCELLED",
            summary: `Auto-cancelled by the autopilot loop: awaiting-human for ${Math.round(ageHours)}h (> ${staleHours}h limit).`,
            finishedAt: latest.finishedAt ?? new Date().toISOString(),
          });
          repos.notifications.notify({
            kind: "AUTOPILOT_LOOP_STALE_CANCEL",
            title: "Stale autopilot run auto-cancelled",
            body: `Run ${latest.id.slice(0, 8)} waited for human action for ${Math.round(ageHours)}h and was cancelled by the loop so a fresh run can start. Fix the blocker it reported (see the Autopilot page) to let future runs complete.`,
            severity: "warning",
            correlationId: task.correlationId,
          });
        } else if (latest.finishedAt) {
          const cooldownMin = Math.max(5, repos.settings.getNumber(SETTING_KEYS.autopilotLoopInterval) ?? 30);
          const elapsedMin = (Date.now() - Date.parse(latest.finishedAt)) / 60_000;
          if (Number.isFinite(elapsedMin) && elapsedMin < cooldownMin) {
            return { ok: true, skipped: true, reason: `Cooldown — last run ended ${Math.max(0, Math.round(elapsedMin))}m ago (interval ${cooldownMin}m).` };
          }
        }
      }
      const candidates = repos.campaigns.listByStatus("CANDIDATE");
      if (candidates.length === 0) {
        return {
          ok: true,
          skipped: true,
          reason: "No CANDIDATE campaigns right now — discovery will add more (or add one manually); the loop continues automatically.",
        };
      }
      const correlationId = newCorrelationId();
      const run = repos.autopilot.createRun({ trigger: "system:autopilot_loop", correlationId });
      await repos.tasks.enqueue({
        jobType: "autopilot_start",
        correlationId,
        payload: { runId: run.id },
      });
      repos.events.emitEvent({
        eventType: "AUTOPILOT_LOOP_STARTED_RUN",
        actor: "agent:autopilot_loop",
        correlationId,
        payload: { runId: run.id, candidates: candidates.length },
      });
      return { ok: true, startedRunId: run.id, candidates: candidates.length, trigger: "system:autopilot_loop" };
    },

    /**
     * browser_login (Phase 10): sign into a platform with the OPERATOR'S OWN
     * account (email+password from the vault) in a real browser with a
     * persistent profile. Honest outcomes only — the session row records
     * LOGGED_IN / NEEDS_HUMAN (CAPTCHA/OTP/2FA — never bypassed, a human
     * checkpoint is raised) / INVALID_CREDENTIALS / SELECTOR_DRIFT /
     * BROWSER_UNAVAILABLE. Scheduled periodically + on demand (Accounts page
     * → Test Login).
     */
    browser_login: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      browserRepos = repos;
      const all = payload.all === true;
      const platforms = all
        ? ["whop"]
        : [String(payload.platform ?? "whop").trim().toLowerCase()];
      const manager = sessionManagerFor(repos);
      const results: Array<Record<string, unknown>> = [];
      for (const platform of platforms) {
        const outcome = await manager.ensureLogin(platform, { correlationId: task.correlationId });
        results.push({
          platform,
          status: outcome.status,
          note: outcome.note,
          humanReason: outcome.humanReason ?? null,
          screenshot: outcome.screenshot ?? null,
        });
      }
      return { ok: true, results, statuses: Object.fromEntries(results.map((r) => [r.platform, r.status])) };
    },

    /**
     * browser_join (Phase 10): join a Whop campaign FOR REAL with the
     * operator's logged-in session — open the campaign page, click join,
     * complete a FREE checkout (PAID checkouts always stop for a payment
     * approval; nothing is ever paid automatically). Runs inside the
     * autopilot JOIN stage for whop.com campaigns; idempotent per campaign.
     */
    browser_join: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      browserRepos = repos;
      const campaignId = String(payload.campaignId ?? "");
      const correlationId = task.correlationId;
      if (!campaignId) return { ok: false, code: "VALIDATION_ERROR", reason: "no campaignId" };
      const campaign = repos.campaigns.getById(campaignId);
      if (!campaign) return { ok: false, code: "NOT_FOUND", reason: `campaign ${campaignId} not found` };
      if (!campaign.sourceUrl || !browserJoinEligible(campaign)) {
        return {
          ok: false,
          code: "NOT_BROWSER_CAMPAIGN",
          reason: `Campaign "${campaign.name}" is not on a platform with a browser join flow (sourceUrl host must be whop.com; got ${campaign.sourceUrl ?? "none"}).`,
        };
      }

      const manager = sessionManagerFor(repos);
      // Login guard: refresh an expired session first (honest when absent).
      const session = repos.browserSessions.get("whop");
      if (session?.status !== "LOGGED_IN") {
        const login = await manager.ensureLogin("whop", { correlationId });
        if (login.status !== "OK") {
          return {
            ok: false,
            code: login.status,
            reason: `Whop login is not active — ${login.note}`,
          };
        }
      }

      let outcome;
      try {
        outcome = await manager.withPlatformPage("whop", (page) =>
          whopJoin(page, { campaignUrl: campaign.sourceUrl!, campaignName: campaign.name }),
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, code: "BROWSER_ERROR", reason: `Browser join could not run: ${message}` };
      }

      if (outcome.status === "NEEDS_HUMAN" || outcome.status === "PAID_ACTION_BLOCKED") {
        // The session manager raises login challenges; join-time challenges
        // raise their own checkpoint here (one live checkpoint per campaign).
        const open = repos.humanCheckpoints.open();
        if (!open.some((c) => c.checkpoint === "BROWSER_JOIN" && c.campaignId === campaignId)) {
          repos.humanCheckpoints.pause({
            campaignId,
            taskId: null,
            correlationId,
            checkpoint: "BROWSER_JOIN",
            reason: outcome.humanReason ?? "CAPTCHA_REQUIRED",
            question: `Joining "${campaign.name}" on Whop needs a one-time human step: ${outcome.note} Run \`npm run login:whop\` (same browser profile), complete it once, then press Resume on the Autopilot page.`,
            requiredInput: `one-time completion of the Whop join step (${outcome.humanReason ?? "challenge"})`,
            workflowState: { campaignId, runJoinStage: true },
          });
        }
        repos.notifications.notify({
          kind: "BROWSER_JOIN_PAUSED",
          campaignId,
          title: "Whop join needs your action",
          body: outcome.note,
          severity: "warning",
          correlationId,
        });
      }
      return {
        ok: outcome.status === "OK" || outcome.status === "ALREADY_DONE",
        code: outcome.status,
        reason: outcome.note,
        alreadyMember: outcome.status === "ALREADY_DONE",
        screenshot: outcome.screenshot ?? null,
        priceHint: outcome.detail?.priceHint ?? null,
      };
    },
  };
}
