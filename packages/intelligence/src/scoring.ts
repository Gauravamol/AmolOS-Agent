import type { ExtractedRule } from "./rules.js";

/**
 * Scoring engines (spec: trust / economic / effort / risk / audience-fit).
 *
 * Score semantics — every dimension is 0..100:
 *   trust       higher = more trustworthy
 *   economic    higher = better expected reward
 *   effort      higher = MORE effort required (natural direction)
 *   risk        higher = MORE risk (natural direction)
 *   audienceFit higher = better audience match (null until Phase 5 analytics)
 * totalScore re-maps effort/risk so that higher total is always better:
 *   total = 0.30*trust + 0.30*economic + 0.20*(100-effort) + 0.20*(100-risk)
 *
 * Every score carries reasoning strings and a confidence value (share of
 * inputs that were OBSERVED rather than INFERRED/UNKNOWN). Engines never
 * invent data: missing inputs yield null scores or explicit UNKNOWN notes.
 */

export interface ScoredDimension {
  score: number | null;
  reasoning: string;
  factors: string[];
}

/** Dimensions that are always computable (never null). */
export interface NumericScoredDimension {
  score: number;
  reasoning: string;
  factors: string[];
}

export interface RiskScoredDimension extends NumericScoredDimension {
  hardRiskFlags: string[];
}

export interface CampaignScoreResult {
  trustScore: number;
  economicScore: number | null;
  effortScore: number;
  riskScore: number;
  audienceFitScore: number | null;
  totalScore: number | null;
  reasoning: string;
  confidence: number;
  hardRiskFlags: string[];
}

export interface ScoringInput {
  source: string;
  sourceUrl: string | null;
  name: string;
  description: string | null;
  requirements: string | null;
  rewardModel: string | null;
  /** CPM in integer CENTS (450 = $4.50 per 1,000 views). */
  cpmAdvertised: number | null;
  deadline: string | null;
  platforms: string[];
  rules: ExtractedRule[];
}

const clamp = (n: number): number => Math.max(0, Math.min(100, Math.round(n)));

function rule(rules: ExtractedRule[], key: string): ExtractedRule | undefined {
  return rules.find((r) => r.ruleKey === key);
}

/** Observed share across the rules relevant to scoring, 0..100. */
function observedConfidence(rules: ExtractedRule[]): number {
  const scoringKeys = [
    "payment_terms",
    "cpm_advertised",
    "required_hashtags",
    "content_duration",
    "posting_frequency",
    "disclosure_required",
    "forbidden_content",
  ];
  const relevant = rules.filter((r) => scoringKeys.includes(r.ruleKey));
  if (relevant.length === 0) return 0;
  const observed = relevant.filter((r) => r.evidence === "OBSERVED").length;
  return Math.round((observed / relevant.length) * 100);
}

export class TrustEngine {
  score(input: ScoringInput): NumericScoredDimension {
    const factors: string[] = [];
    let score = 40; // baseline: operator-entered material, unverified externally
    factors.push("baseline 40 — campaign material is operator-entered and not externally verified");

    if (input.source === "manual") {
      factors.push("manual source: an operator vouched for this campaign (not an automated marketplace feed)");
    }
    if (rule(input.rules, "source_url")) {
      score += 10;
      factors.push("+10 source URL provided — the campaign is verifiable at its origin");
    } else {
      factors.push("no source URL — origin cannot be checked");
    }
    const payment = rule(input.rules, "payment_terms");
    if (payment?.evidence === "OBSERVED") {
      score += 15;
      factors.push("+15 explicit payment terms observed");
    } else {
      score -= 10;
      factors.push("-10 payment terms not specified");
    }
    const cpm = rule(input.rules, "cpm_advertised");
    if (cpm) {
      score += 5;
      factors.push("+5 a concrete CPM figure is stated");
    }
    if (input.deadline) {
      score += 5;
      factors.push("+5 deadline stated");
    }
    if (/\b(unlimited|guaranteed|get rich|no effort|easy money|risk[- ]free)\b/i.test(
      `${input.description ?? ""} ${input.rewardModel ?? ""}`,
    )) {
      score -= 15;
      factors.push('-15 hype language ("unlimited"/"guaranteed"/similar) — classic low-trust signal');
    }
    if ((input.platforms ?? []).length === 0) {
      score -= 10;
      factors.push("-10 no platform specified — vague campaign scope");
    }
    return {
      score: clamp(score),
      reasoning:
        "Trust estimates how credible the campaign source and terms are. It is deliberately conservative for operator-entered campaigns because nothing has been verified against a third-party marketplace yet.",
      factors,
    };
  }
}

export class EconomicEngine {
  score(input: ScoringInput): ScoredDimension {
    const factors: string[] = [];
    const payment = rule(input.rules, "payment_terms");
    const cpm = input.cpmAdvertised;
    const paymentText = `${input.rewardModel ?? ""} ${payment?.value ?? ""}`.toLowerCase();

    if (cpm !== null && cpm !== undefined && cpm > 0) {
      // cpmAdvertised is integer CENTS; benchmarks are in dollars per 1,000 views:
      //   < $2 weak · $2–$5 typical · $5–$10 strong · > $10 exceptional
      const dollars = cpm / 100;
      let score: number;
      if (dollars < 2) {
        score = 20 + (dollars / 2) * 20; // 20..40
        factors.push(`CPM $${dollars.toFixed(2)} is below the $2.00 UGC benchmark — weak payout`);
      } else if (dollars <= 5) {
        score = 40 + ((dollars - 2) / 3) * 30; // 40..70
        factors.push(`CPM $${dollars.toFixed(2)} is within the typical $2–$5 UGC range`);
      } else if (dollars <= 10) {
        score = 70 + ((dollars - 5) / 5) * 20; // 70..90
        factors.push(`CPM $${dollars.toFixed(2)} is above typical — strong payout`);
      } else {
        score = 90;
        factors.push(`CPM $${dollars.toFixed(2)} is exceptional (> $10); verify it is real before counting on it`);
      }
      if (/up to|max|maximum|as much as/.test(paymentText)) {
        factors.push("reward phrased as a maximum ('up to') — expected value is lower than the headline");
        score -= 5;
      }
      return {
        score: clamp(score),
        reasoning:
          "Economic score compares the advertised CPM against typical UGC/creator benchmarks ($2–$5 per 1,000 views is the common band).",
        factors,
      };
    }

    if (payment) {
      if (/product\s+only|free\s+(product|item|sample)|gifted/i.test(paymentText)) {
        factors.push("compensation is product-only — no cash component identified");
        return {
          score: 15,
          reasoning: "Product-only compensation scores low: no measurable cash reward.",
          factors,
        };
      }
      const cash = /\$\s?([0-9][0-9,.]*)/.exec(payment.value)?.[1];
      if (cash) {
        const amount = Number(cash.replace(/,/g, ""));
        // A fixed per-post cash amount: $20 weak, $100 decent, $300+ strong.
        let score = 30 + Math.min(60, (amount / 300) * 60);
        factors.push(`fixed cash compensation of ~$${amount} identified`);
        if (/(per\s*post|per\s*video|per\s*reel)/i.test(paymentText)) {
          factors.push("paid per deliverable — predictable income");
          score += 5;
        }
        return {
          score: clamp(score),
          reasoning: "Fixed cash compensation scored against typical per-deliverable UGC rates ($20–$300).",
          factors,
        };
      }
      if (/revenue\s+share|commission|revshare|affiliate/i.test(paymentText)) {
        factors.push("compensation is commission/revshare — outcome-dependent, capped expectations");
        return {
          score: 35,
          reasoning: "Commission-based pay is inherently uncertain; scored below fixed compensation.",
          factors,
        };
      }
    }

    // No usable economic signal at all — refuse to guess.
    return {
      score: null,
      reasoning:
        "No payment information (CPM, fixed fee, or product) could be extracted from the campaign material. The economic dimension is UNKNOWN rather than assumed.",
      factors: ["payment terms: UNKNOWN"],
    };
  }
}

export class EffortEngine {
  score(input: ScoringInput): NumericScoredDimension {
    const factors: string[] = [];
    let effort = 30; // baseline: a single standard post

    const platforms = input.platforms.length;
    if (platforms > 1) {
      effort += (platforms - 1) * 10;
      factors.push(`${platforms} platforms required — each needs its own edit/aspect/caption`);
    } else {
      factors.push("single platform — minimal cross-posting work");
    }

    const frequency = rule(input.rules, "posting_frequency");
    if (frequency) {
      const count = /([0-9]+)\s*(?:posts?|videos?|reels?|shorts?|stories?|pieces?)/i.exec(frequency.value);
      if (count) {
        const n = Number(count[1]);
        effort += Math.min(40, n * 8);
        factors.push(`${n} deliverable(s) requested`);
      } else if (/week/i.test(frequency.value)) {
        effort += 15;
        factors.push("recurring weekly posting requested");
      } else if (/month/i.test(frequency.value)) {
        effort += 8;
        factors.push("recurring monthly posting requested");
      }
    }

    const duration = rule(input.rules, "content_duration");
    if (duration) {
      const mins = /([0-9]+)\s*(?:m|min|minutes?)/i.exec(duration.value);
      const secs = /([0-9]+)\s*(?:s|sec|seconds?)/i.exec(duration.value);
      const totalSeconds = mins ? Number(mins[1]) * 60 : secs ? Number(secs[1]) : 60;
      if (totalSeconds >= 300) {
        effort += 20;
        factors.push(`long-form content (~${Math.round(totalSeconds / 60)} min) — scripting + editing heavy`);
      } else if (totalSeconds >= 60) {
        effort += 10;
        factors.push("mid-length content (~1 min) — moderate production effort");
      } else {
        factors.push("short-form content — light production effort");
      }
    }

    const constraints =
      (rule(input.rules, "required_hashtags") ? 1 : 0) +
      (rule(input.rules, "required_mentions") ? 1 : 0) +
      (rule(input.rules, "forbidden_content") ? 1 : 0);
    if (constraints > 0) {
      effort += constraints * 3;
      factors.push(`${constraints} hard content constraint(s) (hashtags/mentions/prohibitions)`);
    }

    const ownership = rule(input.rules, "content_ownership");
    if (ownership) {
      effort += 10;
      factors.push("usage-rights/whitelisting terms present — extra review and negotiation effort");
    }

    if (factors.length === 1) {
      factors.push("few requirements specified — effort estimate has low confidence");
    }
    return {
      score: clamp(effort),
      reasoning:
        "Effort score estimates the workload to fulfil the campaign (higher = more work). It grows with platforms, deliverable count, content length and constraint count.",
      factors,
    };
  }
}

export class RiskEngine {
  score(input: ScoringInput): RiskScoredDimension {
    const factors: string[] = [];
    const hardRiskFlags: string[] = [];
    let risk = 20;

    const disclosure = rule(input.rules, "disclosure_required");
    if (!disclosure) {
      risk += 15;
      factors.push("+15 no disclosure guidance at all for a paid campaign (FTC compliance gap)");
    } else if (disclosure.evidence === "INFERRED") {
      risk += 8;
      factors.push("+8 disclosure requirement only inferred — terms should be confirmed before publishing");
    }

    if (!rule(input.rules, "payment_terms") && input.cpmAdvertised == null) {
      risk += 25;
      hardRiskFlags.push("PAYMENT_UNSPECIFIED");
      factors.push("+25 payment terms completely unspecified — real risk of uncompensated work (hard flag)");
    }

    if (!rule(input.rules, "forbidden_content")) {
      risk += 8;
      factors.push("+8 no prohibited-content list — brand-safety boundaries undefined");
    }

    const exclusivity = rule(input.rules, "exclusivity");
    if (exclusivity) {
      risk += 10;
      factors.push("+10 exclusivity language present — may block other brand deals");
    }

    const ownership = rule(input.rules, "content_ownership");
    if (ownership) {
      risk += 10;
      factors.push("+10 usage-rights/whitelisting terms — make sure compensation covers licensing");
    }

    if (input.deadline) {
      const hours = (new Date(input.deadline).getTime() - Date.now()) / 3_600_000;
      if (hours < 0) {
        risk += 30;
        hardRiskFlags.push("DEADLINE_PASSED");
        factors.push("+30 deadline already passed (hard flag)");
      } else if (hours < 72) {
        risk += 10;
        factors.push("+10 deadline under 72 hours away — tight turnaround");
      }
    }

    if (!input.sourceUrl) {
      risk += 5;
      factors.push("+5 no source URL to verify the offer");
    }

    return {
      score: clamp(risk),
      reasoning:
        "Risk score aggregates compliance, payment and rights risks (higher = riskier). Hard flags mark conditions that alone justify skipping or human review.",
      factors,
      hardRiskFlags,
    };
  }
}

export class AudienceFitEngine {
  score(_input: ScoringInput): ScoredDimension {
    return {
      score: null,
      reasoning:
        "Audience fit requires connected platform analytics (follower demographics, view history). Those connectors ship in a later phase; this dimension stays UNKNOWN instead of guessed.",
      factors: ["audience analytics: UNKNOWN until platform accounts are connected"],
    };
  }
}

export interface ScoringThresholds {
  joinThreshold: number;
  skipThreshold: number;
  minTrust: number;
  minConfidence: number;
}

export const DEFAULT_THRESHOLDS: ScoringThresholds = {
  joinThreshold: 65,
  skipThreshold: 40,
  minTrust: 50,
  minConfidence: 40,
};

export class ScoringService {
  private readonly trust = new TrustEngine();
  private readonly economic = new EconomicEngine();
  private readonly effort = new EffortEngine();
  private readonly risk = new RiskEngine();
  private readonly audienceFit = new AudienceFitEngine();

  score(input: ScoringInput): CampaignScoreResult {
    const trust = this.trust.score(input);
    const economic = this.economic.score(input);
    const effort = this.effort.score(input);
    const risk = this.risk.score(input);
    const fit = this.audienceFit.score(input);

    const confidence = observedConfidence(input.rules);

    let total: number | null = null;
    const totalFactors: string[] = [];
    if (economic.score === null) {
      total = null;
      totalFactors.push("total withheld: economic dimension is UNKNOWN");
    } else {
      total =
        0.3 * (trust.score ?? 0) +
        0.3 * economic.score +
        0.2 * (100 - effort.score) +
        0.2 * (100 - risk.score);
      totalFactors.push(
        `total = 30% trust (${trust.score}) + 30% economic (${economic.score}) + 20% inverse effort (${100 - effort.score}) + 20% inverse risk (${100 - risk.score})`,
      );
    }

    const reasoning = [
      `Trust ${trust.score}/100: ${trust.factors.join("; ")}.`,
      economic.score === null
        ? `Economic UNKNOWN: ${economic.factors.join("; ")}.`
        : `Economic ${economic.score}/100: ${economic.factors.join("; ")}.`,
      `Effort ${effort.score}/100: ${effort.factors.join("; ")}.`,
      `Risk ${risk.score}/100: ${risk.factors.join("; ")}.`,
      `Audience fit UNKNOWN: ${fit.factors.join("; ")}.`,
      confidence < 50
        ? `Confidence ${confidence}% — much of the material was absent or inferred; treat scores cautiously.`
        : `Confidence ${confidence}% of relevant rules were directly observed.`,
    ].join(" ");

    return {
      trustScore: trust.score ?? 0,
      economicScore: economic.score,
      effortScore: effort.score,
      riskScore: risk.score,
      audienceFitScore: fit.score,
      totalScore: total === null ? null : clamp(total),
      reasoning,
      confidence,
      hardRiskFlags: risk.hardRiskFlags,
    };
  }
}
