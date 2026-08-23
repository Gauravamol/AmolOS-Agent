/**
 * Phase 3 supporting models: asset provenance, audience insights, content
 * experiments and the content calendar (§15, §19, §20, §30).
 */

// --- Content provenance (§30) ---

export const ASSET_SOURCE_TYPES = [
  "CAMPAIGN_PROVIDED",
  "AI_GENERATED",
  "USER_CREATED",
  "IMPORTED",
  "DERIVED",
] as const;

export type AssetSourceType = (typeof ASSET_SOURCE_TYPES)[number];

export interface ContentAssetProvenance {
  assetId: string;
  sourceType: AssetSourceType;
  /** Campaign URL, provider job id, or other origin reference. */
  sourceReference: string | null;
  checksum: string | null;
  campaignId: string | null;
  provider: string | null;
  createdAt: string;
}

// --- Content calendar (§15) ---

export const CALENDAR_ITEM_TYPES = [
  "CAMPAIGN",
  "ORIGINAL",
  "MEME",
  "STORY",
  "EDUCATIONAL",
  "COMMUNITY",
  "EXPERIMENT",
] as const;

export type CalendarItemType = (typeof CALENDAR_ITEM_TYPES)[number];

export const CALENDAR_ITEM_STATUSES = [
  "IDEA",
  "PLANNED",
  "READY",
  "DRAFT",
  "COMPLIANCE_REVIEW",
  "READY_TO_PUBLISH",
  "PUBLISHED",
  "FAILED",
  "CANCELLED",
] as const;

export type CalendarItemStatus = (typeof CALENDAR_ITEM_STATUSES)[number];

export interface CalendarItem {
  id: string;
  type: CalendarItemType;
  platform: string | null;
  campaignId: string | null;
  strategyId: string | null;
  scheduledAt: string;
  status: CalendarItemStatus;
  priority: number;
  reason: string;
  executionPlanId: string | null;
}

// --- Audience insights (§19) ---

export interface AudienceInsight {
  platform: string;
  dataAvailable: boolean;
  ageBuckets: Record<string, number> | null;
  geography: Record<string, number> | null;
  activeTimes: string[] | null;
  contentPreferences: string[] | null;
  topics: string[] | null;
  retentionPatterns: Record<string, number> | null;
  engagementPatterns: Record<string, number> | null;
  followerGrowth: { period: string; change: number }[] | null;
  notes: string;
}

export function insufficientAudienceInsight(platform: string): AudienceInsight {
  return {
    platform,
    dataAvailable: false,
    ageBuckets: null,
    geography: null,
    activeTimes: null,
    contentPreferences: null,
    topics: null,
    retentionPatterns: null,
    engagementPatterns: null,
    followerGrowth: null,
    notes:
      "INSUFFICIENT_DATA: platform analytics are not connected yet. No audience attributes are inferred without data.",
  };
}

// --- Content experiments (§20) ---

export const EXPERIMENT_STATUSES = ["PROPOSED", "RUNNING", "COMPLETE"] as const;
export type ExperimentStatus = (typeof EXPERIMENT_STATUSES)[number];

export interface ContentExperiment {
  id: string;
  name: string;
  hypothesis: string;
  variants: string[];
  metric: string;
  status: ExperimentStatus;
  result: { winner: string | null; confidence: number; observation: string } | null;
  strategyId: string | null;
}

// --- Content ideas ---

export const IDEA_SOURCES = ["meme-engine", "story-engine", "organic-engine", "llm", "operator"] as const;
export type IdeaSource = (typeof IDEA_SOURCES)[number];

export interface ContentIdea {
  id: string;
  type: CalendarItemType;
  concept: string;
  source: IdeaSource;
  rationale: string;
  campaignId: string | null;
  status: "IDEA" | "PLANNED" | "REJECTED";
}
