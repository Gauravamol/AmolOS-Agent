/**
 * Campaign Completion Engine (Phase 6 §24–§27).
 *
 * A campaign becomes COMPLETE only when every required condition is
 * satisfied. Expiry is nuanced: existing submissions under review, pending
 * rewards, and possible resubmissions are respected — never a blanket
 * expire. Capacity releases only at genuine terminal states. Replacement
 * analysis ranks candidates with actual-result data when available.
 */

export type CompletionConditionStatus = "SATISFIED" | "UNSATISFIED" | "UNKNOWN" | "WAIVED";

export interface CompletionCondition {
  condition: string;
  status: CompletionConditionStatus;
  detail: string;
}

export interface CompletionEvaluation {
  campaignId: string;
  eligible: boolean;
  conditions: CompletionCondition[];
  unsatisfied: string[];
  unknowns: string[];
  /** Why the campaign may (not) complete — stored with the completion record. */
  reasons: string[];
  recommendation: "COMPLETE" | "WAIT" | "EXPIRE" | "HUMAN_ACTION_REQUIRED";
  note: string;
}

export interface CompletionInput {
  campaignId: string;
  campaignStatus: string;
  /** All submissions for the campaign with their current state. */
  submissions: Array<{
    submissionId: string;
    state: string;
    required: boolean;
  }>;
  /** Published platform posts for the campaign. */
  publishedPostCount: number;
  /** Required post count (from submission requirements; null = unknown). */
  requiredPostCount: number | null;
  /** Reward state for the campaign (null = no reward tracked). */
  rewardState: string | null;
  /** Whether the deadline has passed. */
  deadlinePassed: boolean;
  /** Whether the campaign requires performance thresholds (e.g. view minimum). */
  performanceThresholdMet: boolean | null;
  /** Operator manual-approval requirement (autonomy level ≥ 2). */
  manualApprovalRequired: boolean;
  manualApprovalGiven: boolean | null;
}

/**
 * CampaignCompletionEngine (§24).
 */
export class CampaignCompletionEngine {
  evaluate(input: CompletionInput): CompletionEvaluation {
    const conditions: CompletionCondition[] = [];

    // 1. Content published.
    const requiredPosts = input.requiredPostCount ?? 1;
    const contentOk = input.publishedPostCount >= requiredPosts;
    conditions.push({
      condition: "content_published",
      status: contentOk ? "SATISFIED" : input.requiredPostCount == null ? "UNKNOWN" : "UNSATISFIED",
      detail: `${input.publishedPostCount}/${requiredPosts} required post(s) published.`,
    });

    // 2. All required submissions accepted.
    const requiredSubmissions = input.submissions.filter((s) => s.required);
    const acceptedSubmissions = requiredSubmissions.filter((s) => s.state === "ACCEPTED");
    const submissionsUnderReview = requiredSubmissions.filter((s) => ["SUBMITTED", "UNDER_REVIEW", "RETRY_WAIT", "RESUBMISSION_REQUIRED", "VERIFICATION_UNAVAILABLE"].includes(s.state));
    const submissionsBlocked = requiredSubmissions.filter((s) => s.state === "HUMAN_ACTION_REQUIRED");
    if (requiredSubmissions.length === 0) {
      conditions.push({ condition: "submissions_accepted", status: "UNKNOWN", detail: "No submission records — submission requirement may not be compiled yet." });
    } else if (acceptedSubmissions.length === requiredSubmissions.length) {
      conditions.push({ condition: "submissions_accepted", status: "SATISFIED", detail: `All ${requiredSubmissions.length} required submission(s) ACCEPTED.` });
    } else if (submissionsUnderReview.length > 0) {
      conditions.push({ condition: "submissions_accepted", status: "UNSATISFIED", detail: `${submissionsUnderReview.length} submission(s) still under review — completion would be premature.` });
    } else if (submissionsBlocked.length > 0) {
      conditions.push({ condition: "submissions_accepted", status: "UNSATISFIED", detail: `${submissionsBlocked.length} submission(s) blocked on human action.` });
    } else {
      conditions.push({ condition: "submissions_accepted", status: "UNSATISFIED", detail: `Submissions not accepted: ${requiredSubmissions.map((s) => `${s.submissionId}=${s.state}`).join(", ")}.` });
    }

    // 3. Performance threshold (when the campaign has one).
    if (input.performanceThresholdMet === null) {
      conditions.push({ condition: "performance_threshold", status: "WAIVED", detail: "No performance threshold stated — condition waived." });
    } else {
      conditions.push({ condition: "performance_threshold", status: input.performanceThresholdMet ? "SATISFIED" : "UNSATISFIED", detail: `Performance threshold ${input.performanceThresholdMet ? "met" : "not met"}.` });
    }

    // 4. Reward confirmed (when a reward exists).
    if (input.rewardState === null) {
      conditions.push({ condition: "reward_confirmed", status: "WAIVED", detail: "No reward tracked for this campaign." });
    } else if (["PAID", "PARTIALLY_PAID", "REJECTED", "CANCELLED"].includes(input.rewardState)) {
      conditions.push({ condition: "reward_confirmed", status: "SATISFIED", detail: `Reward reached a terminal state: ${input.rewardState}.` });
    } else {
      conditions.push({ condition: "reward_confirmed", status: "UNSATISFIED", detail: `Reward state ${input.rewardState} — not yet confirmed.` });
    }

    // 5. Manual approval (autonomy).
    if (input.manualApprovalRequired) {
      conditions.push({
        condition: "manual_approval",
        status: input.manualApprovalGiven == null ? "UNKNOWN" : input.manualApprovalGiven ? "SATISFIED" : "UNSATISFIED",
        detail: input.manualApprovalGiven == null ? "Manual completion approval pending." : input.manualApprovalGiven ? "Operator approved completion." : "Operator has not approved completion.",
      });
    } else {
      conditions.push({ condition: "manual_approval", status: "WAIVED", detail: "Manual completion approval not required (autonomy configuration)." });
    }

    const unsatisfied = conditions.filter((c) => c.status === "UNSATISFIED").map((c) => c.condition);
    const unknowns = conditions.filter((c) => c.status === "UNKNOWN").map((c) => c.condition);
    const eligible = unsatisfied.length === 0 && unknowns.length === 0;

    let recommendation: CompletionEvaluation["recommendation"];
    if (eligible) {
      recommendation = "COMPLETE";
    } else if (submissionsBlocked.length > 0) {
      recommendation = "HUMAN_ACTION_REQUIRED";
    } else if (input.deadlinePassed && unsatisfied.length > 0 && submissionsUnderReview.length === 0 && (input.rewardState === null || ["REJECTED", "CANCELLED", "UNKNOWN"].includes(input.rewardState))) {
      recommendation = "EXPIRE";
    } else {
      recommendation = "WAIT";
    }

    const reasons = conditions.map((c) => `${c.condition}: ${c.status} (${c.detail})`);
    const note = eligible
      ? `All ${conditions.length} completion condition(s) satisfied — campaign may safely transition to COMPLETED.`
      : `Completion blocked: ${unsatisfied.length} unsatisfied, ${unknowns.length} unknown. Recommendation: ${recommendation}.`;

    return {
      campaignId: input.campaignId,
      eligible,
      conditions,
      unsatisfied,
      unknowns,
      reasons,
      recommendation,
      note,
    };
  }

  /**
   * Expiry evaluation (§25): determine what the deadline passing actually
   * means for each in-flight artifact. Existing submissions under review,
   * pending rewards, and resubmission windows are respected.
   */
  evaluateExpiry(input: {
    campaignId: string;
    deadline: string | null;
    now: string;
    submissions: Array<{ submissionId: string; state: string }>;
    rewardState: string | null;
    resubmissionWindowDays: number | null;
  }): {
    action: "EXPIRE_NOW" | "EXPIRE_FINAL" | "KEEP_OPEN_UNDER_REVIEW" | "KEEP_OPEN_REWARD_PENDING" | "KEEP_OPEN_RESUBMISSION_WINDOW" | "NO_DEADLINE";
    detail: string;
    affectedSubmissions: string[];
  } {
    if (!input.deadline) {
      return { action: "NO_DEADLINE", detail: "No deadline — nothing to expire.", affectedSubmissions: [] };
    }
    const deadlineMs = new Date(input.deadline).getTime();
    const nowMs = new Date(input.now).getTime();
    if (!(nowMs > deadlineMs)) {
      return { action: "NO_DEADLINE", detail: "Deadline not yet passed.", affectedSubmissions: [] };
    }

    const underReview = input.submissions.filter((s) => ["SUBMITTED", "UNDER_REVIEW"].includes(s.state));
    if (underReview.length > 0) {
      return {
        action: "KEEP_OPEN_UNDER_REVIEW",
        detail: `Deadline passed but ${underReview.length} submission(s) are still under external review — campaign stays open until the external verdict.`,
        affectedSubmissions: underReview.map((s) => s.submissionId),
      };
    }

    const rewardPending = input.rewardState != null && ["PENDING", "APPROVED", "PARTIALLY_PAID", "ESTIMATED"].includes(input.rewardState);
    if (rewardPending) {
      return {
        action: "KEEP_OPEN_REWARD_PENDING",
        detail: `Deadline passed but reward state is ${input.rewardState} — campaign stays open until the reward resolves.`,
        affectedSubmissions: [],
      };
    }

    const resubmissionPending = input.submissions.filter((s) => ["RESUBMISSION_REQUIRED", "RETRY_WAIT", "HUMAN_ACTION_REQUIRED"].includes(s.state));
    if (resubmissionPending.length > 0 && input.resubmissionWindowDays != null) {
      const windowMs = input.resubmissionWindowDays * 86_400_000;
      if (nowMs < deadlineMs + windowMs) {
        return {
          action: "KEEP_OPEN_RESUBMISSION_WINDOW",
          detail: `Deadline passed but a ${input.resubmissionWindowDays}-day resubmission window is open (${resubmissionPending.length} submission(s) pending remediation).`,
          affectedSubmissions: resubmissionPending.map((s) => s.submissionId),
        };
      }
    }

    const hasAccepted = input.submissions.some((s) => s.state === "ACCEPTED");
    return {
      action: hasAccepted ? "EXPIRE_FINAL" : "EXPIRE_NOW",
      detail: hasAccepted
        ? "Deadline passed with accepted submission(s) — expire with terminal FINAL status (accepted work preserved)."
        : "Deadline passed with no accepted submissions and no open review/reward/resubmission — expire now.",
      affectedSubmissions: [],
    };
  }

  /**
   * Capacity release decision (§26): capacity releases ONLY at genuine
   * terminal campaign states. UNDER_REVIEW / RESUBMISSION_REQUIRED /
   * PAYMENT_PENDING never release capacity unless explicitly configured.
   */
  capacityReleaseDecision(input: {
    campaignStatus: string;
    explicitConfigAllowsEarlyRelease?: boolean;
  }): { release: boolean; reason: string } {
    const terminal = ["COMPLETED", "EXPIRED", "REJECTED", "FAILED", "CANCELLED_FINAL", "EXPIRED_FINAL"];
    if (terminal.includes(input.campaignStatus)) {
      return { release: true, reason: `Campaign reached terminal state ${input.campaignStatus} — capacity released.` };
    }
    if (input.explicitConfigAllowsEarlyRelease && ["UNDER_REVIEW", "SUBMITTED"].includes(input.campaignStatus)) {
      return { release: true, reason: "Explicit configuration allows early capacity release during external review." };
    }
    return { release: false, reason: `Campaign state ${input.campaignStatus} is not terminal — capacity stays held (submission/reward still in flight).` };
  }
}

// ---------------------------------------------------------------------------
// §27 Replacement campaign analysis
// ---------------------------------------------------------------------------

export interface ReplacementCandidate {
  campaignId: string;
  name: string;
  trustScore: number | null;
  economicScore: number | null;
  /** Actual value/hour from prior completed campaigns of the same type (when available). */
  actualValuePerHourCents: number | null;
  sourceReliability: number | null;
  totalScore: number | null;
}

export interface ReplacementDecision {
  selected: ReplacementCandidate | null;
  ranked: Array<{ candidate: ReplacementCandidate; rank: number; score: number; excludedReason: string | null }>;
  reason: string;
}

/**
 * Rank + select a replacement campaign (§27). Never auto-joins when trust,
 * economic confidence, capacity, rules clarity, credentials, or required
 * tools are insufficient — the selection is a RECOMMENDATION for the
 * human-approval workflow at autonomy level 2.
 */
export function selectReplacementCampaign(input: {
  candidates: ReplacementCandidate[];
  capacityAvailable: boolean;
  rulesAmbiguous?: (candidateId: string) => boolean;
  credentialsMissing?: (candidateId: string) => boolean;
  requiredToolsUnavailable?: (candidateId: string) => boolean;
}): ReplacementDecision {
  if (!input.capacityAvailable) {
    return { selected: null, ranked: [], reason: "No capacity available — no replacement selected." };
  }
  if (input.candidates.length === 0) {
    return { selected: null, ranked: [], reason: "No replacement candidates available." };
  }

  const scored = input.candidates.map((c) => {
    // Composite: trust 30% + economics 30% + actual results 25% (when
    // available; otherwise reallocated to trust) + source reliability 15%.
    const trust = c.trustScore ?? 0;
    const economics = c.economicScore ?? 0;
    const reliability = c.sourceReliability ?? 50;
    const actual = c.actualValuePerHourCents;
    const actualNorm = actual != null ? Math.min(100, (actual / 5000) * 100) : null; // 5000c/h = 100
    const score = actualNorm != null
      ? Math.round(0.30 * trust + 0.30 * economics + 0.25 * actualNorm + 0.15 * reliability)
      : Math.round(0.40 * trust + 0.40 * economics + 0.20 * reliability);

    let excludedReason: string | null = null;
    if (trust < 40) excludedReason = `trust ${trust} < 40`;
    else if (economics < 40) excludedReason = `economic score ${economics} < 40`;
    else if (input.rulesAmbiguous?.(c.campaignId)) excludedReason = "campaign rules ambiguous";
    else if (input.credentialsMissing?.(c.campaignId)) excludedReason = "required credentials missing";
    else if (input.requiredToolsUnavailable?.(c.campaignId)) excludedReason = "required tools unavailable";

    return { candidate: c, score, excludedReason };
  });

  const ranked = scored
    .sort((a, b) => b.score - a.score)
    .map((x, i) => ({ candidate: x.candidate, rank: i + 1, score: x.score, excludedReason: x.excludedReason }));

  const firstEligible = ranked.find((r) => r.excludedReason === null) ?? null;

  return {
    selected: firstEligible?.candidate ?? null,
    ranked,
    reason: firstEligible
      ? `Selected ${firstEligible.candidate.name} (rank ${firstEligible.rank}, score ${firstEligible.score}) — recommended for human approval (autonomy level 2; never auto-joined).`
      : "All candidates excluded — trust/economic/capacity/credential/tool constraints unsatisfied.",
  };
}
