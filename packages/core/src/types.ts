/** Shared domain types (framework-free). */

export const CAMPAIGN_SOURCES = ["manual", "whop", "discovery"] as const;
export type CampaignSourceName = (typeof CAMPAIGN_SOURCES)[number];

export const PLATFORMS = ["youtube", "instagram", "tiktok", "x", "other"] as const;
export type Platform = (typeof PLATFORMS)[number];

/** Evidence classification (spec §11): UNKNOWN never becomes positive evidence. */
export const EVIDENCE_KINDS = ["OBSERVED", "INFERRED", "UNKNOWN"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export interface ScoredFact<T = unknown> {
  value: T | null;
  evidence: EvidenceKind;
  source?: string;
}

/** Task states for the persistent scheduler (spec §33). */
export const TASK_STATES = [
  "PENDING",
  "CLAIMED",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "RETRY_WAIT",
  "CANCELLED",
] as const;
export type TaskState = (typeof TASK_STATES)[number];

/** Autonomy levels (spec §39). Default is LEVEL 2. */
export const AUTONOMY_LEVELS = [0, 1, 2, 3, 4] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

export const SCHEDULER_JOB_TYPES = [
  "requirement_compilation",
  "campaign_research",
  "content_generation",
  "content_self_evaluation",
  "resource_download",
  "video_self_inspection",
  "publishing",
  "analytics_collection",
  "campaign_expiry_check",
  "campaign_replacement",
  "daily_planning",
  "campaign_discovery",
  "campaign_refresh",
  "autopilot_loop",
  "campaign_expiry_check",
  "campaign_scoring",
  "campaign_intake",
  "content_planning",
  "content_generation",
  "compliance_review",
  "publishing",
  "submission",
  "analytics",
  "optimization",
  "campaign_replacement",
  "health_check",
] as const;
export type SchedulerJobType = (typeof SCHEDULER_JOB_TYPES)[number];
