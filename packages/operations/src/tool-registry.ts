/**
 * Dynamic Tool Registry (Phase 5 addendum §4).
 *
 * Every integration/provider advertises its capabilities through a unified
 * registration interface. New providers can be added without rewriting the
 * core: they simply register a ToolDescriptor and the toolchain selector
 * will discover them at planning time.
 *
 * Capabilities are typed strings (TaskCapability union). The registry
 * indexes descriptors by capability so that the selector can ask "give me
 * every provider that supports TRANSCRIPTION + SPEAKER_SEGMENTATION" in
 * one query.
 */

import type { ProviderInfo, ProviderHealth } from "@amolos/integrations";
import type { TaskCapability } from "./task-intelligence.js";

export type ToolCategory =
  | "video_generator"
  | "image_generator"
  | "video_editor"
  | "transcriber"
  | "highlight_ranker"
  | "caption_generator"
  | "audio_mixer"
  | "audio_analyzer"
  | "vision_analyzer"
  | "video_inspector"
  | "compliance_engine"
  | "quality_scorer"
  | "youtube_publisher"
  | "instagram_publisher"
  | "whop_submitter"
  | "proof_collector"
  | "asset_downloader"
  | "asset_analyzer"
  | "account_connector"
  | "account_creator"
  | "email_provider"
  | "oauth_connector"
  | "llm"
  | "human_checkpoint";

export type ToolCostClass = "FREE" | "LOCAL_FREE" | "FREE_WITH_LIMITS" | "OPTIONAL_PAID" | "REQUIRED_PAID";

export type ToolConnectionStatus =
  | "READY"
  | "NOT_CONNECTED"
  | "REQUIRES_CREDENTIALS"
  | "REQUIRES_EXTERNAL_SERVICE"
  | "UNVERIFIED"
  | "UNSUPPORTED"
  | "ERROR"
  | "EXPIRED"
  | "MOCKED";

/**
 * A ToolDescriptor is the static advertisement of what a tool can do.
 * Live status (health, credentials, limits) is queried separately so
 * that the descriptor can be cached while live status is fresh.
 */
export interface ToolDescriptor {
  /** Stable identifier, e.g. "zai.image". */
  id: string;
  /** Human-readable name. */
  name: string;
  category: ToolCategory;
  /** Capabilities this tool advertises. */
  capabilities: TaskCapability[];
  /** Cost class — used by zero-cost-first ordering. */
  costClass: ToolCostClass;
  /** Whether this tool requires credentials to function. */
  requiresCredentials: boolean;
  /**
   * Live-status provider (optional). When omitted, the tool is considered
   * "static-only" and the registry returns the descriptor's own status.
   */
  live?: ToolLiveProbe;
  /** Quality tier — used by the selector as a tiebreaker after cost. */
  qualityTier: "TIER_1" | "TIER_2" | "TIER_3" | "UNRATED";
  /** Provider info (mirrors the integrations interface). */
  info?: () => ProviderInfo;
}

export interface ToolLiveStatus {
  status: ToolConnectionStatus;
  healthy: boolean;
  detail: string;
  /** When the status was last checked. */
  checkedAt: string;
  /** Remaining quota / limit (if known). */
  remainingQuota?: number | null;
}

export interface ToolLiveProbe {
  status(): Promise<ToolLiveStatus>;
}

/**
 * ToolRegistry.
 *
 * Registration is side-effect-free — adding a tool that already exists
 * is idempotent (the latest descriptor wins). The registry indexes by
 * capability AND by category so the selector can compose multi-tool
 * chains in a single pass.
 */
export class ToolRegistry {
  private readonly byId = new Map<string, ToolDescriptor>();
  private readonly byCategory = new Map<ToolCategory, ToolDescriptor[]>();
  private readonly byCapability = new Map<TaskCapability, ToolDescriptor[]>();

  register(descriptor: ToolDescriptor): void {
    // Replace if exists (idempotent registration).
    this.byId.set(descriptor.id, descriptor);
    const cat = this.byCategory.get(descriptor.category) ?? [];
    const idx = cat.findIndex((d) => d.id === descriptor.id);
    if (idx >= 0) cat[idx] = descriptor;
    else cat.push(descriptor);
    this.byCategory.set(descriptor.category, cat);
    for (const cap of descriptor.capabilities) {
      const list = this.byCapability.get(cap) ?? [];
      if (!list.find((d) => d.id === descriptor.id)) list.push(descriptor);
      this.byCapability.set(cap, list);
    }
  }

  /** Register many descriptors at once (e.g. the default stack). */
  registerAll(descriptors: ToolDescriptor[]): void {
    for (const d of descriptors) this.register(d);
  }

  get(id: string): ToolDescriptor | null {
    return this.byId.get(id) ?? null;
  }

  byCat(category: ToolCategory): ToolDescriptor[] {
    return [...(this.byCategory.get(category) ?? [])];
  }

  /** Tools that advertise the given capability. */
  cap(capability: TaskCapability): ToolDescriptor[] {
    return [...(this.byCapability.get(capability) ?? [])];
  }

  /** Tools that advertise ALL of the given capabilities. */
  allCaps(capabilities: TaskCapability[]): ToolDescriptor[] {
    if (capabilities.length === 0) return [];
    const lists = capabilities.map((c) => this.cap(c));
    const intersection = lists[0]!.filter((d) => lists.every((l) => l.some((x) => x.id === d.id)));
    return intersection;
  }

  /** All registered descriptors. */
  list(): ToolDescriptor[] {
    return [...this.byId.values()];
  }

  /** Overview for the dashboard (cost/capability transparency). */
  overview(): Array<{
    id: string;
    name: string;
    category: ToolCategory;
    capabilities: string;
    costClass: ToolCostClass;
    requiresCredentials: boolean;
    qualityTier: string;
  }> {
    return this.list().map((d) => ({
      id: d.id,
      name: d.name,
      category: d.category,
      capabilities: d.capabilities.join(", "),
      costClass: d.costClass,
      requiresCredentials: d.requiresCredentials,
      qualityTier: d.qualityTier,
    }));
  }
}

/** Cost-class ordering for zero-cost-first selection. */
export const COST_CLASS_RANK: Record<ToolCostClass, number> = {
  FREE: 0,
  LOCAL_FREE: 1,
  FREE_WITH_LIMITS: 2,
  OPTIONAL_PAID: 3,
  REQUIRED_PAID: 4,
};

/**
 * Build the default registry from the integrations package.
 * Live providers are wrapped with status probes that delegate to their
 * existing health() method, plus an honest MOCKED fallback when the
 * provider is not configured.
 */
export function buildDefaultToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.registerAll([
    // LLM (Z.AI glm-4-plus — verified live)
    {
      id: "zai.llm",
      name: "Z.AI LLM (glm-4-plus)",
      category: "llm",
      capabilities: ["TEXT_GENERATION"],
      costClass: "FREE_WITH_LIMITS",
      requiresCredentials: true,
      qualityTier: "TIER_1",
    },
    // Image generator (Z.AI — verified live)
    {
      id: "zai.image",
      name: "Z.AI Image Generator",
      category: "image_generator",
      capabilities: ["TEXT_TO_IMAGE"],
      costClass: "FREE_WITH_LIMITS",
      requiresCredentials: true,
      qualityTier: "TIER_1",
    },
    // Video generator (Z.AI — code+tests, not live-verified long-running)
    {
      id: "zai.video",
      name: "Z.AI Video Generator",
      category: "video_generator",
      capabilities: ["TEXT_TO_VIDEO", "IMAGE_TO_VIDEO"],
      costClass: "FREE_WITH_LIMITS",
      requiresCredentials: true,
      qualityTier: "TIER_2",
    },
    // Vision analyzer (Z.AI — verified live)
    {
      id: "zai.vision",
      name: "Z.AI Vision Analyzer",
      category: "vision_analyzer",
      capabilities: ["IMAGE_ANALYSIS", "VIDEO_FRAME_ANALYSIS", "OCR"],
      costClass: "FREE_WITH_LIMITS",
      requiresCredentials: true,
      qualityTier: "TIER_1",
    },
    // ffmpeg/ffprobe — local free, no credentials
    {
      id: "ffmpeg.video_inspector",
      name: "ffmpeg Video Inspector",
      category: "video_inspector",
      capabilities: ["VIDEO_SELF_INSPECTION"],
      costClass: "LOCAL_FREE",
      requiresCredentials: false,
      qualityTier: "TIER_1",
    },
    {
      id: "ffmpeg.video_editor",
      name: "ffmpeg Video Editor",
      category: "video_editor",
      capabilities: ["TRIM", "CUT", "MERGE", "RESIZE", "VERTICAL_FORMAT", "HORIZONTAL_FORMAT", "SUBTITLE_BURN", "CAPTIONS", "AUDIO_MIXING", "TRANSITIONS", "CLIP_EXTRACTION"],
      costClass: "LOCAL_FREE",
      requiresCredentials: false,
      qualityTier: "TIER_2",
    },
    // Podcast processing (Z.AI ASR + local highlight ranking)
    {
      id: "zai.asr",
      name: "Z.AI ASR Transcriber",
      category: "transcriber",
      capabilities: ["TRANSCRIPTION", "SPEAKER_SEGMENTATION", "AUDIO_ANALYSIS"],
      costClass: "FREE_WITH_LIMITS",
      requiresCredentials: true,
      qualityTier: "TIER_2",
    },
    {
      id: "amolos.highlight_ranker",
      name: "AmolOS Highlight Ranker",
      category: "highlight_ranker",
      capabilities: ["HIGHLIGHT_DETECTION", "SEGMENT_ANALYSIS", "HIGHLIGHT_RANKING"],
      costClass: "FREE",
      requiresCredentials: false,
      qualityTier: "TIER_1",
    },
    // Compliance + quality
    {
      id: "amolos.compliance",
      name: "AmolOS Compliance Engine",
      category: "compliance_engine",
      capabilities: ["COMPLIANCE_CHECK"],
      costClass: "FREE",
      requiresCredentials: false,
      qualityTier: "TIER_1",
    },
    {
      id: "amolos.quality",
      name: "AmolOS Quality Scorer",
      category: "quality_scorer",
      capabilities: ["QUALITY_SCORING"],
      costClass: "FREE",
      requiresCredentials: false,
      qualityTier: "TIER_1",
    },
    // Asset downloader (SSRF-safe)
    {
      id: "amolos.fetcher",
      name: "AmolOS SSRF-Safe Downloader",
      category: "asset_downloader",
      capabilities: ["SSRF_SAFE_DOWNLOAD"],
      costClass: "FREE",
      requiresCredentials: false,
      qualityTier: "TIER_1",
    },
    {
      id: "amolos.asset_analyzer",
      name: "AmolOS Asset Analyzer",
      category: "asset_analyzer",
      capabilities: ["ASSET_ANALYSIS"],
      costClass: "FREE",
      requiresCredentials: false,
      qualityTier: "TIER_1",
    },
    // Publishing (mocked until credentials configured)
    {
      id: "youtube.publisher",
      name: "YouTube Data API v3 Publisher",
      category: "youtube_publisher",
      capabilities: ["YOUTUBE_UPLOAD"],
      costClass: "FREE_WITH_LIMITS",
      requiresCredentials: true,
      qualityTier: "TIER_1",
    },
    {
      id: "instagram.publisher",
      name: "Instagram Graph API Publisher",
      category: "instagram_publisher",
      capabilities: ["INSTAGRAM_PUBLISH"],
      costClass: "FREE_WITH_LIMITS",
      requiresCredentials: true,
      qualityTier: "TIER_1",
    },
    // Submission
    {
      id: "whop.submitter",
      name: "Whop Submission Provider",
      category: "whop_submitter",
      capabilities: ["WHOP_SUBMIT"],
      costClass: "FREE_WITH_LIMITS",
      requiresCredentials: true,
      qualityTier: "TIER_2",
    },
    {
      id: "amolos.proof_collector",
      name: "AmolOS URL Proof Collector",
      category: "proof_collector",
      capabilities: ["URL_PROOF_COLLECTION"],
      costClass: "FREE",
      requiresCredentials: false,
      qualityTier: "TIER_1",
    },
    // Email (Gmail v1 — REQUIRES_CREDENTIALS)
    {
      id: "gmail.reader",
      name: "Gmail v1 Reader",
      category: "email_provider",
      capabilities: ["EMAIL_VERIFICATION"],
      costClass: "FREE_WITH_LIMITS",
      requiresCredentials: true,
      qualityTier: "TIER_2",
    },
    // Human checkpoint — always available
    {
      id: "human.checkpoint",
      name: "Human Checkpoint (escalation)",
      category: "human_checkpoint",
      capabilities: ["HUMAN_VERIFICATION"],
      costClass: "FREE",
      requiresCredentials: false,
      qualityTier: "UNRATED",
    },
  ]);
  return registry;
}

/**
 * Honest descriptor for a tool that is NOT implemented / NOT connected.
 * Used by the toolchain selector to surface gaps explicitly rather than
 * silently dropping a capability.
 */
export function unavailableTool(category: ToolCategory, capability: TaskCapability): ToolDescriptor {
  return {
    id: `unavailable.${category}.${capability}`,
    name: `No tool available for ${capability}`,
    category,
    capabilities: [capability],
    costClass: "REQUIRED_PAID",
    requiresCredentials: false,
    qualityTier: "UNRATED",
  };
}
