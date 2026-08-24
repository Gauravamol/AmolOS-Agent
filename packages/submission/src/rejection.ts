/**
 * Rejection Analysis + Automatic Remediation (Phase 6 §14–§16).
 *
 * When a submission is rejected, the engine classifies the reason, decides
 * whether it is safely fixable, and produces a remediation plan. Maximum
 * resubmission attempts are enforced (default 3) — repeated failure becomes
 * HUMAN_ACTION_REQUIRED, never an endless resubmit loop.
 *
 * Non-retryable rejections (campaign closed, eligibility, account
 * restriction, identity, copyright, manual review, unknown policy) NEVER
 * blindly retry — they escalate with the exact reason.
 */

export type RejectionCategory =
  | "CONTENT_ERROR"
  | "PROOF_ERROR"
  | "METADATA_ERROR"
  | "PLATFORM_ERROR"
  | "DEADLINE_ERROR"
  | "ACCOUNT_ERROR"
  | "CAMPAIGN_RULE_ERROR"
  | "EXTERNAL_ERROR"
  | "UNKNOWN_ERROR";

export interface RejectionAnalysis {
  reason: string;
  source: "EXTERNAL_PROVIDER" | "PRE_SUBMISSION_VALIDATION" | "AGENT";
  rawExternalReason: string | null;
  campaignRuleReference: string | null;
  affectedContent: string[];
  affectedProof: string[];
  severity: "low" | "medium" | "high" | "critical";
  category: RejectionCategory;
  retryable: boolean;
  recommendedFix: string | null;
  /** Structured remediation steps when safely fixable. */
  remediation: RemediationPlan | null;
  confidence: number;
}

export interface RemediationPlan {
  /** What to change before re-validation. */
  action: "ADD_MISSING_HASHTAG" | "FIX_CAPTION" | "FIX_URL" | "FIX_SUBMISSION_FIELD" | "ADD_PROOF" | "FIX_VISIBILITY" | "NONE";
  detail: string;
  /** Whether the fix can be applied automatically (vs needs a human). */
  automatic: boolean;
  /** Steps in order. */
  steps: string[];
}

export const MAX_RESUBMISSION_ATTEMPTS = 3;

/** Classify a raw external rejection reason into a category + fixability. */
export function classifyRejection(input: {
  rawReason: string | null;
  source: RejectionAnalysis["source"];
  affectedContent?: string[];
  affectedProof?: string[];
  campaignRuleReference?: string | null;
  missingProofs?: Array<{ proofType: string; reason: string }>;
  validationIssues?: string[];
}): RejectionAnalysis {
  const raw = (input.rawReason ?? input.validationIssues?.join("; ") ?? "").toLowerCase();
  const affectedContent = input.affectedContent ?? [];
  const affectedProof = input.affectedProof ?? [];

  // --- Non-retryable patterns (§16) — checked FIRST, they win. ---
  const nonRetryable: Array<{ pattern: RegExp; category: RejectionCategory; fix: string }> = [
    { pattern: /\b(campaign (is )?closed|closed|no longer accepting|ended)\b/, category: "CAMPAIGN_RULE_ERROR", fix: "Campaign closed — do not resubmit; mark the submission EXPIRED and record the reason." },
    { pattern: /\b(eligib(ility|le)|not eligible|requirements? not met|min(imum)? followers|follower count)\b/, category: "CAMPAIGN_RULE_ERROR", fix: "Eligibility failure — verify account metrics; if genuinely ineligible, cancel the submission and record the gap." },
    { pattern: /\b(account (restriction|suspended|banned|flagged)|community guidelines strike|policy violation)\b/, category: "ACCOUNT_ERROR", fix: "Account restriction — human must resolve the platform account issue; do not resubmit from the same account." },
    { pattern: /\b(identity|kyc|verification of identity)\b/, category: "ACCOUNT_ERROR", fix: "Identity verification required — human completes verification; the workflow resumes at the checkpoint." },
    { pattern: /\b(copyright|intellectual property|ip claim|licen[cs]e)\b/, category: "CAMPAIGN_RULE_ERROR", fix: "Copyright dispute — human must confirm rights; never resubmit disputed content." },
    { pattern: /\b(manual review|needs? human|escalated)\b/, category: "EXTERNAL_ERROR", fix: "Manual review required — wait for the external reviewer; do not resubmit while under manual review." },
  ];
  for (const nr of nonRetryable) {
    if (nr.pattern.test(raw)) {
      return {
        reason: input.rawReason ?? (raw || "non-retryable rejection"),
        source: input.source,
        rawExternalReason: input.rawReason,
        campaignRuleReference: input.campaignRuleReference ?? null,
        affectedContent,
        affectedProof,
        severity: "high",
        category: nr.category,
        retryable: false,
        recommendedFix: nr.fix,
        remediation: { action: "NONE", detail: nr.fix, automatic: false, steps: [nr.fix, "Create a HUMAN_ACTION_REQUIRED checkpoint with the exact reason."] },
        confidence: 75,
      };
    }
  }

  // --- Retryable / fixable patterns (§15). ---
  const retryable: Array<{ pattern: RegExp; category: RejectionCategory; fix: RemediationPlan }> = [
    {
      pattern: /\b(missing (the )?hashtag|hashtag missing|required hashtag|#\w+ (missing|not (found|included)))\b/,
      category: "CONTENT_ERROR",
      fix: {
        action: "ADD_MISSING_HASHTAG",
        detail: "Add the missing required hashtag(s) to the caption before re-validating.",
        automatic: true,
        steps: ["Identify the missing hashtag from the campaign rules.", "Update the caption/strategy to include it.", "Re-run pre-submission validation.", "Resubmit."],
      },
    },
    {
      pattern: /\b(caption|copy|text) (is )?(wrong|incorrect|missing|invalid)\b/,
      category: "CONTENT_ERROR",
      fix: {
        action: "FIX_CAPTION",
        detail: "Fix the caption text to match the campaign's required caption.",
        automatic: true,
        steps: ["Diff the submitted caption against the required caption.", "Apply the required caption.", "Re-validate.", "Resubmit."],
      },
    },
    {
      pattern: /\b(url|link) (is )?(wrong|incorrect|invalid|broken|not (found|accessible))\b/,
      category: "METADATA_ERROR",
      fix: {
        action: "FIX_URL",
        detail: "Correct the post URL in the submission fields.",
        automatic: true,
        steps: ["Verify the published post URL via the platform record.", "Update the submission field.", "Re-validate.", "Resubmit."],
      },
    },
    {
      pattern: /\b(missing[^.]{0,30}(proof|screenshot|evidence)|proof (insufficient|missing|invalid))\b/,
      category: "PROOF_ERROR",
      fix: {
        action: "ADD_PROOF",
        detail: "Collect the missing proof. If the proof is a screenshot, a human must provide it (never fabricated).",
        automatic: false,
        steps: ["Identify the missing proof type.", "Collect from real sources (or the operator for screenshots).", "Re-run proof validation.", "Resubmit."],
      },
    },
    {
      pattern: /\b(form )?field (is )?(missing|invalid|required)|missing (required )?field\b/,
      category: "METADATA_ERROR",
      fix: {
        action: "FIX_SUBMISSION_FIELD",
        detail: "Fill or correct the required submission field.",
        automatic: true,
        steps: ["Identify the missing/invalid field.", "Populate it from the real platform record.", "Re-validate.", "Resubmit."],
      },
    },
    {
      pattern: /\b(not public|visibility|private|unlisted)\b/,
      category: "PLATFORM_ERROR",
      fix: {
        action: "FIX_VISIBILITY",
        detail: "Make the post publicly visible (or provide the visibility the campaign requires).",
        automatic: true,
        steps: ["Re-publish or update the post's privacy status to public.", "Re-verify via the platform API.", "Resubmit."],
      },
    },
  ];
  for (const r of retryable) {
    if (r.pattern.test(raw)) {
      return {
        reason: input.rawReason ?? (raw || "retryable rejection"),
        source: input.source,
        rawExternalReason: input.rawReason,
        campaignRuleReference: input.campaignRuleReference ?? null,
        affectedContent,
        affectedProof,
        severity: "medium",
        category: r.category,
        retryable: true,
        recommendedFix: r.fix.detail,
        remediation: r.fix,
        confidence: 70,
      };
    }
  }

  // Deadline rejections are special: not safely fixable (time cannot be
  // recovered) but sometimes a resubmission window exists.
  if (/\b(deadline|late|too late|after the (deadline|closing))\b/.test(raw)) {
    return {
      reason: input.rawReason ?? "deadline rejection",
      source: input.source,
      rawExternalReason: input.rawReason,
      campaignRuleReference: input.campaignRuleReference ?? "deadline",
      affectedContent,
      affectedProof,
      severity: "high",
      category: "DEADLINE_ERROR",
      retryable: false,
      recommendedFix: "Deadline missed — check whether a resubmission window exists; otherwise record the loss and complete the campaign as EXPIRED.",
      remediation: null,
      confidence: 80,
    };
  }

  // Unknown rejection reason → ambiguous → human escalation (§31).
  return {
    reason: input.rawReason ?? "unknown rejection reason",
    source: input.source,
    rawExternalReason: input.rawReason,
    campaignRuleReference: input.campaignRuleReference ?? null,
    affectedContent,
    affectedProof,
    severity: "medium",
    category: "UNKNOWN_ERROR",
    retryable: false,
    recommendedFix: "Ambiguous rejection reason — escalate to the operator with the raw external reason; do not blindly retry.",
    remediation: null,
    confidence: 30,
  };
}

/**
 * Resubmission decision (§15, §16): enforces the attempt limit and refuses
 * to endlessly resubmit.
 */
export function resubmissionDecision(input: {
  attemptCount: number;
  maxAttempts?: number;
  analysis: RejectionAnalysis;
}): {
  decision: "REMEDIATE_AND_RESUBMIT" | "HUMAN_ACTION_REQUIRED" | "STOP";
  reason: string;
  remainingAttempts: number;
} {
  const max = input.maxAttempts ?? MAX_RESUBMISSION_ATTEMPTS;
  const remaining = Math.max(0, max - input.attemptCount);
  if (!input.analysis.retryable) {
    return {
      decision: "HUMAN_ACTION_REQUIRED",
      reason: `Non-retryable rejection (${input.analysis.category}): ${input.analysis.recommendedFix ?? input.analysis.reason}`,
      remainingAttempts: remaining,
    };
  }
  if (input.analysis.remediation && !input.analysis.remediation.automatic) {
    return {
      decision: "HUMAN_ACTION_REQUIRED",
      reason: `Remediation requires a human: ${input.analysis.remediation.detail}`,
      remainingAttempts: remaining,
    };
  }
  if (remaining <= 0) {
    return {
      decision: "HUMAN_ACTION_REQUIRED",
      reason: `Maximum resubmission attempts (${max}) exhausted — repeated failure requires human guidance.`,
      remainingAttempts: 0,
    };
  }
  return {
    decision: "REMEDIATE_AND_RESUBMIT",
    reason: `Safely fixable (${input.analysis.remediation?.action}): ${input.analysis.remediation?.detail} ${remaining} attempt(s) remaining.`,
    remainingAttempts: remaining,
  };
}
