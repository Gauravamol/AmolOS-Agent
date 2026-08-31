/**
 * Phase 1 schema (spec §17). Additional phase tables (Content, PlatformPost,
 * Submission, AnalyticsSnapshot, ...) are added by later migrations.
 */
import { sqliteTable, text, integer, uniqueIndex, index } from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: text("role").notNull().default("admin"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const oauthConnections = sqliteTable(
  "oauth_connections",
  {
    id: text("id").primaryKey(),
    provider: text("provider").notNull(), // youtube | instagram | gmail | whop
    status: text("status").notNull().default("NOT_CONNECTED"), // NOT_CONNECTED | REQUIRES_CREDENTIALS | CONNECTED | EXPIRED | ERROR
    // AES-256-GCM encrypted JSON blob; never returned to the frontend
    encryptedCredentials: text("encrypted_credentials"),
    accountName: text("account_name"),
    scopes: text("scopes"),
    lastCheckedAt: text("last_checked_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("oauth_provider_unique").on(t.provider)],
);

export const campaigns = sqliteTable(
  "campaigns",
  {
    id: text("id").primaryKey(),
    source: text("source").notNull(), // manual | whop
    sourceUrl: text("source_url"),
    externalId: text("external_id"),
    name: text("name").notNull(),
    description: text("description"),
    status: text("status").notNull(), // canonical campaign state
    deadline: text("deadline"),
    rewardModel: text("reward_model"),
    cpmAdvertised: integer("cpm_advertised"),
    platforms: text("platforms").notNull().default("[]"), // JSON array
    requirements: text("requirements"),
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("campaigns_status_idx").on(t.status),
    uniqueIndex("campaign_source_external_unique").on(t.source, t.externalId),
  ],
);

export const campaignStateHistory = sqliteTable(
  "campaign_state_history",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    fromState: text("from_state"),
    toState: text("to_state").notNull(),
    transitionReason: text("transition_reason").notNull(),
    actor: text("actor").notNull(),
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("csh_campaign_idx").on(t.campaignId, t.createdAt)],
);

export const campaignRules = sqliteTable("campaign_rules", {
  id: text("id").primaryKey(),
  campaignId: text("campaign_id")
    .notNull()
    .references(() => campaigns.id),
  ruleKey: text("rule_key").notNull(),
  value: text("value"),
  evidence: text("evidence").notNull().default("UNKNOWN"), // OBSERVED | INFERRED | UNKNOWN
  sourceReference: text("source_reference"),
  createdAt: text("created_at").notNull(),
});

export const campaignScores = sqliteTable("campaign_scores", {
  id: text("id").primaryKey(),
  campaignId: text("campaign_id")
    .notNull()
    .references(() => campaigns.id),
  trustScore: integer("trust_score"),
  economicScore: integer("economic_score"),
  effortScore: integer("effort_score"),
  riskScore: integer("risk_score"),
  audienceFitScore: integer("audience_fit_score"),
  totalScore: integer("total_score"),
  reasoning: text("reasoning"),
  confidence: integer("confidence"),
  correlationId: text("correlation_id").notNull(),
  createdAt: text("created_at").notNull(),
});

export const agentTasks = sqliteTable(
  "agent_tasks",
  {
    id: text("id").primaryKey(),
    jobType: text("job_type").notNull(),
    state: text("state").notNull().default("PENDING"), // PENDING|CLAIMED|RUNNING|SUCCEEDED|FAILED|RETRY_WAIT|CANCELLED
    idempotencyKey: text("idempotency_key"),
    payload: text("payload"), // JSON
    result: text("result"), // JSON
    error: text("error"), // JSON structured error
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    correlationId: text("correlation_id").notNull(),
    campaignId: text("campaign_id"),
    nextRunAt: text("next_run_at").notNull(),
    claimedAt: text("claimed_at"),
    claimedBy: text("claimed_by"),
    startedAt: text("started_at"),
    finishedAt: text("finished_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("agent_task_idempotency_unique").on(t.idempotencyKey),
    index("agent_task_due_idx").on(t.state, t.nextRunAt),
  ],
);

export const agentEvents = sqliteTable(
  "agent_events",
  {
    id: text("id").primaryKey(),
    eventType: text("event_type").notNull(),
    campaignId: text("campaign_id"),
    taskId: text("task_id"),
    actor: text("actor").notNull(),
    correlationId: text("correlation_id").notNull(),
    payload: text("payload").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("agent_event_correlation_idx").on(t.correlationId)],
);

export const agentDecisions = sqliteTable("agent_decisions", {
  id: text("id").primaryKey(),
  campaignId: text("campaign_id")
    .notNull()
    .references(() => campaigns.id),
  decision: text("decision").notNull(), // e.g. JOIN | SKIP
  reasoning: text("reasoning").notNull(),
  scoreId: text("score_id"),
  correlationId: text("correlation_id").notNull(),
  createdAt: text("created_at").notNull(),
});

export const errorLogs = sqliteTable(
  "error_logs",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(),
    message: text("message").notNull(),
    retryable: integer("retryable", { mode: "boolean" }).notNull(),
    severity: text("severity").notNull(),
    source: text("source").notNull(),
    correlationId: text("correlation_id"),
    details: text("details"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("error_log_correlation_idx").on(t.correlationId)],
);

export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    action: text("action").notNull(),
    actor: text("actor").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    correlationId: text("correlation_id"),
    details: text("details"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("audit_correlation_idx").on(t.correlationId)],
);

export const systemSettings = sqliteTable("system_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  description: text("description"),
  updatedAt: text("updated_at").notNull(),
});

// ---------------------------------------------------------------------------
// Phase 3: content intelligence (§44). Requirement compilation, execution
// plans, strategies, calendar, ideas, assets + provenance, audience,
// experiments, LLM executions, quality scores, compliance checks.
// ---------------------------------------------------------------------------

export const campaignRequirements = sqliteTable(
  "campaign_requirements",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    contentMode: text("content_mode").notNull(), // canonical ContentMode | UNKNOWN
    contentModeConfidence: integer("content_mode_confidence").notNull(),
    contentModeReasoning: text("content_mode_reasoning").notNull(),
    candidates: text("candidates").notNull().default("[]"), // JSON array
    requirements: text("requirements").notNull(), // JSON ContentRequirements
    conflicts: text("conflicts").notNull().default("[]"), // JSON
    ambiguities: text("ambiguities").notNull().default("[]"), // JSON
    unknownFields: text("unknown_fields").notNull().default("[]"), // JSON
    humanActionRequired: integer("human_action_required", { mode: "boolean" }).notNull().default(false),
    humanActionReason: text("human_action_reason"),
    compiledBy: text("compiled_by").notNull(), // deterministic | deterministic+llm
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("campaign_requirements_campaign_unique").on(t.campaignId)],
);

export const requirementEvidence = sqliteTable(
  "requirement_evidence",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    field: text("field").notNull(),
    value: text("value").notNull(),
    classification: text("classification").notNull(), // OBSERVED | INFERRED | UNKNOWN
    sourceText: text("source_text"),
    sourceReference: text("source_reference").notNull(),
    interpretation: text("interpretation").notNull(),
    confidence: integer("confidence").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("requirement_evidence_campaign_idx").on(t.campaignId)],
);

export const contentExecutionPlans = sqliteTable(
  "content_execution_plans",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    contentMode: text("content_mode").notNull(),
    status: text("status").notNull(), // ACTIVE | HUMAN_ACTION_REQUIRED | RULE_CONFLICT
    workflow: text("workflow").notNull().default("[]"), // JSON
    platforms: text("platforms").notNull().default("[]"), // JSON
    requiredAssets: text("required_assets").notNull().default("[]"), // JSON
    optionalAssets: text("optional_assets").notNull().default("[]"), // JSON
    generationRequired: integer("generation_required", { mode: "boolean" }).notNull().default(false),
    generationProvider: text("generation_provider"),
    generationProviderStatus: text("generation_provider_status").notNull().default("NOT_APPLICABLE"),
    strategyRequired: integer("strategy_required", { mode: "boolean" }).notNull().default(false),
    editingRequired: integer("editing_required", { mode: "boolean" }).notNull().default(false),
    captionPlan: text("caption_plan").notNull().default("[]"), // JSON
    hashtagPlan: text("hashtag_plan").notNull().default("[]"), // JSON
    mentionPlan: text("mention_plan").notNull().default("[]"), // JSON
    ctaPlan: text("cta_plan").notNull().default("[]"), // JSON
    postingSchedule: text("posting_schedule"),
    submissionPlan: text("submission_plan").notNull().default("[]"), // JSON
    complianceRequirements: text("compliance_requirements").notNull().default("[]"), // JSON
    humanActions: text("human_actions").notNull().default("[]"), // JSON
    unknowns: text("unknowns").notNull().default("[]"), // JSON
    confidence: integer("confidence").notNull(),
    reasoning: text("reasoning").notNull(),
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("content_execution_plan_campaign_unique").on(t.campaignId)],
);

export const contentStrategies = sqliteTable(
  "content_strategies",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    executionPlanId: text("execution_plan_id"),
    objective: text("objective"),
    audience: text("audience"),
    concept: text("concept"),
    hook: text("hook"),
    format: text("format"),
    durationSeconds: integer("duration_seconds"),
    storyStructure: text("story_structure"),
    visualDirection: text("visual_direction"),
    script: text("script"),
    cta: text("cta"),
    caption: text("caption"),
    hashtags: text("hashtags").notNull().default("[]"), // JSON
    thumbnail: text("thumbnail"),
    videoPrompt: text("video_prompt"),
    imagePrompt: text("image_prompt"),
    postingRecommendation: text("posting_recommendation"),
    experimentHypothesis: text("experiment_hypothesis"),
    status: text("status").notNull(), // DRAFT | INSUFFICIENT_DATA | REQUIRES_EXTERNAL_SERVICE | HUMAN_ACTION_REQUIRED
    provider: text("provider"),
    model: text("model"),
    promptVersion: text("prompt_version"),
    attempts: integer("attempts").notNull().default(0),
    qualityScore: integer("quality_score"),
    qualityReasoning: text("quality_reasoning"),
    complianceStatus: text("compliance_status").notNull().default("PENDING"), // PENDING|PASS|FAIL|UNKNOWN
    complianceSummary: text("compliance_summary"),
    reasoning: text("reasoning"),
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("content_strategies_campaign_idx").on(t.campaignId)],
);

export const contentCalendarItems = sqliteTable(
  "content_calendar_items",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(), // CAMPAIGN|ORIGINAL|MEME|STORY|EDUCATIONAL|COMMUNITY|EXPERIMENT
    platform: text("platform"),
    campaignId: text("campaign_id").references(() => campaigns.id),
    strategyId: text("strategy_id"),
    scheduledAt: text("scheduled_at"),
    status: text("status").notNull(), // IDEA|PLANNED|READY|DRAFT|COMPLIANCE_REVIEW|READY_TO_PUBLISH|PUBLISHED|FAILED|CANCELLED
    priority: integer("priority").notNull().default(50),
    reason: text("reason").notNull().default(""),
    executionPlanId: text("execution_plan_id"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("calendar_scheduled_idx").on(t.scheduledAt),
    index("calendar_campaign_idx").on(t.campaignId),
  ],
);

export const contentIdeas = sqliteTable("content_ideas", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  concept: text("concept").notNull(),
  source: text("source").notNull(), // meme-engine|story-engine|organic-engine|llm|operator
  rationale: text("rationale").notNull(),
  campaignId: text("campaign_id").references(() => campaigns.id),
  status: text("status").notNull().default("IDEA"), // IDEA | PLANNED | REJECTED
  createdAt: text("created_at").notNull(),
});

export const contentAssets = sqliteTable(
  "content_assets",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id").references(() => campaigns.id),
    strategyId: text("strategy_id"),
    sourceType: text("source_type").notNull(), // CAMPAIGN_PROVIDED|AI_GENERATED|USER_CREATED|IMPORTED|DERIVED
    sourceReference: text("source_reference"),
    checksum: text("checksum"),
    perceptualHash: text("perceptual_hash"),
    provider: text("provider"),
    parentAssetId: text("parent_asset_id"),
    assetPath: text("asset_path"),
    metadata: text("metadata").notNull().default("{}"), // JSON
    status: text("status").notNull().default("PLANNED"), // PLANNED|IMPORTED|GENERATED|VALIDATED|READY|FAILED
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("content_assets_campaign_idx").on(t.campaignId),
    index("content_assets_checksum_idx").on(t.checksum),
  ],
);

export const audienceInsights = sqliteTable(
  "audience_insights",
  {
    id: text("id").primaryKey(),
    platform: text("platform").notNull(),
    data: text("data").notNull(), // JSON AudienceInsight
    dataAvailable: integer("data_available", { mode: "boolean" }).notNull().default(false),
    notes: text("notes"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("audience_platform_unique").on(t.platform)],
);

export const contentExperiments = sqliteTable("content_experiments", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  hypothesis: text("hypothesis").notNull(),
  variants: text("variants").notNull().default("[]"), // JSON
  metric: text("metric").notNull(),
  status: text("status").notNull().default("PROPOSED"), // PROPOSED|RUNNING|COMPLETE
  result: text("result"), // JSON
  confidence: integer("confidence"),
  strategyId: text("strategy_id"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const llmExecutions = sqliteTable(
  "llm_executions",
  {
    id: text("id").primaryKey(),
    taskType: text("task_type").notNull(),
    promptVersion: text("prompt_version").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    inputHash: text("input_hash").notNull(),
    inputPreview: text("input_preview").notNull(),
    output: text("output"),
    promptTokens: integer("prompt_tokens"),
    completionTokens: integer("completion_tokens"),
    durationMs: integer("duration_ms"),
    success: integer("success", { mode: "boolean" }).notNull(),
    error: text("error"),
    costClass: text("cost_class").notNull(),
    correlationId: text("correlation_id").notNull(),
    campaignId: text("campaign_id"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("llm_exec_campaign_idx").on(t.campaignId),
    index("llm_exec_created_idx").on(t.createdAt),
  ],
);

export const contentQualityScores = sqliteTable("content_quality_scores", {
  id: text("id").primaryKey(),
  targetType: text("target_type").notNull(), // STRATEGY | ASSET
  targetId: text("target_id").notNull(),
  factors: text("factors").notNull(), // JSON
  total: integer("total"),
  reasoning: text("reasoning").notNull(),
  correlationId: text("correlation_id").notNull(),
  createdAt: text("created_at").notNull(),
});

export const complianceChecks = sqliteTable(
  "compliance_checks",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    targetType: text("target_type").notNull(), // STRATEGY | ASSET
    targetId: text("target_id").notNull(),
    status: text("status").notNull(), // PASS | FAIL | UNKNOWN
    checks: text("checks").notNull(), // JSON ComplianceCheck[]
    summary: text("summary").notNull(),
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("compliance_campaign_idx").on(t.campaignId)],
);
// ---------------------------------------------------------------------------
// Phase 4: campaign research, resource intelligence, asset intelligence,
// self-evaluation, postmortems, learning (§44).
// ---------------------------------------------------------------------------

export const campaignResearchReports = sqliteTable(
  "campaign_research_reports",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    researchStatus: text("research_status").notNull(),
    sources: text("sources").notNull().default("[]"), // JSON
    rules: text("rules").notNull().default("[]"), // JSON
    resources: text("resources").notNull().default("[]"), // JSON
    providedAssets: text("provided_assets").notNull().default("[]"), // JSON
    creatorExamples: text("creator_examples").notNull().default("[]"), // JSON
    patterns: text("patterns").notNull().default("[]"), // JSON
    observations: text("observations").notNull().default("[]"), // JSON
    inferences: text("inferences").notNull().default("[]"), // JSON
    unknowns: text("unknowns").notNull().default("[]"), // JSON
    conflicts: text("conflicts").notNull().default("[]"), // JSON
    recommendations: text("recommendations").notNull().default("[]"), // JSON
    recommendedMode: text("recommended_mode"),
    recommendedModeReasoning: text("recommended_mode_reasoning"),
    modeConfidenceDelta: integer("mode_confidence_delta").notNull().default(0),
    estimatedEffort: text("estimated_effort"), // JSON
    confidence: integer("confidence").notNull().default(0), // 0-100
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("research_report_campaign_unique").on(t.campaignId)],
);

export const contentSelfEvaluations = sqliteTable(
  "content_self_evaluations",
  {
    id: text("id").primaryKey(),
    contentId: text("content_id").notNull(),
    campaignId: text("campaign_id").references(() => campaigns.id),
    assetId: text("asset_id"),
    technicalScore: integer("technical_score"),
    visualScore: integer("visual_score"),
    audioScore: integer("audio_score"),
    hookScore: integer("hook_score"),
    campaignFitScore: integer("campaign_fit_score"),
    platformFitScore: integer("platform_fit_score"),
    brandFitScore: integer("brand_fit_score"),
    originalityScore: integer("originality_score"),
    complianceScore: integer("compliance_score"),
    overallScore: integer("overall_score"),
    decision: text("decision").notNull(), // PASS | REVISE | REGENERATE | HUMAN_ACTION_REQUIRED
    issues: text("issues").notNull().default("[]"), // JSON
    recommendations: text("recommendations").notNull().default("[]"), // JSON
    complianceStatus: text("compliance_status").notNull(),
    confidence: integer("confidence").notNull(),
    attempt: integer("attempt").notNull().default(1),
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("self_eval_content_idx").on(t.contentId),
    index("self_eval_campaign_idx").on(t.campaignId),
  ],
);

export const contentPostmortems = sqliteTable(
  "content_postmortems",
  {
    id: text("id").primaryKey(),
    contentId: text("content_id").notNull(),
    campaignId: text("campaign_id").references(() => campaigns.id),
    strategyId: text("strategy_id"),
    expectedResult: text("expected_result").notNull(),
    actualResult: text("actual_result"),
    performanceMetrics: text("performance_metrics"), // JSON
    observedOutcome: text("observed_outcome"),
    comparisonToCampaignExamples: text("comparison_to_campaign_examples"),
    hypotheses: text("hypotheses").notNull().default("[]"), // JSON
    confidence: integer("confidence").notNull().default(0),
    recommendations: text("recommendations").notNull().default("[]"), // JSON
    status: text("status").notNull(), // PENDING | INSUFFICIENT_DATA | COMPLETE
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("postmortem_content_idx").on(t.contentId)],
);

export const contentLearningHypotheses = sqliteTable("content_learning_hypotheses", {
  id: text("id").primaryKey(),
  hypothesis: text("hypothesis").notNull(),
  evidence: text("evidence").notNull(),
  evidenceCount: integer("evidence_count").notNull().default(0),
  confidence: integer("confidence").notNull().default(0),
  status: text("status").notNull().default("PROPOSED"), // PROPOSED|TESTING|SUPPORTED|WEAKENED|REJECTED
  strategyId: text("strategy_id"),
  campaignId: text("campaign_id"),
  correlationId: text("correlation_id").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});
// ---------------------------------------------------------------------------
// Phase 5: publishing, platform posts, analytics snapshots.
// ---------------------------------------------------------------------------

export const platformPosts = sqliteTable(
  "platform_posts",
  {
    id: text("id").primaryKey(),
    platformPostId: text("platform_post_id").notNull(),
    platform: text("platform").notNull(),
    accountId: text("account_id"),
    campaignId: text("campaign_id").references(() => campaigns.id),
    contentId: text("content_id").notNull(),
    assetId: text("asset_id"),
    url: text("url"),
    status: text("status").notNull(), // READY_TO_PUBLISH | PUBLISHING | PUBLISHED | PUBLISH_VERIFYING | PUBLISH_FAILED | PUBLISH_RETRY_WAIT | VERIFICATION_UNAVAILABLE
    publishedAt: text("published_at"),
    idempotencyKey: text("idempotency_key").notNull(),
    correlationId: text("correlation_id").notNull(),
    metadata: text("metadata").notNull().default("{}"), // JSON
    verificationStatus: text("verification_status"),
    verificationDetail: text("verification_detail"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("platform_post_idempotency_unique").on(t.idempotencyKey),
    index("platform_post_campaign_idx").on(t.campaignId),
    index("platform_post_platform_idx").on(t.platform, t.platformPostId),
  ],
);

export const analyticsSnapshots = sqliteTable(
  "analytics_snapshots",
  {
    id: text("id").primaryKey(),
    platformPostId: text("platform_post_id").notNull(),
    platform: text("platform").notNull(),
    campaignId: text("campaign_id").references(() => campaigns.id),
    contentId: text("content_id"),
    capturedAt: text("captured_at").notNull(),
    ageLabel: text("age_label").notNull(), // early | 6h | 24h | 48h | 7d | custom
    metrics: text("metrics").notNull().default("[]"), // JSON RawPlatformMetric[]
    notes: text("notes"),
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("analytics_post_idx").on(t.platformPostId, t.capturedAt),
    index("analytics_campaign_idx").on(t.campaignId),
  ],
);
// ---------------------------------------------------------------------------
// Phase 5 addendum: open-ended task intelligence, dynamic toolchain,
// human checkpoints, monetization assessments, email classifications.
// ---------------------------------------------------------------------------

export const campaignTasks = sqliteTable(
  "campaign_tasks",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    taskType: text("task_type").notNull(), // TaskType (OTHER = fallback)
    candidateTaskTypes: text("candidate_task_types").notNull().default("[]"), // JSON
    requiredCapabilities: text("required_capabilities").notNull().default("[]"), // JSON
    platformCapabilities: text("platform_capabilities").notNull().default("[]"), // JSON
    prohibitedCapabilities: text("prohibited_capabilities").notNull().default("[]"), // JSON
    evidence: text("evidence").notNull().default("[]"), // JSON signals
    confidence: integer("confidence").notNull().default(0),
    reasoning: text("reasoning").notNull().default(""),
    ambiguities: text("ambiguities").notNull().default("[]"), // JSON
    requirements: text("requirements").notNull().default("{}"), // JSON CompiledTaskRequirements
    humanActionRequired: integer("human_action_required").notNull().default(0),
    humanActionReason: text("human_action_reason"),
    status: text("status").notNull().default("COMPILED"), // COMPILED | TOOLCHAIN_SELECTED | EXECUTING | BLOCKED | DONE
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("campaign_task_campaign_idx").on(t.campaignId),
    uniqueIndex("campaign_task_unique").on(t.campaignId, t.taskType),
  ],
);

export const toolchainPlans = sqliteTable(
  "toolchain_plans",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id").references(() => campaignTasks.id),
    campaignId: text("campaign_id").references(() => campaigns.id),
    selections: text("selections").notNull().default("[]"), // JSON ToolSelection[]
    unsatisfiedCapabilities: text("unsatisfied_capabilities").notNull().default("[]"), // JSON
    status: text("status").notNull(), // READY | REQUIRES_CREDENTIALS | REQUIRES_EXTERNAL_SERVICE | PAYMENT_AUTHORIZATION_REQUIRED | HUMAN_ACTION_REQUIRED
    estimatedCostClass: text("estimated_cost_class").notNull().default("FREE"),
    confidence: integer("confidence").notNull().default(0),
    reasoning: text("reasoning").notNull().default(""),
    decisionLog: text("decision_log").notNull().default("[]"), // JSON
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("toolchain_task_idx").on(t.taskId)],
);

export const humanCheckpoints = sqliteTable(
  "human_checkpoints",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id").references(() => campaigns.id),
    taskId: text("task_id"),
    correlationId: text("correlation_id").notNull(),
    checkpoint: text("checkpoint").notNull(),
    reason: text("reason").notNull(), // EscalationReason
    question: text("question").notNull(),
    requiredInput: text("required_input").notNull(),
    workflowState: text("workflow_state").notNull().default("{}"), // JSON
    resolvedAt: text("resolved_at"),
    response: text("response"),
    resumeOutcome: text("resume_outcome"), // RESUMED | CANCELLED | ESCALATED_FURTHER
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("human_checkpoint_campaign_idx").on(t.campaignId), index("human_checkpoint_open_idx").on(t.resolvedAt)],
);

export const monetizationAssessments = sqliteTable(
  "monetization_assessments",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    advertisedRewardCents: integer("advertised_reward_cents"),
    approvalProbability: integer("approval_probability").notNull().default(0), // 0..100
    productionEffortHours: integer("production_effort_hours").notNull().default(0),
    productionTimeHours: integer("production_time_hours").notNull().default(0),
    toolCostCents: integer("tool_cost_cents").notNull().default(0),
    expectedRewardCents: integer("expected_reward_cents").notNull().default(0),
    expectedValuePerHourCents: integer("expected_value_per_hour_cents").notNull().default(0),
    audienceFitScore: integer("audience_fit_score"),
    reachPotentialScore: integer("reach_potential_score").notNull().default(0),
    reuseValueScore: integer("reuse_value_score").notNull().default(0),
    platformMonetizationPotential: integer("platform_monetization_potential").notNull().default(0),
    campaignDurationDays: integer("campaign_duration_days"),
    accountEligibility: integer("account_eligibility").notNull().default(0),
    risk: integer("risk").notNull().default(0),
    confidence: integer("confidence").notNull().default(0),
    dominantObjective: text("dominant_objective").notNull().default("CAMPAIGN_REWARD"),
    reasoning: text("reasoning").notNull().default(""),
    unknowns: text("unknowns").notNull().default("[]"), // JSON
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("monetization_campaign_idx").on(t.campaignId)],
);

export const emailClassifications = sqliteTable(
  "email_classifications",
  {
    id: text("id").primaryKey(),
    messageId: text("message_id").notNull(),
    subject: text("subject").notNull(),
    receivedAt: text("received_at").notNull(),
    snippet: text("snippet").notNull().default(""),
    classification: text("classification").notNull(), // EmailClass
    campaignId: text("campaign_id").references(() => campaigns.id),
    accountProvider: text("account_provider"),
    confidence: integer("confidence").notNull().default(0),
    reasoning: text("reasoning").notNull().default(""),
    actionItems: text("action_items").notNull().default("[]"), // JSON
    containsVerificationCode: integer("contains_verification_code").notNull().default(0),
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("email_message_unique").on(t.messageId), index("email_campaign_idx").on(t.campaignId)],
);// ---------------------------------------------------------------------------
// Phase 6: submissions, proofs, packages, rejection analyses, rewards,
// completions, campaign postmortems, source reliability, notifications.
// Historical truth is append-only (§42): statuses are never overwritten
// without a history record.
// ---------------------------------------------------------------------------

export const campaignSubmissions = sqliteTable(
  "campaign_submissions",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    /** Current submission state (canonical §12 states). */
    state: text("state").notNull().default("DRAFT"),
    submissionMode: text("submission_mode").notNull().default("MANUAL_ASSISTED"),
    submissionPlatform: text("submission_platform"),
    externalRef: text("external_ref"),
    externalStatus: text("external_status"),
    externalStatusRaw: text("external_status_raw"),
    submissionHash: text("submission_hash").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    contentIds: text("content_ids").notNull().default("[]"), // JSON
    packageData: text("package_data").notNull().default("{}"), // JSON SubmissionPackage
    requirements: text("requirements").notNull().default("{}"), // JSON CompiledSubmissionRequirements
    deadlineAssessment: text("deadline_assessment").notNull().default("{}"), // JSON
    validation: text("validation").notNull().default("{}"), // JSON PreSubmissionValidation
    attempt: integer("attempt").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    rejectionAnalysis: text("rejection_analysis"), // JSON (latest)
    remediation: text("remediation"), // JSON (latest remediation plan)
    confidence: integer("confidence").notNull().default(0),
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    submittedAt: text("submitted_at"),
    resolvedAt: text("resolved_at"),
  },
  (t) => [
    uniqueIndex("campaign_submission_idempotency_unique").on(t.idempotencyKey),
    index("campaign_submission_campaign_idx").on(t.campaignId),
  ],
);

export const submissionHistory = sqliteTable(
  "submission_history",
  {
    id: text("id").primaryKey(),
    submissionId: text("submission_id")
      .notNull()
      .references(() => campaignSubmissions.id),
    fromState: text("from_state"),
    toState: text("to_state").notNull(),
    reason: text("reason").notNull(),
    actor: text("actor").notNull(),
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("submission_history_submission_idx").on(t.submissionId, t.createdAt)],
);

export const submissionProofs = sqliteTable(
  "submission_proofs",
  {
    id: text("id").primaryKey(),
    proofId: text("proof_id").notNull(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    submissionId: text("submission_id"),
    contentId: text("content_id"),
    proofType: text("proof_type").notNull(),
    source: text("source").notNull(), // DIRECT_API | PLATFORM_RECORD | USER_PROVIDED | GENERATED_FROM_VERIFIED_DATA | MANUAL
    sourceReference: text("source_reference").notNull(),
    value: text("value").notNull(),
    checksum: text("checksum"),
    capturedAt: text("captured_at").notNull(),
    verificationStatus: text("verification_status").notNull(),
    verificationDetail: text("verification_detail").notNull().default(""),
    confidence: integer("confidence").notNull().default(0),
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("submission_proof_unique").on(t.proofId),
    index("submission_proof_campaign_idx").on(t.campaignId),
    index("submission_proof_submission_idx").on(t.submissionId),
  ],
);

export const rejectionAnalyses = sqliteTable(
  "rejection_analyses",
  {
    id: text("id").primaryKey(),
    submissionId: text("submission_id")
      .notNull()
      .references(() => campaignSubmissions.id),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    reason: text("reason").notNull(),
    source: text("source").notNull(),
    rawExternalReason: text("raw_external_reason"),
    campaignRuleReference: text("campaign_rule_reference"),
    affectedContent: text("affected_content").notNull().default("[]"), // JSON
    affectedProof: text("affected_proof").notNull().default("[]"), // JSON
    severity: text("severity").notNull(),
    category: text("category").notNull(),
    retryable: integer("retryable").notNull().default(0),
    recommendedFix: text("recommended_fix"),
    remediation: text("remediation"), // JSON RemediationPlan
    confidence: integer("confidence").notNull().default(0),
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("rejection_submission_idx").on(t.submissionId)],
);

export const campaignRewards = sqliteTable(
  "campaign_rewards",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    submissionId: text("submission_id"),
    advertisedRewardCents: integer("advertised_reward_cents"),
    expectedRewardCents: integer("expected_reward_cents"),
    pendingRewardCents: integer("pending_reward_cents"),
    approvedRewardCents: integer("approved_reward_cents"),
    paidRewardCents: integer("paid_reward_cents"),
    currency: text("currency").notNull().default("USD"),
    rewardSource: text("reward_source"),
    rewardTimestamp: text("reward_timestamp"),
    state: text("state").notNull().default("UNKNOWN"), // §21 states
    reconciliation: text("reconciliation"), // JSON RewardReconciliation
    economics: text("economics"), // JSON RewardEconomics
    confidence: integer("confidence").notNull().default(0),
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("campaign_reward_campaign_idx").on(t.campaignId)],
);

export const rewardEvents = sqliteTable(
  "reward_events",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    submissionId: text("submission_id"),
    eventType: text("event_type").notNull(), // ESTIMATED | SUBMITTED | APPROVED | PARTIAL_PAYMENT | PAID | REJECTED | CANCELLED
    amountCents: integer("amount_cents"),
    currency: text("currency").notNull().default("USD"),
    rewardSource: text("reward_source"),
    externalReference: text("external_reference"),
    occurredAt: text("occurred_at").notNull(),
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("reward_event_campaign_idx").on(t.campaignId, t.createdAt)],
);

export const campaignCompletions = sqliteTable(
  "campaign_completions",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    eligible: integer("eligible").notNull().default(0),
    recommendation: text("recommendation").notNull(), // COMPLETE | WAIT | EXPIRE | HUMAN_ACTION_REQUIRED
    conditions: text("conditions").notNull().default("[]"), // JSON
    reasons: text("reasons").notNull().default("[]"), // JSON
    capacityReleased: integer("capacity_released").notNull().default(0),
    replacementCampaignId: text("replacement_campaign_id"),
    replacementDetail: text("replacement_detail"), // JSON ReplacementDecision
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("campaign_completion_campaign_idx").on(t.campaignId)],
);

export const campaignPostmortems = sqliteTable(
  "campaign_postmortems",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    plannedEffortHours: integer("planned_effort_hours"),
    plannedRewardCents: integer("planned_reward_cents"),
    plannedApprovalProbability: integer("planned_approval_probability"), // 0..100
    actualEffortHours: integer("actual_effort_hours"),
    actualRewardCents: integer("actual_reward_cents"),
    actualApproval: text("actual_approval").notNull(), // APPROVED | REJECTED | PENDING | UNKNOWN
    contentPerformance: text("content_performance"), // JSON
    submissionAttempts: integer("submission_attempts").notNull().default(0),
    rejectionReasons: text("rejection_reasons").notNull().default("[]"), // JSON
    toolCostCents: integer("tool_cost_cents"),
    timeCostHours: integer("time_cost_hours"),
    lessons: text("lessons").notNull().default("[]"), // JSON
    learningEntries: text("learning_entries").notNull().default("[]"), // JSON
    confidence: integer("confidence").notNull().default(0),
    notes: text("notes").notNull().default(""),
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("campaign_postmortem_campaign_unique").on(t.campaignId)],
);

export const campaignSourceReliability = sqliteTable(
  "campaign_source_reliability",
  {
    id: text("id").primaryKey(),
    source: text("source").notNull(),
    campaignCount: integer("campaign_count").notNull().default(0),
    approvalRate: integer("approval_rate"),
    rejectionRate: integer("rejection_rate"),
    rewardVarianceCents2: integer("reward_variance_cents2"),
    averageValuePerHourCents: integer("average_value_per_hour_cents"),
    averageReviewTimeHours: integer("average_review_time_hours"),
    completionRate: integer("completion_rate"),
    reliabilityScore: integer("reliability_score"),
    notes: text("notes").notNull().default("[]"), // JSON
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("source_reliability_unique").on(t.source)],
);

export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    campaignId: text("campaign_id"),
    submissionId: text("submission_id"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    severity: text("severity").notNull().default("info"),
    dedupKey: text("dedup_key").notNull(),
    readAt: text("read_at"),
    correlationId: text("correlation_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("notification_dedup_idx").on(t.dedupKey, t.createdAt), index("notification_created_idx").on(t.createdAt)],
);

/**
 * Credential Vault — operator-managed platform credentials (Phase: runtime
 * credential management). Secrets are stored ONLY as an AES-256-GCM
 * encrypted blob (encrypted_secret); the plaintext never leaves the vault
 * service and is never returned by any API. Every mutation is recorded in
 * platform_credential_events (append-only, no secret values).
 */
export const platformCredentials = sqliteTable(
  "platform_credentials",
  {
    id: text("id").primaryKey(),
    /** Platform key: youtube | instagram | gmail | whop | x | linkedin | facebook | tiktok | discord | telegram | reddit | smtp | custom:<name> */
    platform: text("platform").notNull(),
    /** oauth_refresh | access_token | api_key | username_password | custom_json */
    kind: text("kind").notNull(),
    /** Human label, e.g. "Main YouTube channel". */
    label: text("label").notNull(),
    /** UNVERIFIED | VERIFIED | INVALID | EXPIRED | DISABLED */
    status: text("status").notNull().default("UNVERIFIED"),
    /** Soft on/off switch — disabled credentials are never resolved for use. */
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    /** Bumped on every secret replacement (rotate/replace = new version). */
    version: integer("version").notNull().default(1),
    /** AES-256-GCM encrypted canonical JSON of the credential fields. */
    encryptedSecret: text("encrypted_secret").notNull(),
    /** JSON array of stored field names (e.g. ["client_id","client_secret","refresh_token"]). */
    fieldNames: text("field_names").notNull(),
    /** JSON object field→masked preview (e.g. {"refresh_token":"1abc…wxyz"}); computed at write time. */
    maskedPreview: text("masked_preview").notNull(),
    /** Non-secret account identifier (channel name / email / handle). */
    accountIdentifier: text("account_identifier"),
    /** Encrypted JSON {accessToken, expiresAt} — rotated OAuth access tokens. */
    tokenState: text("token_state"),
    /** When this credential expires (token expiry), ISO string. */
    expiresAt: text("expires_at"),
    lastVerifiedAt: text("last_verified_at"),
    /** JSON {ok, detail, mode, checkedAt} — the latest verification outcome. */
    lastVerifiedResult: text("last_verified_result"),
    lastUsedAt: text("last_used_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("platform_credential_platform_idx").on(t.platform, t.enabled),
    index("platform_credential_updated_idx").on(t.updatedAt),
  ],
);

/** Append-only credential audit trail. Secrets are NEVER included. */
export const platformCredentialEvents = sqliteTable(
  "platform_credential_events",
  {
    id: text("id").primaryKey(),
    credentialId: text("credential_id").notNull(), // no FK — audit survives deletion
    /** created | updated | secret_replaced | verified | token_refreshed | usage_result | status_changed | enabled | disabled | deleted */
    action: text("action").notNull(),
    /** operator:<username> | agent:<job> | system */
    actor: text("actor").notNull(),
    /** JSON detail (labels, statuses, verification outcomes — never secret values). */
    detail: text("detail"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("platform_credential_event_cred_idx").on(t.credentialId, t.createdAt)],
);

/**
 * Autopilot (Phase 8): one-click end-to-end runs. Each run walks the fixed
 * stage machine SELECT → JOIN → REQUIREMENTS → PLAN → GENERATE → VERIFY →
 * PUBLISH → SUBMIT → LEARN, reusing the real job pipeline (never faking a
 * stage). Stage-by-stage progress is persisted so the dashboard can render
 * live progress and runs can resume after human action / failure.
 */
export const autopilotRuns = sqliteTable(
  "autopilot_runs",
  {
    id: text("id").primaryKey(),
    /** PENDING | RUNNING | CANCEL_REQUESTED | AWAITING_HUMAN | COMPLETED | FAILED | CANCELLED */
    status: text("status").notNull(),
    /** operator:<username> | system:<job> */
    trigger: text("trigger").notNull(),
    correlationId: text("correlation_id").notNull(),
    campaignId: text("campaign_id"),
    /** Stage key currently executing (null when finished). */
    currentStage: text("current_stage"),
    /** JSON array of AutopilotStageRecord (key/label/status/note/timestamps/taskId). */
    stages: text("stages").notNull().default("[]"),
    /** JSON context carried across stages + resume: {campaignId, assetId, platform, nextStage}. */
    context: text("context").notNull().default("{}"),
    /** Honest rule-based summary of the whole run. */
    summary: text("summary"),
    error: text("error"),
    /** The agent_tasks row that spawned/continued this run (traceability). */
    taskId: text("task_id"),
    startedAt: text("started_at"),
    finishedAt: text("finished_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("autopilot_run_created_idx").on(t.createdAt)],
);

/**
 * Append-only autopilot lessons: what went wrong and what the agent will do
 * differently. Consulted by future runs (e.g. campaign sources that ended in
 * submission failure are deprioritized) — the "learn from mistakes" memory.
 */
export const autopilotLessons = sqliteTable(
  "autopilot_lessons",
  {
    id: text("id").primaryKey(),
    runId: text("run_id"), // no FK — lessons survive run deletion
    /** CAMPAIGN_SELECTION | JOIN | REQUIREMENTS | CONTENT | PUBLISHING | SUBMISSION | OPERATIONS */
    category: text("category").notNull(),
    /** Human-readable takeaway (never secrets). */
    lesson: text("lesson").notNull(),
    /** JSON failure context (stage, reason, statuses). */
    detail: text("detail"),
    /** Campaign source URL this lesson applies to (selection deprioritization). */
    sourceUrl: text("source_url"),
    timesApplied: integer("times_applied").notNull().default(0),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("autopilot_lesson_category_idx").on(t.category, t.createdAt)],
);

/**
 * Operator-configured public listing sources for automated campaign
 * discovery (Phase 9): a URL (HTML page or JSON API) that lists content-reward
 * opportunities. The agent fetches it on a schedule, extracts candidates
 * (deterministically + LLM-assisted, quote-validated), deduplicates against
 * existing campaigns by sourceUrl and auto-creates new ones — the normal
 * intake → scoring → requirements pipeline then runs by itself.
 *
 * Honesty: Whop's public site is a JavaScript-rendered app with an auth-only
 * API (verified live 2026-09-01: JS shell, no SSR listings, sitemap has no
 * campaigns, api.whop.com returns 401/404) — Whop URLs added here will report
 * honestly that no listings could be extracted. Any server-rendered or JSON
 * source works fully automatically.
 */
export const discoverySources = sqliteTable(
  "discovery_sources",
  {
    id: text("id").primaryKey(),
    /** Public listing URL (HTML page or JSON API endpoint). */
    url: text("url").notNull().unique(),
    /** Optional operator label for the dashboard. */
    label: text("label"),
    /** 1 = scanned on schedule, 0 = paused. */
    enabled: integer("enabled").notNull().default(1),
    createdBy: text("created_by"),
    lastScanAt: text("last_scan_at"),
    /** OK | EMPTY | ERROR | NEVER_SCANNED */
    lastStatus: text("last_status").notNull().default("NEVER_SCANNED"),
    /** JSON scan summary: { found, created, duplicates, errors, reason } */
    lastSummary: text("last_summary"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("discovery_source_created_idx").on(t.createdAt)],
);

/**
 * Browser login sessions (Phase 10): the agent's logged-in identity per
 * platform, driven by the operator's own account credentials (email +
 * password stored in the credential vault) through a REAL browser
 * (Playwright, persistent profile per platform).
 *
 * Honesty model — status values are all REAL observations:
 *   NEVER_LOGGED_IN   no login attempt yet (or credential removed)
 *   LOGGED_IN         the platform's own UI shows the account signed in
 *   NEEDS_HUMAN       the platform served a CAPTCHA / OTP / 2FA / identity
 *                     challenge — the agent NEVER bypasses these; a human
 *                     checkpoint is raised and the operator solves it ONCE
 *                     (locally: `npm run login:whop` opens the same profile)
 *   INVALID_CREDENTIALS the platform rejected the email/password pair
 *   SELECTOR_DRIFT    the page changed shape; evidence + screenshot kept,
 *                     the operator can complete the step once manually
 *   BROWSER_UNAVAILABLE the Playwright browser layer is not installed
 *                     (honest, with install instructions — never faked)
 */
export const browserSessions = sqliteTable(
  "browser_sessions",
  {
    id: text("id").primaryKey(),
    /** Platform key (whop, youtube, instagram, …) — one session per platform. */
    platform: text("platform").notNull().unique(),
    /** Persistent browser profile directory (relative to the repo data dir). */
    profileDir: text("profile_dir").notNull(),
    /** See the status enum above — always a real observed outcome. */
    status: text("status").notNull().default("NEVER_LOGGED_IN"),
    /** Human-readable evidence from the last check (never secrets). */
    evidence: text("evidence"),
    /** Path to the last evidence screenshot, when one was captured. */
    screenshot: text("screenshot"),
    /** Vault credential id backing this login attempt. */
    credentialId: text("credential_id"),
    lastCheckAt: text("last_check_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("browser_session_updated_idx").on(t.updatedAt)],
);
