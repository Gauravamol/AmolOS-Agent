/**
 * Provider abstraction (spec §7). The core domain depends only on these
 * interfaces — never on provider SDKs. Every provider reports honest
 * status/capabilities; UNSUPPORTED operations are surfaced, never faked.
 */

export type ProviderStatus =
  | "READY"
  | "NOT_CONNECTED"
  | "REQUIRES_CREDENTIALS"
  | "REQUIRES_EXTERNAL_SERVICE"
  | "UNVERIFIED"
  | "UNSUPPORTED"
  | "ERROR";

export type CostClass = "FREE" | "FREE_WITH_LIMITS" | "OPTIONAL_PAID" | "REQUIRED_PAID" | "LOCAL_FREE";

export interface ProviderInfo {
  name: string;
  status: ProviderStatus;
  costClass: CostClass;
  capabilities: string[];
  /** Why the provider is in this status, shown in the dashboard. */
  statusReason?: string;
  configurationRequirements?: string[];
}

export interface ProviderHealth {
  healthy: boolean;
  checkedAt: string;
  detail?: string;
}

export interface BaseProvider {
  info(): ProviderInfo;
  health(): Promise<ProviderHealth>;
}

// --- LLM ---

export interface LlmCompletionRequest {
  system?: string;
  prompt: string;
  /** JSON schema hint; providers that support structured output use it. */
  jsonOutput?: boolean;
  maxTokens?: number;
  timeoutMs?: number;
  correlationId?: string;
}

export interface LlmCompletionResponse {
  text: string;
  model: string;
  provider: string;
  usage?: { promptTokens?: number; completionTokens?: number };
}

export interface LLMProvider extends BaseProvider {
  complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse>;
}

// --- Campaign sources ---

export interface DiscoveredCampaign {
  source: string;
  sourceUrl?: string;
  externalId?: string;
  name: string;
  description?: string;
  deadline?: string;
  rewardModel?: string;
  cpmAdvertised?: number;
  platforms: string[];
  requirements?: string;
}

export interface CampaignSourceProvider extends BaseProvider {
  discover(): Promise<DiscoveredCampaign[]>;
}

// --- Publishing ---

export interface PublishRequest {
  platform: string;
  title?: string;
  description?: string;
  assetPath?: string;
  metadata?: Record<string, unknown>;
  idempotencyKey: string;
  correlationId: string;
}

export interface PublishResult {
  externalId: string;
  url?: string;
  status: "PUBLISHED" | "DRAFT_READY_FOR_MANUAL_PUBLISH";
}

export interface PublishingProvider extends BaseProvider {
  publish(req: PublishRequest): Promise<PublishResult>;
}

// --- Submission ---

export interface SubmissionProvider extends BaseProvider {
  submit(input: {
    campaignId: string;
    postUrl: string;
    idempotencyKey: string;
    correlationId: string;
  }): Promise<{ externalRef: string; status: string }>;
}

// --- Media generation ---

export interface ImageProvider extends BaseProvider {
  generate(input: { prompt: string; idempotencyKey: string }): Promise<{ assetPath: string }>;
}

export interface VideoProvider extends BaseProvider {
  generate(input: { prompt: string; script: string; idempotencyKey: string }): Promise<{ assetPath: string }>;
}

// --- Email ---

export interface EmailProvider extends BaseProvider {
  /** Read-only campaign-relevant email processing (Phase 2+). */
  fetchCampaignEmails(): Promise<Array<{ subject: string; receivedAt: string; snippet: string }>>;
}
