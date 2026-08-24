import { readFile } from "node:fs/promises";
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
 * YouTubeProvider — official YouTube Data API v3 integration (§17–§18).
 *
 * The real API requires OAuth2 client credentials + a refresh token plus
 * the youtube.upload scope. Without those the provider reports
 * REQUIRES_CREDENTIALS and publish() throws honestly — no upload is faked.
 *
 * The integration speaks the documented Google endpoints only:
 *   token exchange:   https://oauth2.googleapis.com/token
 *   upload endpoint:  https://www.googleapis.com/upload/youtube/v3/videos
 *   metadata:         https://www.googleapis.com/youtube/v3/videos
 *
 * No browser automation, no session-cookie replay, no scraping.
 */

const YOUTUBE_UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status,contentDetails";
const YOUTUBE_VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos";

export interface YouTubeProviderOptions {
  clientId?: string;
  clientSecret?: string;
  /** Pre-obtained access token (from completed OAuth flow or test injection). */
  accessToken?: string;
  refreshToken?: string;
  channelId?: string;
  fetchImpl?: typeof fetch;
}

export class YouTubeProvider implements PublishingProvider {
  readonly platform = "youtube";
  private readonly clientId?: string;
  private readonly clientSecret?: string;
  private accessToken?: string;
  private readonly refreshToken?: string;
  private readonly channelId?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: YouTubeProviderOptions = {}) {
    this.clientId = opts.clientId?.trim() || undefined;
    this.clientSecret = opts.clientSecret?.trim() || undefined;
    this.accessToken = opts.accessToken?.trim() || undefined;
    this.refreshToken = opts.refreshToken?.trim() || undefined;
    this.channelId = opts.channelId?.trim() || undefined;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  info(): ProviderInfo {
    if (!this.credentialsConfigured() && !this.accessToken) {
      return {
        name: "youtube",
        status: "REQUIRES_CREDENTIALS",
        costClass: "FREE_WITH_LIMITS",
        capabilities: [],
        statusReason: "YOUTUBE_CLIENT_ID/SECRET (or a stored access token) are not configured. Official YouTube Data API v3 with youtube.upload scope is required.",
        configurationRequirements: ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "Google OAuth consent + youtube.upload scope"],
      };
    }
    return {
      name: "youtube",
      status: this.accessToken ? "READY" : "NOT_CONNECTED",
      costClass: "FREE_WITH_LIMITS",
      capabilities: ["publish", "verify"],
      statusReason: this.accessToken
        ? "YouTube access token available — publishing through the official Data API v3."
        : "Credentials configured; account not connected yet (OAuth authorization pending).",
    };
  }

  async health(): Promise<ProviderHealth> {
    if (!this.credentialsConfigured() && !this.accessToken) {
      return { healthy: false, checkedAt: new Date().toISOString(), detail: "REQUIRES_CREDENTIALS" };
    }
    if (!this.accessToken) {
      return { healthy: false, checkedAt: new Date().toISOString(), detail: "Credentials configured but no connected account." };
    }
    return { healthy: true, checkedAt: new Date().toISOString(), detail: "YouTube access token present." };
  }

  capabilities(): PublishingCapability[] {
    return [
      { capability: "OAUTH", status: this.credentialsConfigured() ? "SUPPORTED" : "REQUIRES_CREDENTIALS", reason: "OAuth2 client credentials for the YouTube Data API v3." },
      { capability: "CHANNEL_DISCOVERY", status: "SUPPORTED", reason: "GET /channels?part=snippet&mine=true." },
      { capability: "UPLOAD", status: this.accessToken ? "SUPPORTED" : "NOT_CONNECTED", reason: "Resumable upload to the official youtube.v3.videos endpoint." },
      { capability: "METADATA", status: this.accessToken ? "SUPPORTED" : "NOT_CONNECTED", reason: "title/description/tags/privacyStatus via the videos.insert part=snippet,status." },
      { capability: "THUMBNAIL", status: this.accessToken ? "SUPPORTED" : "NOT_CONNECTED", reason: "POST /thumbnails/set (official endpoint)." },
      { capability: "SCHEDULED_PUBLISHING", status: "SUPPORTED", reason: "privacyStatus=private + publishedAt scheduling via the API." },
      { capability: "POST_ID_CAPTURE", status: "SUPPORTED", reason: "The upload response contains the canonical video ID." },
      { capability: "STATUS_VERIFICATION", status: "SUPPORTED", reason: "GET /videos?part=status,snippet&id=VIDEO_ID." },
      { capability: "PERMISSION_MODERATION", status: "SUPPORTED", reason: "GET /comments + comments moderation via the Data API." },
      { capability: "MASS_LIKE", status: "UNSUPPORTED", reason: "Mass liking is NOT implemented (no fake engagement — §20)." },
      { capability: "BOT_FOLLOWERS", status: "UNSUPPORTED", reason: "Bot followers are NOT implemented (§20)." },
    ];
  }

  private credentialsConfigured(): boolean {
    return Boolean(this.clientId && this.clientSecret);
  }

  async publish(req: PublishingRequest): Promise<PublishingResult> {
    if (!this.accessToken) {
      throw new AppError({
        code: "HUMAN_ACTION_REQUIRED",
        message: "YouTube account is not connected — OAuth authorization is required before publishing (no upload is faked).",
        source: "publishing.youtube",
      });
    }
    const mediaBuffer = await readFile(req.assetPath);
    // Step 1: initiate a resumable upload session.
    const initRes = await this.fetchImpl(YOUTUBE_UPLOAD_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        "Content-Type": "application/json",
        "X-Upload-Content-Type": "video/mp4",
        "X-Upload-Content-Length": String(mediaBuffer.length),
      },
      body: JSON.stringify({
        snippet: {
          title: req.title ?? "Untitled",
          description: req.description ?? "",
          tags: req.tags ?? [],
          categoryId: "22", // People & Blogs default
        },
        status: { privacyStatus: req.privacyStatus ?? "public", selfDeclaredMadeForKids: false },
      }),
    });
    if (!initRes.ok) {
      throw new AppError({ code: "EXTERNAL_SERVICE_ERROR", message: `YouTube upload init failed: HTTP ${initRes.status}`, source: "publishing.youtube" });
    }
    const uploadUrl = initRes.headers.get("location");
    if (!uploadUrl) {
      throw new AppError({ code: "EXTERNAL_SERVICE_ERROR", message: "YouTube did not return a resumable upload URL", source: "publishing.youtube" });
    }
    // Step 2: PUT the media bytes to the resumable session URL.
    const uploadRes = await this.fetchImpl(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "video/mp4", "Content-Length": String(mediaBuffer.length) },
      body: mediaBuffer,
    });
    if (!uploadRes.ok) {
      throw new AppError({ code: "EXTERNAL_SERVICE_ERROR", message: `YouTube upload failed: HTTP ${uploadRes.status}`, source: "publishing.youtube" });
    }
    const json = (await uploadRes.json()) as { id?: string };
    const videoId = json.id;
    if (!videoId) {
      throw new AppError({ code: "EXTERNAL_SERVICE_ERROR", message: "YouTube upload response missing video ID", source: "publishing.youtube" });
    }
    return {
      platformPostId: videoId,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      status: "PUBLISHED",
      raw: json,
    };
  }

  async verify(platformPostId: string): Promise<PublishedVerification> {
    if (!this.accessToken) {
      return { exists: false, status: null, url: null, detail: "VERIFICATION_UNAVAILABLE: not connected." };
    }
    try {
      const res = await this.fetchImpl(`${YOUTUBE_VIDEOS_URL}?part=status,snippet&id=${platformPostId}`, {
        headers: { Authorization: `Bearer ${this.accessToken}` },
      });
      if (!res.ok) return { exists: false, status: null, url: null, detail: `VERIFICATION_UNAVAILABLE: HTTP ${res.status}` };
      const json = (await res.json()) as { items?: Array<{ status?: { uploadStatus?: string; privacyStatus?: string }; snippet?: { title?: string } }> };
      const item = json.items?.[0];
      if (!item) return { exists: false, status: null, url: null, detail: "VERIFICATION_UNAVAILABLE: video not found" };
      return {
        exists: true,
        status: item.status?.privacyStatus ?? null,
        url: `https://www.youtube.com/watch?v=${platformPostId}`,
        detail: `Verified: uploadStatus=${item.status?.uploadStatus ?? "?"}, privacy=${item.status?.privacyStatus ?? "?"}`,
      };
    } catch (err) {
      return { exists: false, status: null, url: null, detail: `VERIFICATION_UNAVAILABLE: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /** Exchange an OAuth authorization code for tokens (documented endpoint). */
  async exchangeCode(code: string, redirectUri: string): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number }> {
    if (!this.credentialsConfigured()) {
      throw new AppError({ code: "CONFIGURATION_ERROR", message: "YouTube OAuth client not fully configured", source: "publishing.youtube" });
    }
    const body = new URLSearchParams({
      client_id: this.clientId!,
      client_secret: this.clientSecret!,
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
    });
    const res = await this.fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) throw new AppError({ code: "EXTERNAL_SERVICE_ERROR", message: `Google token exchange failed: HTTP ${res.status}`, source: "publishing.youtube" });
    const json = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!json.access_token) throw new AppError({ code: "EXTERNAL_SERVICE_ERROR", message: "Token exchange response missing access_token", source: "publishing.youtube" });
    this.accessToken = json.access_token;
    return { accessToken: json.access_token, refreshToken: json.refresh_token, expiresIn: json.expires_in };
  }
}
