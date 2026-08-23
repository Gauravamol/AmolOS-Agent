import { randomUUID } from "node:crypto";
import { desc, eq, gte, and } from "drizzle-orm";
import type { AudienceInsight } from "@amolos/content";

/** Structural record contract (mirrors @amolos/integrations LlmExecutionRecord). */
export interface LlmExecutionRecord {
  taskType: string;
  promptVersion: string;
  provider: string;
  model: string;
  inputHash: string;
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
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import { audienceInsights, llmExecutions } from "./schema.js";

export interface AudienceInsightRow {
  id: string;
  platform: string;
  data: string;
  dataAvailable: boolean;
  notes: string | null;
  updatedAt: string;
}

export interface LlmExecutionRow {
  id: string;
  taskType: string;
  promptVersion: string;
  provider: string;
  model: string;
  inputHash: string;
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

/** Audience insights storage — INSUFFICIENT_DATA until analytics connect (§19). */
export class AudienceRepo {
  constructor(private readonly db: DB) {}

  upsert(insight: AudienceInsight): AudienceInsightRow {
    const now = nowIso();
    const exists = this.db
      .select({ id: audienceInsights.id })
      .from(audienceInsights)
      .where(eq(audienceInsights.platform, insight.platform))
      .all();
    const values = {
      platform: insight.platform,
      data: JSON.stringify(insight),
      dataAvailable: insight.dataAvailable,
      notes: insight.notes,
      updatedAt: now,
    };
    if (exists.length > 0) {
      this.db.update(audienceInsights).set(values).where(eq(audienceInsights.id, exists[0]!.id)).run();
      return this.get(insight.platform)!;
    }
    const id = randomUUID();
    this.db.insert(audienceInsights).values({ id, ...values }).run();
    return this.get(insight.platform)!;
  }

  get(platform: string): AudienceInsightRow | null {
    const rows = this.db
      .select()
      .from(audienceInsights)
      .where(eq(audienceInsights.platform, platform))
      .all();
    return (rows[0] as AudienceInsightRow | undefined) ?? null;
  }

  list(): AudienceInsightRow[] {
    return this.db.select().from(audienceInsights).all() as AudienceInsightRow[];
  }
}

/** LLM execution log (§25, §50–§51) — prompt versioning + cost observability. */
export class LlmExecutionRepo {
  constructor(private readonly db: DB) {}

  record(rec: LlmExecutionRecord): LlmExecutionRow {
    const row = { id: randomUUID(), ...rec };
    this.db.insert(llmExecutions).values(row).run();
    return row as unknown as LlmExecutionRow;
  }

  list(limit = 100): LlmExecutionRow[] {
    return this.db
      .select()
      .from(llmExecutions)
      .orderBy(desc(llmExecutions.createdAt))
      .limit(limit)
      .all() as LlmExecutionRow[];
  }

  /** Cost/usage summary for the dashboard. */
  summary(): {
    total: number;
    successful: number;
    failed: number;
    byProvider: Record<string, number>;
    byTask: Record<string, number>;
    todayCount: number;
  } {
    const rows = this.db.select().from(llmExecutions).all() as LlmExecutionRow[];
    const today = new Date().toISOString().slice(0, 10);
    const byProvider: Record<string, number> = {};
    const byTask: Record<string, number> = {};
    let successful = 0;
    let todayCount = 0;
    for (const r of rows) {
      byProvider[r.provider] = (byProvider[r.provider] ?? 0) + 1;
      byTask[r.taskType] = (byTask[r.taskType] ?? 0) + 1;
      if (r.success) successful++;
      if (r.createdAt.slice(0, 10) === today) todayCount++;
    }
    return {
      total: rows.length,
      successful,
      failed: rows.length - successful,
      byProvider,
      byTask,
      todayCount,
    };
  }

  countToday(): number {
    const todayStart = `${new Date().toISOString().slice(0, 10)}T00:00:00`;
    return this.db
      .select({ id: llmExecutions.id })
      .from(llmExecutions)
      .where(and(gte(llmExecutions.createdAt, todayStart)))
      .all().length;
  }
}
