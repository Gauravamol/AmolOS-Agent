import { randomUUID } from "node:crypto";
import { and, eq, inArray, lte, sql } from "drizzle-orm";
// Task state literals are validated against the shared TASK_STATES constant in @amolos/core.
import type { DbHandle, DB } from "./client.js";
import { nowIso } from "./client.js";
import { agentTasks } from "./schema.js";

export interface NewTask {
  jobType: string;
  payload?: Record<string, unknown>;
  idempotencyKey?: string;
  correlationId: string;
  campaignId?: string;
  nextRunAt?: string;
  maxAttempts?: number;
}

export interface TaskRow {
  id: string;
  jobType: string;
  state: string;
  idempotencyKey: string | null;
  payload: string | null;
  result: string | null;
  error: string | null;
  attempts: number;
  maxAttempts: number;
  correlationId: string;
  campaignId: string | null;
  nextRunAt: string;
  claimedAt: string | null;
  claimedBy: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export class TaskRepository {
  constructor(private readonly handle: DbHandle) {}

  private get db(): DB {
    return this.handle.db;
  }

  /**
   * Atomically claim ONE due PENDING task. The claim is a single
   * conditional UPDATE ... RETURNING, so two concurrent workers can
   * never claim the same task and restarts never lose pending work.
   * Uses the query builder so RETURNING rows are mapped to camelCase
   * (raw SQL RETURNING yields snake_case column names).
   */
  claimNextDueTask(workerId: string): TaskRow | null {
    const now = nowIso();
    const rows = this.db
      .update(agentTasks)
      .set({
        state: "CLAIMED",
        claimedAt: now,
        claimedBy: workerId,
        attempts: sql`${agentTasks.attempts} + 1`,
        updatedAt: now,
      })
      .where(
        sql`${agentTasks.id} = (
          SELECT id FROM agent_tasks
          WHERE state = 'PENDING' AND next_run_at <= ${now}
          ORDER BY next_run_at
          LIMIT 1
        )`,
      )
      .returning()
      .all();
    return (rows[0] as TaskRow | undefined) ?? null;
  }

  /** Mark claimed task as RUNNING. */
  markRunning(taskId: string): void {
    this.db
      .update(agentTasks)
      .set({ state: "RUNNING", startedAt: nowIso(), updatedAt: nowIso() })
      .where(eq(agentTasks.id, taskId))
      .run();
  }

  markSucceeded(taskId: string, result: Record<string, unknown>): void {
    this.db
      .update(agentTasks)
      .set({
        state: "SUCCEEDED",
        result: JSON.stringify(result),
        finishedAt: nowIso(),
        updatedAt: nowIso(),
        error: null,
      })
      .where(eq(agentTasks.id, taskId))
      .run();
  }

  markFailed(taskId: string, error: unknown, retryable: boolean, attempts: number, maxAttempts: number): void {
    const now = nowIso();
    const canRetry = retryable && attempts < maxAttempts;
    const backoffMs = Math.min(60000, 1000 * 2 ** attempts);
    this.db
      .update(agentTasks)
      .set({
        state: canRetry ? "RETRY_WAIT" : "FAILED",
        error: JSON.stringify(error),
        finishedAt: canRetry ? null : now,
        nextRunAt: canRetry ? new Date(Date.now() + backoffMs).toISOString() : now,
        updatedAt: now,
      })
      .where(eq(agentTasks.id, taskId))
      .run();
    if (canRetry) {
      this.db
        .update(agentTasks)
        .set({ state: "PENDING", updatedAt: nowIso() })
        .where(eq(agentTasks.id, taskId))
        .run();
    }
  }

  cancel(taskId: string): void {
    this.db
      .update(agentTasks)
      .set({ state: "CANCELLED", finishedAt: nowIso(), updatedAt: nowIso() })
      .where(eq(agentTasks.id, taskId))
      .run();
  }

  /** Recover tasks stuck in CLAIMED/RUNNING after a process crash (restart recovery). */
  recoverStaleTasks(staleAfterMs = 5 * 60_000): number {
    const cutoff = new Date(Date.now() - staleAfterMs).toISOString();
    const res = this.db
      .update(agentTasks)
      .set({ state: "PENDING", claimedBy: null, claimedAt: null, updatedAt: nowIso() })
      .where(
        and(
          inArray(agentTasks.state, ["CLAIMED", "RUNNING"]),
          lte(agentTasks.claimedAt, cutoff),
        ),
      )
      .run();
    return res.changes;
  }

  /** Enqueue a task; if the idempotency key already exists, returns the existing task. */
  async enqueue(task: NewTask): Promise<TaskRow> {
    if (task.idempotencyKey) {
      const existing = this.db
        .select()
        .from(agentTasks)
        .where(eq(agentTasks.idempotencyKey, task.idempotencyKey))
        .all();
      const found = existing[0] as TaskRow | undefined;
      if (found) return found;
    }
    const now = nowIso();
    const row = {
      id: randomUUID(),
      jobType: task.jobType,
      state: "PENDING" as const,
      idempotencyKey: task.idempotencyKey ?? null,
      payload: task.payload ? JSON.stringify(task.payload) : null,
      correlationId: task.correlationId,
      campaignId: task.campaignId ?? null,
      nextRunAt: task.nextRunAt ?? now,
      maxAttempts: task.maxAttempts ?? 5,
      createdAt: now,
      updatedAt: now,
    };
    this.db.insert(agentTasks).values(row).run();
    return row as unknown as TaskRow;
  }

  getById(taskId: string): TaskRow | null {
    const rows = this.db.select().from(agentTasks).where(eq(agentTasks.id, taskId)).all();
    return (rows[0] as TaskRow | undefined) ?? null;
  }

  listRecent(limit = 50): TaskRow[] {
    return this.db
      .select()
      .from(agentTasks)
      .orderBy(sql`created_at DESC`)
      .limit(limit)
      .all() as TaskRow[];
  }

  countByState(): Record<string, number> {
    const rows = this.handle.raw
      .prepare(`SELECT state, COUNT(*) AS n FROM agent_tasks GROUP BY state`)
      .all() as Array<{ state: string; n: number }>;
    const out: Record<string, number> = {};
    for (const r of rows) out[r.state] = r.n;
    return out;
  }
}
