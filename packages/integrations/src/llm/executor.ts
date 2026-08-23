import { createHash } from "node:crypto";
import type { z } from "zod";
import { AppError, extractJson } from "@amolos/core";
import type { LLMProvider, LlmCompletionRequest } from "../providers.js";

/**
 * LLM task executor (§24–§25).
 *
 * Every LLM call: parse → Zod-validate → normalize → reject invalid
 * structure → retry (bounded) → record provider/model/prompt version/input
 * hash/output/correlation id. LLM output is DATA — it is never executed and
 * never directly triggers external actions; the deterministic orchestration
 * layer decides what happens with it.
 */

export interface LlmExecutionRecord {
  taskType: string;
  promptVersion: string;
  provider: string;
  model: string;
  inputHash: string;
  /** Redacted preview of the prompt (no secrets; truncated). */
  inputPreview: string;
  output: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  durationMs: number | null;
  success: boolean;
  error: string | null;
  costClass: string;
  correlationId: string;
  campaignId: string | null;
  createdAt: string;
}

export type LlmRecorder = (record: LlmExecutionRecord) => void;

export interface ExecuteOptions<T> {
  taskType: string;
  promptVersion: string;
  system?: string;
  prompt: string;
  schema: z.ZodType<T>;
  maxRetries?: number;
  correlationId: string;
  campaignId?: string | null;
  /** Cost class for observability (§51). */
  costClass?: string;
  timeoutMs?: number;
}

export interface ExecuteResult<T> {
  data: T;
  execution: LlmExecutionRecord;
}

export class LlmExecutor {
  constructor(
    private readonly provider: LLMProvider,
    private readonly recorder: LlmRecorder | null = null,
  ) {}

  async run<T>(opts: ExecuteOptions<T>): Promise<ExecuteResult<T>> {
    const maxRetries = opts.maxRetries ?? 2;
    const inputHash = sha256(opts.prompt);
    const inputPreview = preview(opts.prompt);

    let lastError = "";
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const started = Date.now();
      let text = "";
      try {
        const req: LlmCompletionRequest = {
          prompt: opts.prompt,
          jsonOutput: true,
          correlationId: opts.correlationId,
        };
        if (opts.system) req.system = opts.system;
        if (opts.timeoutMs) req.timeoutMs = opts.timeoutMs;
        const res = await this.provider.complete(req);
        text = res.text;
        let json: unknown;
        try {
          json = extractJson(text);
        } catch (jsonErr) {
          lastError = `Output was not valid JSON: ${jsonErr instanceof Error ? jsonErr.message : String(jsonErr)}`;
          this.record(opts, inputHash, inputPreview, null, Date.now() - started, false, lastError);
          continue;
        }
        const parsed = opts.schema.safeParse(json);
        if (!parsed.success) {
          lastError = `Schema validation failed: ${parsed.error.issues
            .slice(0, 3)
            .map((i) => `${i.path.join(".")}: ${i.message}`)
            .join("; ")}`;
          this.record(opts, inputHash, inputPreview, null, Date.now() - started, false, lastError);
          continue;
        }
        const execution = this.record(
          opts,
          inputHash,
          inputPreview,
          res,
          Date.now() - started,
          true,
          null,
        );
        return { data: parsed.data, execution };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        this.record(opts, inputHash, inputPreview, null, Date.now() - started, false, lastError);
      }
    }

    throw new AppError({
      code: "EXTERNAL_SERVICE_ERROR",
      message: `LLM task ${opts.taskType} failed after ${maxRetries} attempt(s): ${lastError}`,
      source: "llm.executor",
      details: { taskType: opts.taskType, promptVersion: opts.promptVersion },
    });
  }

  private record(
    opts: ExecuteOptions<unknown>,
    inputHash: string,
    inputPreview: string,
    res: { text: string; model: string; provider: string; usage?: { promptTokens?: number; completionTokens?: number } } | null,
    durationMs: number,
    success: boolean,
    error: string | null,
  ): LlmExecutionRecord {
    const record: LlmExecutionRecord = {
      taskType: opts.taskType,
      promptVersion: opts.promptVersion,
      provider: res?.provider ?? this.provider.info().name,
      model: res?.model ?? "unknown",
      inputHash,
      inputPreview,
      output: res ? res.text.slice(0, 4000) : null,
      promptTokens: res?.usage?.promptTokens ?? null,
      completionTokens: res?.usage?.completionTokens ?? null,
      durationMs,
      success,
      error,
      costClass: opts.costClass ?? this.provider.info().costClass,
      correlationId: opts.correlationId,
      campaignId: opts.campaignId ?? null,
      createdAt: new Date().toISOString(),
    };
    this.recorder?.(record);
    return record;
  }
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 32);
}

function preview(text: string): string {
  // Keep the preview short and free of secrets (prompts contain campaign
  // text only, but truncate defensively).
  return text.slice(0, 300);
}
