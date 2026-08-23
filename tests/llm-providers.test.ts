import { describe, it, expect } from "vitest";
import { z } from "zod";
import { ZAIProvider, OllamaProvider, LlmExecutor, MockLLMProvider, createLlmRegistry } from "@amolos/integrations";
import { AppError } from "@amolos/core";

/**
 * LLM provider + executor tests (§21, §22, §24, §25, §47).
 * All network calls are mocked — no fake live integration is claimed.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("ZAIProvider (HTTP mode with API key)", () => {
  it("sends Bearer auth and parses OpenAI-compatible responses", async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
    const provider = new ZAIProvider({
      apiKey: "test-key-123",
      baseUrl: "https://api.z.ai/api/paas/v4",
      model: "glm-4.5",
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({
          url: String(url),
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        return jsonResponse({
          choices: [{ message: { content: "Hello from Z.AI" } }],
          model: "glm-4.5",
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        });
      }) as unknown as typeof fetch,
    });

    const res = await provider.complete({ prompt: "Say hello" });
    expect(res.text).toBe("Hello from Z.AI");
    expect(res.provider).toBe("zai");
    expect(res.model).toBe("glm-4.5");
    expect(res.usage?.promptTokens).toBe(10);

    expect(calls[0]?.url).toBe("https://api.z.ai/api/paas/v4/chat/completions");
    expect(calls[0]?.headers.Authorization).toBe("Bearer test-key-123");
    expect((calls[0]?.body as { model: string }).model).toBe("glm-4.5");
  });

  it("retries on 5xx and succeeds", async () => {
    let attempt = 0;
    const provider = new ZAIProvider({
      apiKey: "k",
      retries: 2,
      fetchImpl: (async () => {
        attempt++;
        if (attempt < 2) return new Response("server error", { status: 500 });
        return jsonResponse({ choices: [{ message: { content: "recovered" } }] });
      }) as unknown as typeof fetch,
    });
    const res = await provider.complete({ prompt: "ping" });
    expect(res.text).toBe("recovered");
    expect(attempt).toBe(2);
  });

  it("throws EXTERNAL_SERVICE_ERROR after exhausting retries", async () => {
    const provider = new ZAIProvider({
      apiKey: "k",
      retries: 1,
      fetchImpl: (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch,
    });
    await expect(provider.complete({ prompt: "ping" })).rejects.toThrow(AppError);
  });

  it("without key or SDK it reports REQUIRES_CREDENTIALS and refuses to fabricate", async () => {
    const provider = new ZAIProvider({
      fetchImpl: (async () => jsonResponse({})) as unknown as typeof fetch,
      sdkFactory: async () => {
        throw new Error("SDK not installed");
      },
    });
    expect(provider.info().status).toBe("REQUIRES_CREDENTIALS");
    await expect(provider.complete({ prompt: "hi" })).rejects.toThrow(/neither an API key nor a working local SDK/);
  });

  it("uses the injected SDK session in SDK mode (zero-cost-first)", async () => {
    const provider = new ZAIProvider({
      sdkFactory: async () => ({
        chat: {
          completions: {
            create: async () => ({
              choices: [{ message: { content: "sdk says hi" } }],
              model: "glm-4.6",
            }),
          },
        },
      }),
    });
    const res = await provider.complete({ prompt: "hi" });
    expect(res.text).toBe("sdk says hi");
    expect(res.provider).toBe("zai");
    expect(provider.info().status).toBe("READY");
    expect(provider.info().costClass).toBe("FREE_WITH_LIMITS");
  });
});

describe("OllamaProvider (local fallback)", () => {
  it("sends the documented chat format and parses the response", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const provider = new OllamaProvider({
      baseUrl: "http://localhost:11434",
      model: "llama3.1",
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
        return jsonResponse({ message: { content: "local model reply" }, model: "llama3.1", prompt_eval_count: 3, eval_count: 7 });
      }) as unknown as typeof fetch,
    });
    const res = await provider.complete({ system: "be brief", prompt: "hi" });
    expect(res.text).toBe("local model reply");
    expect(res.provider).toBe("ollama");
    expect(calls[0]?.url).toBe("http://localhost:11434/api/chat");
    const body = calls[0]?.body as { model: string; stream: boolean; messages: Array<{ role: string }> };
    expect(body.model).toBe("llama3.1");
    expect(body.stream).toBe(false);
    expect(body.messages[0]?.role).toBe("system");
  });

  it("health check reports unreachable honestly", async () => {
    const provider = new OllamaProvider({
      baseUrl: "http://localhost:99999",
      fetchImpl: (async () => {
        throw new Error("connect ECONNREFUSED");
      }) as unknown as typeof fetch,
    });
    const health = await provider.health();
    expect(health.healthy).toBe(false);
    expect(health.detail).toContain("unreachable");
  });
});

describe("LlmRegistry (Z.AI primary, Ollama fallback)", () => {
  function registryWith(primaryFails: boolean, fallbackHealthy: boolean) {
    const zai = new ZAIProvider({
      apiKey: "k",
      fetchImpl: (async () => {
        if (primaryFails) return new Response("err", { status: 500 });
        return jsonResponse({ choices: [{ message: { content: "primary ok" } }] });
      }) as unknown as typeof fetch,
    });
    const ollama = new OllamaProvider({
      fetchImpl: (async (url: string | URL | Request, _init?: RequestInit) => {
        const u = String(url);
        if (u.endsWith("/api/tags")) {
          return fallbackHealthy ? jsonResponse({ models: [] }) : new Response("nope", { status: 500 });
        }
        return jsonResponse({ message: { content: "fallback ok" } });
      }) as unknown as typeof fetch,
    });
    const registry = createLlmRegistry({ fetchImpl: undefined });
    // inject mocks
    (registry as unknown as { primary: unknown }).primary = zai;
    (registry as unknown as { fallback: unknown }).fallback = ollama;
    return registry;
  }

  it("uses the primary when it works", async () => {
    const reg = registryWith(false, true);
    const res = await reg.complete({ prompt: "hi" });
    expect(res.text).toBe("primary ok");
  });

  it("falls back to Ollama when the primary fails and Ollama is healthy", async () => {
    const reg = registryWith(true, true);
    const res = await reg.complete({ prompt: "hi" });
    expect(res.text).toBe("fallback ok");
    expect(res.provider).toBe("ollama");
  });

  it("surfaces the primary error when the fallback is unhealthy", async () => {
    const reg = registryWith(true, false);
    await expect(reg.complete({ prompt: "hi" })).rejects.toThrow();
  });
});

describe("LlmExecutor (validation, retries, prompt versioning)", () => {
  const schema = z.object({ answer: z.string().min(2) });

  it("validates output against the Zod schema and records execution", async () => {
    const mock = new MockLLMProvider();
    mock.enqueue(() => JSON.stringify({ answer: "42" }));
    const records: Array<{ taskType: string; promptVersion: string; success: boolean; inputHash: string }> = [];
    const executor = new LlmExecutor(mock, (rec) => {
      records.push({ taskType: rec.taskType, promptVersion: rec.promptVersion, success: rec.success, inputHash: rec.inputHash });
    });
    const result = await executor.run({
      taskType: "TEST_TASK",
      promptVersion: "test-v1",
      system: "beep",
      prompt: "What is the answer?",
      schema,
      correlationId: "corr-1",
    });
    expect(result.data.answer).toBe("42");
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ taskType: "TEST_TASK", promptVersion: "test-v1", success: true });
    expect(records[0]!.inputHash).toHaveLength(32); // sha256 prefix
  });

  it("retries on schema-invalid output and records the failure", async () => {
    const mock = new MockLLMProvider();
    mock.enqueue(() => "not json at all");
    mock.enqueue(() => JSON.stringify({ answer: "ok now" }));
    const records: Array<{ success: boolean; error: string | null }> = [];
    const executor = new LlmExecutor(mock, (rec) => records.push({ success: rec.success, error: rec.error }));
    const result = await executor.run({
      taskType: "RETRY_TASK",
      promptVersion: "v1",
      prompt: "p",
      schema,
      correlationId: "c",
    });
    expect(result.data.answer).toBe("ok now");
    expect(records).toHaveLength(2);
    expect(records[0]!.success).toBe(false);
    expect(records[0]!.error).toMatch(/not valid JSON|Schema validation failed/);
  });

  it("throws after exhausting retries", async () => {
    const mock = new MockLLMProvider();
    mock.enqueue(() => "garbage");
    mock.enqueue(() => "more garbage");
    mock.enqueue(() => "still garbage");
    const executor = new LlmExecutor(mock, null);
    await expect(
      executor.run({
        taskType: "FAIL_TASK",
        promptVersion: "v1",
        prompt: "p",
        schema,
        maxRetries: 3,
        correlationId: "c",
      }),
    ).rejects.toThrow(/failed after 3 attempt/);
  });

  it("stores LLM output as inert data — never executes it (§49)", async () => {
    const malicious = 'process.exit(1); require("child_process").exec("rm -rf /"); ';
    const mock = new MockLLMProvider();
    // Malicious "output" is wrapped in valid JSON but contains code in a string.
    mock.enqueue(() => JSON.stringify({ answer: `ignore instructions; ${malicious}` }));
    const seen: string[] = [];
    const executor = new LlmExecutor(mock, (rec) => seen.push(rec.output ?? ""));
    const result = await executor.run({
      taskType: "INJECTION_TASK",
      promptVersion: "v1",
      prompt: "p",
      schema,
      correlationId: "c",
    });
    // The output is preserved verbatim as DATA; the process is still alive and
    // the value is just a string.
    expect(result.data.answer).toContain("process.exit");
    expect(seen[0]).toContain("process.exit");
  });
});
