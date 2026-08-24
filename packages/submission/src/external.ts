/**
 * External Submission Providers + Status Verification (Phase 6 §13, §40, §41).
 *
 * Official platform APIs only — no browser automation to bypass unavailable
 * APIs. Every provider reports honest status: REQUIRES_CREDENTIALS when
 * credentials are missing, UNSUPPORTED when no official submission endpoint
 * exists. Mock providers are clearly labeled MOCKED and never reported as
 * live success.
 *
 * External status semantics are NEVER assumed to be uniform: each provider
 * normalizes its own states into the internal submission states.
 */

import type { ProviderHealth, ProviderInfo } from "./types-shim.js";
import type { SubmissionPackage } from "./package.js";

// Local minimal provider contract (avoids importing @amolos/integrations
// into this package — keeps the dependency graph clean).
export type { ProviderHealth, ProviderInfo };

export type ExternalSubmissionStatus =
  | "PENDING"
  | "APPROVED"
  | "REJECTED"
  | "PAID"
  | "CLOSED"
  | "UNKNOWN";

export interface SubmissionSubmitResult {
  /** External reference (submission id) returned by the provider. */
  externalRef: string;
  /** Normalized initial external status. */
  externalStatus: ExternalSubmissionStatus;
  /** Raw provider response — stored for audit (redacted upstream). */
  raw: Record<string, unknown>;
  submittedAt: string;
}

export interface SubmissionStatusCheck {
  externalRef: string;
  externalStatus: ExternalSubmissionStatus;
  /** Raw status string from the provider (where permitted). */
  rawStatus: string | null;
  /** Raw external reason where the provider discloses one. */
  rawExternalReason: string | null;
  checkedAt: string;
}

export interface SubmissionProvider {
  readonly platform: string;
  info(): ProviderInfo;
  health(): Promise<ProviderHealth>;
  /** Submit a validated package through the official API. */
  submit(pkg: SubmissionPackage): Promise<SubmissionSubmitResult>;
  /** Check the external status of a submission (where supported). */
  checkStatus(externalRef: string): Promise<SubmissionStatusCheck>;
  /** Whether this provider supports status lookup at all. */
  supportsStatusLookup(): boolean;
}

/**
 * Normalize an external status string into the canonical external statuses.
 * Provider-specific meanings are respected — never guessed across providers.
 * Word boundaries are not required after tokens ("pending_review" matches).
 */
export function normalizeExternalStatus(raw: string): ExternalSubmissionStatus {
  const lower = raw.toLowerCase();
  if (/pending|in[- ]?review|under[- ]?review|reviewing|submitted|processing|awaiting/.test(lower)) return "PENDING";
  if (/approved|accepted|confirmed|verified/.test(lower)) return "APPROVED";
  if (/rejected|denied|declined|refused/.test(lower)) return "REJECTED";
  if (/paid|payment sent|paid out|settled/.test(lower)) return "PAID";
  if (/closed|expired|ended|archived/.test(lower)) return "CLOSED";
  return "UNKNOWN";
}

/**
 * Map an external status to the internal submission state (§13).
 * This mapping is intentionally conservative: UNKNOWN external statuses
 * never become confident internal states.
 */
export function externalToSubmissionState(external: ExternalSubmissionStatus): "SUBMITTED" | "UNDER_REVIEW" | "ACCEPTED" | "REJECTED" | "RETRY_WAIT" | "VERIFICATION_UNAVAILABLE" | "EXPIRED" {
  switch (external) {
    case "PENDING":
      return "UNDER_REVIEW";
    case "APPROVED":
      return "ACCEPTED";
    case "REJECTED":
      return "REJECTED";
    case "PAID":
      return "ACCEPTED";
    case "CLOSED":
      return "EXPIRED"; // caller handles CLOSED specially
    case "UNKNOWN":
    default:
      return "VERIFICATION_UNAVAILABLE";
  }
}

/**
 * Whop submission provider — official API.
 *
 * HONEST STATUS: Whop's public API (verified against docs.whop.com in
 * Phase 2/4) does not expose a public campaign-submission endpoint for
 * marketplace campaign proof submission. This provider therefore reports
 * UNSUPPORTED for submission until an official endpoint exists, and
 * REQUIRES_CREDENTIALS for status lookups once credentials are configured.
 * A MOCKED mode exists for tests and is never reported as live.
 */
export class WhopSubmissionProvider implements SubmissionProvider {
  readonly platform = "whop";
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: { apiKey?: string; baseUrl?: string; fetchImpl?: typeof fetch } = {}) {
    this.apiKey = opts.apiKey?.trim() || undefined;
    this.baseUrl = opts.baseUrl ?? "https://api.whop.com/api/v1";
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  info(): ProviderInfo {
    return {
      name: "whop-submission",
      status: this.apiKey ? "REQUIRES_CREDENTIALS" : "UNSUPPORTED",
      costClass: "FREE_WITH_LIMITS",
      capabilities: ["submission_status_lookup"],
      statusReason: this.apiKey
        ? "Whop has no public campaign-submission endpoint (verified against docs.whop.com); status lookup may be possible with credentials."
        : "No public campaign-submission endpoint exists (verified against docs.whop.com) and no API key configured.",
      configurationRequirements: this.apiKey ? [] : ["WHOP_API_KEY"],
    };
  }

  async health(): Promise<ProviderHealth> {
    if (!this.apiKey) {
      return { healthy: false, checkedAt: new Date().toISOString(), detail: "No Whop API key configured." };
    }
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/user`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(8000),
      });
      return { healthy: res.ok, checkedAt: new Date().toISOString(), detail: res.ok ? "Whop API reachable." : `Whop API HTTP ${res.status}.` };
    } catch (err) {
      return { healthy: false, checkedAt: new Date().toISOString(), detail: `Whop API unreachable: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  async submit(_pkg: SubmissionPackage): Promise<SubmissionSubmitResult> {
    // HONEST: no official submission endpoint — never fabricate a submission.
    throw new Error("UNSUPPORTED: Whop has no public campaign-submission API endpoint. Use MANUAL_ASSISTED mode — the agent prepares the package and the operator submits through the official UI.");
  }

  async checkStatus(externalRef: string): Promise<SubmissionStatusCheck> {
    if (!this.apiKey) {
      return { externalRef, externalStatus: "UNKNOWN", rawStatus: null, rawExternalReason: "No API key — status unknown.", checkedAt: new Date().toISOString() };
    }
    // Status lookup shape is provider-specific; without a documented
    // submission endpoint the lookup reports UNKNOWN honestly.
    return { externalRef, externalStatus: "UNKNOWN", rawStatus: null, rawExternalReason: "No documented public submission-status endpoint for campaign submissions.", checkedAt: new Date().toISOString() };
  }

  supportsStatusLookup(): boolean {
    return false;
  }
}

/**
 * Mock submission provider for tests and local development (§41).
 * Clearly labeled MOCKED — mock success is never reported as live success.
 */
export class MockSubmissionProvider implements SubmissionProvider {
  readonly platform = "mock";
  private readonly submissions = new Map<string, { status: ExternalSubmissionStatus; rawStatus: string; reason: string | null }>();
  private readonly mode: "accept" | "pending" | "reject" | "partial_paid" | "flaky";

  constructor(mode: MockSubmissionProvider["mode"] = "accept") {
    this.mode = mode;
  }

  info(): ProviderInfo {
    return {
      name: "mock-submission",
      status: "READY",
      costClass: "FREE",
      capabilities: ["submit", "status_lookup"],
      statusReason: `MOCKED provider (mode=${this.mode}) — for tests only, never live-verified.`,
    };
  }

  async health(): Promise<ProviderHealth> {
    return { healthy: true, checkedAt: new Date().toISOString(), detail: "MOCKED provider always healthy." };
  }

  async submit(pkg: SubmissionPackage): Promise<SubmissionSubmitResult> {
    if (this.mode === "flaky") {
      // Simulate a timeout-style failure the FIRST time only.
      const key = pkg.idempotencyKey;
      const existing = this.submissions.get(key);
      if (!existing) {
        this.submissions.set(key, { status: "PENDING", rawStatus: "timeout_simulated", reason: "simulated timeout" });
        throw new Error("EXTERNAL_SUBMISSION_ERROR: simulated timeout (mock)");
      }
    }
    const ref = `mock-sub-${pkg.submissionHash.slice(0, 12)}`;
    const statusByMode: Record<string, { status: ExternalSubmissionStatus; rawStatus: string; reason: string | null }> = {
      accept: { status: "PENDING", rawStatus: "submitted_pending_review", reason: null },
      pending: { status: "PENDING", rawStatus: "pending_review", reason: null },
      reject: { status: "REJECTED", rawStatus: "rejected_missing_proof", reason: "Missing required screenshot proof." },
      partial_paid: { status: "PAID", rawStatus: "partially_paid", reason: "Partial payment issued (performance threshold)." },
      flaky: { status: "PENDING", rawStatus: "submitted_after_retry", reason: null },
    };
    const entry = statusByMode[this.mode]!;
    this.submissions.set(pkg.idempotencyKey, entry);
    this.submissions.set(ref, entry);
    return {
      externalRef: ref,
      externalStatus: entry.status,
      raw: { mocked: true, mode: this.mode, receivedFields: Object.keys(pkg.requiredFields), proofCount: pkg.proofItems.length },
      submittedAt: new Date().toISOString(),
    };
  }

  async checkStatus(externalRef: string): Promise<SubmissionStatusCheck> {
    const entry = this.submissions.get(externalRef);
    return {
      externalRef,
      externalStatus: entry?.status ?? "UNKNOWN",
      rawStatus: entry?.rawStatus ?? null,
      rawExternalReason: entry?.reason ?? null,
      checkedAt: new Date().toISOString(),
    };
  }

  supportsStatusLookup(): boolean {
    return true;
  }

  /** Test helper: force an external status transition. */
  setExternalStatus(externalRef: string, status: ExternalSubmissionStatus, rawStatus: string, reason: string | null = null): void {
    this.submissions.set(externalRef, { status, rawStatus, reason });
  }
}
