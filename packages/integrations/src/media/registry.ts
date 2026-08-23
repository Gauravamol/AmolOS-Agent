import type { ImageProvider, VideoProvider } from "./providers.js";
import { ZAIImageProvider } from "./zai-image-provider.js";
import { ZAIVideoProvider } from "./zai-video-provider.js";
import { ZAIProvider } from "../llm/zai-provider.js";
import { OllamaProvider } from "../llm/ollama-provider.js";
import { LlmRegistry } from "../llm/registry.js";

/**
 * Media provider registry with zero-cost-first selection (§18).
 *
 * Priority: campaign-provided content (handled by the orchestration layer
 * before any generation call) → existing reusable assets → local processing
 * (ffprobe inspection) → free provider quota (Z.AI SDK session) → paid
 * providers only when explicitly configured.
 */

export interface MediaRegistryOptions {
  imageProviders?: ImageProvider[];
  videoProviders?: VideoProvider[];
}

export class MediaProviderRegistry {
  readonly images: ImageProvider[];
  readonly videos: VideoProvider[];

  constructor(opts: MediaRegistryOptions = {}) {
    this.images = opts.imageProviders ?? [new ZAIImageProvider()];
    this.videos = opts.videoProviders ?? [new ZAIVideoProvider()];
  }

  /**
   * Zero-cost-first image provider selection: prefer the cheapest cost class
   * that supports text-to-image.
   */
  selectImageProvider(): ImageProvider | null {
    return this.select(this.images, (p) => p.capabilities().textToImage);
  }

  selectVideoProvider(): ImageProvider | VideoProvider | null {
    return this.select(this.videos, (p) => p.capabilities().textToVideo);
  }

  private select<T extends ImageProvider | VideoProvider>(providers: T[], capability: (p: T) => boolean): T | null {
    const costRank: Record<string, number> = {
      FREE: 0,
      LOCAL_FREE: 1,
      FREE_WITH_LIMITS: 2,
      OPTIONAL_PAID: 3,
      REQUIRED_PAID: 4,
    };
    const capable = providers.filter(capability);
    if (capable.length === 0) return null;
    return capable.sort((a, b) => (costRank[a.info().costClass] ?? 9) - (costRank[b.info().costClass] ?? 9))[0] ?? null;
  }

  /** Provider overview for the dashboard (§51 cost transparency). */
  overview(): Array<{ name: string; kind: string; status: string; costClass: string; capabilities: string }> {
    const out: Array<{ name: string; kind: string; status: string; costClass: string; capabilities: string }> = [];
    for (const p of this.images) {
      out.push({
        name: p.info().name,
        kind: "image",
        status: p.info().status,
        costClass: p.info().costClass,
        capabilities: Object.entries(p.capabilities())
          .filter(([, v]) => typeof v === "boolean" && v)
          .map(([k]) => k)
          .join(", "),
      });
    }
    for (const p of this.videos) {
      out.push({
        name: p.info().name,
        kind: "video",
        status: p.info().status,
        costClass: p.info().costClass,
        capabilities: Object.entries(p.capabilities())
          .filter(([, v]) => typeof v === "boolean" && v)
          .map(([k]) => k)
          .join(", "),
      });
    }
    return out;
  }
}

/** Full agent-side provider stack (LLM + media) for status reporting. */
export function buildProviderStack(): {
  llm: LlmRegistry;
  media: MediaProviderRegistry;
} {
  const llm = new LlmRegistry({
    ollamaBaseUrl: process.env.OLLAMA_BASE_URL,
    ollamaModel: process.env.OLLAMA_MODEL,
  });
  void ZAIProvider;
  void OllamaProvider;
  const media = new MediaProviderRegistry();
  return { llm, media };
}
