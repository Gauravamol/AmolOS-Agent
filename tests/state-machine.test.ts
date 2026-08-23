import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  CAMPAIGN_STATES,
  CAMPAIGN_TRANSITIONS,
  StateMachineService,
  IllegalTransitionError,
  isLegalTransition,
  TERMINAL_STATES,
  type StateMachineStore,
  type CampaignState,
} from "@amolos/core";
import { makeTestDb, type TestDb } from "./helpers.js";

/** In-memory store to verify the service contract independently of SQLite. */
function memoryStore(initial: CampaignState): StateMachineStore & { state: CampaignState; history: unknown[] } {
  return {
    state: initial,
    history: [],
    getCampaignState() {
      return this.state;
    },
    transaction<T>(fn: () => T): T {
      return fn();
    },
    updateCampaignState(_id: string, state: CampaignState) {
      this.state = state;
    },
    insertStateHistory(record: unknown) {
      this.history.push(record);
    },
    insertAgentEvent(event: unknown) {
      this.history.push(`event:${JSON.stringify(event)}`);
    },
  } as StateMachineStore & { state: CampaignState; history: unknown[] };
}

describe("campaign state machine definition", () => {
  it("has a transition entry for every state", () => {
    for (const state of CAMPAIGN_STATES) {
      expect(CAMPAIGN_TRANSITIONS[state]).toBeDefined();
    }
  });

  it("terminal states have no outgoing transitions", () => {
    for (const state of TERMINAL_STATES) {
      expect(CAMPAIGN_TRANSITIONS[state]).toHaveLength(0);
      expect(isLegalTransition(state, "ANALYZING")).toBe(false);
    }
  });

  it("accepts the canonical happy path", () => {
    const path: CampaignState[] = [
      "DISCOVERED",
      "ANALYZING",
      "CANDIDATE",
      "APPROVED",
      "JOINING",
      "ACTIVE",
      "CONTENT_PLANNING",
      "CONTENT_CREATING",
      "COMPLIANCE_REVIEW",
      "READY_TO_PUBLISH",
      "PUBLISHED",
      "SUBMITTED",
      "UNDER_REVIEW",
      "EARNING",
      "COMPLETED",
    ];
    for (let i = 0; i < path.length - 1; i++) {
      expect(isLegalTransition(path[i]!, path[i + 1]!)).toBe(true);
    }
  });
});

describe("StateMachineService", () => {
  it("applies a legal transition and records history + event", async () => {
    const store = memoryStore("DISCOVERED");
    const service = new StateMachineService(store);
    const applied = await service.transition("c1", "ANALYZING", {
      actor: "test",
      reason: "normalize",
      correlationId: "corr-1",
    });
    expect(applied.fromState).toBe("DISCOVERED");
    expect(applied.toState).toBe("ANALYZING");
    expect(store.state).toBe("ANALYZING");
    expect(store.history).toHaveLength(2); // history record + agent event
  });

  it("rejects an illegal transition without mutating state", () => {
    const store = memoryStore("DISCOVERED");
    const service = new StateMachineService(store);
    expect(() =>
      service.transition("c1", "PUBLISHED", { actor: "test", reason: "skip ahead", correlationId: "corr-1" }),
    ).toThrow(IllegalTransitionError);
    expect(store.state).toBe("DISCOVERED");
    expect(store.history).toHaveLength(0);
  });

  it("rejects transitions out of terminal states", () => {
    const store = memoryStore("COMPLETED");
    const service = new StateMachineService(store);
    expect(() =>
      service.transition("c1", "ANALYZING", { actor: "test", reason: "zombie", correlationId: "corr-1" }),
    ).toThrow(IllegalTransitionError);
  });
});

describe("state machine against SQLite (atomic persistence)", () => {
  let db: TestDb;
  beforeEach(() => {
    db = makeTestDb();
  });
  afterEach(() => {
    db.cleanup();
  });

  it("persists transition + history + event atomically", async () => {
    const campaign = db.repos.campaigns.create(
      { source: "manual", name: "Atomic Test", platforms: ["youtube"] },
      "tester",
    );
    await db.repos.stateMachine.transition(campaign.id, "ANALYZING", {
      actor: "test",
      reason: "pipeline stage 1",
      correlationId: campaign.correlationId,
    });
    const updated = db.repos.campaigns.getById(campaign.id);
    expect(updated?.status).toBe("ANALYZING");
    const history = db.repos.campaigns.getHistory(campaign.id);
    expect(history).toHaveLength(2); // creation + transition
    expect(history[1]?.toState).toBe("ANALYZING");
    const events = db.repos.events.listEvents(campaign.correlationId);
    expect(events.some((e) => e.eventType === "CAMPAIGN_STATE_CHANGED")).toBe(true);
  });

  it("rolls back everything when a transition is illegal", () => {
    const campaign = db.repos.campaigns.create(
      { source: "manual", name: "Rollback Test", platforms: ["youtube"] },
      "tester",
    );
    expect(() =>
      db.repos.stateMachine.transition(campaign.id, "EARNING", {
        actor: "test",
        reason: "impossible jump",
        correlationId: campaign.correlationId,
      }),
    ).toThrow();
    const after = db.repos.campaigns.getById(campaign.id);
    expect(after?.status).toBe("DISCOVERED"); // unchanged
    const history = db.repos.campaigns.getHistory(campaign.id);
    expect(history).toHaveLength(1); // creation only
  });
});
