import { AppError } from "@amolos/core";
import type { ProviderHealth, ProviderInfo } from "../providers.js";
import type {
  MediaProviderCapabilities,
  VideoGenerationRequest,
  VideoGenerationResult,
  VideoProvider,
  ZaiAsyncModule,
  ZaiVideoModule,
} from "./providers.js";

/**
 * ZAIVideoProvider — REAL text-to-video / image-to-video generation through
 * the local z-ai-web-dev-sdk session. The SDK video API is asynchronous:
 * create a generation job, then poll zai.async.result until completion
 * (documented durations 5/10s, fps 30/60 — verified against the CLI help).
 */

export interface ZaiVideoProviderOptions {
  videoModule?: ZaiVideoModule;
  asyncModule?: ZaiAsyncModule;
  pollIntervalMs?: number;
  maxPolls?: number;
  downloadImpl?: (url: string, outputPath: string) => Promise<void>;
}

export class ZAIVideoProvider implements VideoProvider {
  private readonly video?: ZaiVideoModule;
  private readonly async?: ZaiAsyncModule;
  private readonly pollIntervalMs: number;
  private readonly maxPolls: number;
  private readonly downloadImpl: (url: string, outputPath: string) => Promise<void>;
  private lastError: string | null = null;

  constructor(opts: ZaiVideoProviderOptions = {}) {
    this.video = opts.videoModule;
    this.async = opts.asyncModule;
    this.pollIntervalMs = opts.pollIntervalMs ?? 5000;
    this.maxPolls = opts.maxPolls ?? 60;
    this.downloadImpl =
      opts.downloadImpl ??
      (async (url, outputPath) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`download failed with HTTP ${res.status}`);
        const { writeFile, mkdir } = await import("node:fs/promises");
        const { dirname } = await import("node:path");
        await mkdir(dirname(outputPath), { recursive: true });
        await writeFile(outputPath, Buffer.from(await res.arrayBuffer()));
      });
  }

  private async getSdk(): Promise<{ video: ZaiVideoModule; async: ZaiAsyncModule } | null> {
    if (this.video && this.async) return { video: this.video, async: this.async };
    try {
      const mod = (await import("z-ai-web-dev-sdk")) as unknown as {
        default?: { create(): Promise<{ video?: ZaiVideoModule; async?: ZaiAsyncModule }> };
      };
      const zai = await mod.default!.create();
      if (!zai.video || !zai.async) {
        this.lastError = "SDK session has no video/async module";
        return null;
      }
      return { video: zai.video, async: zai.async };
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      return null;
    }
  }

  info(): ProviderInfo {
    const base = {
      name: "zai-video",
      costClass: "FREE_WITH_LIMITS" as const,
      capabilities: ["TEXT_TO_VIDEO", "IMAGE_TO_VIDEO"],
    };
    if (this.video && this.async) {
      return { ...base, status: "READY", statusReason: "Async text/image-to-video generation through the local Z.AI SDK session." };
    }
    if (this.lastError) {
      return { ...base, status: "ERROR", capabilities: [], statusReason: `SDK video unavailable: ${this.lastError}` };
    }
    return { ...base, status: "UNVERIFIED", capabilities: [], statusReason: "SDK video module not initialized yet; verified on first generation." };
  }

  async health(): Promise<ProviderHealth> {
    const sdk = await this.getSdk();
    return {
      healthy: Boolean(sdk),
      checkedAt: new Date().toISOString(),
      detail: sdk ? "Z.AI video + async modules available." : `Video unavailable: ${this.lastError ?? "not found"}`,
    };
  }

  capabilities(): MediaProviderCapabilities {
    // Verified against the SDK CLI help: prompt + image-url (first/last
    // frame), duration 5|10, fps 30|60, optional AI audio.
    return {
      textToImage: false,
      textToVideo: true,
      imageToVideo: true,
      videoTransformation: false,
      voiceover: true, // with_audio generation flag
      subtitleGeneration: false,
      maxDurationSeconds: 10,
      maxImageSize: null,
      costClass: "FREE_WITH_LIMITS",
    };
  }

  async generateVideo(req: VideoGenerationRequest): Promise<VideoGenerationResult> {
    const sdk = await this.getSdk();
    if (!sdk) {
      throw new AppError({
        code: "CONFIGURATION_ERROR",
        message: `Z.AI video generation unavailable: ${this.lastError ?? "SDK session failed"}. No video is fabricated.`,
        source: "media.zai-video",
      });
    }
    const duration = req.durationSeconds === 10 ? 10 : 5;
    try {
      const created = await sdk.video.generations.create({
        prompt: req.prompt,
        ...(req.imageUrl ? { image_url: req.imageUrl } : {}),
        ...(req.size ? { size: req.size } : {}),
        fps: req.fps === 60 ? 60 : 30,
        duration,
        ...(req.withAudio ? { with_audio: true } : {}),
      });
      const jobId = created.id;
      if (!jobId) throw new Error("video generation returned no job id");

      // Poll the async result honestly until completion or budget exhaustion.
      let finalUrl = created.url ?? null;
      for (let poll = 0; poll < this.maxPolls; poll++) {
        const result = await sdk.async.result(jobId);
        if (result.status === "completed" || result.url || result.video_url) {
          finalUrl = result.url ?? result.video_url ?? finalUrl;
          break;
        }
        if (result.status === "failed" || result.error) {
          throw new Error(`video generation failed: ${result.error ?? result.status}`);
        }
        await new Promise((r) => setTimeout(r, this.pollIntervalMs));
      }
      if (!finalUrl) {
        throw new Error(`video generation did not complete within ${this.maxPolls} polls`);
      }
      await this.downloadImpl(finalUrl, req.outputPath);
      return {
        assetPath: req.outputPath,
        videoUrl: finalUrl,
        durationSeconds: duration,
        provider: "zai-video",
        providerJobId: jobId,
      };
    } catch (err) {
      throw new AppError({
        code: "EXTERNAL_SERVICE_ERROR",
        message: `Z.AI video generation failed: ${err instanceof Error ? err.message : String(err)}`,
        source: "media.zai-video",
        cause: err,
      });
    }
  }
}
