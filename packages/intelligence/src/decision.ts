import type { CampaignScoreResult, ScoringThresholds } from "./scoring.js";

/**
 * JOIN / SKIP / REVIEW decision engine.
 *
 *   JOIN   — strong economics + trust, no hard risk flags, enough confidence:
 *            the campaign moves ANALYZING -> CANDIDATE and waits for human
 *            approval (autonomy level 2).
 *   SKIP   — clearly not worth it (weak total, low trust, or hard risk
 *            flags): the campaign is parked (PAUSED) with a recorded SKIP.
 *   REVIEW — everything in between, or low confidence: the campaign stays
 *            in ANALYZING and a human decides.
 */

export type CampaignDecision = "JOIN" | "SKIP" | "REVIEW";

export interface DecisionResult {
  decision: CampaignDecision;
  reasoning: string;
}

export class DecisionEngine {
  constructor(private readonly thresholds: ScoringThresholds) {}

  decide(score: CampaignScoreResult): DecisionResult {
    const t = this.thresholds;
    const parts: string[] = [];

    if (score.totalScore === null) {
      return {
        decision: "REVIEW",
        reasoning:
          "Total score could not be computed because the economic dimension is UNKNOWN (no payment information). A human should decide whether to pursue this campaign or ask the brand for terms.",
      };
    }

    parts.push(`total ${score.totalScore}/100 (join ≥ ${t.joinThreshold}, skip < ${t.skipThreshold})`);
    parts.push(`trust ${score.trustScore}/100 (minimum ${t.minTrust})`);
    parts.push(`risk ${score.riskScore}/100, confidence ${score.confidence}% (minimum ${t.minConfidence}%)`);

    if (score.hardRiskFlags.length > 0) {
      return {
        decision: score.hardRiskFlags.includes("DEADLINE_PASSED") ? "SKIP" : "REVIEW",
        reasoning: `Hard risk flag(s): ${score.hardRiskFlags.join(", ")}. ${parts.join("; ")}. A hard flag prevents automatic JOIN regardless of total score.`,
      };
    }

    if (score.trustScore < t.minTrust) {
      return {
        decision: "SKIP",
        reasoning: `Trust ${score.trustScore} is below the configured minimum of ${t.minTrust}. ${parts.join("; ")}.`,
      };
    }

    if (score.confidence < t.minConfidence) {
      return {
        decision: "REVIEW",
        reasoning: `Confidence ${score.confidence}% is below the configured minimum of ${t.minConfidence}% — too much of the material was missing or inferred for an automatic decision. ${parts.join("; ")}.`,
      };
    }

    if (score.totalScore >= t.joinThreshold) {
      return {
        decision: "JOIN",
        reasoning: `Total ${score.totalScore} meets the join threshold (${t.joinThreshold}) with trust ${score.trustScore} ≥ ${t.minTrust} and no hard risk flags. ${parts.join("; ")}.`,
      };
    }

    if (score.totalScore < t.skipThreshold) {
      return {
        decision: "SKIP",
        reasoning: `Total ${score.totalScore} is below the skip threshold (${t.skipThreshold}). ${parts.join("; ")}.`,
      };
    }

    return {
      decision: "REVIEW",
      reasoning: `Total ${score.totalScore} falls between the skip (${t.skipThreshold}) and join (${t.joinThreshold}) thresholds. ${parts.join("; ")}. A human should make the call.`,
    };
  }
}
