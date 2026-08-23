import type {
  LlmCompletionRequest,
  LlmCompletionResponse,
  LLMProvider,
  ProviderHealth,
  ProviderInfo,
} from "../providers.js";
import { ZAIProvider } from "./zai-provider.js";
import { OllamaProvider } from "./ollama-provider.js";

/**
 * LLM registry (§21–§22): Z.AI primary, Ollama fallback. The registry
 * itself implements LLMProvider so callers stay provider-agnostic.
 * Zero-cost-first (§52): the SDK session is preferred over paid HTTP calls.
 */

export interface LlmRegistryOptions {
  zaiApiKey?: string;
  zaiBaseUrl?: string;
  zaiModel?: string;
  ollamaBaseUrl?: string;
  ollamaModel?: string;
  ollamaEnabled?: boolean;
  fetchImpl?: typeof fetch;
}

export class LlmRegistry implements LLMProvider {
  readonly primary: ZAIProvider;
  readonly fallback: OllamaProvider | null;
  private fallbackHealthy: boolean | null = null;
  private fallbackCheckedAt = 0;

  constructor(opts: LlmRegistryOptions = {}) {
    this.primary = new ZAIProvider({
      apiKey: opts.zaiApiKey,
      baseUrl: opts.zaiBaseUrl,
      model: opts.zaiModel,
      fetchImpl: opts.fetchImpl,
    });
    this.fallback =
      opts.ollamaEnabled === false ? null : new OllamaProvider({ baseUrl: opts.ollamaBaseUrl, model: opts.ollamaModel, fetchImpl: opts.fetchImpl });
  }

  /** The active completion provider (primary; fallback when primary fails). */
  async complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse> {
    try {
      return await this.primary.complete(req);
    } catch (primaryError) {
      if (!this.fallback) throw primaryError;
      const healthy = await this.checkFallback();
      if (!healthy) throw primaryError;
      return await this.fallback.complete(req);
    }
  }

  private async checkFallback(): Promise<boolean> {
    // Cache the health result briefly (10 min) to avoid probing on every call.
    if (this.fallbackHealthy !== null && Date.now() - this.fallbackCheckedAt < 600_000) {
      return this.fallbackHealthy;
    }
    const health = await this.fallback!.health();
    this.fallbackHealthy = health.healthy;
    this.fallbackCheckedAt = Date.now();
    return health.healthy;
  }

  info(): ProviderInfo {
    return this.primary.info();
  }

  async health(): Promise<ProviderHealth> {
    return this.primary.health();
  }

  /** Provider overview for the dashboard (§51 cost transparency). */
  providers(): ProviderInfo[] {
    const list = [this.primary.info()];
    if (this.fallback) list.push(this.fallback.info());
    return list;
  }
}

export function createLlmRegistry(opts: LlmRegistryOptions = {}): LlmRegistry {
  return new LlmRegistry(opts);
}
