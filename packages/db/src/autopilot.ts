import { randomUUID } from "node:crypto";
import { desc, eq, inArray, and, gte, sql } from "drizzle-orm";
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import { autopilotRuns, autopilotLessons } from "./schema.js";

/** Lifecycle states of an autopilot run. */
export const AUTOPILOT_RUN_STATES = [
  "PENDING",
  "RUNNING",
  "CANCEL_REQUESTED",
  "AWAITING_HUMAN",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
] as const;
export type AutopilotRunState = (typeof AUTOPILOT_RUN_STATES)[number];

/** Lesson categories — one per pipeline area that can teach the agent something. */
export const AUTOPILOT_LESSON_CATEGORIES = [
  "CAMPAIGN_SELECTION",
  "JOIN",
  "REQUIREMENTS",
  "CONTENT",
  "PUBLISHING",
  "SUBMISSION",
  "OPERATIONS",
] as const;
export type AutopilotLessonCategory = (typeof AUTOPILOT_LESSON_CATEGORIES)[number];

export interface AutopilotRunRow {
  id: string;
  status: string;
  trigger: string;
  correlationId: string;
  campaignId: string | null;
  currentStage: string | null;
  stages: string;
  context: string;
  summary: string | null;
  error: string | null;
  taskId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AutopilotLessonRow {
  id: string;
  runId: string | null;
  category: string;
  lesson: string;
  detail: string | null;
  sourceUrl: string | null;
  timesApplied: number;
  createdAt: string;
}

export class AutopilotRepo {
  constructor(private readonly db: DB) {}

  createRun(input: { trigger: string; correlationId: string; taskId?: string | null }): AutopilotRunRow {
    const now = nowIso();
    const row: AutopilotRunRow = {
      id: randomUUID(),
      status: "PENDING",
      trigger: input.trigger,
      correlationId: input.correlationId,
      campaignId: null,
      currentStage: null,
      stages: "[]",
      context: "{}",
      summary: null,
      error: null,
      taskId: input.taskId ?? null,
      startedAt: null,
      finishedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.db.insert(autopilotRuns).values(row).run();
    return row;
  }

  get(id: string): AutopilotRunRow | null {
    const rows = this.db.select().from(autopilotRuns).where(eq(autopilotRuns.id, id)).all();
    return (rows[0] as AutopilotRunRow | undefined) ?? null;
  }

  latest(): AutopilotRunRow | null {
    const rows = this.db.select().from(autopilotRuns).orderBy(desc(autopilotRuns.createdAt)).limit(1).all();
    return (rows[0] as AutopilotRunRow | undefined) ?? null;
  }

  recent(limit = 20): AutopilotRunRow[] {
    return this.db
      .select()
      .from(autopilotRuns)
      .orderBy(desc(autopilotRuns.createdAt))
      .limit(limit)
      .all() as AutopilotRunRow[];
  }

  /** Is any run still live (pending or executing)? Used to block double starts. */
  hasActiveRun(): boolean {
    const rows = this.db
      .select({ id: autopilotRuns.id })
      .from(autopilotRuns)
      .where(inArray(autopilotRuns.status, ["PENDING", "RUNNING", "CANCEL_REQUESTED"]))
      .all();
    return rows.length > 0;
  }

  patch(id: string, patch: Partial<Omit<AutopilotRunRow, "id" | "createdAt">>): void {
    if (Object.keys(patch).length === 0) return;
    this.db
      .update(autopilotRuns)
      .set({ ...patch, updatedAt: nowIso() })
      .where(eq(autopilotRuns.id, id))
      .run();
  }

  /** Operator requests cancellation; the conductor honors it between stages. */
  requestCancel(id: string): boolean {
    const run = this.get(id);
    if (!run) return false;
    if (run.status === "RUNNING") {
      this.patch(id, { status: "CANCEL_REQUESTED" });
      return true;
    }
    if (run.status === "PENDING") {
      // No conductor owns it yet — safe to cancel directly.
      this.patch(id, { status: "CANCELLED", finishedAt: nowIso(), summary: "Cancelled before the agent picked it up." });
      return true;
    }
    return false;
  }

  /** Mark runs stranded RUNNING by a process crash as FAILED (resumable). */
  failStaleRunning(reason: string): number {
    const rows = this.db
      .update(autopilotRuns)
      .set({ status: "FAILED", error: reason, finishedAt: nowIso(), updatedAt: nowIso() })
      .where(eq(autopilotRuns.status, "RUNNING"))
      .run();
    return rows.changes;
  }

  // ---- Lessons (append-only; the agent's mistake memory) ----

  appendLesson(input: {
    runId?: string | null;
    category: AutopilotLessonCategory;
    lesson: string;
    detail?: Record<string, unknown> | null;
    sourceUrl?: string | null;
  }): AutopilotLessonRow {
    const now = nowIso();
    const row: AutopilotLessonRow = {
      id: randomUUID(),
      runId: input.runId ?? null,
      category: input.category,
      lesson: input.lesson,
      detail: input.detail ? JSON.stringify(input.detail) : null,
      sourceUrl: input.sourceUrl ?? null,
      timesApplied: 0,
      createdAt: now,
    };
    this.db.insert(autopilotLessons).values(row).run();
    return row;
  }

  listLessons(limit = 50): AutopilotLessonRow[] {
    return this.db
      .select()
      .from(autopilotLessons)
      .orderBy(desc(autopilotLessons.createdAt))
      .limit(limit)
      .all() as AutopilotLessonRow[];
  }

  /** Recent lessons about a specific campaign source URL (selection memory). */
  lessonsForSource(sourceUrl: string, sinceDays = 30): AutopilotLessonRow[] {
    const since = new Date(Date.now() - sinceDays * 86_400_000).toISOString();
    return this.db
      .select()
      .from(autopilotLessons)
      .where(and(eq(autopilotLessons.sourceUrl, sourceUrl), gte(autopilotLessons.createdAt, since)))
      .all() as AutopilotLessonRow[];
  }

  /** Record that a lesson influenced a decision (learning is observable). */
  lessonApplied(id: string): void {
    this.db
      .update(autopilotLessons)
      .set({ timesApplied: sql`${autopilotLessons.timesApplied} + 1` })
      .where(eq(autopilotLessons.id, id))
      .run();
  }
}
