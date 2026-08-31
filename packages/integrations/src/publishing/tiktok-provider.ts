import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { basename } from "node:path";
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
 * TikTokPublisher — OFFICIAL Content Posting API (open.tiktokapis.com/v2).
 *
 * Endpoint references (developers.tiktok.com — Content Posting API v2):
 *   - POST /v2/post/publish/video/init/     → { data: { publish_id, upload_url } }
 *   - PUT  {upload_url}                     → raw video bytes, single chunk
 *     (Content-Range: bytes 0-{size-1}/{size}; chunk_size == video_size,
 *      total_chunk_count == 1)
 *   - POST /v2/post/publish/status/fetch/   → { data: { status,
 *     publicly_available_post_id } } with PUBLISH_COMPLETE on success
 *
 * Auth: Bearer user access token (scope video.publish + user.info.basic).
 * The token requires an approved TikTok developer app with the Content
 * Posting API product — stored in the credential vault (kind access_token,
 * verifyMode tiktok_me) or TIKTOK_ACCESS_TOKEN env fallback.
 *
 * Honesty: without a token publish() reports HUMAN_ACTION_REQUIRED. Upload
 * completion is asynchronous — the post id is the publish_id and the initial
 * result is PENDING_VERIFICATION until the status endpoint confirms.
 */

const TIKTOK_API_BASE = "https://open.tiktokapis.com";
const INIT_PATH = "/v2/post/publish/video/init/";
const STATUS_PATH = "/v2/post/publish/status/fetch/";

export interface TikTokProviderOptions {
  accessToken?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class TikTokProvider implements PublishingProvider {
  readonly platform = "tiktok";
  private readonly accessToken: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: TikTokProviderOptions = {}) {
    this.accessToken = opts.accessToken?.trim() || undefined;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  info(): ProviderInfo {
    return {
      name: "tiktok",
      status: this.accessToken ? "UNVERIFIED" : "REQUIRES_CREDENTIALS",
      costClass: "FREE_WITH_LIMITS",
      capabilities: ["video-upload", "direct-post"],
      statusReason: this.accessToken
        ? "Official TikTok Content Posting API (open.tiktokapis.com/v2) — token present, health check via verify()."
        : "Add a TikTok user access token (credential vault 'tiktok' → access_token, or TIKTOK_ACCESS_TOKEN). The Content Posting API requires an approved developer app.",
      configurationRequirements: ["tiktok access token (Content Posting API)"],
    };
  }

  async health(): Promise<ProviderHealth> {
    if (!this.accessToken) {
      return { healthy: false, checkedAt: new Date().toISOString(), detail: "No TikTok access token configured (REQUIRES_CREDENTIALS)." };
    }
    try {
      const res = await this.request("/v2/user/info/?fields=open_id,display_name", { method: "GET" });
      const ok = res.status === 200;
      return {
        healthy: ok,
        checkedAt: new Date().toISOString(),
        detail: ok ? "Live GET /v2/user/info succeeded (token valid)." : `Live check failed: HTTP ${res.status}.`,
      };
    } catch (err) {
      return { healthy: false, checkedAt: new Date().toISOString(), detail: `Live check could not be completed: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  capabilities(): PublishingCapability[] {
    return [
      { capability: "VIDEO_UPLOAD", status: this.accessToken ? "SUPPORTED" : "REQUIRES_CREDENTIALS", reason: this.accessToken ? "FILE_UPLOAD via /v2/post/publish/video/init/ + chunked PUT." : "TikTok user access token required." },
      { capability: "DIRECT_POST", status: this.accessToken ? "SUPPORTED" : "REQUIRES_CREDENTIALS", reason: this.accessToken ? "post_info sent with the init request; privacy PUBLIC_TO_EVERYONE." : "TikTok user access token required." },
      { capability: "SCHEDULED_POST", status: "UNSUPPORTED", reason: "Scheduled posting needs additional TikTok app approval (privacy/post audit) — not implemented." },
    ];
  }

  async publish(req: PublishingRequest): Promise<PublishingResult> {
    if (!this.accessToken) {
      throw new AppError({
        code: "HUMAN_ACTION_REQUIRED",
        message: "TikTok publishing needs a user access token with the Content Posting API scope — add it on the Credentials page (platform 'tiktok').",
        source: "tiktok",
      });
    }
    if (!req.assetPath) {
      throw new AppError({ code: "VALIDATION_ERROR", message: "TikTok publishing requires assetPath (local video file).", source: "tiktok" });
    }
    const info = await stat(req.assetPath).catch(() => null);
    if (!info || !info.isFile()) {
      throw new AppError({ code: "VALIDATION_ERROR", message: `Video file not found: ${req.assetPath}`, source: "tiktok" });
    }
    const videoSize = info.size;

    // 1) INIT — create the upload + post.
    const initBody = {
      post_info: {
        title: (req.title ?? "Campaign content").slice(0, 2200),
        privacy_level: "PUBLIC_TO_EVERYONE",
        ...(req.description ? { description: req.description.slice(0, 2200) } : {}),
      },
      source_info: {
        source: "FILE_UPLOAD",
        video_size: videoSize,
        chunk_size: videoSize,
        total_chunk_count: 1,
      },
    };
    const initRes = await this.jsonRequest(INIT_PATH, { method: "POST", body: JSON.stringify(initBody) });
    const initData = (initRes as { data?: { publish_id?: string; upload_url?: string }; error?: { code?: string; message?: string } });
    if (!initData?.data?.publish_id || !initData.data.upload_url) {
      throw new AppError({
        code: "EXTERNAL_SERVICE_ERROR",
        message: `TikTok init failed: ${initData?.error?.code ?? "unknown"} — ${initData?.error?.message ?? JSON.stringify(initRes).slice(0, 300)}`,
        source: "tiktok",
      });
    }
    const publishId = initData.data.publish_id;
    const uploadUrl = initData.data.upload_url;

    // 2) UPLOAD — single-chunk raw PUT of the file bytes.
    const buffer = await readFileFully(req.assetPath);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(this.timeoutMs, 120_000));
    let uploadRes: Response;
    try {
      uploadRes = await this.fetchImpl(uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": "video/mp4",
          "Content-Range": `bytes 0-${videoSize - 1}/${videoSize}`,
        },
        body: buffer,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (uploadRes.status < 200 || uploadRes.status >= 300) {
      throw new AppError({
        code: "EXTERNAL_SERVICE_ERROR",
        message: `TikTok video upload failed: HTTP ${uploadRes.status} ${uploadRes.statusText}`,
        source: "tiktok",
      });
    }

    // 3) Asynchronous processing — honest PENDING_VERIFICATION result.
    return {
      platformPostId: publishId,
      status: "PENDING_VERIFICATION",
      raw: {
        provider: "tiktok",
        publishId,
        uploadedBytes: videoSize,
        fileName: basename(req.assetPath),
        initResponse: initData,
      },
    };
  }

  async verify(platformPostId: string): Promise<PublishedVerification> {
    if (!this.accessToken) {
      return { exists: false, status: "REQUIRES_CREDENTIALS", url: null, detail: "No TikTok access token configured." };
    }
    try {
      const res = await this.jsonRequest(STATUS_PATH, { method: "POST", body: JSON.stringify({ publish_id: platformPostId }) });
      const data = (res as { data?: { status?: string; fail_reason?: string; publicly_available_post_id?: string }; error?: { code?: string; message?: string } });
      const status = data?.data?.status ?? "UNKNOWN";
      if (status === "PUBLISH_COMPLETE") {
        const postId = data?.data?.publicly_available_post_id ?? null;
        return {
          exists: true,
          status: "PUBLISHED",
          url: postId ? `https://www.tiktok.com/video/${postId}` : null,
          detail: `TikTok status PUBLISH_COMPLETE${postId ? ` (post ${postId})` : ""}.`,
        };
      }
      if (status === "PUBLISH_FAILED") {
        return { exists: false, status: "FAILED", url: null, detail: `TikTok reports PUBLISH_FAILED: ${data?.data?.fail_reason ?? "unknown reason"}.` };
      }
      return { exists: false, status: "PENDING", url: null, detail: `TikTok processing status: ${status} (upload is asynchronous).` };
    } catch (err) {
      return { exists: false, status: "VERIFICATION_UNAVAILABLE", url: null, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  /** JSON request with Bearer auth, abort timeout and parsed response body. */
  private async jsonRequest(path: string, init: { method: string; body?: string }): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${TIKTOK_API_BASE}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
        },
        body: init.body,
        signal: controller.signal,
      });
      const text = await res.text();
      let parsed: unknown;
      try {
        parsed = text ? JSON.parse(text) : {};
      } catch {
        parsed = { raw: text.slice(0, 500) };
      }
      if (res.status === 401 || res.status === 403) {
        throw new AppError({ code: "AUTHENTICATION_ERROR", message: `TikTok API HTTP ${res.status} — the access token was rejected.`, source: "tiktok" });
      }
      return parsed;
    } finally {
      clearTimeout(timer);
    }
  }

  private async request(path: string, init: { method: string }): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(`${TIKTOK_API_BASE}${path}`, {
        method: init.method,
        headers: { Authorization: `Bearer ${this.accessToken}` },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Read a file fully into a Buffer (single-chunk upload needs it in memory). */
async function readFileFully(path: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const stream = createReadStream(path);
  for await (const chunk of stream) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}
