import type { EvidenceKind } from "@amolos/core";

/**
 * Rule extraction (spec §10/§11): turns unstructured campaign text into
 * structured, evidence-tagged rules. Deterministic pattern extraction only —
 * an LLM extractor can supplement (never replace) this in Phase 3.
 *
 * Evidence discipline:
 *   OBSERVED — literally present in the campaign material (sourceReference
 *               quotes the matching text)
 *   INFERRED — derived from present material by a documented inference rule
 *   UNKNOWN  — a rule dimension that simply is not covered by the material
 */

export interface ExtractedRule {
  ruleKey: string;
  value: string;
  evidence: EvidenceKind;
  sourceReference: string | null;
}

export interface RuleExtractionInput {
  name: string;
  description: string | null;
  requirements: string | null;
  rewardModel: string | null;
  /** CPM in integer CENTS (450 = $4.50 per 1,000 views). */
  cpmAdvertised: number | null;
  deadline: string | null;
  platforms: string[];
  sourceUrl: string | null;
}

/** Canonical rule keys produced by this engine. */
export const RULE_KEYS = [
  "platforms_required",
  "required_hashtags",
  "required_mentions",
  "disclosure_required",
  "min_followers",
  "content_duration",
  "posting_frequency",
  "payment_terms",
  "cpm_advertised",
  "deadline",
  "forbidden_content",
  "exclusivity",
  "content_ownership",
  "source_url",
] as const;

export type RuleKey = (typeof RULE_KEYS)[number];

function push(rules: ExtractedRule[], rule: ExtractedRule): void {
  const existing = rules.find((r) => r.ruleKey === rule.ruleKey);
  if (existing) {
    // Merge duplicate observations; OBSERVED evidence wins over INFERRED.
    if (existing.evidence !== "OBSERVED" && rule.evidence === "OBSERVED") {
      existing.evidence = "OBSERVED";
      existing.value = rule.value;
      existing.sourceReference = rule.sourceReference;
    }
    return;
  }
  rules.push(rule);
}

function snippet(text: string, match: string, width = 60): string {
  const idx = text.toLowerCase().indexOf(match.toLowerCase());
  if (idx < 0) return match;
  const start = Math.max(0, idx - Math.floor((width - match.length) / 2));
  const end = Math.min(text.length, start + width);
  return `…${text.slice(start, end).trim()}…`;
}

export class RuleExtractionEngine {
  /**
   * Extract structured rules from a campaign's material. Every returned
   * rule is anchored to the text (or structured field) that produced it.
   */
  extract(input: RuleExtractionInput): ExtractedRule[] {
    const rules: ExtractedRule[] = [];
    const text = [input.description ?? "", input.requirements ?? ""].join("\n").trim();
    const rewardText = input.rewardModel ?? "";

    // --- Structured fields (always OBSERVED when present) ---
    if (input.platforms.length > 0) {
      push(rules, {
        ruleKey: "platforms_required",
        value: input.platforms.join(", "),
        evidence: "OBSERVED",
        sourceReference: "campaign.platforms",
      });
    }
    if (input.cpmAdvertised !== null && input.cpmAdvertised !== undefined) {
      push(rules, {
        ruleKey: "cpm_advertised",
        value: `$${(input.cpmAdvertised / 100).toFixed(2)} per 1,000 views`,
        evidence: "OBSERVED",
        sourceReference: "campaign.cpmAdvertised",
      });
    }
    if (input.deadline) {
      push(rules, {
        ruleKey: "deadline",
        value: new Date(input.deadline).toISOString(),
        evidence: "OBSERVED",
        sourceReference: "campaign.deadline",
      });
    }
    if (input.sourceUrl) {
      push(rules, {
        ruleKey: "source_url",
        value: input.sourceUrl,
        evidence: "OBSERVED",
        sourceReference: "campaign.sourceUrl",
      });
    }

    if (!text && !rewardText) return rules;

    // --- Hashtags: #word patterns (description + requirements, deduped) ---
    const hashtagSource = [input.description ?? "", input.requirements ?? ""].join("\n");
    const hashtags = [...new Set(hashtagSource.match(/#[A-Za-z0-9_]{2,40}/g) ?? [])];
    if (hashtags.length > 0) {
      push(rules, {
        ruleKey: "required_hashtags",
        value: hashtags.join(" "),
        evidence: "OBSERVED",
        sourceReference: snippet(hashtagSource, hashtags[0]!),
      });
    }

    // --- Mentions: @handle patterns ---
    const mentions = [...new Set(hashtagSource.match(/@[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*/g) ?? [])];
    if (mentions.length > 0) {
      push(rules, {
        ruleKey: "required_mentions",
        value: mentions.join(" "),
        evidence: "OBSERVED",
        sourceReference: snippet(hashtagSource, mentions[0]!),
      });
    }

    // --- Disclosure / FTC ---
    const disclosureMatch =
      /(#ad\b|#sponsored\b|paid\s+partnership|disclosure|ftc\b|clearly\s+disclose|advertising\s+disclosure)/i.exec(
        text,
      );
    if (disclosureMatch) {
      push(rules, {
        ruleKey: "disclosure_required",
        value: `required (${disclosureMatch[0]})`,
        evidence: "OBSERVED",
        sourceReference: snippet(text, disclosureMatch[0]),
      });
    } else if (/\b(reward|earn|paid|payment|bonus|sponsor)\b/i.test(`${text} ${rewardText}`)) {
      // Paid campaign that never mentions disclosure — a compliance gap worth flagging.
      push(rules, {
        ruleKey: "disclosure_required",
        value: "not specified — paid campaign without explicit disclosure instructions",
        evidence: "INFERRED",
        sourceReference: "paid campaign language present; no disclosure requirement stated",
      });
    }

    // --- Minimum followers ---
    const followers =
      /(?:minimum|min\.?|at least|need(?:s)?|require(?:d|s)?)\s*([0-9][0-9,.]*)\s*(?:k\b|thousand|m\b|million)?\s*(?:followers|fans|subscribers)/i.exec(
        text,
      );
    if (followers) {
      push(rules, {
        ruleKey: "min_followers",
        value: followers[0].trim(),
        evidence: "OBSERVED",
        sourceReference: snippet(text, followers[0]),
      });
    }

    // --- Content duration ---
    const duration =
      /((?:\d+\s*[-–to]+\s*)?\d+\s*(?:seconds?|secs?|sec\b|minutes?|mins?|min\b|hours?))\b(?=[^.]*\b(?:video|post|reel|short|content|duration|length)\b)|\b(?:video|post|reel|short|content|duration|length)\b[^.]{0,30}?((?:\d+\s*[-–to]+\s*)?\d+\s*(?:seconds?|secs?|sec\b|minutes?|mins?|min\b))/i.exec(
        text,
      );
    if (duration) {
      const matched = duration[0].trim();
      push(rules, {
        ruleKey: "content_duration",
        value: matched,
        evidence: "OBSERVED",
        sourceReference: snippet(text, matched),
      });
    }

    // --- Posting frequency / deliverable count ---
    const frequency =
      /(\d+\s*(?:-\s*\d+\s*)?(?:posts?|videos?|reels?|shorts?|stories?|pieces?))|(\d+\s*(?:posts?|videos?|reels?|shorts?|stories?)\s*(?:per|\/|a)\s*(?:week|month|day))|((?:once|twice|three times|weekly|daily|monthly|biweekly)\s*(?:per|\/|a)?\s*(?:week|month|day)?)/i.exec(
        text,
      );
    if (frequency) {
      push(rules, {
        ruleKey: "posting_frequency",
        value: frequency[0].trim(),
        evidence: "OBSERVED",
        sourceReference: snippet(text, frequency[0]),
      });
    }

    // --- Payment terms (from reward text or description) ---
    const paymentSource = `${rewardText}\n${text}`;
    const payment =
      /(\$[0-9][0-9,.]*\s*(?:per\s*[0-9,.]*\s*k?\s*(?:views?|impressions?)|cpm|per\s*post|per\s*video|per\s*month|one[- ]time|flat)?)|(\bcpm\b\s*[:=]?\s*\$?[0-9][0-9,.]*)|(free\s+(?:product|item|sample|merch))|(\bproduct\s+only\b)|(revenue\s+share|affiliate\s+commission|\d+\s*%\s*(?:commission|revshare|revenue))|(monthly\s+(?:payment|payout|bonus|recurring))/i.exec(
        paymentSource,
      );
    if (payment) {
      push(rules, {
        ruleKey: "payment_terms",
        value: payment[0].trim(),
        evidence: "OBSERVED",
        sourceReference: snippet(paymentSource, payment[0]),
      });
    } else if (rewardText) {
      push(rules, {
        ruleKey: "payment_terms",
        value: rewardText.trim().slice(0, 120),
        evidence: "OBSERVED",
        sourceReference: "campaign.rewardModel",
      });
    }

    // --- Forbidden content ---
    const forbidden =
      /\b(?:no|not|never|must not|cannot|avoid|do not|don't)\s+(?:post|show|include|mention|use|promote)?\s*[^.,;]{3,60}/gi;
    const forbiddenItems: string[] = [];
    for (const m of text.matchAll(forbidden)) {
      forbiddenItems.push(m[0].trim());
    }
    if (forbiddenItems.length > 0) {
      push(rules, {
        ruleKey: "forbidden_content",
        value: forbiddenItems.slice(0, 5).join(" | "),
        evidence: "OBSERVED",
        sourceReference: snippet(text, forbiddenItems[0]!),
      });
    }

    // --- Exclusivity ---
    const exclusivity = /\b(exclusiv\w*|sole\s+(?:brand|partner)|competitor\s+ban|non-?compete)\b/i.exec(text);
    if (exclusivity) {
      push(rules, {
        ruleKey: "exclusivity",
        value: exclusivity[0],
        evidence: "OBSERVED",
        sourceReference: snippet(text, exclusivity[0]),
      });
    }

    // --- Content ownership / usage rights ---
    const ownership =
      /\b(whitelisting?|spark\s+ads|usage\s+rights?|licen[cs]e|ownership|in\s+perpetuity|copyright|reuse|repost)\b/i.exec(
        text,
      );
    if (ownership) {
      push(rules, {
        ruleKey: "content_ownership",
        value: ownership[0],
        evidence: "OBSERVED",
        sourceReference: snippet(text, ownership[0]),
      });
    }

    return rules;
  }

  /** Rule dimensions with no coverage at all, for honest gap reporting. */
  gaps(rules: ExtractedRule[]): RuleKey[] {
    const present = new Set(rules.map((r) => r.ruleKey));
    return RULE_KEYS.filter((k) => !present.has(k));
  }
}
