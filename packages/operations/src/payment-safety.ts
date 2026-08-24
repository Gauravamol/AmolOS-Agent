/**
 * Payment Safety (Phase 5 addendum §22).
 *
 * The agent NEVER assumes payment authorization. If a payment is required
 * (paid provider, paid account, paid asset, paid verification), the agent
 * surfaces a HUMAN_ACTION_REQUIRED checkpoint UNLESS the operator has
 * explicitly configured an approved payment mechanism with a spending
 * limit and an allowed provider list.
 *
 * The agent never makes hidden purchases. Every payment request is logged
 * and surfaced to the operator before any money is spent.
 */

export type PaymentDecision =
  | "AUTHORIZED"
  | "HUMAN_ACTION_REQUIRED"
  | "REFUSED";

export interface PaymentSafetyConfig {
  /** Whether the operator has explicitly enabled spending. Default false. */
  spendingEnabled?: boolean;
  /** Maximum spend per single transaction, in cents (USD). 0 = no limit set. */
  singleTransactionLimitCents?: number;
  /** Maximum daily spend in cents. 0 = no limit set. */
  dailyLimitCents?: number;
  /** Allowed provider names (e.g. ["openai", "elevenlabs"]). */
  allowedProviders?: string[];
  /** Current daily spend total in cents (tracked by the caller). */
  currentDailySpendCents?: number;
}

export interface PaymentRequest {
  /** Provider name requesting payment. */
  provider: string;
  /** Amount in cents (USD). */
  amountCents: number;
  /** What the payment is for. */
  purpose: string;
  /** Correlation id for audit. */
  correlationId: string;
  /** Campaign id (optional, for campaign-attributed spend). */
  campaignId?: string | null;
}

export interface PaymentDecisionResult {
  decision: PaymentDecision;
  reason: string;
  /** Whether the request would exceed the configured daily limit. */
  exceedsDailyLimit: boolean;
  /** Whether the request would exceed the configured single-transaction limit. */
  exceedsSingleTransactionLimit: boolean;
  /** Whether the provider is on the allow-list. */
  providerAllowed: boolean;
  /** Audit-ready summary of the request. */
  auditSummary: {
    provider: string;
    amountCents: number;
    purpose: string;
    timestamp: string;
    correlationId: string;
    campaignId: string | null;
  };
}

/**
 * PaymentSafety.
 *
 * Pure function — no side effects. The caller is responsible for
 * persisting the audit summary and surfacing the HUMAN_ACTION_REQUIRED
 * checkpoint through the HumanEscalationEngine.
 */
export class PaymentSafety {
  constructor(private readonly config: PaymentSafetyConfig = {}) {}

  evaluate(req: PaymentRequest): PaymentDecisionResult {
    const providerAllowed = !this.config.allowedProviders || this.config.allowedProviders.length === 0
      ? false
      : this.config.allowedProviders.includes(req.provider);
    const exceedsSingleTransactionLimit = this.config.singleTransactionLimitCents
      ? req.amountCents > this.config.singleTransactionLimitCents
      : false;
    const exceedsDailyLimit = this.config.dailyLimitCents
      ? (this.config.currentDailySpendCents ?? 0) + req.amountCents > this.config.dailyLimitCents
      : false;

    let decision: PaymentDecision = "HUMAN_ACTION_REQUIRED";
    let reason = "Default: spending not explicitly authorized.";

    if (!this.config.spendingEnabled) {
      decision = "HUMAN_ACTION_REQUIRED";
      reason = "Spending not enabled — operator must approve this payment.";
    } else if (!providerAllowed) {
      decision = "REFUSED";
      reason = `Provider "${req.provider}" not on the allowed-providers list.`;
    } else if (exceedsSingleTransactionLimit) {
      decision = "HUMAN_ACTION_REQUIRED";
      reason = `Amount ${req.amountCents}c exceeds single-transaction limit ${this.config.singleTransactionLimitCents}c.`;
    } else if (exceedsDailyLimit) {
      decision = "HUMAN_ACTION_REQUIRED";
      reason = `Daily limit ${this.config.dailyLimitCents}c would be exceeded (current ${this.config.currentDailySpendCents ?? 0}c + ${req.amountCents}c).`;
    } else {
      decision = "AUTHORIZED";
      reason = `Authorized within limits (provider=${req.provider}, amount=${req.amountCents}c).`;
    }

    return {
      decision,
      reason,
      exceedsDailyLimit,
      exceedsSingleTransactionLimit,
      providerAllowed,
      auditSummary: {
        provider: req.provider,
        amountCents: req.amountCents,
        purpose: req.purpose,
        timestamp: new Date().toISOString(),
        correlationId: req.correlationId,
        campaignId: req.campaignId ?? null,
      },
    };
  }

  /** Whether the safety configuration has any spending power at all. */
  isSpendingConfigured(): boolean {
    return !!this.config.spendingEnabled && !!this.config.allowedProviders && this.config.allowedProviders.length > 0;
  }
}
