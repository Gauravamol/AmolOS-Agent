/**
 * Campaign Performance Postmortem + Learning + Source Reliability
 * (Phase 6 §28–§30).
 *
 * After a campaign completes, the engine compares planned vs actual
 * effort/reward/approval/performance and extracts campaign-specific
 * lessons. One campaign NEVER proves a general hypothesis (conservative
 * learning, same discipline as Phase 4). Source-level reliability aggregates
 * per-source approval rates, reward variance, value/hour, review time and
 * completion rate to inform future trust scoring.
 */

export interface CampaignPostmortemData {
  campaignId: string;
  /** Planned values (from the monetization assessment + scoring). */
  plannedEffortHours: number | null;
  plannedRewardCents: number | null;
  plannedApprovalProbability: number | null;
  /** Actual values (from real reward + task records). */
  actualEffortHours: number | null;
  actualRewardCents: number | null;
  actualApproval: "APPROVED" | "REJECTED" | "PENDING" | "UNKNOWN";
  /** Content performance (from real analytics snapshots; null = no data). */
  contentPerformance: Record<string, number> | null;
  /** Submission performance. */
  submissionAttempts: number;
  rejectionReasons: string[];
  toolCostCents: number | null;
  timeCostHours: number | null;
  lessons: string[];
  confidence: number;
  notes: string;
}

export interface CampaignLearningEntry {
  dimension: string;
  observation: string;
  evidenceCount: number;
  /** Conservative confidence — one campaign yields at most weak evidence. */
  confidence: number;
}

/**
 * Build the campaign postmortem (§28). All "actual" inputs come from real
 * records; nulls stay null and are surfaced as unknowns.
 */
export function buildCampaignPostmortem(input: {
  campaignId: string;
  planned: {
    effortHours: number | null;
    rewardCents: number | null;
    approvalProbability: number | null;
  };
  actual: {
    effortHours: number | null;
    rewardCents: number | null;
    approval: "APPROVED" | "REJECTED" | "PENDING" | "UNKNOWN";
    submissionAttempts: number;
    rejectionReasons: string[];
    toolCostCents: number | null;
    timeCostHours: number | null;
  };
  contentPerformance: Record<string, number> | null;
}): CampaignPostmortemData {
  const lessons: string[] = [];

  // Effort variance lesson.
  if (input.planned.effortHours != null && input.actual.effortHours != null) {
    const delta = input.actual.effortHours - input.planned.effortHours;
    if (Math.abs(delta) > input.planned.effortHours * 0.5) {
      lessons.push(`Effort estimate was ${delta > 0 ? "under" : "over"} by ${Math.abs(Math.round((delta / input.planned.effortHours) * 100))}% (${input.planned.effortHours}h planned vs ${input.actual.effortHours}h actual) — recalibrate similar campaigns.`);
    }
  }

  // Reward variance lesson.
  if (input.planned.rewardCents != null && input.actual.rewardCents != null && input.actual.rewardCents !== input.planned.rewardCents) {
    const pct = Math.round(((input.actual.rewardCents - input.planned.rewardCents) / input.planned.rewardCents) * 100);
    lessons.push(`Actual reward differed ${pct > 0 ? "+" : ""}${pct}% from the plan (${input.planned.rewardCents}c → ${input.actual.rewardCents}c).`);
  }

  // Approval lesson.
  if (input.actual.approval === "REJECTED") {
    lessons.push(`Submission was rejected after ${input.actual.submissionAttempts} attempt(s): ${input.actual.rejectionReasons.join("; ") || "reason unknown"}.`);
  } else if (input.actual.approval === "APPROVED" && input.planned.approvalProbability != null && input.planned.approvalProbability < 0.5) {
    lessons.push("Approved despite low predicted approval probability — the approval model may be too pessimistic for this campaign type.");
  }

  // Resubmission churn lesson.
  if (input.actual.submissionAttempts > 2) {
    lessons.push(`${input.actual.submissionAttempts} submission attempts were needed — pre-submission validation should catch these issues earlier.`);
  }

  // Performance data honesty.
  const perfNote = input.contentPerformance
    ? `Content performance: ${Object.entries(input.contentPerformance).map(([k, v]) => `${k}=${v}`).join(", ")}.`
    : "Content performance: INSUFFICIENT_DATA (no analytics snapshots with metrics).";

  // Confidence: penalize every unknown dimension.
  const dims = [input.planned.effortHours, input.actual.effortHours, input.planned.rewardCents, input.actual.rewardCents, input.contentPerformance, input.actual.toolCostCents];
  const known = dims.filter((d) => d != null).length;
  const confidence = Math.round((known / dims.length) * 100);

  return {
    campaignId: input.campaignId,
    plannedEffortHours: input.planned.effortHours,
    plannedRewardCents: input.planned.rewardCents,
    plannedApprovalProbability: input.planned.approvalProbability,
    actualEffortHours: input.actual.effortHours,
    actualRewardCents: input.actual.rewardCents,
    actualApproval: input.actual.approval,
    contentPerformance: input.contentPerformance,
    submissionAttempts: input.actual.submissionAttempts,
    rejectionReasons: input.actual.rejectionReasons,
    toolCostCents: input.actual.toolCostCents,
    timeCostHours: input.actual.timeCostHours,
    lessons,
    confidence,
    notes: `${perfNote} Actual figures come from real records only; unknowns are never estimated.`,
  };
}

/**
 * Campaign-specific learning entries (§29). Never generalized from one
 * campaign — evidenceCount is 1 and confidence is capped low.
 */
export function extractCampaignLearning(pm: CampaignPostmortemData, context: {
  campaignType: string | null;
  contentMode: string | null;
  toolsUsed: string[];
  platform: string | null;
  source: string | null;
}): CampaignLearningEntry[] {
  const entries: CampaignLearningEntry[] = [];
  const weak = 25; // one campaign = weak evidence at most

  if (pm.actualApproval === "APPROVED" && pm.actualRewardCents != null && (pm.actualEffortHours ?? 0) > 0) {
    const perHour = Math.round(pm.actualRewardCents / (pm.actualEffortHours ?? 1));
    entries.push({
      dimension: `campaign_type:${context.campaignType ?? "unknown"}`,
      observation: `Campaign type ${context.campaignType ?? "unknown"} produced ${perHour}c/hour (approved).`,
      evidenceCount: 1,
      confidence: weak,
    });
  }
  if (pm.rejectionReasons.length > 0) {
    entries.push({
      dimension: "rules_causing_rejections",
      observation: `Rejection reasons encountered: ${pm.rejectionReasons.join("; ")}.`,
      evidenceCount: 1,
      confidence: weak,
    });
  }
  if (pm.actualApproval === "REJECTED") {
    entries.push({
      dimension: `content_mode:${context.contentMode ?? "unknown"}`,
      observation: `Content mode ${context.contentMode ?? "unknown"} was rejected — insufficient evidence to generalize, flagged for observation.`,
      evidenceCount: 1,
      confidence: weak,
    });
  }
  if (context.toolsUsed.length > 0 && pm.actualApproval === "APPROVED") {
    entries.push({
      dimension: "tool_effectiveness",
      observation: `Tools [${context.toolsUsed.join(", ")}] produced an approved submission.`,
      evidenceCount: 1,
      confidence: weak,
    });
  }
  if (pm.submissionAttempts > 1) {
    entries.push({
      dimension: "high_effort_low_return",
      observation: `${pm.submissionAttempts} submission attempts were required — watch for avoidable validation gaps on similar campaigns.`,
      evidenceCount: 1,
      confidence: weak,
    });
  }
  return entries;
}

// ---------------------------------------------------------------------------
// §30 Source reliability
// ---------------------------------------------------------------------------

export interface SourceReliabilityStats {
  source: string;
  campaignCount: number;
  approvalRate: number | null;
  rejectionRate: number | null;
  /** Variance of (actual − advertised) reward, in cents². */
  rewardVarianceCents2: number | null;
  averageValuePerHourCents: number | null;
  /** Average external review time in hours (null = unknown). */
  averageReviewTimeHours: number | null;
  completionRate: number | null;
  /** Composite reliability 0..100 (null = insufficient data). */
  reliabilityScore: number | null;
  notes: string[];
}

/**
 * Aggregate source reliability (§30). Requires at least 3 completed
 * campaigns before a reliability score is produced — small samples stay
 * null rather than guessing.
 */
export function computeSourceReliability(input: {
  source: string;
  campaigns: Array<{
    approval: "APPROVED" | "REJECTED" | "PENDING" | "UNKNOWN";
    actualRewardCents: number | null;
    advertisedRewardCents: number | null;
    actualValuePerHourCents: number | null;
    reviewTimeHours: number | null;
    completed: boolean;
  }>;
}): SourceReliabilityStats {
  const total = input.campaigns.length;
  const decided = input.campaigns.filter((c) => c.approval === "APPROVED" || c.approval === "REJECTED");
  const approved = decided.filter((c) => c.approval === "APPROVED").length;
  const rejected = decided.filter((c) => c.approval === "REJECTED").length;

  const approvalRate = decided.length > 0 ? Math.round((approved / decided.length) * 100) : null;
  const rejectionRate = decided.length > 0 ? Math.round((rejected / decided.length) * 100) : null;
  const completionRate = total > 0 ? Math.round((input.campaigns.filter((c) => c.completed).length / total) * 100) : null;

  const variances = input.campaigns
    .filter((c) => c.actualRewardCents != null && c.advertisedRewardCents != null)
    .map((c) => (c.actualRewardCents! - c.advertisedRewardCents!) ** 2);
  const rewardVariance = variances.length > 0 ? Math.round(variances.reduce((a, b) => a + b, 0) / variances.length) : null;

  const perHourValues = input.campaigns.map((c) => c.actualValuePerHourCents).filter((v): v is number => v != null);
  const avgPerHour = perHourValues.length > 0 ? Math.round(perHourValues.reduce((a, b) => a + b, 0) / perHourValues.length) : null;

  const reviewTimes = input.campaigns.map((c) => c.reviewTimeHours).filter((v): v is number => v != null);
  const avgReviewTime = reviewTimes.length > 0 ? Math.round((reviewTimes.reduce((a, b) => a + b, 0) / reviewTimes.length) * 10) / 10 : null;

  const notes: string[] = [];
  let reliabilityScore: number | null = null;
  if (total < 3) {
    notes.push(`Only ${total} completed campaign(s) — reliability score withheld (minimum 3).`);
  } else if (approvalRate == null) {
    notes.push("No decided submissions — reliability score withheld.");
  } else {
    // Composite: approval rate 50% + low reward variance 25% + value/hour 25%.
    const variancePenalty = rewardVariance != null ? Math.min(100, (rewardVariance / 10_000_000) * 100) : 50;
    const valueScore = avgPerHour != null ? Math.min(100, (avgPerHour / 5000) * 100) : 50;
    reliabilityScore = Math.round(0.50 * approvalRate + 0.25 * (100 - variancePenalty) + 0.25 * valueScore);
    notes.push(`Reliability ${reliabilityScore}/100 from ${total} campaign(s).`);
  }

  return {
    source: input.source,
    campaignCount: total,
    approvalRate,
    rejectionRate,
    rewardVarianceCents2: rewardVariance,
    averageValuePerHourCents: avgPerHour,
    averageReviewTimeHours: avgReviewTime,
    completionRate,
    reliabilityScore,
    notes,
  };
}
