import { stat } from "node:fs/promises";
import { AppError } from "@amolos/core";
import type {
  PublishingCapability,
  PublishingProvider,
  PublishingRequest,
  PublishingResult,
  PublishedVerification,
} from "./providers.js";
import type { ProviderHealth, ProviderInfo } from "../providers.js";

/**
 * XProvider — OFFICIAL X API v2 posting with the v2 media upload flow.
 *
 * Endpoint references (developer.x.com — X API v2):
 *   - POST https://api.x.com/2/media/upload?command=INIT
 *       (multipart form: media_type, media_category=tweet_video, total_bytes)
 *       → { data: { id, processing_info } }
 *   - POST https://api.x.com/2/media/upload?command=APPEND&media_id=…&segment_index=0
 *       (multipart form: media = raw video bytes, one 4 MB segment at a time)
 *   - POST https://api.x.com/2/media/upload?command=FINALIZE&media_id=…
 *   - GET  https://api.x.com/2/media/upload?command=STATUS&media_id=…
 *       (video processing is asynchronous: succeeded | in_progress | failed)
 *   - POST https://api.x.com/2/tweets  { text, media: { media_ids: [id] } }
 *       → { data: { id, text } }
 *   - GET  https://api.x.com/2/tweets/{id}  (verification)
 *
 * Auth: OAuth 2.0 user access token as a Bearer header (the credential
 * vault's "x" → access_token kind, verifyMode twitter_me) with tweet.write
 * + media.write (offline.access for long-lived tokens).
 *
 * Honesty: without a token publish() reports HUMAN_ACTION_REQUIRED; errors
 * from X surface verbatim (PUBLISH_FAILED with the platform message).
 */

const X_API_BASE = "https://api.x.com";
const MEDIA_UPLOAD_PATH = "/2/media/upload";
const TWEETS_PATH = "/2/tweets";
/** X media APPEND segment size (documented chunk limit is 4 MB — err low). */
const SEGMENT_SIZE = 4 * 1024 * 1024;
/** How long to poll video processing STATUS (X transcodes asynchronously). */
const PROCESSING_TIMEOUT_MS = 120_000;

export interface XProviderOptions {
  accessToken?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class XProvider implements PublishingProvider {
  readonly platform = "x";
  private readonly accessToken: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: XProviderOptions = {}) {
    this.accessToken = opts.accessToken?.trim() || undefined;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  info(): ProviderInfo {
    return {
      name: "x",
      status: this.accessToken ? "UNVERIFIED" : "REQUIRES_CREDENTIALS",
      costClass: "REQUIRED_PAID",
      capabilities: ["video-upload", "post-creation"],
      statusReason: this.accessToken
        ? "Official X API v2 (/2/tweets + /2/media/upload) — token present; verify() performs the live check."
        : "Add an X user access token with tweet.write + media.write (credential vault 'x' → access_token, or X_ACCESS_TOKEN). X API posting requires a developer subscription.",
      configurationRequirements: ["x user access token (tweet.write, media.write)"],
    };
  }

  async health(): Promise<ProviderHealth> {
    if (!this.accessToken) {
      return { healthy: false, checkedAt: new Date().toISOString(), detail: "No X access token configured (REQUIRES_CREDENTIALS)." };
    }
    try {
      const res = await this.request(`${X_API_BASE}/2/users/me`, { method: "GET" });
      const ok = res.status === 200;
      return {
        healthy: ok,
        checkedAt: new Date().toISOString(),
        detail: ok ? "Live GET /2/users/me succeeded (token valid)." : `Live check failed: HTTP ${res.status}.`,
      };
    } catch (err) {
      return { healthy: false, checkedAt: new Date().toISOString(), detail: `Live check could not be completed: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  capabilities(): PublishingCapability[] {
    return [
      { capability: "VIDEO_UPLOAD", status: this.accessToken ? "SUPPORTED" : "REQUIRES_CREDENTIALS", reason: this.accessToken ? "v2 media upload (INIT/APPEND/FINALIZE + STATUS polling)." : "X user access token with media.write required." },
      { capability: "POST_CREATION", status: this.accessToken ? "SUPPORTED" : "REQUIRES_CREDENTIALS", reason: this.accessToken ? "POST /2/tweets with media.media_ids." : "X user access token with tweet.write required." },
      { capability: "SCHEDULED_POST", status: "UNSUPPORTED", reason: "X scheduled posts are only available through the web app / ads API." },
    ];
  }

  async publish(req: PublishingRequest): Promise<PublishingResult> {
    if (!this.accessToken) {
      throw new AppError({
        code: "HUMAN_ACTION_REQUIRED",
        message: "X posting needs a user access token with tweet.write + media.write — add it on the Credentials page (platform 'x').",
        source: "x",
      });
    }
    if (!req.assetPath) {
      throw new AppError({ code: "VALIDATION_ERROR", message: "X posting requires assetPath (local video file).", source: "x" });
    }
    const info = await stat(req.assetPath).catch(() => null);
    if (!info || !info.isFile()) {
      throw new AppError({ code: "VALIDATION_ERROR", message: `Video file not found: ${req.assetPath}`, source: "x" });
    }
    const totalBytes = info.size;
    const bytes = await this.readVideoBytes(req.assetPath);

    // 1) INIT the media upload.
    const initRes = await this.mediaUpload(
      new URLSearchParams({ command: "INIT", media_type: "video/mp4", media_category: "tweet_video", total_bytes: String(totalBytes) }),
    );
    const mediaId = String((initRes as { data?: { id?: string | number } }).data?.id ?? "");
    if (!mediaId) {
      throw new AppError({ code: "EXTERNAL_SERVICE_ERROR", message: `X media INIT failed: ${JSON.stringify(initRes).slice(0, 300)}`, source: "x" });
    }

    // 2) APPEND segments (4 MB chunks).
    const segments = Math.max(1, Math.ceil(bytes.length / SEGMENT_SIZE));
    for (let i = 0; i < segments; i++) {
      const chunk = bytes.subarray(i * SEGMENT_SIZE, (i + 1) * SEGMENT_SIZE);
      const form = new FormData();
      form.append("media", new Blob([new Uint8Array(chunk)], { type: "video/mp4" }), "video.mp4");
      const appendRes = await this.mediaUpload(
        new URLSearchParams({ command: "APPEND", media_id: mediaId, segment_index: String(i) }),
        form,
      );
      const errors = (appendRes as { errors?: Array<{ message?: string }> }).errors;
      if (errors && errors.length > 0) {
        throw new AppError({ code: "EXTERNAL_SERVICE_ERROR", message: `X media APPEND failed: ${errors.map((e) => e.message).join("; ")}`, source: "x" });
      }
    }

    // 3) FINALIZE + poll STATUS until processing succeeds (async transcode).
    const finalizeRes = await this.mediaUpload(new URLSearchParams({ command: "FINALIZE", media_id: mediaId }));
    await this.waitUntilProcessed(mediaId, (finalizeRes as { data?: { processing_info?: { state?: string } } }).data?.processing_info?.state);

    // 4) Create the post (video counts toward the 116 char media-shortened limit…
    // the API itself rejects overly long text — surfaced verbatim).
    const text = (req.title ?? req.description ?? "Campaign content").slice(0, 280);
    const tweetRes = await this.jsonRequest(`${X_API_BASE}${TWEETS_PATH}`, {
      method: "POST",
      body: JSON.stringify({ text, media: { media_ids: [mediaId] } }),
    });
    const tweetId = String((tweetRes as { data?: { id?: string } }).data?.id ?? "");
    if (!tweetId) {
      const errors = (tweetRes as { errors?: Array<{ message?: string }> }).errors;
      throw new AppError({
        code: "EXTERNAL_SERVICE_ERROR",
        message: `X post creation failed: ${errors?.map((e) => e.message).join("; ") ?? JSON.stringify(tweetRes).slice(0, 300)}`,
        source: "x",
      });
    }
    return {
      platformPostId: tweetId,
      url: `https://x.com/i/status/${tweetId}`,
      status: "PUBLISHED",
      raw: { provider: "x", tweetId, mediaId, bytes: totalBytes, segments },
    };
  }

  async verify(platformPostId: string): Promise<PublishedVerification> {
    if (!this.accessToken) {
      return { exists: false, status: "REQUIRES_CREDENTIALS", url: null, detail: "No X access token configured." };
    }
    try {
      const res = await this.request(`${X_API_BASE}${TWEETS_PATH}/${encodeURIComponent(platformPostId)}?tweet.fields=public_metrics`, { method: "GET" });
      if (res.status === 404) {
        return { exists: false, status: "NOT_FOUND", url: null, detail: "X returned 404 for the post." };
      }
      if (res.status === 401 || res.status === 403) {
        return { exists: false, status: "VERIFICATION_UNAVAILABLE", url: null, detail: `X verify failed: HTTP ${res.status}.` };
      }
      const body = (await res.json().catch(() => ({}))) as { data?: { id?: string } };
      return body?.data?.id
        ? { exists: true, status: "PUBLISHED", url: `https://x.com/i/status/${platformPostId}`, detail: "Live GET /2/tweets confirmed the post." }
        : { exists: false, status: "NOT_FOUND", url: null, detail: "X returned no post data." };
    } catch (err) {
      return { exists: false, status: "VERIFICATION_UNAVAILABLE", url: null, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  // ---- internals ----

  private async waitUntilProcessed(mediaId: string, initialState?: string): Promise<void> {
    const deadline = Date.now() + PROCESSING_TIMEOUT_MS;
    let state = initialState ?? "succeeded";
    while (state === "in_progress" || state === "pending") {
      if (Date.now() > deadline) {
        throw new AppError({ code: "EXTERNAL_SERVICE_ERROR", message: `X video processing did not finish within ${PROCESSING_TIMEOUT_MS / 1000}s (media ${mediaId}).`, source: "x" });
      }
      await new Promise((r) => setTimeout(r, 3_000));
      const statusRes = await this.mediaUpload(new URLSearchParams({ command: "STATUS", media_id: mediaId }), undefined, "GET");
      state = String((statusRes as { data?: { processing_info?: { state?: string } } }).data?.processing_info?.state ?? "succeeded");
      if (state === "failed") {
        const reason = (statusRes as { data?: { processing_info?: { error?: { message?: string; name?: string } } } }).data?.processing_info?.error;
        throw new AppError({ code: "EXTERNAL_SERVICE_ERROR", message: `X video processing failed: ${reason?.name ?? ""} ${reason?.message ?? "unknown"}`, source: "x" });
      }
    }
  }

  private async mediaUpload(query: URLSearchParams, form?: FormData, method: "POST" | "GET" = "POST"): Promise<unknown> {
    const url = `${X_API_BASE}${MEDIA_UPLOAD_PATH}?${query.toString()}`;
    const init: RequestInit = {
      method,
      headers: { Authorization: `Bearer ${this.accessToken}` },
      signal: this.abortSignal(),
    };
    if (form) init.body = form;
    const res = await this.fetchImpl(url, init);
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { raw: text.slice(0, 500) };
    }
    if (res.status === 401 || res.status === 403) {
      throw new AppError({ code: "AUTHENTICATION_ERROR", message: `X API HTTP ${res.status} — the access token was rejected.`, source: "x" });
    }
    return parsed;
  }

  private async jsonRequest(url: string, init: { method: string; body?: string }): Promise<unknown> {
    const res = await this.fetchImpl(url, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        "Content-Type": "application/json",
      },
      body: init.body,
      signal: this.abortSignal(),
    });
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { raw: text.slice(0, 500) };
    }
    if (res.status === 401 || res.status === 403) {
      throw new AppError({ code: "AUTHENTICATION_ERROR", message: `X API HTTP ${res.status} — the access token was rejected.`, source: "x" });
    }
    return parsed;
  }

  private async request(url: string, init: { method: string }): Promise<Response> {
    return this.fetchImpl(url, {
      method: init.method,
      headers: { Authorization: `Bearer ${this.accessToken}` },
      signal: this.abortSignal(),
    });
  }

  private abortSignal(): AbortSignal {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), Math.max(this.timeoutMs, 120_000));
    return controller.signal;
  }

  private async readVideoBytes(path: string): Promise<Buffer> {
    const { createReadStream } = await import("node:fs");
    const chunks: Buffer[] = [];
    for await (const chunk of createReadStream(path)) {
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  }
}
