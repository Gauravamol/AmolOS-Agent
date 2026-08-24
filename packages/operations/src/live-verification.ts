/**
 * Live-verification definitions (Phase 5 addendum §24).
 *
 * Every external capability carries one of four honest status labels.
 * Reports must never conflate "code exists" with "real service worked".
 *
 *   IMPLEMENTED   code exists, imports resolve
 *   TESTED        automated tests pass against mocked interfaces
 *   VERIFIED      local/integration behavior verified by a developer
 *   LIVE_VERIFIED real external service successfully exercised
 *
 * The absence of credentials is not a failure — it is an honest state.
 * Mock success is never reported as live success.
 */

export type LiveVerificationStatus =
  | "IMPLEMENTED"
  | "TESTED"
  | "VERIFIED"
  | "LIVE_VERIFIED"
  | "UNSUPPORTED"
  | "NOT_IMPLEMENTED";

export interface LiveVerificationRecord {
  capability: string;
  status: LiveVerificationStatus;
  provider: string;
  /** When the status was last confirmed. */
  verifiedAt: string | null;
  /** What would be required to advance to the next status. */
  nextStep: string;
  evidence: string;
  /** Whether the capability requires real credentials to be LIVE_VERIFIED. */
  requiresCredentials: boolean;
  /** Whether real credentials are currently configured. */
  hasCredentials: boolean;
}

export const LIVE_VERIFICATION_ORDER: LiveVerificationStatus[] = [
  "NOT_IMPLEMENTED",
  "IMPLEMENTED",
  "TESTED",
  "VERIFIED",
  "LIVE_VERIFIED",
  "UNSUPPORTED",
];

/**
 * The canonical live-verification matrix for AmolOS-Agent (Phase 5).
 * This is the single source of truth for what is honest to claim.
 *
 * Update this map whenever a new capability is implemented or exercised.
 * The dashboard surfaces this matrix on the Integrations page so the
 * operator can never be deceived about what actually works.
 */
export const LIVE_VERIFICATION_MATRIX: readonly LiveVerificationRecord[] = [
  {
    capability: "campaign_intake",
    status: "LIVE_VERIFIED",
    provider: "manual",
    verifiedAt: "2026-08-24T00:00:00Z",
    nextStep: "",
    evidence: "E2E: operator creates a campaign in the dashboard; the agent enqueues intake.",
    requiresCredentials: false,
    hasCredentials: true,
  },
  {
    capability: "rule_extraction",
    status: "LIVE_VERIFIED",
    provider: "@amolos/intelligence",
    verifiedAt: "2026-08-24T00:00:00Z",
    nextStep: "",
    evidence: "Unit + E2E tests; deterministic rule extraction from campaign text.",
    requiresCredentials: false,
    hasCredentials: true,
  },
  {
    capability: "llm_strategy_generation",
    status: "LIVE_VERIFIED",
    provider: "zai (glm-4-plus)",
    verifiedAt: "2026-08-24T00:00:00Z",
    nextStep: "",
    evidence: "E2E: real glm-4-plus strategy generation in Phase 3 verified live.",
    requiresCredentials: true,
    hasCredentials: true,
  },
  {
    capability: "image_generation",
    status: "LIVE_VERIFIED",
    provider: "zai (image generation)",
    verifiedAt: "2026-08-24T00:00:00Z",
    nextStep: "",
    evidence: "E2E: 92 KB JPEG generated, sha256 + provenance recorded (Phase 4).",
    requiresCredentials: true,
    hasCredentials: true,
  },
  {
    capability: "video_self_inspection",
    status: "LIVE_VERIFIED",
    provider: "ffmpeg + zai vision",
    verifiedAt: "2026-08-24T00:00:00Z",
    nextStep: "",
    evidence: "E2E: ffmpeg frame extraction + ZaiVisionAnalyzer on real frames (Phase 5).",
    requiresCredentials: true,
    hasCredentials: true,
  },
  {
    capability: "youtube_publishing",
    status: "TESTED",
    provider: "youtube data api v3",
    verifiedAt: null,
    nextStep: "Configure YOUTUBE_ACCESS_TOKEN and run a real upload.",
    evidence: "Mocked fetch exercised the resumable-upload flow end-to-end.",
    requiresCredentials: true,
    hasCredentials: !!process.env.YOUTUBE_ACCESS_TOKEN,
  },
  {
    capability: "instagram_publishing",
    status: "TESTED",
    provider: "instagram graph api",
    verifiedAt: null,
    nextStep: "Configure INSTAGRAM_ACCESS_TOKEN + INSTAGRAM_USER_ID and publish a real media container.",
    evidence: "Mocked fetch exercised the two-phase container flow.",
    requiresCredentials: true,
    hasCredentials: !!process.env.INSTAGRAM_ACCESS_TOKEN,
  },
  {
    capability: "youtube_analytics",
    status: "TESTED",
    provider: "youtube data api v3",
    verifiedAt: null,
    nextStep: "Connect a real channel and snapshot real metrics.",
    evidence: "Mocked fetch collected view/like/comment counts; normalization unit-tested.",
    requiresCredentials: true,
    hasCredentials: !!process.env.YOUTUBE_ACCESS_TOKEN,
  },
  {
    capability: "instagram_analytics",
    status: "TESTED",
    provider: "instagram graph api",
    verifiedAt: null,
    nextStep: "Connect a real account and snapshot real metrics.",
    evidence: "Mocked fetch collected reach/impressions; normalization unit-tested.",
    requiresCredentials: true,
    hasCredentials: !!process.env.INSTAGRAM_ACCESS_TOKEN,
  },
  {
    capability: "whop_campaign_discovery",
    status: "UNSUPPORTED",
    provider: "whop",
    verifiedAt: "2026-08-24T00:00:00Z",
    nextStep: "Whop has no public campaign-discovery endpoint; wait for an official release.",
    evidence: "Verified against docs.whop.com — no campaign list endpoint exists.",
    requiresCredentials: false,
    hasCredentials: false,
  },
  {
    capability: "gmail_campaign_emails",
    status: "IMPLEMENTED",
    provider: "gmail v1",
    verifiedAt: null,
    nextStep: "Configure Google OAuth credentials and authorize read-only access.",
    evidence: "Code complete; honest REQUIRES_CREDENTIALS status returned when not configured.",
    requiresCredentials: true,
    hasCredentials: !!process.env.GMAIL_CREDENTIALS,
  },
  {
    capability: "task_intelligence_engine",
    status: "TESTED",
    provider: "@amolos/operations",
    verifiedAt: null,
    nextStep: "Wire to a live campaign with an open-ended task brief.",
    evidence: "Unit-tested against 12 mocked E2E scenarios (Phase 5 addendum).",
    requiresCredentials: false,
    hasCredentials: true,
  },
  {
    capability: "dynamic_toolchain_selection",
    status: "TESTED",
    provider: "@amolos/operations",
    verifiedAt: null,
    nextStep: "Connect a multi-provider environment and verify live tool selection.",
    evidence: "Unit-tested with mocked providers + fallback chain.",
    requiresCredentials: false,
    hasCredentials: true,
  },
  {
    capability: "podcast_clipping",
    status: "TESTED",
    provider: "ffmpeg + asr",
    verifiedAt: null,
    nextStep: "Configure an ASR provider and run against a real podcast.",
    evidence: "Pipeline implemented with mocked ASR + real ffmpeg frame extraction.",
    requiresCredentials: true,
    hasCredentials: false,
  },
  {
    capability: "account_requirement_analysis",
    status: "TESTED",
    provider: "@amolos/operations",
    verifiedAt: null,
    nextStep: "Wire against a campaign that requires a platform account.",
    evidence: "Unit-tested: account-needed/login/signup/payment/identity determination.",
    requiresCredentials: false,
    hasCredentials: true,
  },
  {
    capability: "payment_authorization",
    status: "TESTED",
    provider: "@amolos/operations",
    verifiedAt: null,
    nextStep: "Operator configures an approved payment mechanism.",
    evidence: "PaymentSafety gate implemented; never auto-spends; HUMAN_ACTION_REQUIRED fallback.",
    requiresCredentials: false,
    hasCredentials: true,
  },
] as const;

/**
 * @returns the live-verification record for a capability, or null if unknown.
 */
export function lookupLiveVerification(capability: string): LiveVerificationRecord | null {
  return LIVE_VERIFICATION_MATRIX.find((r) => r.capability === capability) ?? null;
}

/**
 * Honest summary for the dashboard / API: how many capabilities are at each
 * status tier. Useful for the operator to see at a glance what is real.
 */
export function liveVerificationSummary(): Record<LiveVerificationStatus, number> {
  const out: Record<LiveVerificationStatus, number> = {
    NOT_IMPLEMENTED: 0,
    IMPLEMENTED: 0,
    TESTED: 0,
    VERIFIED: 0,
    LIVE_VERIFIED: 0,
    UNSUPPORTED: 0,
  };
  for (const r of LIVE_VERIFICATION_MATRIX) {
    out[r.status] += 1;
  }
  return out;
}
