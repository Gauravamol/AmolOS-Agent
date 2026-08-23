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

export interface JobContext {
  repos: Repos;
  task: TaskRow;
  payload: Record<string, unknown>;
}

export type JobHandler = (ctx: JobContext) => Promise<Record<string, unknown>>;

export interface JobDeps {
  /** LLM registry (Z.AI primary, Ollama fallback); null disables LLM features. */
  llm: LlmRegistry | null;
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

    if (plan.generationRequired) {
      // Honest: Phase 3 plans generation; Phase 4 executes it.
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
  };
}
