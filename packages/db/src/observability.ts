import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { AppError } from "@amolos/core";
import { redact } from "@amolos/security";
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import { agentEvents, errorLogs, auditLogs } from "./schema.js";

/** Structured event/error/audit logging (spec §36). */
export class ObservabilityRepo {
  constructor(private readonly db: DB) {}

  emitEvent(input: {
    eventType: string;
    actor: string;
    correlationId: string;
    campaignId?: string | null;
    taskId?: string | null;
    payload?: Record<string, unknown>;
  }): void {
    this.db
      .insert(agentEvents)
      .values({
        id: randomUUID(),
        eventType: input.eventType,
        actor: input.actor,
        correlationId: input.correlationId,
        campaignId: input.campaignId ?? null,
        taskId: input.taskId ?? null,
        payload: JSON.stringify(redact(input.payload ?? {})),
        createdAt: nowIso(),
      })
      .run();
  }

  logError(err: unknown, source: string, correlationId?: string): void {
    const appErr = err instanceof AppError ? err : null;
    const message = err instanceof Error ? err.message : String(err);
    this.db
      .insert(errorLogs)
      .values({
        id: randomUUID(),
        code: appErr?.code ?? "UNKNOWN_ERROR",
        message: message.slice(0, 2000),
        retryable: appErr?.retryable ?? false,
        severity: appErr?.severity ?? "high",
        source,
        correlationId: appErr?.correlationId ?? correlationId ?? null,
        details: appErr?.details ? JSON.stringify(redact(appErr.details)) : null,
        createdAt: nowIso(),
      })
      .run();
  }

  audit(input: {
    action: string;
    actor: string;
    targetType?: string;
    targetId?: string;
    correlationId?: string;
    details?: Record<string, unknown>;
  }): void {
    this.db
      .insert(auditLogs)
      .values({
        id: randomUUID(),
        action: input.action,
        actor: input.actor,
        targetType: input.targetType ?? null,
        targetId: input.targetId ?? null,
        correlationId: input.correlationId ?? null,
        details: input.details ? JSON.stringify(redact(input.details)) : null,
        createdAt: nowIso(),
      })
      .run();
  }

  listEvents(correlationId: string) {
    return this.db
      .select()
      .from(agentEvents)
      .where(eq(agentEvents.correlationId, correlationId))
      .orderBy(agentEvents.createdAt)
      .all();
  }

  /** All events for one campaign across every correlation (full trace). */
  listEventsForCampaign(campaignId: string) {
    return this.db
      .select()
      .from(agentEvents)
      .where(eq(agentEvents.campaignId, campaignId))
      .orderBy(agentEvents.createdAt)
      .all();
  }

  listRecentErrors(limit = 50) {
    return this.db.select().from(errorLogs).orderBy(desc(errorLogs.createdAt)).limit(limit).all();
  }

  listRecentEvents(limit = 50) {
    return this.db.select().from(agentEvents).orderBy(desc(agentEvents.createdAt)).limit(limit).all();
  }

  listRecentAudit(limit = 50) {
    return this.db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(limit).all();
  }
}

export { redact };
