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
