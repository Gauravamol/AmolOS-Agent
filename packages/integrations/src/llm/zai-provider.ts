import { AppError } from "@amolos/core";
import type {
  LlmCompletionRequest,
  LlmCompletionResponse,
  LLMProvider,
  ProviderHealth,
  ProviderInfo,
} from "../providers.js";

/**
 * ZAIProvider — primary LLM provider (§21).
 *
 * Two honest modes:
 *   1. SDK mode (zero-cost-first, §52): when no API key is configured but
 *      the z-ai-web-dev-sdk is installed and can initialize, completions
 *      run through the SDK. Backend only.
 *   2. HTTP mode: when ZAI_API_KEY is set, calls the OpenAI-compatible
 *      chat completions endpoint at ZAI_BASE_URL with Bearer auth.
 *
 * Without either, the provider reports REQUIRES_CREDENTIALS and complete()
 * throws — it never fabricates a response.
 */

const DEFAULT_TIMEOUT_MS = 60_000;

export interface ZaiProviderOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  retries?: number;
  fetchImpl?: typeof fetch;
  /** Test hook: injected SDK client factory. */
  sdkFactory?: () => Promise<ZaiSdkLike>;
}

/** Structural type for the z-ai-web-dev-sdk chat client (kept optional). */
export interface ZaiSdkLike {
  chat: {
    completions: {
      create(body: {
        messages: Array<{ role: string; content: string }>;
        thinking?: { type: string };
      }): Promise<{
        choices?: Array<{ message?: { content?: string } }>;
        model?: string;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      }>;
    };
  };
}

export class ZAIProvider implements LLMProvider {
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sdkFactory: (() => Promise<ZaiSdkLike>) | undefined;
  private sdk: ZaiSdkLike | null | undefined; // undefined = not tried yet
  private lastError: string | null = null;

  constructor(opts: ZaiProviderOptions = {}) {
    this.apiKey = opts.apiKey?.trim() || undefined;
    this.baseUrl = (opts.baseUrl ?? "https://api.z.ai/api/paas/v4").replace(/\/$/, "");
    this.model = opts.model ?? "glm-4.5";
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.retries = opts.retries ?? 2;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sdkFactory = opts.sdkFactory;
  }

  info(): ProviderInfo {
    if (this.apiKey) {
      return {
        name: "zai",
        status: "UNVERIFIED",
        costClass: "OPTIONAL_PAID",
        capabilities: ["text", "structured-json"],
        statusReason: `Z.AI API key configured (model ${this.model}); verified on first completion. HTTP mode against ${this.baseUrl}.`,
      };
    }
    if (this.sdk !== undefined && this.sdk !== null) {
      return {
        name: "zai",
        status: "READY",
        costClass: "FREE_WITH_LIMITS",
        capabilities: ["text", "structured-json"],
        statusReason: `Running through the local z-ai SDK session (model managed by the SDK); zero-cost-first path.`,
      };
    }
    if (this.sdk === null && this.lastError) {
      return {
        name: "zai",
        status: "ERROR",
        costClass: "OPTIONAL_PAID",
        capabilities: [],
        statusReason: `SDK unavailable (${this.lastError}) and no ZAI_API_KEY set. Configure ZAI_API_KEY to use HTTP mode.`,
        configurationRequirements: ["ZAI_API_KEY"],
      };
    }
    return {
      name: "zai",
      status: "REQUIRES_CREDENTIALS",
      costClass: "OPTIONAL_PAID",
      capabilities: [],
      statusReason:
        "No ZAI_API_KEY configured and the local SDK session has not been initialized yet. The provider activates once either is available.",
      configurationRequirements: ["ZAI_API_KEY (or a working local SDK session)"],
    };
  }

  async health(): Promise<ProviderHealth> {
    try {
      const res = await this.complete({ prompt: "Reply with the single word: ok", maxTokens: 8 });
      return {
        healthy: true,
        checkedAt: new Date().toISOString(),
        detail: `Live completion succeeded (provider ${res.provider}, model ${res.model}).`,
      };
    } catch (err) {
      return {
        healthy: false,
        checkedAt: new Date().toISOString(),
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse> {
    const messages: Array<{ role: string; content: string }> = [];
    if (req.system) messages.push({ role: "system", content: req.system });
    messages.push({ role: "user", content: req.prompt });

    let lastError: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        if (this.apiKey) {
          return await this.completeViaHttp(messages, req);
        }
        const sdk = await this.getSdk();
        if (sdk) {
          return await this.completeViaSdk(sdk, messages, req);
        }
        throw new AppError({
          code: "CONFIGURATION_ERROR",
          message:
            "Z.AI provider has neither an API key nor a working local SDK session — LLM completions are unavailable (no response is fabricated).",
          source: "llm.zai",
        });
      } catch (err) {
        // Configuration errors are not retryable.
        if (err instanceof AppError && err.code === "CONFIGURATION_ERROR") throw err;
        lastError = err;
        if (attempt < this.retries) {
          await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
        }
      }
    }
    throw new AppError({
      code: "EXTERNAL_SERVICE_ERROR",
      message: `Z.AI completion failed after ${this.retries + 1} attempt(s): ${lastError instanceof Error ? lastError.message : String(lastError)}`,
      source: "llm.zai",
      cause: lastError,
    });
  }

  private async completeViaHttp(
    messages: Array<{ role: string; content: string }>,
    req: LlmCompletionRequest,
  ): Promise<LlmCompletionResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: this.model,
          messages,
          ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from Z.AI chat completions`);
      }
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        model?: string;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const text = json.choices?.[0]?.message?.content ?? "";
      if (!text.trim()) throw new Error("Z.AI returned an empty completion");
      return {
        text,
        model: json.model ?? this.model,
        provider: "zai",
        usage: {
          promptTokens: json.usage?.prompt_tokens,
          completionTokens: json.usage?.completion_tokens,
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async completeViaSdk(
    sdk: ZaiSdkLike,
    messages: Array<{ role: string; content: string }>,
    _req: LlmCompletionRequest,
  ): Promise<LlmCompletionResponse> {
    const completion = await sdk.chat.completions.create({
      messages,
      thinking: { type: "disabled" },
    });
    const text = completion.choices?.[0]?.message?.content ?? "";
    if (!text.trim()) throw new Error("Z.AI SDK returned an empty completion");
    return {
      text,
      model: completion.model ?? "zai-sdk",
      provider: "zai",
      usage: {
        promptTokens: completion.usage?.prompt_tokens,
        completionTokens: completion.usage?.completion_tokens,
      },
    };
  }

  private async getSdk(): Promise<ZaiSdkLike | null> {
    if (this.sdk !== undefined) return this.sdk;
    if (this.sdkFactory) {
      try {
        this.sdk = await this.sdkFactory();
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        this.sdk = null;
      }
      return this.sdk;
    }
    try {
      // Optional runtime dependency — absent in production installs.
      const mod = (await import("z-ai-web-dev-sdk")) as { default?: { create(): Promise<ZaiSdkLike> }; create?: () => Promise<ZaiSdkLike> };
      const create = mod.create ?? mod.default?.create;
      if (!create) throw new Error("SDK module has no create()");
      this.sdk = await create();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.sdk = null;
    }
    return this.sdk;
  }
}
