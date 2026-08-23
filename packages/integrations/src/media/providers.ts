import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { AppError } from "@amolos/core";
import type { ProviderHealth, ProviderInfo } from "../providers.js";

/**
 * Media generation provider contracts (Phase 4 §17).
 *
 * Capabilities are DECLARED and validated — a provider never claims support
 * it has not verified. Generation is async by nature: jobs carry status and
 * attempts; failures are honest.
 */

export type MediaCapability =
  | "TEXT_TO_IMAGE"
  | "TEXT_TO_VIDEO"
  | "IMAGE_TO_VIDEO"
  | "VIDEO_TRANSFORMATION"
  | "VOICEOVER"
  | "SUBTITLE_GENERATION";

export interface MediaProviderCapabilities {
  textToImage: boolean;
  textToVideo: boolean;
  imageToVideo: boolean;
  videoTransformation: boolean;
  voiceover: boolean;
  subtitleGeneration: boolean;
  maxDurationSeconds: number | null;
  maxImageSize: string | null;
  costClass: "FREE" | "FREE_WITH_LIMITS" | "OPTIONAL_PAID" | "REQUIRED_PAID" | "LOCAL_FREE";
}

export interface BaseMediaProvider {
  info(): ProviderInfo;
  health(): Promise<ProviderHealth>;
  capabilities(): MediaProviderCapabilities;
}

export interface ImageGenerationRequest {
  prompt: string;
  size?: string;
  outputPath: string;
  idempotencyKey: string;
  correlationId: string;
}

export interface ImageGenerationResult {
  assetPath: string;
  size: string | null;
  provider: string;
  providerJobId: string | null;
}

export interface ImageProvider extends BaseMediaProvider {
  generateImage(req: ImageGenerationRequest): Promise<ImageGenerationResult>;
}

export interface VideoGenerationRequest {
  prompt: string;
  durationSeconds?: number;
  size?: string;
  fps?: number;
  withAudio?: boolean;
  /** First-frame image for IMAGE_TO_VIDEO generation. */
  imageUrl?: string;
  outputPath: string;
  idempotencyKey: string;
  correlationId: string;
}

export interface VideoGenerationResult {
  assetPath: string;
  videoUrl: string | null;
  durationSeconds: number | null;
  provider: string;
  providerJobId: string | null;
}

export interface VideoProvider extends BaseMediaProvider {
  generateVideo(req: VideoGenerationRequest): Promise<VideoGenerationResult>;
}

/** A provider slot that is not configured — honest, never fakes output. */
export class UnavailableMediaProvider implements ImageProvider, VideoProvider {
  constructor(
    private readonly kind: "image" | "video",
    private readonly reason: string,
  ) {}

  info(): ProviderInfo {
    return {
      name: `${this.kind}-unavailable`,
      status: "REQUIRES_EXTERNAL_SERVICE",
      costClass: "FREE",
      capabilities: [],
      statusReason: this.reason,
    };
  }

  async health(): Promise<ProviderHealth> {
    return { healthy: false, checkedAt: new Date().toISOString(), detail: this.reason };
  }

  capabilities(): MediaProviderCapabilities {
    return {
      textToImage: false,
      textToVideo: false,
      imageToVideo: false,
      videoTransformation: false,
      voiceover: false,
      subtitleGeneration: false,
      maxDurationSeconds: null,
      maxImageSize: null,
      costClass: "FREE",
    };
  }

  async generateImage(): Promise<ImageGenerationResult> {
    throw new AppError({ code: "UNSUPPORTED_OPERATION", message: this.reason, source: `media.${this.kind}` });
  }

  async generateVideo(): Promise<VideoGenerationResult> {
    throw new AppError({ code: "UNSUPPORTED_OPERATION", message: this.reason, source: `media.${this.kind}` });
  }
}

/** Structural type of the z-ai-web-dev-sdk image module (optional dep). */
export interface ZaiImagesModule {
  generations: {
    create(body: { prompt: string; size?: string }): Promise<{ data?: Array<{ base64?: string }> }>;
  };
}

export interface ZaiVideoModule {
  generations: {
    create(body: {
      prompt?: string;
      image_url?: string | string[];
      quality?: string;
      size?: string;
      fps?: number;
      duration?: number;
      with_audio?: boolean;
    }): Promise<{ id?: string; url?: string }>;
  };
}

export interface ZaiAsyncModule {
  result(id: string): Promise<{ status?: string; url?: string; video_url?: string; error?: string }>;
}

export interface ZaiSdkMediaLike {
  images?: ZaiImagesModule;
  video?: ZaiVideoModule;
  async?: ZaiAsyncModule;
}

export function ensureDir(path: string): void {
  mkdirSync(dirname(resolve(path)), { recursive: true });
}

/**
 * Decode base64 image data, sniff the ACTUAL format from magic bytes (the
 * API may return JPEG even when a .png path is requested) and save with the
 * correct extension. Returns the final path.
 */
export function saveBase64Image(base64: string, outputPath: string): string {
  const buffer = Buffer.from(base64, "base64");
  const actualExt = sniffImageExtension(buffer);
  let finalPath = outputPath;
  if (actualExt) {
    const currentExt = outputPath.split(".").pop()?.toLowerCase() ?? "";
    if (currentExt !== actualExt) {
      finalPath = `${outputPath.replace(/\.[^.]+$/, "")}.${actualExt}`;
    }
  }
  ensureDir(finalPath);
  writeFileSync(finalPath, buffer);
  return finalPath;
}

function sniffImageExtension(buffer: Buffer): string | null {
  if (buffer.length < 12) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return "png";
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return "jpg";
  if (buffer.toString("ascii", 0, 3) === "GIF") return "gif";
  if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "webp";
  return null;
}

export function mediaJobId(): string {
  return randomUUID();
}
