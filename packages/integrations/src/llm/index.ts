import type { LLMProvider, ProviderInfo } from "../providers.js";

/**
 * LLM provider registry: primary Z.AI, fallback Ollama (spec §8).
 * The Z.AI live adapter ships in Phase 3 with the content pipeline and is
 * wired only when ZAI_API_KEY is configured. MockLLMProvider is used in
 * tests. Core agents always talk to LLMProvider, never to a vendor SDK.
 */

export class MockLLMProvider implements LLMProvider {
  private responses: Array<(req: { prompt: string }) => string> = [];
  private calls: Array<{ prompt: string }> = [];

  info(): ProviderInfo {
    return {
      name: "mock",
      status: "READY" as const,
      costClass: "FREE" as const,
      capabilities: ["text", "structured-json"],
    };
  }

  async health() {
    return { healthy: true, checkedAt: new Date().toISOString() };
  }

  /** Queue scripted responses; default echoes a JSON object. */
  enqueue(fn: (req: { prompt: string }) => string): void {
    this.responses.push(fn);
  }

  get recordedCalls(): Array<{ prompt: string }> {
    return this.calls;
  }

  async complete(req: { prompt: string }): Promise<{ text: string; model: string; provider: string }> {
    this.calls.push({ prompt: req.prompt });
    const fn = this.responses.shift();
    const text = fn ? fn(req) : JSON.stringify({ ok: true, echo: req.prompt.slice(0, 100) });
    return { text, model: "mock-1", provider: "mock" };
  }
}
