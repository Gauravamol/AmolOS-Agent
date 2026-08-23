import { AppError } from "@amolos/core";
import type {
  LlmCompletionRequest,
  LlmCompletionResponse,
  LLMProvider,
  ProviderHealth,
  ProviderInfo,
} from "../providers.js";

/**
 * OllamaProvider — local text-generation fallback (§22, §52).
 *
 * No GPU is assumed: Ollama is a TEXT fallback only; local video/image
 * generation is never assumed. Only used when configured AND healthy.
 */

export interface OllamaProviderOptions {
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class OllamaProvider implements LLMProvider {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: OllamaProviderOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? "http://localhost:11434").replace(/\/$/, "");
    this.model = opts.model ?? "llama3.1";
    this.timeoutMs = opts.timeoutMs ?? 120_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  info(): ProviderInfo {
    return {
      name: "ollama",
      status: "UNVERIFIED",
      costClass: "LOCAL_FREE",
      capabilities: ["text"],
      statusReason: `Local fallback at ${this.baseUrl} (model ${this.model}). Text generation only — this machine has no GPU, so no local video/image generation is assumed. Used only when Z.AI is unavailable.`,
    };
  }

  async health(): Promise<ProviderHealth> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/api/tags`, {
        signal: AbortSignal.timeout(5000),
      });
      return {
        healthy: res.ok,
        checkedAt: new Date().toISOString(),
        detail: res.ok
          ? `Ollama reachable at ${this.baseUrl}.`
          : `Ollama responded HTTP ${res.status} — fallback unavailable.`,
      };
    } catch (err) {
      return {
        healthy: false,
        checkedAt: new Date().toISOString(),
        detail: `Ollama unreachable at ${this.baseUrl} (${err instanceof Error ? err.message : String(err)}) — fallback inactive.`,
      };
    }
  }

  async complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse> {
    const messages: Array<{ role: string; content: string }> = [];
    if (req.system) messages.push({ role: "system", content: req.system });
    messages.push({ role: "user", content: req.prompt });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: this.model, messages, stream: false }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} from Ollama`);
      const json = (await res.json()) as {
        message?: { content?: string };
        model?: string;
        prompt_eval_count?: number;
        eval_count?: number;
      };
      const text = json.message?.content ?? "";
      if (!text.trim()) throw new Error("Ollama returned an empty completion");
      return {
        text,
        model: json.model ?? this.model,
        provider: "ollama",
        usage: {
          promptTokens: json.prompt_eval_count,
          completionTokens: json.eval_count,
        },
      };
    } catch (err) {
      throw new AppError({
        code: "EXTERNAL_SERVICE_ERROR",
        message: `Ollama completion failed: ${err instanceof Error ? err.message : String(err)}`,
        source: "llm.ollama",
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
