/**
 * Submission Requirement Compilation (Phase 6 §3, §4).
 *
 * Core principle: "Post exists ≠ campaign submission complete." A campaign
 * may require post URLs, IDs, exact captions, hashtags, mentions, account
 * identity, view thresholds, screenshots, analytics, text fields, multiple
 * posts across multiple platforms — the agent compiles and satisfies ALL
 * requirements before considering the submission complete.
 *
 * Evidence discipline is preserved end-to-end: every field carries
 * OBSERVED / INFERRED / UNKNOWN. Unknown requirements never silently pass.
 */

import type { ExtractedRule } from "@amolos/intelligence";
import type { EvidenceKind } from "@amolos/core";

export type SubmissionMode =
  | "AUTOMATIC"
  | "MANUAL_ASSISTED"
  | "DRAFT_ONLY"
  | "UNSUPPORTED"
  | "HUMAN_ACTION_REQUIRED";

export interface SubmissionEvidenceField<T> {
  value: T | null;
  evidence: EvidenceKind;
  reason: string;
}

export interface CompiledSubmissionRequirements {
  campaignId: string;
  /** Whether the campaign requires a submission step at all. */
  submissionRequired: SubmissionEvidenceField<boolean>;
  /** Platform the submission is made THROUGH (e.g. whop), distinct from content platforms. */
  submissionPlatform: SubmissionEvidenceField<string>;
  submissionMethod: SubmissionEvidenceField<string>;
  deadline: SubmissionEvidenceField<string>;
  requiredFields: SubmissionEvidenceField<string[]>;
  requiredPostIds: SubmissionEvidenceField<string[]>;
  requiredPostUrls: SubmissionEvidenceField<string[]>;
  requiredPlatforms: SubmissionEvidenceField<string[]>;
  requiredHashtags: SubmissionEvidenceField<string[]>;
  requiredMentions: SubmissionEvidenceField<string[]>;
  requiredContentIds: SubmissionEvidenceField<string[]>;
  requiredScreenshots: SubmissionEvidenceField<string[]>;
  requiredAnalytics: SubmissionEvidenceField<boolean>;
  requiredText: SubmissionEvidenceField<string | null>;
  requiredEvidence: SubmissionEvidenceField<string[]>;
  /** How many distinct posts the campaign requires (multi-post, §18). */
  requiredPostCount: SubmissionEvidenceField<number>;
  rewardInformation: SubmissionEvidenceField<string>;
  unknownRequirements: string[];
  confidence: number;
  evidence: Array<{ field: string; tag: EvidenceKind; reason: string }>;
  /** Submission mode determined from ACTUAL API capabilities (§4). */
  submissionMode: SubmissionMode;
  submissionModeReason: string;
}

export interface SubmissionRequirementInput {
  campaignId: string;
  campaignText: string;
  rules: ExtractedRule[];
  platforms: string[];
  deadline: string | null;
  rewardModel: string | null;
  /** Whether an official submission API is available for the submission platform. */
  submissionApiAvailable: boolean;
  /** Whether credentials for that API are configured. */
  submissionCredentialsConfigured: boolean;
}

function rule(rules: ExtractedRule[], key: string): ExtractedRule | undefined {
  return rules.find((r) => r.ruleKey === key);
}

function observed<T>(value: T | null, reason: string): SubmissionEvidenceField<T> {
  return { value, evidence: value == null ? "UNKNOWN" : "OBSERVED", reason };
}
function inferred<T>(value: T | null, reason: string): SubmissionEvidenceField<T> {
  return { value, evidence: value == null ? "UNKNOWN" : "INFERRED", reason };
}
function unknownField<T>(reason: string): SubmissionEvidenceField<T> {
  return { value: null, evidence: "UNKNOWN", reason };
}

/**
 * SubmissionRequirementCompiler.
 *
 * Deterministic: campaign text + Phase 2 rules → structured submission
 * requirements. The compiler NEVER invents a requirement the material
 * doesn't support, and never silently resolves an UNKNOWN.
 */
export class SubmissionRequirementCompiler {
  compile(input: SubmissionRequirementInput): CompiledSubmissionRequirements {
    const text = input.campaignText ?? "";
    const rules = input.rules;

    // --- submission_required ---
    const submitLanguage =
      /\b(submit|submission|proof of|proof|report|send us|provide the (link|url|post)|fill (out|in) (the )?form|whop form|campaign form|post url (in|to)|link (in|to) (the )?(form|portal|dashboard))\b/i;
    const mentionsSubmit = submitLanguage.test(text);
    // A paid campaign with a review process implied also requires submission.
    const reviewImplied = /\b(review(ed| process)?|approval|approved|accept(ed|ance)?|payout|payment after|paid (per|after))\b/i.test(text);
    const submissionRequired = mentionsSubmit || reviewImplied || input.rewardModel != null;
    const submissionRequiredField = submissionRequired
      ? observed(true, mentionsSubmit ? "explicit submission language in campaign text" : reviewImplied ? "review/approval process implies a submission step" : "reward model implies a claim/submission step")
      : inferred(false, "no submission language found — campaign may only require posting");

    // --- submission platform / method ---
    const whopMention = /\bwhop\b/i.test(text);
    const submissionPlatform = whopMention
      ? observed("whop", "campaign text mentions Whop as the submission platform")
      : unknownField<string>("submission platform not stated — confirm where proof must be submitted");

    // Screenshot requirement.
    const screenshotMatch = /\b(screenshot|screen shot|screen capture|screen recording)\b/i.exec(text);
    const requiredScreenshots = screenshotMatch
      ? observed([screenshotMatch[0].toLowerCase()], `campaign text requires ${screenshotMatch[0]}`)
      : unknownField<string[]>("no explicit screenshot requirement stated");

    // Analytics requirement.
    const analyticsRequired = /\b(analytics|screenshot of (your )?analytics|performance screenshot|insights screenshot|view count|statistics)\b/i.test(text);
    const requiredAnalytics = analyticsRequired
      ? observed(true, "campaign text requires analytics/performance evidence")
      : inferred(false, "no analytics requirement stated — post URL proof assumed sufficient");

    // Text/form fields.
    const formFields: string[] = [];
    const urlField = /\b(url|link)\b/i.test(text);
    if (urlField) formFields.push("post_url");
    const captionField = /\b(caption|copy|text)\b/i.test(text);
    if (captionField) formFields.push("caption_text");
    const handleField = /\b(handle|username|account)\b/i.test(text);
    if (handleField) formFields.push("account_handle");
    const requiredFields = formFields.length > 0
      ? observed(formFields, "form fields inferred from campaign language")
      : unknownField<string[]>("no explicit form fields stated");

    // Required text (exact submission text).
    const submissionTextMatch = /\b(submission text|submit (the )?(following|this) text|include (this|the) (exact )?text|exact caption)\b/i.exec(text);
    const requiredText = submissionTextMatch ? observed<string | null>(text.slice(0, 500), "explicit submission text required") : unknownField<string | null>("no exact submission text required");

    // Required platforms (from rules + campaign platforms).
    const platformRule = rule(rules, "platforms_required");
    const requiredPlatforms = platformRule
      ? observed(input.platforms, "campaign platforms declared")
      : unknownField<string[]>("no platforms declared");

    // Hashtags / mentions (from Phase 2 rules).
    const hashtagRule = rule(rules, "required_hashtags");
    const requiredHashtags = hashtagRule
      ? observed((hashtagRule.value.match(/#[A-Za-z0-9_]+/g) ?? []), "hashtags observed in campaign material")
      : unknownField<string[]>("no required hashtags stated");

    const mentionRule = rule(rules, "required_mentions");
    const requiredMentions = mentionRule
      ? observed((mentionRule.value.match(/@[A-Za-z0-9_.]+/g) ?? []), "mentions observed in campaign material")
      : unknownField<string[]>("no required mentions stated");

    // Post count (§18 multi-post): posting_frequency rule or explicit counts.
    const frequencyRule = rule(rules, "posting_frequency");
    let requiredPostCount: SubmissionEvidenceField<number>;
    const countMatch = /(\d+)\s*(?:posts?|videos?|reels?|shorts?|stories?|pieces?)/i.exec(frequencyRule?.value ?? text);
    if (countMatch) {
      requiredPostCount = observed(parseInt(countMatch[1]!, 10), `explicit post count (${countMatch[0]}) in campaign material`);
    } else if (frequencyRule && /\b(per|\/|a)\s*(week|month|day)\b/i.test(frequencyRule.value)) {
      requiredPostCount = inferred(1, `frequency rule "${frequencyRule.value}" — minimum 1 post per period assumed`);
    } else if (input.platforms.length > 1) {
      requiredPostCount = inferred(input.platforms.length, `multiple platforms declared (${input.platforms.join(", ")}) — one post per platform assumed`);
    } else {
      requiredPostCount = inferred(1, "no count stated — single post assumed (confirm if more required)");
    }

    // Reward information.
    const paymentRule = rule(rules, "payment_terms");
    const cpmRule = rule(rules, "cpm_advertised");
    const rewardInfo = [paymentRule?.value, cpmRule?.value].filter(Boolean).join("; ");
    const rewardInformation = rewardInfo
      ? observed(rewardInfo, "payment terms observed in campaign material")
      : unknownField<string>("no reward information stated");

    // Required evidence types (§5 proof determination happens in ProofEngine,
    // but the requirements record what evidence the campaign language demands).
    const evidenceTypes: string[] = [];
    if (urlField) evidenceTypes.push("POST_URL");
    if (/\b(post id|video id|content id)\b/i.test(text)) evidenceTypes.push("POST_ID");
    if (screenshotMatch) evidenceTypes.push("SCREENSHOT");
    if (analyticsRequired) evidenceTypes.push("PLATFORM_ANALYTICS");
    if (/\b(public|visibility|live)\b/i.test(text)) evidenceTypes.push("PUBLIC_VISIBILITY");
    const requiredEvidence = evidenceTypes.length > 0
      ? observed(evidenceTypes, "evidence types extracted from campaign language")
      : inferred(["POST_URL"], "no explicit evidence type stated — post URL is the minimum legitimate proof");

    // Deadline.
    const deadlineField = input.deadline
      ? observed(input.deadline, "campaign deadline (structured field)")
      : unknownField<string>("no deadline stated");

    // Unknowns.
    const unknowns: string[] = [];
    if (submissionPlatform.value == null) unknowns.push("submission_platform");
    if (requiredFields.value == null) unknowns.push("required_fields");
    if (requiredHashtags.value == null) unknowns.push("required_hashtags");
    if (requiredScreenshots.value == null) unknowns.push("required_screenshots");
    if (requiredPostCount.evidence !== "OBSERVED") unknowns.push("required_post_count (inferred, not observed)");
    if (deadlineField.value == null) unknowns.push("deadline");

    // Confidence: observed share of submission-relevant dimensions.
    const dims = [submissionRequiredField, submissionPlatform, deadlineField, requiredFields, requiredHashtags, requiredMentions, requiredScreenshots, requiredAnalytics, requiredPostCount, rewardInformation];
    const observedCount = dims.filter((d) => d.evidence === "OBSERVED").length;
    const confidence = Math.round((observedCount / dims.length) * 100);

    // Submission mode (§4): based on ACTUAL platform/API capabilities.
    const { mode, modeReason } = this.determineMode({
      submissionRequired: submissionRequiredField.value ?? false,
      submissionPlatform: submissionPlatform.value,
      submissionApiAvailable: input.submissionApiAvailable,
      submissionCredentialsConfigured: input.submissionCredentialsConfigured,
      requiresScreenshots: (requiredScreenshots.value?.length ?? 0) > 0,
      hasUnknownCritical: submissionPlatform.value == null && submissionRequired,
    });

    const evidence: CompiledSubmissionRequirements["evidence"] = [
      { field: "submissionRequired", tag: submissionRequiredField.evidence, reason: submissionRequiredField.reason },
      { field: "submissionPlatform", tag: submissionPlatform.evidence, reason: submissionPlatform.reason },
      { field: "deadline", tag: deadlineField.evidence, reason: deadlineField.reason },
      { field: "requiredFields", tag: requiredFields.evidence, reason: requiredFields.reason },
      { field: "requiredHashtags", tag: requiredHashtags.evidence, reason: requiredHashtags.reason },
      { field: "requiredMentions", tag: requiredMentions.evidence, reason: requiredMentions.reason },
      { field: "requiredScreenshots", tag: requiredScreenshots.evidence, reason: requiredScreenshots.reason },
      { field: "requiredAnalytics", tag: requiredAnalytics.evidence, reason: requiredAnalytics.reason },
      { field: "requiredPostCount", tag: requiredPostCount.evidence, reason: requiredPostCount.reason },
      { field: "rewardInformation", tag: rewardInformation.evidence, reason: rewardInformation.reason },
    ];

    return {
      campaignId: input.campaignId,
      submissionRequired: submissionRequiredField,
      submissionPlatform,
      submissionMethod: submissionPlatform.value === "whop"
        ? observed("whop_api_or_form", "submission method inferred from platform")
        : unknownField<string>("submission method unknown — platform not determined"),
      deadline: deadlineField,
      requiredFields,
      requiredPostIds: unknownField<string[]>("post IDs are collected at proof time from real platform posts"),
      requiredPostUrls: unknownField<string[]>("post URLs are collected at proof time from real platform posts"),
      requiredPlatforms,
      requiredHashtags,
      requiredMentions,
      requiredContentIds: unknownField<string[]>("content IDs resolved from published content at proof time"),
      requiredPostCount,
      requiredScreenshots,
      requiredAnalytics,
      requiredText,
      requiredEvidence,
      rewardInformation,
      unknownRequirements: unknowns,
      confidence,
      evidence,
      submissionMode: mode,
      submissionModeReason: modeReason,
    };
  }

  /**
   * Submission mode from ACTUAL capabilities (§4):
   *   AUTOMATIC        official API supports submission + credentials present
   *   MANUAL_ASSISTED  no official submission API (or it lacks what we need),
   *                    agent prepares a complete package for the operator
   *   DRAFT_ONLY       submission not required at all
   *   UNSUPPORTED      no way to submit (platform unknown AND no language)
   *   HUMAN_ACTION_REQUIRED  critical unknowns block even a draft
   */
  private determineMode(input: {
    submissionRequired: boolean;
    submissionPlatform: string | null;
    submissionApiAvailable: boolean;
    submissionCredentialsConfigured: boolean;
    requiresScreenshots: boolean;
    hasUnknownCritical: boolean;
  }): { mode: SubmissionMode; modeReason: string } {
    if (!input.submissionRequired) {
      return { mode: "DRAFT_ONLY", modeReason: "No submission step detected — posting alone completes the campaign obligation." };
    }
    if (input.hasUnknownCritical) {
      return { mode: "HUMAN_ACTION_REQUIRED", modeReason: "Submission platform cannot be determined from the campaign material — a human must confirm where/how to submit." };
    }
    if (input.submissionApiAvailable && input.submissionCredentialsConfigured) {
      if (input.requiresScreenshots) {
        return { mode: "MANUAL_ASSISTED", modeReason: "Submission API is available but the campaign requires screenshot proof that must be captured manually (never fabricated)." };
      }
      return { mode: "AUTOMATIC", modeReason: "Official submission API available with credentials configured — automatic submission possible." };
    }
    if (input.submissionApiAvailable && !input.submissionCredentialsConfigured) {
      return { mode: "HUMAN_ACTION_REQUIRED", modeReason: "Submission API exists but credentials are not configured (REQUIRES_CREDENTIALS)." };
    }
    return { mode: "MANUAL_ASSISTED", modeReason: "No official submission API available for this platform — the agent prepares a complete submission package for manual submission. No browser workarounds." };
  }
}

/**
 * DeadlineEngine (Phase 6 §17).
 *
 * Tracks submission deadline / content deadline / campaign expiry /
 * expected review time / resubmission window, and computes time_remaining,
 * deadline_risk, and submission_priority. Approaching deadlines raise task
 * priority; passed deadlines never submit blindly.
 */
export type DeadlineRisk = "SAFE" | "WARNING" | "CRITICAL" | "PASSED" | "UNKNOWN";

export interface DeadlineAssessment {
  deadline: string | null;
  timeRemainingMs: number | null;
  timeRemainingLabel: string;
  risk: DeadlineRisk;
  /** Higher = more urgent (0..100). */
  submissionPriority: number;
  /** Whether submission is still allowed given the deadline. */
  submissionAllowed: boolean;
  note: string;
}

export const DEADLINE_THRESHOLDS = {
  warningMs: 48 * 3_600_000, // 48h
  criticalMs: 12 * 3_600_000, // 12h
  /** Review-time buffer: submissions must leave this much time for review. */
  reviewBufferMs: 2 * 3_600_000, // 2h
};

export class DeadlineEngine {
  constructor(private readonly now: () => number = Date.now) {}

  assess(deadline: string | null, opts: { includeReviewBuffer?: boolean } = {}): DeadlineAssessment {
    if (!deadline) {
      return {
        deadline: null,
        timeRemainingMs: null,
        timeRemainingLabel: "unknown",
        risk: "UNKNOWN",
        submissionPriority: 30,
        submissionAllowed: true,
        note: "No deadline stated — submission allowed; priority moderate (deadline risk UNKNOWN).",
      };
    }
    const deadlineMs = new Date(deadline).getTime();
    if (!Number.isFinite(deadlineMs)) {
      return {
        deadline,
        timeRemainingMs: null,
        timeRemainingLabel: "invalid",
        risk: "UNKNOWN",
        submissionPriority: 30,
        submissionAllowed: true,
        note: "Deadline value could not be parsed — treating as UNKNOWN.",
      };
    }
    const remaining = deadlineMs - this.now();
    const label = remaining > 0 ? this.humanize(remaining) : `passed ${this.humanize(-remaining)} ago`;

    let risk: DeadlineRisk;
    if (remaining <= 0) risk = "PASSED";
    else if (remaining <= DEADLINE_THRESHOLDS.criticalMs) risk = "CRITICAL";
    else if (remaining <= DEADLINE_THRESHOLDS.warningMs) risk = "WARNING";
    else risk = "SAFE";

    // Priority: PASSED → 0 (do not submit blindly); CRITICAL → 100;
    // WARNING → 75; SAFE → 50 decaying with distance; UNKNOWN → 30.
    let priority: number;
    switch (risk) {
      case "PASSED":
        priority = 0;
        break;
      case "CRITICAL":
        priority = 100;
        break;
      case "WARNING":
        priority = 75;
        break;
      case "SAFE":
        priority = Math.max(40, 50 - Math.floor(remaining / (24 * 3_600_000)) * 5);
        break;
      default:
        priority = 30;
    }

    // Submission allowed only before the deadline minus the review buffer
    // (a submission with no time to be reviewed is a wasted submission).
    const buffer = opts.includeReviewBuffer ? DEADLINE_THRESHOLDS.reviewBufferMs : 0;
    const submissionAllowed = remaining > buffer;

    const note =
      risk === "PASSED"
        ? `Deadline ${label} — do NOT submit blindly; check campaign state/rules first (§17).`
        : risk === "CRITICAL"
          ? `Deadline ${label} — submission is critically urgent (priority 100).`
          : risk === "WARNING"
            ? `Deadline ${label} — submission should happen soon (priority 75).`
            : `Deadline ${label} — ample time (priority ${priority}).`;

    return {
      deadline,
      timeRemainingMs: remaining,
      timeRemainingLabel: label,
      risk,
      submissionPriority: priority,
      submissionAllowed,
      note,
    };
  }

  private humanize(ms: number): string {
    if (ms < 3_600_000) return `${Math.max(1, Math.round(ms / 60_000))}m`;
    if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)}h`;
    return `${Math.round(ms / 86_400_000)}d`;
  }
}
