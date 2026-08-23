/**
 * Canonical campaign state machine (spec §16).
 *
 * The transition graph is defined here and ONLY here. Agents may request
 * transitions; only the state-machine service applies them, atomically via
 * a store transaction: validate → persist state → persist history → emit
 * AgentEvent. Invalid transitions never mutate state.
 */

export const CAMPAIGN_STATES = [
  "DISCOVERED",
  "ANALYZING",
  "ELIGIBILITY_CHECK",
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
  "EXPIRED",
  "REJECTED",
  "PAUSED",
  "FAILED",
] as const;

export type CampaignState = (typeof CAMPAIGN_STATES)[number];

export const TERMINAL_STATES: ReadonlySet<CampaignState> = new Set([
  "COMPLETED",
  "EXPIRED",
  "REJECTED",
  "FAILED",
]);

export const CAMPAIGN_TRANSITIONS: Readonly<Record<CampaignState, readonly CampaignState[]>> = {
  DISCOVERED: ["ANALYZING", "EXPIRED", "FAILED"],
  ANALYZING: ["ELIGIBILITY_CHECK", "CANDIDATE", "FAILED", "PAUSED"],
  ELIGIBILITY_CHECK: ["CANDIDATE", "ANALYZING", "FAILED", "PAUSED"],
  CANDIDATE: ["APPROVED", "ANALYZING", "FAILED", "PAUSED"],
  APPROVED: ["JOINING", "CANDIDATE", "FAILED", "PAUSED"],
  JOINING: ["ACTIVE", "APPROVED", "FAILED", "PAUSED"],
  ACTIVE: ["CONTENT_PLANNING", "PAUSED", "EXPIRED", "FAILED", "COMPLETED"],
  CONTENT_PLANNING: ["CONTENT_CREATING", "ACTIVE", "PAUSED", "FAILED"],
  CONTENT_CREATING: ["COMPLIANCE_REVIEW", "CONTENT_PLANNING", "PAUSED", "FAILED"],
  COMPLIANCE_REVIEW: ["READY_TO_PUBLISH", "CONTENT_CREATING", "PAUSED", "FAILED"],
  READY_TO_PUBLISH: ["PUBLISHED", "COMPLIANCE_REVIEW", "PAUSED", "FAILED"],
  PUBLISHED: ["SUBMITTED", "PAUSED", "FAILED"],
  SUBMITTED: ["UNDER_REVIEW", "PAUSED", "FAILED"],
  UNDER_REVIEW: ["EARNING", "REJECTED", "SUBMITTED", "PAUSED", "EXPIRED"],
  EARNING: ["COMPLETED", "EXPIRED", "PAUSED", "FAILED"],
  PAUSED: [
    "ANALYZING",
    "CANDIDATE",
    "ACTIVE",
    "CONTENT_PLANNING",
    "CONTENT_CREATING",
    "COMPLIANCE_REVIEW",
    "READY_TO_PUBLISH",
    "PUBLISHED",
    "SUBMITTED",
    "EXPIRED",
    "FAILED",
    "COMPLETED",
  ],
  COMPLETED: [],
  EXPIRED: [],
  REJECTED: [],
  FAILED: [],
};

export function isLegalTransition(from: CampaignState, to: CampaignState): boolean {
  const allowed = CAMPAIGN_TRANSITIONS[from];
  return allowed !== undefined && allowed.includes(to);
}

export interface StateTransitionContext {
  /** Who or what requested the transition (agent id, user, system). */
  actor: string;
  /** Human-readable reason; every applied transition must be explainable. */
  reason: string;
  correlationId: string;
}

export interface StateHistoryRecord {
  campaignId: string;
  fromState: CampaignState | null;
  toState: CampaignState;
  transitionReason: string;
  actor: string;
  correlationId: string;
}

export interface AppliedTransition {
  campaignId: string;
  fromState: CampaignState;
  toState: CampaignState;
  history: StateHistoryRecord;
}

/**
 * Persistence contract the state-machine service needs. Implemented by
 * packages/db inside a single SQLite transaction so concurrent transition
 * attempts are serialized and validated against the *current* stored state.
 *
 * The contract is synchronous by design: better-sqlite3 transactions must
 * not span awaits. transition() still returns synchronously; callers that
 * `await` it are unaffected.
 */
export interface StateMachineStore {
  /** Current state of the campaign; throws if not found. */
  getCampaignState(campaignId: string): CampaignState;
  /** Run fn atomically; if it throws, roll back all writes. */
  transaction<T>(fn: () => T): T;
  updateCampaignState(campaignId: string, state: CampaignState): void;
  insertStateHistory(record: StateHistoryRecord): void;
  insertAgentEvent(event: {
    eventType: string;
    campaignId: string;
    correlationId: string;
    actor: string;
    payload: Record<string, unknown>;
  }): void;
}

export class IllegalTransitionError extends Error {
  constructor(
    readonly fromState: CampaignState,
    readonly toState: CampaignState,
  ) {
    super(`Illegal campaign state transition: ${fromState} -> ${toState}`);
    this.name = "IllegalTransitionError";
  }
}

export class StateMachineService {
  constructor(private readonly store: StateMachineStore) {}

  transition(
    campaignId: string,
    toState: CampaignState,
    ctx: StateTransitionContext,
  ): AppliedTransition {
    return this.store.transaction(() => {
      const fromState = this.store.getCampaignState(campaignId);
      if (TERMINAL_STATES.has(fromState)) {
        throw new IllegalTransitionError(fromState, toState);
      }
      if (!isLegalTransition(fromState, toState)) {
        throw new IllegalTransitionError(fromState, toState);
      }
      this.store.updateCampaignState(campaignId, toState);
      const history: StateHistoryRecord = {
        campaignId,
        fromState,
        toState,
        transitionReason: ctx.reason,
        actor: ctx.actor,
        correlationId: ctx.correlationId,
      };
      this.store.insertStateHistory(history);
      this.store.insertAgentEvent({
        eventType: "CAMPAIGN_STATE_CHANGED",
        campaignId,
        correlationId: ctx.correlationId,
        actor: ctx.actor,
        payload: { from: fromState, to: toState, reason: ctx.reason },
      });
      return { campaignId, fromState, toState, history };
    });
  }
}
