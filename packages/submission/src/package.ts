/**
 * Submission Package + State Machine + Idempotency (Phase 6 §9–§12).
 *
 * The SubmissionPackage is deterministic and reproducible: the same inputs
 * always produce the same submission_hash, which drives idempotency — the
 * exact package is never submitted twice.
 *
 * The submission state machine is canonical and append-only: every
 * transition is recorded in SubmissionHistory. Historical states are never
 * overwritten (§42).
 */

import { createHash } from "node:crypto";
import type { CompiledSubmissionRequirements } from "./requirements.js";
import type { ProofRecord } from "./proof.js";

// ---------------------------------------------------------------------------
// §12 Submission state machine
// ---------------------------------------------------------------------------

export const SUBMISSION_STATES = [
  "DRAFT",
  "VALIDATING",
  "READY",
  "SUBMITTING",
  "SUBMITTED",
  "UNDER_REVIEW",
  "ACCEPTED",
  "REJECTED",
  "RESUBMISSION_REQUIRED",
  "RETRY_WAIT",
  "EXPIRED",
  "CANCELLED",
  "HUMAN_ACTION_REQUIRED",
  "VERIFICATION_UNAVAILABLE",
] as const;

export type SubmissionState = (typeof SUBMISSION_STATES)[number];

export const SUBMISSION_TERMINAL_STATES: ReadonlySet<SubmissionState> = new Set([
  "ACCEPTED",
  "EXPIRED",
  "CANCELLED",
]);

export const SUBMISSION_TRANSITIONS: Readonly<Record<SubmissionState, readonly SubmissionState[]>> = {
  DRAFT: ["VALIDATING", "HUMAN_ACTION_REQUIRED", "CANCELLED", "EXPIRED"],
  VALIDATING: ["READY", "DRAFT", "HUMAN_ACTION_REQUIRED", "CANCELLED", "EXPIRED"],
  READY: ["SUBMITTING", "HUMAN_ACTION_REQUIRED", "DRAFT", "CANCELLED", "EXPIRED"],
  SUBMITTING: ["SUBMITTED", "RETRY_WAIT", "VERIFICATION_UNAVAILABLE", "HUMAN_ACTION_REQUIRED", "CANCELLED", "EXPIRED"],
  SUBMITTED: ["UNDER_REVIEW", "ACCEPTED", "REJECTED", "VERIFICATION_UNAVAILABLE", "RETRY_WAIT", "HUMAN_ACTION_REQUIRED", "CANCELLED", "EXPIRED"],
  UNDER_REVIEW: ["ACCEPTED", "REJECTED", "SUBMITTED", "VERIFICATION_UNAVAILABLE", "HUMAN_ACTION_REQUIRED", "EXPIRED"],
  ACCEPTED: [],
  REJECTED: ["RESUBMISSION_REQUIRED", "HUMAN_ACTION_REQUIRED", "CANCELLED", "EXPIRED"],
  RESUBMISSION_REQUIRED: ["VALIDATING", "HUMAN_ACTION_REQUIRED", "CANCELLED", "EXPIRED"],
  RETRY_WAIT: ["SUBMITTING", "HUMAN_ACTION_REQUIRED", "CANCELLED", "EXPIRED"],
  EXPIRED: [],
  CANCELLED: [],
  HUMAN_ACTION_REQUIRED: ["VALIDATING", "READY", "SUBMITTING", "SUBMITTED", "CANCELLED", "EXPIRED", "DRAFT"],
  VERIFICATION_UNAVAILABLE: ["SUBMITTED", "UNDER_REVIEW", "ACCEPTED", "REJECTED", "HUMAN_ACTION_REQUIRED", "EXPIRED", "CANCELLED"],
};

export function isLegalSubmissionTransition(from: SubmissionState, to: SubmissionState): boolean {
  const allowed = SUBMISSION_TRANSITIONS[from];
  return allowed !== undefined && allowed.includes(to);
}

export interface SubmissionHistoryRecord {
  submissionId: string;
  fromState: SubmissionState | null;
  toState: SubmissionState;
  reason: string;
  actor: string;
  correlationId: string;
  createdAt: string;
}

/**
 * In-memory submission state machine (the DB repo wraps the same logic in a
 * transaction). Validates every transition against the canonical graph.
 */
export class SubmissionStateMachine {
  private readonly states = new Map<string, SubmissionState>();
  private readonly history: SubmissionHistoryRecord[] = [];

  transition(submissionId: string, to: SubmissionState, ctx: { reason: string; actor: string; correlationId: string }): { ok: boolean; from: SubmissionState | null; error?: string } {
    const from = this.states.get(submissionId) ?? "DRAFT";
    if (!isLegalSubmissionTransition(from, to)) {
      return { ok: false, from, error: `Illegal submission transition ${from} → ${to}` };
    }
    this.states.set(submissionId, to);
    this.history.push({
      submissionId,
      fromState: from,
      toState: to,
      reason: ctx.reason,
      actor: ctx.actor,
      correlationId: ctx.correlationId,
      createdAt: new Date().toISOString(),
    });
    return { ok: true, from };
  }

  state(submissionId: string): SubmissionState {
    return this.states.get(submissionId) ?? "DRAFT";
  }

  historyFor(submissionId: string): SubmissionHistoryRecord[] {
    return this.history.filter((h) => h.submissionId === submissionId);
  }
}

// ---------------------------------------------------------------------------
// §9 SubmissionPackage
// ---------------------------------------------------------------------------

export interface SubmissionPackage {
  campaignId: string;
  submissionId: string;
  contentIds: string[];
  platformPosts: Array<{
    platform: string;
    platformPostId: string;
    url: string | null;
    publishedAt: string | null;
    verificationStatus: string | null;
  }>;
  proofItems: Array<{
    proofId: string;
    proofType: string;
    source: string;
    value: string;
    verificationStatus: string;
  }>;
  metadata: Record<string, unknown>;
  submissionText: string | null;
  requiredFields: Record<string, string>;
  deadline: string | null;
  complianceStatus: "PASS" | "FAIL" | "UNKNOWN";
  proofStatus: "COMPLETE" | "INCOMPLETE" | "VERIFICATION_UNAVAILABLE";
  confidence: number;
  correlationId: string;
  /** sha256 of the canonical serialization — drives idempotency (§11). */
  submissionHash: string;
  idempotencyKey: string;
}

export interface BuildPackageInput {
  campaignId: string;
  submissionId: string;
  correlationId: string;
  requirements: CompiledSubmissionRequirements;
  contentIds: string[];
  platformPosts: SubmissionPackage["platformPosts"];
  proofs: ProofRecord[];
  complianceStatus: "PASS" | "FAIL" | "UNKNOWN";
  proofStatus: "COMPLETE" | "INCOMPLETE" | "VERIFICATION_UNAVAILABLE";
  metadata?: Record<string, unknown>;
}

/** Canonical JSON: sorted keys, no whitespace — deterministic + reproducible. */
export function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === "object") {
      const entries = Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
      return Object.fromEntries(entries.map(([k, val]) => [k, sort(val)]));
    }
    return v;
  };
  return JSON.stringify(sort(value));
}

export function submissionHash(input: BuildPackageInput): string {
  const canonical = canonicalJson({
    campaignId: input.campaignId,
    contentIds: [...input.contentIds].sort(),
    platformPosts: input.platformPosts.map((p) => ({ platform: p.platform, platformPostId: p.platformPostId })),
    proofItems: input.proofs.map((p) => ({ proofType: p.proofType, source: p.source, value: p.value })),
    submissionText: input.requirements.requiredText.value ?? null,
    requiredFields: input.requirements.requiredFields.value ?? [],
  });
  return createHash("sha256").update(canonical).digest("hex");
}

/**
 * Build a deterministic, reproducible submission package (§9).
 */
export function buildSubmissionPackage(input: BuildPackageInput): SubmissionPackage {
  const hash = submissionHash(input);
  const requiredFields: Record<string, string> = {};
  for (const field of input.requirements.requiredFields.value ?? []) {
    if (field === "post_url") {
      requiredFields[field] = input.platformPosts.map((p) => p.url ?? p.platformPostId).join(", ");
    } else if (field === "caption_text") {
      requiredFields[field] = input.requirements.requiredText.value ?? "";
    } else if (field === "account_handle") {
      requiredFields[field] = String(input.metadata?.accountHandle ?? "");
    }
  }
  return {
    campaignId: input.campaignId,
    submissionId: input.submissionId,
    contentIds: input.contentIds,
    platformPosts: input.platformPosts,
    proofItems: input.proofs.map((p) => ({
      proofId: p.proofId,
      proofType: p.proofType,
      source: p.source,
      value: p.value,
      verificationStatus: p.verificationStatus,
    })),
    metadata: input.metadata ?? {},
    submissionText: input.requirements.requiredText.value ?? null,
    requiredFields,
    deadline: input.requirements.deadline.value ?? null,
    complianceStatus: input.complianceStatus,
    proofStatus: input.proofStatus,
    confidence: input.requirements.confidence,
    correlationId: input.correlationId,
    submissionHash: hash,
    idempotencyKey: `submission:${input.campaignId}:${hash.slice(0, 24)}`,
  };
}

// ---------------------------------------------------------------------------
// §10 Pre-submission validation
// ---------------------------------------------------------------------------

export type PreSubmissionVerdict = "PASS" | "FAIL" | "HUMAN_ACTION_REQUIRED";

export interface PreSubmissionValidation {
  verdict: PreSubmissionVerdict;
  checks: Array<{
    check: "CAMPAIGN_RULES" | "CONTENT" | "PUBLISHED_POSTS" | "PROOF" | "DEADLINE" | "SUBMISSION_FIELDS";
    status: "PASS" | "FAIL" | "UNKNOWN";
    detail: string;
  }>;
  blockingIssues: string[];
  warnings: string[];
  summary: string;
}

/**
 * Pre-submission validation (§10): campaign rules + content + published
 * posts + proof + deadline + submission fields. Never submits knowingly
 * incomplete proof — FAIL and HUMAN_ACTION_REQUIRED both block submission.
 */
export function validateBeforeSubmission(input: {
  pkg: SubmissionPackage;
  proofCollection: { status: string; missing: Array<{ proofType: string; reason: string; required: boolean }> };
  deadlineAssessment: { risk: string; submissionAllowed: boolean; note: string };
  campaignStatus: string;
  complianceChecks?: Array<{ status: string; label?: string }>;
}): PreSubmissionValidation {
  const checks: PreSubmissionValidation["checks"] = [];
  const blockingIssues: string[] = [];
  const warnings: string[] = [];

  // 1. Campaign rules.
  const rulesOk = ["PUBLISHED", "SUBMITTED", "UNDER_REVIEW", "EARNING", "ACTIVE", "CONTENT_CREATING", "COMPLIANCE_REVIEW", "READY_TO_PUBLISH"].includes(input.campaignStatus);
  checks.push({
    check: "CAMPAIGN_RULES",
    status: rulesOk ? "PASS" : "FAIL",
    detail: rulesOk ? `Campaign status ${input.campaignStatus} permits submission.` : `Campaign status ${input.campaignStatus} does not permit submission.`,
  });
  if (!rulesOk) blockingIssues.push(`Campaign status ${input.campaignStatus} does not permit submission.`);

  // 2. Content.
  const hasContent = input.pkg.contentIds.length > 0;
  checks.push({
    check: "CONTENT",
    status: hasContent ? "PASS" : "FAIL",
    detail: hasContent ? `${input.pkg.contentIds.length} content asset(s) associated.` : "No content assets associated with the submission.",
  });
  if (!hasContent) blockingIssues.push("No content assets associated with the submission.");

  // 3. Published posts.
  const published = input.pkg.platformPosts.length > 0;
  const allPublished = input.pkg.platformPosts.every((p) => p.platformPostId && p.platformPostId !== "pending");
  checks.push({
    check: "PUBLISHED_POSTS",
    status: published && allPublished ? "PASS" : "FAIL",
    detail: published && allPublished
      ? `${input.pkg.platformPosts.length} published platform post(s) with real IDs.`
      : "No published platform posts (or post IDs missing) — nothing to submit.",
  });
  if (!published || !allPublished) blockingIssues.push("No published platform posts with real IDs.");

  // 4. Proof.
  const requiredMissing = input.proofCollection.missing.filter((m) => m.required);
  const proofNeedsHuman = requiredMissing.some((m) => /screenshot|HUMAN_ACTION/i.test(m.reason) || m.proofType === "SCREENSHOT");
  const proofStatus = input.proofCollection.status;
  checks.push({
    check: "PROOF",
    status: proofStatus === "COMPLETE" ? "PASS" : proofStatus === "VERIFICATION_UNAVAILABLE" ? "UNKNOWN" : "FAIL",
    detail: `Proof status ${proofStatus}; ${requiredMissing.length} required proof(s) missing${requiredMissing.length > 0 ? `: ${requiredMissing.map((m) => m.proofType).join(", ")}` : ""}.`,
  });
  if (proofNeedsHuman) {
    blockingIssues.push("Proof collection requires human action (screenshot proof cannot be fabricated).");
  } else if (proofStatus === "INCOMPLETE") {
    blockingIssues.push(`Proof incomplete: ${requiredMissing.map((m) => `${m.proofType} (${m.reason})`).join("; ")}`);
  } else if (proofStatus === "VERIFICATION_UNAVAILABLE") {
    warnings.push("Some proofs could not be verified (VERIFICATION_UNAVAILABLE) — submission may proceed but verification gaps are recorded.");
  }

  // 5. Deadline.
  const deadlineOk = input.deadlineAssessment.submissionAllowed;
  checks.push({
    check: "DEADLINE",
    status: deadlineOk ? "PASS" : "FAIL",
    detail: input.deadlineAssessment.note,
  });
  if (!deadlineOk) blockingIssues.push(`Deadline check failed: ${input.deadlineAssessment.note}`);

  // 6. Submission fields.
  const complianceFails = (input.complianceChecks ?? []).filter((c) => c.status === "FAIL").length;
  const pkgCompliance = input.pkg.complianceStatus;
  checks.push({
    check: "SUBMISSION_FIELDS",
    status: complianceFails === 0 && pkgCompliance !== "FAIL" ? "PASS" : "FAIL",
    detail: complianceFails > 0
      ? `${complianceFails} compliance check(s) FAIL.`
      : pkgCompliance === "UNKNOWN"
        ? "Compliance status UNKNOWN — proceeding with reduced confidence."
        : "All submission fields satisfied.",
  });
  if (complianceFails > 0 || pkgCompliance === "FAIL") blockingIssues.push("Compliance/submission-field validation failed.");

  const verdict: PreSubmissionVerdict =
    blockingIssues.length === 0 ? "PASS" : proofNeedsHuman || blockingIssues.some((i) => i.includes("human action")) ? "HUMAN_ACTION_REQUIRED" : "FAIL";

  const summary = `Pre-submission validation: ${verdict}. ${checks.filter((c) => c.status === "PASS").length}/${checks.length} checks PASS. ${blockingIssues.length} blocking issue(s).`;

  return { verdict, checks, blockingIssues, warnings, summary };
}

// ---------------------------------------------------------------------------
// §11 Idempotency
// ---------------------------------------------------------------------------

export interface IdempotencyRecord {
  idempotencyKey: string;
  submissionHash: string;
  status: string;
  externalRef: string | null;
  submittedAt: string | null;
}

export interface SubmissionIdempotencyStore {
  get(idempotencyKey: string): Promise<IdempotencyRecord | null> | IdempotencyRecord | null;
  markStarted(idempotencyKey: string, submissionHash: string): Promise<void> | void;
  save(idempotencyKey: string, record: Omit<IdempotencyRecord, "idempotencyKey">): Promise<void> | void;
}

/** In-memory idempotency store for tests; production uses the DB-backed repo. */
export class InMemorySubmissionIdempotency implements SubmissionIdempotencyStore {
  private map = new Map<string, IdempotencyRecord>();
  get(key: string) {
    return this.map.get(key) ?? null;
  }
  markStarted(key: string, hash: string) {
    if (!this.map.has(key)) {
      this.map.set(key, { idempotencyKey: key, submissionHash: hash, status: "SUBMITTING", externalRef: null, submittedAt: null });
    }
  }
  save(key: string, record: Omit<IdempotencyRecord, "idempotencyKey">) {
    this.map.set(key, { idempotencyKey: key, ...record });
  }
}

/**
 * Idempotency decision before any submit attempt (§11):
 *   - prior SUCCEEDED → return prior (do not submit again)
 *   - prior SUBMITTING/SUBMITTING-timeout → caller MUST check external
 *     status before retrying
 *   - prior FAILED (non-timeout) → retry allowed
 */
export function idempotencyDecision(prior: IdempotencyRecord | null): {
  action: "SUBMIT" | "RETURN_PRIOR" | "CHECK_EXTERNAL_FIRST";
  reason: string;
} {
  if (!prior) return { action: "SUBMIT", reason: "No prior submission with this idempotency key." };
  if (prior.status === "SUBMITTED" || prior.status === "SUCCEEDED") {
    return { action: "RETURN_PRIOR", reason: `Exact package already submitted (externalRef=${prior.externalRef ?? "none"}) — duplicate submission prevented.` };
  }
  if (prior.status === "SUBMITTING") {
    return { action: "CHECK_EXTERNAL_FIRST", reason: "Prior submission attempt may have timed out — check external status before retrying (never blindly resubmit)." };
  }
  return { action: "SUBMIT", reason: `Prior attempt status ${prior.status} — retry permitted.` };
}
