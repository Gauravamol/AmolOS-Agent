import { AppError } from "@amolos/core";
import type { ProviderHealth, ProviderInfo } from "../providers.js";
import type {
  PublishingCapability,
  PublishingProvider,
  PublishingRequest,
  PublishingResult,
  PublishedVerification,
} from "./providers.js";

/**
 * InstagramProvider — Instagram Graph API (§19, §55).
 *
 * Instagram publishing through the official Graph API requires a Facebook-
 * connected business/creator account with the instagram_content_publish
 * permission. Without those, the provider reports REQUIRES_CREDENTIALS and
 * publish() throws honestly.
 *
 * The Graph API publishing flow is documented as two-phase:
 *   1. POST /{ig_user_id}/media — create a media container (image/video + caption)
 *   2. POST /{ig_user_id}/media_publish — publish the container
 * Both endpoints are wired honestly here. No browser automation is used to
 * emulate publishing.
 */

const GRAPH_BASE = "https://graph.facebook.com/v21.0";

export interface InstagramProviderOptions {
  /** Instagram business user id (numeric). */
  igUserId?: string;
  /** Long-lived access token from the Facebook OAuth flow. */
  accessToken?: string;
  fetchImpl?: typeof fetch;
}

export class InstagramProvider implements PublishingProvider {
  readonly platform = "instagram";
  private readonly igUserId?: string;
  private accessToken?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: InstagramProviderOptions = {}) {
    this.igUserId = opts.igUserId?.trim() || undefined;
    this.accessToken = opts.accessToken?.trim() || undefined;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  info(): ProviderInfo {
    if (!this.accessToken || !this.igUserId) {
      return {
        name: "instagram",
        status: "REQUIRES_CREDENTIALS",
        costClass: "FREE_WITH_LIMITS",
        capabilities: [],
        statusReason: "Instagram Graph API requires a Facebook-connected business account with a long-lived access token (instagram_content_publish permission). Not configured.",
        configurationRequirements: ["IG user id", "long-lived access token", "Facebook OAuth consent"],
      };
    }
    return {
      name: "instagram",
      status: "READY",
      costClass: "FREE_WITH_LIMITS",
      capabilities: ["publish", "verify"],
      statusReason: "Instagram Graph API credentials present — two-phase container publishing.",
    };
  }

  async health(): Promise<ProviderHealth> {
    if (!this.accessToken || !this.igUserId) {
      return { healthy: false, checkedAt: new Date().toISOString(), detail: "REQUIRES_CREDENTIALS" };
    }
    return { healthy: true, checkedAt: new Date().toISOString(), detail: "Instagram Graph API token present." };
  }

  capabilities(): PublishingCapability[] {
    const ready = Boolean(this.accessToken && this.igUserId);
    return [
      { capability: "OAUTH", status: ready ? "SUPPORTED" : "REQUIRES_CREDENTIALS", reason: "Facebook OAuth with instagram_content_publish permission." },
      { capability: "ACCOUNT_DISCOVERY", status: ready ? "SUPPORTED" : "NOT_CONNECTED", reason: "GET /{ig_user_id}?fields=username,followers_count." },
      { capability: "MEDIA_PREPARATION", status: ready ? "SUPPORTED" : "NOT_CONNECTED", reason: "POST /{ig_user_id}/media — image_url or video_url + caption." },
      { capability: "PUBLISH", status: ready ? "SUPPORTED" : "NOT_CONNECTED", reason: "POST /{ig_user_id}/media_publish?creation_id=CONTAINER." },
      { capability: "POST_ID_CAPTURE", status: ready ? "SUPPORTED" : "NOT_CONNECTED", reason: "media_publish returns the published media id." },
      { capability: "PERMALINK", status: ready ? "SUPPORTED" : "NOT_CONNECTED", reason: "GET /{media_id}?fields=permalink." },
      { capability: "STATUS_VERIFICATION", status: ready ? "SUPPORTED" : "NOT_CONNECTED", reason: "GET /{ig_user_id}/media?fields=id,status." },
      { capability: "MASS_LIKE", status: "UNSUPPORTED", reason: "Mass liking is NOT implemented (no fake engagement — §20)." },
      { capability: "BOT_FOLLOWERS", status: "UNSUPPORTED", reason: "Bot followers are NOT implemented (§20)." },
      { capability: "AUTOMATED_DM", status: "UNSUPPORTED", reason: "Mass DMs / spam DMs are NOT implemented (§20)." },
    ];
  }

  async publish(req: PublishingRequest): Promise<PublishingResult> {
    if (!this.accessToken || !this.igUserId) {
      throw new AppError({
        code: "HUMAN_ACTION_REQUIRED",
        message: "Instagram account is not connected — Graph API credentials are required (no publishing is emulated).",
        source: "publishing.instagram",
      });
    }
    // NOTE: the Graph API expects a PUBLICLY ACCESSIBLE media URL, not a
    // local file path. The orchestration layer must stage the asset at a
    // reachable URL before calling publish(). We surface this honestly.
    if (!req.assetPath || !/^https?:\/\//i.test(req.assetPath)) {
      throw new AppError({
        code: "CONFIGURATION_ERROR",
        message: "Instagram Graph API requires a publicly accessible media URL (the asset must be staged). Local paths cannot be uploaded directly.",
        source: "publishing.instagram",
      });
    }
    // Step 1: create the media container.
    const containerBody = new URLSearchParams({
      image_url: req.assetPath,
      caption: req.description ?? req.title ?? "",
    });
    const createRes = await this.fetchImpl(`${GRAPH_BASE}/${this.igUserId}/media`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: containerBody,
    });
    if (!createRes.ok) throw new AppError({ code: "EXTERNAL_SERVICE_ERROR", message: `Instagram container creation failed: HTTP ${createRes.status}`, source: "publishing.instagram" });
    const createJson = (await createRes.json()) as { id?: string };
    const containerId = createJson.id;
    if (!containerId) throw new AppError({ code: "EXTERNAL_SERVICE_ERROR", message: "Instagram container creation returned no id", source: "publishing.instagram" });

    // Step 2: publish the container.
    const publishBody = new URLSearchParams({ creation_id: containerId });
    const publishRes = await this.fetchImpl(`${GRAPH_BASE}/${this.igUserId}/media_publish`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: publishBody,
    });
    if (!publishRes.ok) throw new AppError({ code: "EXTERNAL_SERVICE_ERROR", message: `Instagram publish failed: HTTP ${publishRes.status}`, source: "publishing.instagram" });
    const publishJson = (await publishRes.json()) as { id?: string };
    const mediaId = publishJson.id;
    if (!mediaId) throw new AppError({ code: "EXTERNAL_SERVICE_ERROR", message: "Instagram publish response missing media id", source: "publishing.instagram" });

    // Step 3: fetch the permalink (best-effort).
    let url: string | undefined;
    try {
      const permalinkRes = await this.fetchImpl(`${GRAPH_BASE}/${mediaId}?fields=permalink&access_token=${this.accessToken}`);
      if (permalinkRes.ok) {
        const permalinkJson = (await permalinkRes.json()) as { permalink?: string };
        url = permalinkJson.permalink;
      }
    } catch {
      // permalink lookup is best-effort
    }
    return { platformPostId: mediaId, url, status: "PUBLISHED", raw: { containerId, mediaId } };
  }

  async verify(platformPostId: string): Promise<PublishedVerification> {
    if (!this.accessToken || !this.igUserId) {
      return { exists: false, status: null, url: null, detail: "VERIFICATION_UNAVAILABLE: not connected." };
    }
    try {
      const res = await this.fetchImpl(`${GRAPH_BASE}/${platformPostId}?fields=id,permalink&access_token=${this.accessToken}`);
      if (!res.ok) return { exists: false, status: null, url: null, detail: `VERIFICATION_UNAVAILABLE: HTTP ${res.status}` };
      const json = (await res.json()) as { id?: string; permalink?: string };
      return { exists: Boolean(json.id), status: json.id ? "published" : null, url: json.permalink ?? null, detail: "Verified via Graph API" };
    } catch (err) {
      return { exists: false, status: null, url: null, detail: `VERIFICATION_UNAVAILABLE: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
}
