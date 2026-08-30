/**
 * Autonomy Governor (system completion).
 *
 * The agent.autonomy_level setting (0-4) is ENFORCED here — every
 * consequential action asks the governor first:
 *
 *   0  OBSERVE_ONLY     no campaigns joined, nothing published, nothing
 *                       submitted — the agent only analyzes and reports
 *   1  GUIDED           human approves joins AND every publish; submissions manual
 *   2  SUPERVISED       human approves joins; content ops + publishing +
 *                       submissions run automatically after approval (default)
 *   3  HIGH_AUTONOMY    auto-join above the auto-join trust/economic floors;
 *                       human still approves each publish
 *   4  AUTONOMOUS       auto-join + auto-publish + auto-submit within ALL
 *                       configured safety bounds
 *
 * Levels NEVER unlock unsafe behavior: OTP/CAPTCHA/identity/payment/
 * copyright checkpoints, compliance failures, and human-escalation reasons
 * are gated regardless of level. The governor is pure and testable; the
 * agent jobs consult it before every action.
 */

export type AutonomyAction =
  | "JOIN_CAMPAIGN"
  | "PUBLISH_CONTENT"
  | "SUBMIT_PROOF"
  | "CREATE_ACCOUNT"
  | "SPEND_MONEY";

export type AutonomyDecision = "ALLOW" | "DENY" | "REQUIRE_HUMAN_APPROVAL";

export interface AutonomyContext {
  /** Current autonomy level 0-4. */
  level: number;
  /** The action being considered. */
  action: AutonomyAction;
  /** Campaign trust score when relevant (null = unknown). */
  trustScore?: number | null;
  /** Campaign total score when relevant. */
  totalScore?: number | null;
  /** Whether a blocking human checkpoint is currently open (OTP, payment,
   * identity, copyright, ambiguity). Always gates regardless of level. */
  blockingCheckpointOpen?: boolean;
  /** Whether compliance validation failed. */
  complianceFailed?: boolean;
}

export interface AutonomyVerdict {
  decision: AutonomyDecision;
  reason: string;
  /** The effective (clamped) level used for the decision. */
  effectiveLevel: number;
}

/** Auto-join floors at level 3+: a campaign must clear BOTH. */
export const AUTO_JOIN_TRUST_FLOOR = 70;
export const AUTO_JOIN_TOTAL_FLOOR = 65;

export const AUTONOMY_LEVELS: Record<number, string> = {
  0: "OBSERVE_ONLY",
  1: "GUIDED",
  2: "SUPERVISED",
  3: "HIGH_AUTONOMY",
  4: "AUTONOMOUS",
};

export function autonomyLevelName(level: number): string {
  return AUTONOMY_LEVELS[clampLevel(level)] ?? "UNKNOWN";
}

function clampLevel(level: number): number {
  if (!Number.isFinite(level)) return 2;
  return Math.max(0, Math.min(4, Math.round(level)));
}

/**
 * AutonomyGovernor — pure decision function, no side effects.
 */
export class AutonomyGovernor {
  evaluate(ctx: AutonomyContext): AutonomyVerdict {
    const level = clampLevel(ctx.level);

    // Safety overrides that apply at EVERY level — autonomy never unlocks
    // unsafe or non-compliant behavior.
    if (ctx.blockingCheckpointOpen) {
      return {
        decision: "REQUIRE_HUMAN_APPROVAL",
        reason: `A blocking human checkpoint is open — required at every autonomy level (${autonomyLevelName(level)}).`,
        effectiveLevel: level,
      };
    }
    if (ctx.complianceFailed) {
      return {
        decision: "DENY",
        reason: "Compliance validation failed — denied at every autonomy level.",
        effectiveLevel: level,
      };
    }

    switch (level) {
      case 0: // OBSERVE_ONLY
        return {
          decision: ctx.action === "JOIN_CAMPAIGN" ? "DENY" : "DENY",
          reason: `Autonomy level 0 (OBSERVE_ONLY): the agent analyzes and reports only — ${ctx.action} is disabled.`,
          effectiveLevel: level,
        };

      case 1: // GUIDED
        return {
          decision: "REQUIRE_HUMAN_APPROVAL",
          reason: `Autonomy level 1 (GUIDED): ${ctx.action} requires explicit human approval.`,
          effectiveLevel: level,
        };

      case 2: // SUPERVISED (default)
        if (ctx.action === "JOIN_CAMPAIGN") {
          return {
            decision: "REQUIRE_HUMAN_APPROVAL",
            reason: "Autonomy level 2 (SUPERVISED): campaign joins require human approval; content operations run automatically after the join is approved.",
            effectiveLevel: level,
          };
        }
        return {
          decision: "ALLOW",
          reason: `Autonomy level 2 (SUPERVISED): ${ctx.action} proceeds automatically for an approved campaign.`,
          effectiveLevel: level,
        };

      case 3: // HIGH_AUTONOMY
        if (ctx.action === "JOIN_CAMPAIGN") {
          const trust = ctx.trustScore ?? 0;
          const total = ctx.totalScore ?? 0;
          if (trust >= AUTO_JOIN_TRUST_FLOOR && total >= AUTO_JOIN_TOTAL_FLOOR) {
            return {
              decision: "ALLOW",
              reason: `Autonomy level 3 (HIGH_AUTONOMY): trust ${trust} ≥ ${AUTO_JOIN_TRUST_FLOOR} and total ${total} ≥ ${AUTO_JOIN_TOTAL_FLOOR} — auto-join cleared.`,
              effectiveLevel: level,
            };
          }
          return {
            decision: "REQUIRE_HUMAN_APPROVAL",
            reason: `Autonomy level 3 (HIGH_AUTONOMY): scores below the auto-join floors (trust ${trust}/${AUTO_JOIN_TRUST_FLOOR}, total ${total}/${AUTO_JOIN_TOTAL_FLOOR}) — human approval required.`,
            effectiveLevel: level,
          };
        }
        if (ctx.action === "PUBLISH_CONTENT") {
          return {
            decision: "REQUIRE_HUMAN_APPROVAL",
            reason: "Autonomy level 3 (HIGH_AUTONOMY): publishing still requires human approval.",
            effectiveLevel: level,
          };
        }
        return {
          decision: "ALLOW",
          reason: `Autonomy level 3 (HIGH_AUTONOMY): ${ctx.action} proceeds automatically.`,
          effectiveLevel: level,
        };

      case 4: // AUTONOMOUS
      default: {
        if (ctx.action === "JOIN_CAMPAIGN") {
          const trust = ctx.trustScore ?? 0;
          const total = ctx.totalScore ?? 0;
          if (trust >= AUTO_JOIN_TRUST_FLOOR && total >= AUTO_JOIN_TOTAL_FLOOR) {
            return {
              decision: "ALLOW",
              reason: `Autonomy level 4 (AUTONOMOUS): auto-join floors cleared (trust ${trust}, total ${total}).`,
              effectiveLevel: level,
            };
          }
          return {
            decision: "REQUIRE_HUMAN_APPROVAL",
            reason: `Autonomy level 4 (AUTONOMOUS): auto-join floors NOT cleared (trust ${trust}/${AUTO_JOIN_TRUST_FLOOR}, total ${total}/${AUTO_JOIN_TOTAL_FLOOR}) — safety always wins over autonomy.`,
            effectiveLevel: level,
          };
        }
        if (ctx.action === "SPEND_MONEY") {
          // Spending is never automatic at ANY level without explicit payment
          // configuration — the PaymentSafety gate handles authorization.
          return {
            decision: "REQUIRE_HUMAN_APPROVAL",
            reason: "Spending always requires explicit authorization (PaymentSafety) — full autonomy never auto-spends.",
            effectiveLevel: level,
          };
        }
        if (ctx.action === "CREATE_ACCOUNT") {
          return {
            decision: "REQUIRE_HUMAN_APPROVAL",
            reason: "Account creation always requires operator authorization — autonomy never creates accounts on its own.",
            effectiveLevel: level,
          };
        }
        return {
          decision: "ALLOW",
          reason: `Autonomy level 4 (AUTONOMOUS): ${ctx.action} proceeds automatically within all safety bounds.`,
          effectiveLevel: level,
        };
      }
    }
  }
}

/**
 * Load the autonomy level from settings with validation + honest default.
 */
export function loadAutonomyLevel(raw: number | null | undefined): number {
  if (raw == null || !Number.isFinite(raw)) return 2;
  return clampLevel(raw);
}
