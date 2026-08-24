/**
 * Reward Engine (Phase 6 §20–§23).
 *
 * Tracks advertised / expected / pending / approved / paid reward with a
 * conservative state machine. Never assumes reward = advertised reward.
 * Never claims payment before external confirmation. Reconciliation records
 * the difference between advertised, approved, and paid with honest
 * variance reasons — never invented explanations.
 *
 * Reward economics update the campaign model with ACTUAL results:
 * actual_value_per_hour vs the Phase 5 expected_value_per_hour.
 */

export const REWARD_STATES = [
  "UNKNOWN",
  "ESTIMATED",
  "PENDING",
  "APPROVED",
  "PARTIALLY_PAID",
  "PAID",
  "REJECTED",
  "CANCELLED",
] as const;

export type RewardState = (typeof REWARD_STATES)[number];

/** Conservative legal reward-state transitions. */
export const REWARD_TRANSITIONS: Readonly<Record<RewardState, readonly RewardState[]>> = {
  UNKNOWN: ["ESTIMATED", "PENDING", "REJECTED", "CANCELLED"],
  ESTIMATED: ["PENDING", "REJECTED", "CANCELLED", "UNKNOWN"],
  PENDING: ["APPROVED", "PARTIALLY_PAID", "PAID", "REJECTED", "CANCELLED"],
  APPROVED: ["PARTIALLY_PAID", "PAID", "REJECTED", "CANCELLED"],
  PARTIALLY_PAID: ["PAID", "CANCELLED"],
  PAID: [],
  REJECTED: [],
  CANCELLED: [],
};

export function isLegalRewardTransition(from: RewardState, to: RewardState): boolean {
  const allowed = REWARD_TRANSITIONS[from];
  return allowed !== undefined && allowed.includes(to);
}

export interface RewardRecord {
  campaignId: string;
  submissionId: string | null;
  advertisedRewardCents: number | null;
  expectedRewardCents: number | null;
  pendingRewardCents: number | null;
  approvedRewardCents: number | null;
  paidRewardCents: number | null;
  currency: string;
  rewardSource: string | null;
  rewardTimestamp: string | null;
  state: RewardState;
  confidence: number;
  correlationId: string;
}

export interface RewardEvent {
  campaignId: string;
  submissionId: string | null;
  eventType: "ESTIMATED" | "SUBMITTED" | "APPROVED" | "PARTIAL_PAYMENT" | "PAID" | "REJECTED" | "CANCELLED";
  amountCents: number | null;
  currency: string;
  rewardSource: string | null;
  externalReference: string | null;
  occurredAt: string;
  correlationId: string;
}

/**
 * Map an external reward signal to the internal reward state (§21).
 * External payment is only ever mapped to PAID when the provider explicitly
 * confirms a full payment; partial amounts become PARTIALLY_PAID.
 */
export function mapExternalRewardSignal(input: {
  externalStatus: string;
  approvedCents?: number | null;
  paidCents?: number | null;
  advertisedCents?: number | null;
}): { state: RewardState; reason: string } {
  const external = normalizeExternalRewardStatus(input.externalStatus);
  switch (external) {
    case "PAID": {
      // Full payment only when the paid amount covers the approved amount
      // (or, absent an approved figure, the advertised figure).
      const target = input.approvedCents ?? input.advertisedCents ?? null;
      if (target != null && input.paidCents != null && input.paidCents < target) {
        return { state: "PARTIALLY_PAID", reason: `External says paid but paid ${input.paidCents}c < target ${target}c — recorded as PARTIALLY_PAID, never inflated.` };
      }
      return { state: "PAID", reason: "External provider confirmed full payment." };
    }
    case "PARTIAL":
      return { state: "PARTIALLY_PAID", reason: "External provider confirmed a partial payment." };
    case "APPROVED":
      return { state: "APPROVED", reason: "External provider approved the reward (payment not yet confirmed)." };
    case "PENDING":
      return { state: "PENDING", reason: "Reward pending external review." };
    case "REJECTED":
      return { state: "REJECTED", reason: "External provider rejected the reward." };
    case "CANCELLED":
      return { state: "CANCELLED", reason: "Reward cancelled externally." };
    default:
      return { state: "UNKNOWN", reason: "External reward semantics unknown — internal state stays UNKNOWN." };
  }
}

type NormalizedRewardStatus = "PENDING" | "APPROVED" | "PARTIAL" | "PAID" | "REJECTED" | "CANCELLED" | "UNKNOWN";

function normalizeExternalRewardStatus(raw: string): NormalizedRewardStatus {
  const lower = raw.toLowerCase();
  if (/\b(partial(ly)? paid|partial payment)\b/.test(lower)) return "PARTIAL";
  if (/\b(paid|paid out|payment sent|settled)\b/.test(lower)) return "PAID";
  if (/\b(approved|accepted|confirmed)\b/.test(lower)) return "APPROVED";
  if (/\b(pending|in review|under review|processing|awaiting)\b/.test(lower)) return "PENDING";
  if (/\b(rejected|denied|declined)\b/.test(lower)) return "REJECTED";
  if (/\b(cancelled|canceled|withdrawn|closed)\b/.test(lower)) return "CANCELLED";
  return "UNKNOWN";
}

export interface RewardReconciliation {
  advertisedCents: number | null;
  approvedCents: number | null;
  paidCents: number | null;
  /** approved − advertised (null when either side is unknown). */
  approvalVarianceCents: number | null;
  /** paid − approved (null when either side is unknown). */
  paymentVarianceCents: number | null;
  /** Candidate variance reasons — OBSERVED facts only, never invented. */
  reasons: Array<{ kind: string; detail: string; evidence: "OBSERVED" | "INFERRED" | "UNKNOWN" }>;
  note: string;
}

/**
 * Reward reconciliation (§22): compare advertised vs approved vs paid.
 * Reasons are only included when the external system actually disclosed
 * one — no invented explanations.
 */
export function reconcileReward(input: {
  advertisedCents: number | null;
  approvedCents: number | null;
  paidCents: number | null;
  externalReason: string | null;
  performanceThreshold?: { metric: string; value: number; required: number } | null;
  partialApproval?: boolean;
}): RewardReconciliation {
  const approvalVariance = input.advertisedCents != null && input.approvedCents != null
    ? input.approvedCents - input.advertisedCents
    : null;
  const paymentVariance = input.approvedCents != null && input.paidCents != null
    ? input.paidCents - input.approvedCents
    : null;

  const reasons: RewardReconciliation["reasons"] = [];
  const externallyExplained = !!input.externalReason || !!input.partialApproval || !!input.performanceThreshold;
  if (input.externalReason) {
    reasons.push({ kind: "EXTERNAL_DISCLOSURE", detail: input.externalReason, evidence: "OBSERVED" });
  }
  if (input.performanceThreshold && input.performanceThreshold.value < input.performanceThreshold.required) {
    reasons.push({
      kind: "PERFORMANCE_THRESHOLD",
      detail: `Metric ${input.performanceThreshold.metric} = ${input.performanceThreshold.value} < required ${input.performanceThreshold.required}.`,
      evidence: "OBSERVED",
    });
  }
  if (input.partialApproval) {
    reasons.push({ kind: "PARTIAL_APPROVAL", detail: "External system recorded a partial approval.", evidence: "OBSERVED" });
  }
  if (approvalVariance != null && approvalVariance < 0) {
    reasons.push({
      kind: "APPROVAL_SHORTFALL",
      detail: `Approved ${input.approvedCents}c is ${-approvalVariance}c below the advertised ${input.advertisedCents}c.`,
      evidence: "OBSERVED",
    });
  }
  if (paymentVariance != null && paymentVariance < 0) {
    reasons.push({
      kind: "PAYMENT_SHORTFALL",
      detail: `Paid ${input.paidCents}c is ${-paymentVariance}c below the approved ${input.approvedCents}c.`,
      evidence: "OBSERVED",
    });
  }
  // A variance the external system did NOT explain is labeled UNKNOWN —
  // shortfall facts are recorded, but the explanation is never invented.
  const hasVariance = (approvalVariance != null && approvalVariance !== 0) || (paymentVariance != null && paymentVariance !== 0);
  if (hasVariance && !externallyExplained) {
    reasons.push({ kind: "UNEXPLAINED", detail: "Variance exists but the external system disclosed no reason.", evidence: "UNKNOWN" });
  }

  const note = `Advertised ${input.advertisedCents ?? "?"}c → approved ${input.approvedCents ?? "?"}c → paid ${input.paidCents ?? "?"}c. ${reasons.length} recorded reason(s).`;

  return {
    advertisedCents: input.advertisedCents,
    approvedCents: input.approvedCents,
    paidCents: input.paidCents,
    approvalVarianceCents: approvalVariance,
    paymentVarianceCents: paymentVariance,
    reasons,
    note,
  };
}

export interface RewardEconomics {
  expectedValuePerHourCents: number | null;
  actualValuePerHourCents: number | null;
  actualEffortHours: number | null;
  actualRewardCents: number | null;
  approvedRewardCents: number | null;
  paidRewardCents: number | null;
  toolCostCents: number | null;
  actualApproval: "APPROVED" | "REJECTED" | "PENDING" | "UNKNOWN";
  expectedApprovalProbability: number | null;
  /** Higher = actual outperformed expectation. */
  performanceDelta: number | null;
  note: string;
}

/**
 * Reward economics (§23): expected vs actual. The actual figure uses PAID >
 * APPROVED > 0 in that order — never an estimated value.
 */
export function computeRewardEconomics(input: {
  expectedValuePerHourCents: number | null;
  expectedApprovalProbability: number | null;
  actualEffortHours: number | null;
  paidRewardCents: number | null;
  approvedRewardCents: number | null;
  toolCostCents: number | null;
  approvalState: RewardState;
}): RewardEconomics {
  const actualReward =
    input.approvalState === "PAID" || input.approvalState === "PARTIALLY_PAID"
      ? (input.paidRewardCents ?? input.approvedRewardCents ?? null)
      : input.approvalState === "APPROVED"
        ? (input.approvedRewardCents ?? null)
        : input.approvalState === "REJECTED" || input.approvalState === "CANCELLED"
          ? 0
          : null; // PENDING/UNKNOWN → no actual yet

  const effort = input.actualEffortHours;
  const actualPerHour = actualReward != null && effort != null && effort > 0
    ? Math.round((actualReward - (input.toolCostCents ?? 0)) / effort)
    : null;

  const performanceDelta =
    actualPerHour != null && input.expectedValuePerHourCents != null && input.expectedValuePerHourCents !== 0
      ? Math.round(((actualPerHour - input.expectedValuePerHourCents) / input.expectedValuePerHourCents) * 100)
      : null;

  const actualApproval: RewardEconomics["actualApproval"] =
    input.approvalState === "APPROVED" || input.approvalState === "PAID" || input.approvalState === "PARTIALLY_PAID"
      ? "APPROVED"
      : input.approvalState === "REJECTED"
        ? "REJECTED"
        : input.approvalState === "PENDING" || input.approvalState === "ESTIMATED"
          ? "PENDING"
          : "UNKNOWN";

  const note = actualReward == null
    ? "No confirmed reward yet — actual value/hour stays null (never estimated as earned)."
    : `Actual reward ${actualReward}c over ${effort ?? "?"}h (tool cost ${input.toolCostCents ?? 0}c) → ${actualPerHour ?? "?"}c/h vs expected ${input.expectedValuePerHourCents ?? "?"}c/h.`;

  return {
    expectedValuePerHourCents: input.expectedValuePerHourCents,
    actualValuePerHourCents: actualPerHour,
    actualEffortHours: effort,
    actualRewardCents: actualReward,
    approvedRewardCents: input.approvedRewardCents,
    paidRewardCents: input.paidRewardCents,
    toolCostCents: input.toolCostCents,
    actualApproval,
    expectedApprovalProbability: input.expectedApprovalProbability,
    performanceDelta,
    note,
  };
}
