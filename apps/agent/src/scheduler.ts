import { randomUUID } from "node:crypto";
import type { Repos } from "@amolos/db";
import { toAppError } from "@amolos/core";
import type { JobHandler } from "./jobs.js";

/**
 * Persistent scheduler + worker (spec §33).
 *
 * All state lives in the agent_tasks table:
 *   PENDING -> CLAIMED (atomic SQL claim) -> RUNNING -> SUCCEEDED | FAILED
 *                                             | back to PENDING (RETRY_WAIT)
 * A process restart never loses pending work; stale CLAIMED/RUNNING tasks
 * are recovered on startup.
 */
export class Scheduler {
  private running = false;
  private timer?: ReturnType<typeof setInterval>;
  readonly workerId: string;

  constructor(
    private readonly repos: Repos,
    private readonly handlers: Record<string, JobHandler>,
    options: { workerId?: string } = {},
  ) {
    this.workerId = options.workerId ?? `worker-${randomUUID().slice(0, 8)}`;
  }

  /** Recover tasks stranded by a previous process crash. */
  startupRecovery(): number {
    return this.repos.tasks.recoverStaleTasks();
  }

  start(tickIntervalMs = 2000, options: { keepAlive?: boolean } = {}): void {
    if (this.running) return;
    this.running = true;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), tickIntervalMs);
    // Autopilot heartbeat: a fresh timestamp every tick so the dashboard can
    // tell whether an agent worker is actually executing jobs (agent online).
    this.heartbeat();
    // The agent is a persistent worker by design (spec §33): the tick timer
    // keeps the process alive unless a caller opts out (e.g. short-lived runs).
    if (options.keepAlive === false) this.timer.unref?.();
  }

  /** Write the liveness heartbeat setting (throttled to ~5s). */
  private lastHeartbeat = 0;
  private heartbeat(): void {
    const now = Date.now();
    if (now - this.lastHeartbeat < 5_000) return;
    this.lastHeartbeat = now;
    try {
      this.repos.settings.set("agent.heartbeat", new Date().toISOString(), this.workerId);
    } catch {
      // Heartbeat is best-effort — never break the worker loop over it.
    }
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
  }

  /** One scheduler pass: claim one due task and execute it to completion. */
  async tick(): Promise<{ claimed: number; executed: number }> {
    this.heartbeat();
    let claimed = 0;
    let executed = 0;
    for (let i = 0; i < 10; i++) {
      const task = this.repos.tasks.claimNextDueTask(this.workerId);
      if (!task) break;
      claimed++;
      await this.execute(task);
      executed++;
    }
    return { claimed, executed };
  }

  private async execute(task: Parameters<JobHandler>[0]["task"]): Promise<void> {
    const handler = this.handlers[task.jobType];
    this.repos.tasks.markRunning(task.id);
    this.repos.events.emitEvent({
      eventType: "TASK_STARTED",
      actor: this.workerId,
      correlationId: task.correlationId,
      taskId: task.id,
      campaignId: task.campaignId,
      payload: { jobType: task.jobType, attempt: task.attempts },
    });
    try {
      if (!handler) {
        throw toAppError(
          new Error(`No handler registered for job type '${task.jobType}'`),
          "agent.scheduler",
          task.correlationId,
        );
      }
      const payload = task.payload ? (JSON.parse(task.payload) as Record<string, unknown>) : {};
      const result = await handler({ repos: this.repos, task, payload });
      this.repos.tasks.markSucceeded(task.id, result);
      this.repos.events.emitEvent({
        eventType: "TASK_SUCCEEDED",
        actor: this.workerId,
        correlationId: task.correlationId,
        taskId: task.id,
        campaignId: task.campaignId,
        payload: { jobType: task.jobType },
      });
    } catch (err) {
      const appErr = toAppError(err, "agent.scheduler", task.correlationId);
      this.repos.tasks.markFailed(
        task.id,
        appErr.toJSON(),
        appErr.retryable,
        task.attempts,
        task.maxAttempts,
      );
      this.repos.events.logError(appErr, "agent.scheduler", task.correlationId);
      this.repos.events.emitEvent({
        eventType: "TASK_FAILED",
        actor: this.workerId,
        correlationId: task.correlationId,
        taskId: task.id,
        campaignId: task.campaignId,
        payload: { jobType: task.jobType, code: appErr.code, retryable: appErr.retryable },
      });
    }
  }
}
