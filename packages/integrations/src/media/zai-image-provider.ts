import { AppError } from "@amolos/core";
import type { ProviderHealth, ProviderInfo } from "../providers.js";
import {
  type ImageGenerationRequest,
  type ImageGenerationResult,
  type ImageProvider,
  type MediaProviderCapabilities,
  type ZaiImagesModule,
  saveBase64Image,
} from "./providers.js";

/**
 * ZAIImageProvider — REAL text-to-image generation through the local
 * z-ai-web-dev-sdk session (zero-cost-first, §18). Sizes and capability
 * flags verified against the SDK CLI surface (§17: never claim unverified
 * capabilities).
 */

export const ZAI_IMAGE_SIZES = [
  "1024x1024",
  "768x1344",
  "864x1152",
  "1344x768",
  "1152x864",
  "1440x720",
  "720x1440",
] as const;

export interface ZaiImageProviderOptions {
  imagesModule?: ZaiImagesModule;
  retries?: number;
  timeoutMs?: number;
}

export class ZAIImageProvider implements ImageProvider {
  private readonly images?: ZaiImagesModule;
  private readonly retries: number;
  private readonly timeoutMs: number;
  private lastError: string | null = null;

  constructor(opts: ZaiImageProviderOptions = {}) {
    this.images = opts.imagesModule;
    this.retries = opts.retries ?? 2;
    this.timeoutMs = opts.timeoutMs ?? 180_000;
  }

  private async getImages(): Promise<ZaiImagesModule | null> {
    if (this.images) return this.images;
    try {
      const mod = (await import("z-ai-web-dev-sdk")) as { default?: { create(): Promise<{ images?: ZaiImagesModule }> } };
      const zai = await mod.default!.create();
      return zai.images ?? null;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      return null;
    }
  }

  info(): ProviderInfo {
    if (this.images) {
      return {
        name: "zai-image",
        status: "READY",
        costClass: "FREE_WITH_LIMITS",
        capabilities: ["TEXT_TO_IMAGE"],
        statusReason: "Text-to-image generation through the local Z.AI SDK session (zero-cost-first).",
      };
    }
    if (this.lastError) {
      return {
        name: "zai-image",
        status: "ERROR",
        costClass: "FREE_WITH_LIMITS",
        capabilities: [],
        statusReason: `SDK session unavailable: ${this.lastError}`,
      };
    }
    return {
      name: "zai-image",
      status: "UNVERIFIED",
      costClass: "FREE_WITH_LIMITS",
      capabilities: [],
      statusReason: "SDK session not initialized yet; capability verified on first generation.",
    };
  }

  async health(): Promise<ProviderHealth> {
    try {
      const images = await this.getImages();
      return {
        healthy: Boolean(images),
        checkedAt: new Date().toISOString(),
        detail: images ? "Z.AI image module available through the SDK session." : `Image module unavailable: ${this.lastError ?? "not found"}`,
      };
    } catch (err) {
      return { healthy: false, checkedAt: new Date().toISOString(), detail: String(err) };
    }
  }

  capabilities(): MediaProviderCapabilities {
    // Capabilities reflect VERIFIED SDK surface only.
    return {
      textToImage: true,
      textToVideo: false,
      imageToVideo: false,
      videoTransformation: false,
      voiceover: false,
      subtitleGeneration: false,
      maxDurationSeconds: null,
      maxImageSize: "1024x1024 (and 6 additional documented sizes)",
      costClass: "FREE_WITH_LIMITS",
    };
  }

  async generateImage(req: ImageGenerationRequest): Promise<ImageGenerationResult> {
    if (req.size && !ZAI_IMAGE_SIZES.includes(req.size as (typeof ZAI_IMAGE_SIZES)[number])) {
      throw new AppError({
        code: "VALIDATION_ERROR",
        message: `Unsupported image size ${req.size}. Supported: ${ZAI_IMAGE_SIZES.join(", ")}`,
        source: "media.zai-image",
      });
    }
    const images = await this.getImages();
    if (!images) {
      throw new AppError({
        code: "CONFIGURATION_ERROR",
        message: `Z.AI image generation unavailable: ${this.lastError ?? "SDK session failed to initialize"}. No image is fabricated.`,
        source: "media.zai-image",
      });
    }

    let lastError: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        const res = await Promise.race([
          images.generations.create({ prompt: req.prompt, size: req.size ?? "1024x1024" }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("image generation timed out")), this.timeoutMs)),
        ]);
        const base64 = res.data?.[0]?.base64;
        if (!base64) throw new Error("generation response contained no image data");
        const path = saveBase64Image(base64, req.outputPath);
        return { assetPath: path, size: req.size ?? "1024x1024", provider: "zai-image", providerJobId: null };
      } catch (err) {
        lastError = err;
        if (attempt < this.retries) await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      }
    }
    throw new AppError({
      code: "EXTERNAL_SERVICE_ERROR",
      message: `Z.AI image generation failed after ${this.retries + 1} attempt(s): ${lastError instanceof Error ? lastError.message : String(lastError)}`,
      source: "media.zai-image",
      cause: lastError,
    });
  }
}
