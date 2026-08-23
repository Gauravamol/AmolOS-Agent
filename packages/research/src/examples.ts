import type { EvidenceKind } from "@amolos/core";

/**
 * Creator example research & analysis (§9–§11).
 *
 * Examples are collected ONLY from legitimately accessible sources: URLs the
 * campaign material itself references as examples, or provider-reported
 * examples. Private creator content is never accessed. Every analytical
 * conclusion is classified OBSERVED / INFERRED / UNKNOWN.
 */

export interface CreatorExample {
  creatorExampleId: string;
  campaignId: string;
  source: string;
  platform: string | null;
  contentReference: string | null;
  assetReference: string | null;
  contentType: string;
  observedMetadata: Record<string, unknown>;
  analysisStatus: "PENDING" | "ANALYZED" | "ANALYSIS_FAILED" | "ACCESS_UNAVAILABLE";
}

/** Signals extracted from one example (observable characteristics). */
export interface ExampleObservations {
  usesSuppliedAssets: boolean | null;
  hasNarration: boolean | null;
  durationSeconds: number | null;
  format: string | null;
  aspectRatio: string | null;
  hookStyle: string | null;
  ctaPresent: boolean | null;
  hashtags: string[];
  mentions: string[];
  engagementMetrics: Record<string, number> | null;
  notes: string[];
}

export interface ResearchFinding {
  classification: EvidenceKind;
  statement: string;
  evidence: string;
  confidence: number;
}

/** Extract observable signals from example metadata (deterministic). */
export function observeExample(example: CreatorExample, context: string): ExampleObservations {
  const meta = example.observedMetadata ?? {};
  const text = `${context} ${JSON.stringify(meta)}`.toLowerCase();
  const notes: string[] = [];

  const usesSuppliedAssets = /provided|supplied|campaign|brand assets|official/.test(text)
    ? true
    : /original|my own|creator-made/.test(text)
      ? false
      : null;
  if (usesSuppliedAssets === null) notes.push("supplied-asset usage not determinable from available metadata");

  const duration = typeof meta.durationSeconds === "number" ? meta.durationSeconds : /(\d{1,3})\s*(?:second|sec|s)\b/.exec(text)?.[1] ? Number(/(\d{1,3})\s*(?:second|sec|s)\b/.exec(text)![1]) : null;
  const format = typeof meta.format === "string" ? meta.format : /\breel\b/.test(text) ? "reel" : /\bshort\b/.test(text) ? "short" : /\bstory\b/.test(text) ? "story" : /\bpost\b/.test(text) ? "post" : null;
  const aspectRatio = typeof meta.aspectRatio === "string" ? meta.aspectRatio : /9:16|vertical|portrait/.test(text) ? "9:16" : /16:9|horizontal|landscape/.test(text) ? "16:9" : /1:1|square/.test(text) ? "1:1" : null;
  const hookStyle = typeof meta.hookStyle === "string" ? meta.hookStyle : /\bpov\b/.test(text) ? "pov" : /question/.test(text) ? "question" : /\bhow to\b|tutorial/.test(text) ? "how-to" : /\bday in the life\b/.test(text) ? "day-in-the-life" : null;
  const ctaPresent = /\b(link in bio|check out|shop now|tap the link|learn more|swipe up|comment below)\b/.test(text) ? true : null;
  const hashtags = [...new Set(context.match(/#[A-Za-z0-9_]{2,40}/g) ?? [])];
  const mentions = [...new Set(context.match(/@[A-Za-z0-9_.]{2,40}/g) ?? [])];
  const hasNarration = /\bvoice[- ]?over|narration|talking|voiceover\b/.test(text) ? true : /\bno talking|music only|text overlay only\b/.test(text) ? false : null;

  const engagementMetrics =
    meta.views != null || meta.likes != null || meta.comments != null
      ? {
          ...(typeof meta.views === "number" ? { views: meta.views } : {}),
          ...(typeof meta.likes === "number" ? { likes: meta.likes } : {}),
          ...(typeof meta.comments === "number" ? { comments: meta.comments } : {}),
        }
      : null;

  return {
    usesSuppliedAssets,
    hasNarration,
    durationSeconds: duration,
    format,
    aspectRatio,
    hookStyle,
    ctaPresent,
    hashtags,
    mentions,
    engagementMetrics,
    notes,
  };
}

/**
 * Campaign creative pattern engine (§12). Aggregates example observations
 * into patterns with evidence counts, confidence and classification.
 */
export interface CampaignCreativePattern {
  pattern: string;
  evidenceCount: number;
  sourceCount: number;
  confidence: number;
  classification: EvidenceKind;
  recommendation: string;
}

export class CampaignPatternEngine {
  analyze(observations: ExampleObservations[], exampleCount: number): CampaignCreativePattern[] {
    const patterns: CampaignCreativePattern[] = [];
    const analyzed = observations.length;
    if (analyzed === 0) return patterns;

    const ratio = (n: number) => n / analyzed;

    // Supplied-asset usage pattern.
    const usingSupplied = observations.filter((o) => o.usesSuppliedAssets === true).length;
    const knownUsage = observations.filter((o) => o.usesSuppliedAssets !== null).length;
    if (knownUsage > 0) {
      const share = usingSupplied / knownUsage;
      patterns.push({
        pattern: `${Math.round(share * 100)}% of analyzed examples use supplied campaign assets (${usingSupplied}/${knownUsage})`,
        evidenceCount: usingSupplied,
        sourceCount: knownUsage,
        confidence: round2(0.5 + 0.5 * Math.min(1, knownUsage / 10)),
        classification: "OBSERVED",
        recommendation:
          share >= 0.6
            ? "Using supplied assets appears consistent with campaign execution."
            : share <= 0.4
              ? "Most analyzed creators produced their own material; supplied assets appear optional."
              : "Mixed usage of supplied and original assets among examples.",
      });
    }

    // Format pattern.
    const formats = new Map<string, number>();
    for (const o of observations) if (o.format) formats.set(o.format, (formats.get(o.format) ?? 0) + 1);
    const topFormat = [...formats.entries()].sort((a, b) => b[1] - a[1])[0];
    if (topFormat && topFormat[1] >= Math.max(2, Math.ceil(analyzed * 0.5))) {
      patterns.push({
        pattern: `Dominant format: ${topFormat[0]} (${topFormat[1]}/${analyzed} examples)`,
        evidenceCount: topFormat[1],
        sourceCount: analyzed,
        confidence: round2(0.4 + 0.5 * Math.min(1, topFormat[1] / 5)),
        classification: "OBSERVED",
        recommendation: `Producing ${topFormat[0]}-format content aligns with the campaign's observed pattern.`,
      });
    }

    // Duration pattern.
    const durations = observations.map((o) => o.durationSeconds).filter((d): d is number => d !== null);
    if (durations.length >= 2) {
      const min = Math.min(...durations);
      const max = Math.max(...durations);
      const avg = Math.round(durations.reduce((a, b) => a + b, 0) / durations.length);
      patterns.push({
        pattern: `Observed duration range ${min}-${max}s (avg ${avg}s, n=${durations.length})`,
        evidenceCount: durations.length,
        sourceCount: analyzed,
        confidence: round2(0.35 + 0.45 * Math.min(1, durations.length / 6)),
        classification: "OBSERVED",
        recommendation: `Target roughly ${min}-${max}s content length to stay within the observed campaign range.`,
      });
    }

    // Hook pattern.
    const hooks = new Map<string, number>();
    for (const o of observations) if (o.hookStyle) hooks.set(o.hookStyle, (hooks.get(o.hookStyle) ?? 0) + 1);
    const topHook = [...hooks.entries()].sort((a, b) => b[1] - a[1])[0];
    if (topHook && topHook[1] >= 2) {
      patterns.push({
        pattern: `Common hook style: ${topHook[0]} (${topHook[1]} examples)`,
        evidenceCount: topHook[1],
        sourceCount: analyzed,
        confidence: round2(0.4 + 0.4 * Math.min(1, topHook[1] / 4)),
        classification: "OBSERVED",
        recommendation: `A ${topHook[0]} opening is a common creative choice in this campaign.`,
      });
    }

    // CTA pattern.
    const withCta = observations.filter((o) => o.ctaPresent === true).length;
    if (withCta >= 2) {
      patterns.push({
        pattern: `${withCta}/${analyzed} analyzed examples include a call to action`,
        evidenceCount: withCta,
        sourceCount: analyzed,
        confidence: round2(0.4 + 0.4 * Math.min(1, withCta / 4)),
        classification: "OBSERVED",
        recommendation: "Include an explicit CTA — most observed examples do.",
      });
    }

    // Narration pattern.
    const withNarration = observations.filter((o) => o.hasNarration === true).length;
    if (withNarration >= 2) {
      patterns.push({
        pattern: `${withNarration}/${analyzed} analyzed examples include creator narration`,
        evidenceCount: withNarration,
        sourceCount: analyzed,
        confidence: round2(0.4 + 0.4 * Math.min(1, withNarration / 4)),
        classification: "OBSERVED",
        recommendation: "Narrated content appears common; consider adding voice-over where rules permit.",
      });
    }

    // Hashtag intersection.
    const tagCounts = new Map<string, number>();
    for (const o of observations) for (const t of o.hashtags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
    const commonTags = [...tagCounts.entries()].filter(([, n]) => n >= Math.max(2, Math.ceil(analyzed * 0.4)));
    if (commonTags.length > 0) {
      patterns.push({
        pattern: `Hashtags common across examples: ${commonTags.map(([t, n]) => `${t} (${n})`).join(", ")}`,
        evidenceCount: Math.max(...commonTags.map(([, n]) => n)),
        sourceCount: analyzed,
        confidence: round2(0.4 + 0.4 * Math.min(1, commonTags[0]![1] / 4)),
        classification: "OBSERVED",
        recommendation: "Include the commonly-used hashtags where the campaign rules do not forbid them.",
      });
    }

    // INFERRED overall usage conclusion (never represented as fact).
    if (knownUsage >= 3) {
      const share = usingSupplied / knownUsage;
      patterns.push({
        pattern:
          share >= 0.6
            ? "Campaign appears to encourage use of supplied creative assets"
            : share <= 0.4
              ? "Campaign appears to encourage original creator material"
              : "Campaign accepts both supplied and original material",
        evidenceCount: usingSupplied,
        sourceCount: knownUsage,
        confidence: round2(0.5 + 0.35 * Math.min(1, knownUsage / 10)),
        classification: "INFERRED",
        recommendation: "This is an inference from example evidence — not a rule. Verify against explicit campaign rules.",
      });
    }

    // Coverage note as UNKNOWN when the example set is thin.
    if (analyzed < 5) {
      patterns.push({
        pattern: `Only ${analyzed} accessible example(s) analyzed (of ${exampleCount} referenced)`,
        evidenceCount: analyzed,
        sourceCount: analyzed,
        confidence: 0.3,
        classification: "UNKNOWN",
        recommendation: "Pattern confidence is limited by the small sample; treat findings as indicative only.",
      });
    }

    void ratio;
    return patterns.sort((a, b) => b.confidence - a.confidence);
  }
}

/**
 * Campaign example benchmark (§27): compare own content against observed
 * patterns. Popularity is never treated as causal proof.
 */
export interface BenchmarkComparison {
  metric: string;
  ownValue: string;
  observedPattern: string;
  verdict: "MATCHES" | "CLOSE" | "DIFFERS" | "UNKNOWN";
  note: string;
}

export function benchmarkAgainstCampaign(input: {
  ownFormat: string | null;
  ownDurationSeconds: number | null;
  ownHasCta: boolean | null;
  ownUsesSuppliedAssets: boolean | null;
  patterns: CampaignCreativePattern[];
}): BenchmarkComparison[] {
  const out: BenchmarkComparison[] = [];
  const formatPattern = input.patterns.find((p) => p.pattern.startsWith("Dominant format:"));
  if (input.ownFormat && formatPattern) {
    const observed = formatPattern.pattern.replace("Dominant format: ", "").split(" ")[0] ?? "";
    out.push({
      metric: "format",
      ownValue: input.ownFormat,
      observedPattern: formatPattern.pattern,
      verdict: input.ownFormat === observed ? "MATCHES" : "DIFFERS",
      note: "Format alignment with observed campaign examples (not proof of performance).",
    });
  }
  const durationPattern = input.patterns.find((p) => p.pattern.startsWith("Observed duration range"));
  if (input.ownDurationSeconds !== null && durationPattern) {
    const m = /(\d+)-(\d+)s/.exec(durationPattern.pattern);
    if (m) {
      const [min, max] = [Number(m[1]), Number(m[2])];
      const verdict = input.ownDurationSeconds >= min && input.ownDurationSeconds <= max ? "MATCHES" : Math.abs(input.ownDurationSeconds - (min + max) / 2) <= 10 ? "CLOSE" : "DIFFERS";
      out.push({
        metric: "duration",
        ownValue: `${input.ownDurationSeconds}s`,
        observedPattern: durationPattern.pattern,
        verdict,
        note: "Duration within the observed campaign range.",
      });
    }
  }
  const ctaPattern = input.patterns.find((p) => p.pattern.includes("call to action"));
  if (input.ownHasCta !== null && ctaPattern) {
    out.push({
      metric: "cta",
      ownValue: String(input.ownHasCta),
      observedPattern: ctaPattern.pattern,
      verdict: input.ownHasCta ? "MATCHES" : "DIFFERS",
      note: "Most observed examples include a CTA.",
    });
  }
  const assetPattern = input.patterns.find((p) => p.pattern.includes("use supplied campaign assets"));
  if (input.ownUsesSuppliedAssets !== null && assetPattern) {
    out.push({
      metric: "assetUsage",
      ownValue: input.ownUsesSuppliedAssets ? "uses supplied assets" : "original material",
      observedPattern: assetPattern.pattern,
      verdict: "UNKNOWN",
      note: "Both execution paths may be accepted; verify against explicit campaign rules.",
    });
  }
  return out;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
