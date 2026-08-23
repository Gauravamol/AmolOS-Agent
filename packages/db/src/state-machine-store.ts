import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type {
  StateMachineStore,
  CampaignState,
  StateHistoryRecord,
} from "@amolos/core";
import { AppError } from "@amolos/core";
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import { campaigns, campaignStateHistory, agentEvents } from "./schema.js";

/**
 * Persistence adapter for the canonical state machine. All writes happen
 * inside the transaction the state-machine service opens, so concurrent
 * transitions are serialized by SQLite and validated against the current
 * stored state.
 *
 * NOTE: better-sqlite3 native transactions are SYNCHRONOUS — the callback
 * must not await. The store contract in @amolos/core is therefore sync;
 * callers may still `await` the (sync) transition() result harmlessly.
 */
export function createStateMachineStore(db: DB): StateMachineStore {
  return {
    getCampaignState(campaignId: string): CampaignState {
      const rows = db
        .select({ status: campaigns.status })
        .from(campaigns)
        .where(eq(campaigns.id, campaignId))
        .all();
      const row = rows[0];
      if (!row) {
        throw new AppError({
          code: "DATABASE_ERROR",
          message: `Campaign not found: ${campaignId}`,
          source: "state-machine",
        });
      }
      return row.status as CampaignState;
    },

    transaction<T>(fn: () => T): T {
      return db.transaction(fn);
    },

    updateCampaignState(campaignId: string, state: CampaignState): void {
      db.update(campaigns)
        .set({ status: state, updatedAt: nowIso() })
        .where(eq(campaigns.id, campaignId))
        .run();
    },

    insertStateHistory(record: StateHistoryRecord): void {
      db.insert(campaignStateHistory)
        .values({
          id: randomUUID(),
          campaignId: record.campaignId,
          fromState: record.fromState,
          toState: record.toState,
          transitionReason: record.transitionReason,
          actor: record.actor,
          correlationId: record.correlationId,
          createdAt: nowIso(),
        })
        .run();
    },

    insertAgentEvent(event: {
      eventType: string;
      campaignId: string;
      correlationId: string;
      actor: string;
      payload: Record<string, unknown>;
    }): void {
      db.insert(agentEvents)
        .values({
          id: randomUUID(),
          eventType: event.eventType,
          campaignId: event.campaignId,
          actor: event.actor,
          correlationId: event.correlationId,
          payload: JSON.stringify(event.payload),
          createdAt: nowIso(),
        })
        .run();
    },
  };
}
