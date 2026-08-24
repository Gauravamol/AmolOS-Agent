import type { ProviderHealth, ProviderInfo } from "../providers.js";

/**
 * Publishing provider contracts (Phase 5 §17–§22).
 *
 * Publishing uses OFFICIAL platform APIs only. No browser automation is used
 * to bypass platform restrictions. Unsupported capabilities are explicitly
 * marked; publishing actions are idempotent and audit-logged.
 */

export type PublishingCapabilityStatus =
  | "SUPPORTED"
  | "UNSUPPORTED"
  | "REQUIRES_CREDENTIALS"
  | "NOT_CONNECTED"
  | "EXPIRED"
  | "ERROR";

export interface PublishingCapability {
  capability: string;
  status: PublishingCapabilityStatus;
  reason: string;
}

export interface PublishingRequest {
  platform: string;
  /** Local path to the media asset to publish. */
  assetPath: string;
  title?: string;
  description?: string;
  tags?: string[];
  /** Privacy: public / unlisted / private — platform-dependent. */
  privacyStatus?: string;
  thumbnailPath?: string;
  scheduledAt?: string;
  idempotencyKey: string;
  correlationId: string;
  campaignId: string;
  contentId: string;
}

export interface PublishingResult {
  platformPostId: string;
  url?: string;
  status: "PUBLISHED" | "DRAFT_READY_FOR_MANUAL_PUBLISH" | "PENDING_VERIFICATION";
  raw: Record<string, unknown>;
}

export interface PublishedVerification {
  exists: boolean;
  status: string | null;
  url: string | null;
  detail: string;
}

export interface PublishingProvider {
  /** Platform name (youtube | instagram). */
  readonly platform: string;
  info(): ProviderInfo;
  health(): Promise<ProviderHealth>;
  capabilities(): PublishingCapability[];
  publish(req: PublishingRequest): Promise<PublishingResult>;
  /** Verify an already-published post exists and is accessible. */
  verify(platformPostId: string, accountContext?: Record<string, unknown>): Promise<PublishedVerification>;
}

/**
 * Publishing idempotency contract (§22): every publish call MUST be checkable
 * for prior success by idempotency key. After a timeout the caller verifies
 * remote state before any retry — never blindly uploading twice.
 */
export interface PublishingIdempotencyStore {
  /** Returns a prior result for the idempotency key if one exists. */
  get(idempotencyKey: string): Promise<{ status: string; platformPostId: string | null; result: PublishingResult | null } | null>;
  /** Mark an attempt as started (so concurrent retries see it). */
  markStarted(idempotencyKey: string, correlationId: string): Promise<void>;
  /** Persist the final result (success or failure). */
  save(idempotencyKey: string, result: PublishingResult | { failed: true; error: string }): Promise<void>;
}

/** In-memory idempotency store for tests; production uses the DB-backed repo. */
export class InMemoryPublishingIdempotency implements PublishingIdempotencyStore {
  private map = new Map<string, { status: string; platformPostId: string | null; result: PublishingResult | null }>();
  async get(key: string) {
    return this.map.get(key) ?? null;
  }
  async markStarted(_key: string, _correlationId: string) {
    // no-op for the in-memory store
  }
  async save(key: string, result: PublishingResult | { failed: true; error: string }) {
    if ("failed" in result) {
      this.map.set(key, { status: "FAILED", platformPostId: null, result: null });
    } else {
      this.map.set(key, { status: "SUCCEEDED", platformPostId: result.platformPostId, result });
    }
  }
}
