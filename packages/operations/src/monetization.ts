/**
 * Monetization Intelligence (Phase 5 addendum §17, §19).
 *
 * Campaign selection must NOT depend only on advertised CPM. CPM is an
 * advertised number, not guaranteed income. The engine evaluates:
 *
 *   - reward (advertised + non-CPM bonuses)
 *   - approval probability (campaign history, brand fit, account eligibility)
 *   - production effort (time + tool cost)
 *   - production time
 *   - tool cost (paid providers add to the cost side)
 *   - expected value per hour = reward × approval_probability / (effort + cost × time)
 *   - audience fit (from analytics if available)
 *   - reach potential
 *   - content reuse value
 *   - platform monetization potential
 *   - campaign duration
 *   - account eligibility
 *   - risk
 *   - confidence
 *
 * Campaign reward and platform monetization are kept as SEPARATE objectives.
 * Campaign compliance has priority over speculative monetization optimization.
 */

import type { ExtractedRule } from "@amolos/intelligence";
import type { CampaignScoreResult } from "@amolos/intelligence";

export type MonetizationObjective =
  | "CAMPAIGN_REWARD"   // direct payment from the campaign
  | "AUDIENCE_GROWTH"   // reach, follows, subscribers
  | "PLATFORM_MONETIZATION"; // ad revenue, creator funds, partner programs

export interface MonetizationAssessment {
  /** Advertised reward in integer cents (USD). 0 if unknown. */
  advertisedRewardCents: number | null;
  /** Estimated approval probability 0..1. */
  approvalProbability: number;
  /** Estimated production effort in hours. */
  productionEffortHours: number;
  /** Estimated production time in hours (calendar time). */
  productionTimeHours: number;
  /** Estimated tool cost in cents (paid providers used). */
  toolCostCents: number;
  /** Estimated expected reward in cents (= advertised × approval_probability). */
  expectedRewardCents: number;
  /** Expected value per hour (cents/hour). */
  expectedValuePerHourCents: number;
  /** Audience fit score 0..100 (from analytics when available). */
  audienceFitScore: number | null;
  /** Reach potential score 0..100 (inferred from platform + format). */
  reachPotentialScore: number;
  /** Content reuse value 0..100. */
  reuseValueScore: number;
  /** Platform monetization potential 0..100. */
  platformMonetizationPotential: number;
  /** Campaign duration in days (deadline - start). */
  campaignDurationDays: number | null;
  /** Account eligibility 0..100. */
  accountEligibility: number;
  /** Risk score 0..100 (higher = riskier). */
  risk: number;
  /** Confidence 0..100 based on share of OBSERVED inputs. */
  confidence: number;
  /** The dominant monetization objective (campaign vs audience vs platform). */
  dominantObjective: MonetizationObjective;
  /** Plain-language reasoning. */
  reasoning: string;
  /** Unknowns that block a confident decision. */
  unknowns: string[];
}

export interface MonetizationInput {
  /** Advertised CPM in integer cents (e.g. 450 = $4.50 / 1000 views). */
  cpmAdvertised: number | null;
  /** Estimated views for a typical post (null if unknown). */
  estimatedViews: number | null;
  /** Estimated non-CPM reward in cents (e.g. fixed bonus). */
  fixedRewardCents: number | null;
  /** Estimated production effort in hours. */
  productionEffortHours: number;
  /** Estimated production time in hours (calendar). */
  productionTimeHours: number;
  /** Estimated tool cost in cents (paid providers). */
  toolCostCents: number;
  /** Audience fit score 0..100 (null = INSUFFICIENT_DATA). */
  audienceFitScore: number | null;
  /** Reach potential 0..100. */
  reachPotentialScore: number;
  /** Reuse value 0..100 (can the content be repurposed?). */
  reuseValueScore: number;
  /** Platform monetization potential 0..100 (ad revenue / creator fund). */
  platformMonetizationPotential: number;
  /** Campaign duration in days (null = no deadline). */
  campaignDurationDays: number | null;
  /** Account eligibility 0..100. */
  accountEligibility: number;
  /** Risk score 0..100 (from Phase 2 ScoringService). */
  riskScore: number;
  /** Phase 2 scoring result (used to derive approval probability + trust). */
  campaignScore: CampaignScoreResult | null;
  /** Phase 2 extracted rules (used to derive confidence + non-CPM bonuses). */
  rules: ExtractedRule[];
}

/**
 * MonetizationIntelligenceEngine.
 *
 * The engine NEVER conflates advertised CPM with guaranteed income. The
 * expected value per hour is the honest figure — it accounts for approval
 * probability, effort, and tool cost. A high-CPM campaign with low approval
 * probability and high effort may yield a worse EV/hour than a lower-CPM
 * campaign with high approval probability and low effort.
 */
export class MonetizationIntelligenceEngine {
  assess(input: MonetizationInput): MonetizationAssessment {
    const unknowns: string[] = [];
    if (input.cpmAdvertised == null && input.fixedRewardCents == null) unknowns.push("reward_model");
    if (input.estimatedViews == null && input.cpmAdvertised != null) unknowns.push("estimated_views");
    if (input.audienceFitScore == null) unknowns.push("audience_fit (INSUFFICIENT_DATA until analytics phase)");
    if (input.campaignDurationDays == null) unknowns.push("campaign_duration");

    // Advertised reward (CPM × estimated views) + fixed bonus.
    const cpmReward = input.cpmAdvertised != null && input.estimatedViews != null
      ? Math.round((input.cpmAdvertised * input.estimatedViews) / 1000)
      : null;
    const advertisedRewardCents = (cpmReward ?? 0) + (input.fixedRewardCents ?? 0);
    const advertisedReward = (cpmReward != null || input.fixedRewardCents != null) ? advertisedRewardCents : null;

    // Approval probability — derived from Phase 2 trust + risk.
    let approvalProbability = 0.5;
    if (input.campaignScore) {
      const trust = input.campaignScore.trustScore ?? 50;
      const risk = input.campaignScore.riskScore ?? 50;
      approvalProbability = Math.max(0.05, Math.min(0.95, (trust / 100) * 0.7 + ((100 - risk) / 100) * 0.3));
    }

    // Expected reward = advertised × approval_probability.
    const expectedRewardCents = advertisedReward != null ? Math.round(advertisedReward * approvalProbability) : 0;

    // Expected value per hour = expected_reward / (effort + cost_equivalent_in_hours).
    // We treat tool cost as equivalent to extra hours at a $25/hour reference rate.
    const costHours = input.toolCostCents / 2500; // 2500 cents = $25 reference
    const denominator = Math.max(0.5, input.productionEffortHours + costHours);
    const expectedValuePerHourCents = Math.round(expectedRewardCents / denominator);

    // Confidence — based on observed share of monetization-relevant rules.
    const confidence = this.computeConfidence(input.rules, unknowns);

    // Dominant objective — campaign reward dominates if expected_reward > 0,
    // else platform monetization potential or audience growth.
    let dominantObjective: MonetizationObjective = "CAMPAIGN_REWARD";
    if (expectedRewardCents === 0) {
      dominantObjective = input.platformMonetizationPotential > input.reachPotentialScore ? "PLATFORM_MONETIZATION" : "AUDIENCE_GROWTH";
    }

    const reasoning = `Advertised reward=${advertisedReward ?? "null"}c. Approval probability=${(approvalProbability * 100).toFixed(0)}% (trust/risk-derived). Expected reward=${expectedRewardCents}c. Effort=${input.productionEffortHours}h, cost=${input.toolCostCents}c (${costHours.toFixed(2)}h equiv). EV/hour=${expectedValuePerHourCents}c. Dominant objective=${dominantObjective}. Unknowns: ${unknowns.join(", ") || "none"}.`;

    return {
      advertisedRewardCents: advertisedReward,
      approvalProbability,
      productionEffortHours: input.productionEffortHours,
      productionTimeHours: input.productionTimeHours,
      toolCostCents: input.toolCostCents,
      expectedRewardCents,
      expectedValuePerHourCents,
      audienceFitScore: input.audienceFitScore,
      reachPotentialScore: input.reachPotentialScore,
      reuseValueScore: input.reuseValueScore,
      platformMonetizationPotential: input.platformMonetizationPotential,
      campaignDurationDays: input.campaignDurationDays,
      accountEligibility: input.accountEligibility,
      risk: input.riskScore,
      confidence,
      dominantObjective,
      reasoning,
      unknowns,
    };
  }

  private computeConfidence(rules: ExtractedRule[], unknowns: string[]): number {
    const monetizationKeys = ["cpm_advertised", "payment_terms", "content_duration", "posting_frequency", "deadline"];
    const relevant = rules.filter((r) => monetizationKeys.includes(r.ruleKey));
    if (relevant.length === 0) return 20;
    const observed = relevant.filter((r) => r.evidence === "OBSERVED").length;
    const observedShare = Math.round((observed / relevant.length) * 70);
    const unknownPenalty = Math.min(20, unknowns.length * 5);
    return Math.max(10, observedShare - unknownPenalty);
  }
}

/**
 * Helper: rank campaigns by EV/hour. Higher EV/hour = better.
 * Ties broken by lower risk, then higher audience fit.
 */
export function rankByEvPerHour(assessments: Array<{ id: string } & MonetizationAssessment>): Array<{ id: string; rank: number; evPerHour: number }> {
  const sorted = [...assessments].sort((a, b) => {
    if (b.expectedValuePerHourCents !== a.expectedValuePerHourCents) return b.expectedValuePerHourCents - a.expectedValuePerHourCents;
    if (a.risk !== b.risk) return a.risk - b.risk;
    return (b.audienceFitScore ?? 0) - (a.audienceFitScore ?? 0);
  });
  return sorted.map((a, i) => ({ id: a.id, rank: i + 1, evPerHour: a.expectedValuePerHourCents }));
}
