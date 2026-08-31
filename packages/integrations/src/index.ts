export * from "./providers.js";
export { ManualCampaignSource } from "./sources/manual.js";
export { WhopCampaignSource } from "./sources/whop.js";
export { GmailReader, GMAIL_SCOPES, type GmailClientOptions, type GmailMessageSummary } from "./sources/gmail.js";
export { MockLLMProvider } from "./llm/mock.js";
export { ZAIProvider, type ZaiProviderOptions, type ZaiSdkLike } from "./llm/zai-provider.js";
export { OllamaProvider, type OllamaProviderOptions } from "./llm/ollama-provider.js";
export { LlmRegistry, createLlmRegistry, type LlmRegistryOptions } from "./llm/registry.js";
export {
  LlmExecutor,
  type LlmExecutionRecord,
  type LlmRecorder,
  type ExecuteOptions,
  type ExecuteResult,
} from "./llm/executor.js";

export {
  ZAIImageProvider,
  ZAI_IMAGE_SIZES,
  type ZaiImageProviderOptions,
} from "./media/zai-image-provider.js";
export { ZAIVideoProvider, type ZaiVideoProviderOptions } from "./media/zai-video-provider.js";
export {
  ZaiVisionAnalyzer,
  OCR_RESULT_VERSION,
  VISUAL_INSPECTION_VERSION,
  type OcrResult,
  type VisualInspection,
} from "./media/zai-vision-analyzer.js";
export {
  MediaProviderRegistry,
  buildProviderStack,
  type MediaRegistryOptions,
} from "./media/registry.js";
export {
  ZaiAudioProvider,
  type AsrTranscription,
  type TtsResult,
  type ZaiAudioModule,
  type ZaiAudioProviderOptions,
} from "./media/zai-audio-provider.js";
export {
  UnavailableMediaProvider,
  type ImageProvider,
  type VideoProvider,
  type ImageGenerationRequest,
  type ImageGenerationResult,
  type VideoGenerationRequest,
  type VideoGenerationResult,
  type MediaProviderCapabilities,
  type MediaCapability,
} from "./media/providers.js";

export {
  type PublishingProvider,
  type PublishingRequest,
  type PublishingResult,
  type PublishingCapability,
  type PublishingCapabilityStatus,
  type PublishingIdempotencyStore,
  type PublishedVerification,
  InMemoryPublishingIdempotency,
} from "./publishing/providers.js";
export { YouTubeProvider, type YouTubeProviderOptions } from "./publishing/youtube-provider.js";
export { InstagramProvider, type InstagramProviderOptions } from "./publishing/instagram-provider.js";
export { TikTokProvider, type TikTokProviderOptions } from "./publishing/tiktok-provider.js";
export { XProvider, type XProviderOptions } from "./publishing/x-provider.js";
export {
  YouTubeAnalyticsAdapter,
  InstagramAnalyticsAdapter,
  buildSnapshot,
  normalizeMetric,
  engagementRate,
  type AnalyticsAdapter,
  type AnalyticsCapability,
  type AnalyticsSnapshot,
  type RawPlatformMetric,
  type NormalizedMetric,
  type NormalizedMetricCategory,
} from "./analytics/adapters.js";
