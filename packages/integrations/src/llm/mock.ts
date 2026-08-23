import type { LLMProvider, LlmCompletionRequest, LlmCompletionResponse, ProviderHealth, ProviderInfo } from "../providers.js";

/**
 * MockLLMProvider — test double for deterministic unit/integration tests.
 * Scripted responses; never used in production paths.
 */
export class MockLLMProvider implements LLMProvider {
  private responses: Array<(req: { prompt: string }) => string> = [];
  private calls: Array<{ prompt: string; system?: string }> = [];

  info(): ProviderInfo {
    return {
      name: "mock",
      status: "READY",
      costClass: "FREE",
      capabilities: ["text", "structured-json"],
    };
  }

  async health(): Promise<ProviderHealth> {
    return { healthy: true, checkedAt: new Date().toISOString() };
  }

  /** Queue scripted responses; default echoes a JSON object. */
  enqueue(fn: (req: { prompt: string }) => string): void {
    this.responses.push(fn);
  }

  get recordedCalls(): Array<{ prompt: string; system?: string }> {
    return this.calls;
  }

  async complete(req: LlmCompletionRequest): Promise<LlmCompletionResponse> {
    this.calls.push({ prompt: req.prompt, system: req.system });
    const fn = this.responses.shift();
    const text = fn ? fn(req) : JSON.stringify({ ok: true, echo: req.prompt.slice(0, 100) });
    return { text, model: "mock-1", provider: "mock" };
  }
}
