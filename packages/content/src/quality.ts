import type { ComplianceResult } from "./compliance.js";

/**
 * Content quality score (§34). Every factor is explainable; factors that
 * cannot be measured yet are null (INSUFFICIENT_DATA), never invented.
 */
export interface QualityFactor {
  name: string;
  score: number | null;
  explanation: string;
}

export interface ContentQualityScore {
  total: number | null;
  factors: QualityFactor[];
  reasoning: string;
}

export interface QualityInput {
  label: string;
  compliance: ComplianceResult;
  hook: string | null;
  caption: string | null;
  script: string | null;
  platform: string | null;
  hasAsset: boolean;
  provenanceClean: boolean;
}

export class ContentQualityScorer {
  score(input: QualityInput): ContentQualityScore {
    const factors: QualityFactor[] = [];

    // Campaign compliance factor.
    factors.push({
      name: "campaignCompliance",
      score: input.compliance.status === "PASS" ? 100 : input.compliance.status === "UNKNOWN" ? 50 : 0,
      explanation:
        input.compliance.status === "PASS"
          ? "All campaign compliance checks passed."
          : input.compliance.status === "UNKNOWN"
            ? "Some compliance checks are UNKNOWN — quality cannot be fully confirmed."
            : `Compliance failures: ${input.compliance.summary}`,
    });

    // Hook quality — heuristic until real performance data exists.
    const hook = input.hook?.trim() ?? null;
    factors.push({
      name: "hook",
      score: hook
        ? Math.min(100, 40 + hook.length / 4 + (/\?|you|why|how|secret|mistake|never/i.test(hook) ? 20 : 0))
        : null,
      explanation: hook
        ? "Heuristic hook estimate based on length and question/second-person patterns; real watch-time data arrives with the analytics phase."
        : "No hook defined yet — INSUFFICIENT_DATA.",
    });

    // Clarity — caption + script presence.
    const captionLen = input.caption?.trim().length ?? 0;
    const scriptLen = input.script?.trim().length ?? 0;
    factors.push({
      name: "clarity",
      score: captionLen + scriptLen > 0 ? Math.min(100, 30 + (captionLen + scriptLen) / 10) : null,
      explanation:
        captionLen + scriptLen > 0
          ? "Draft has written caption/script material; clarity improves with structure review."
          : "No caption or script yet — INSUFFICIENT_DATA.",
    });

    // Platform fit.
    factors.push({
      name: "platformFit",
      score: input.platform ? 70 : null,
      explanation: input.platform
        ? `Planned for ${input.platform}; format specifics validated in the publishing phase.`
        : "No platform selected — INSUFFICIENT_DATA.",
    });

    // Brand fit — proxied by compliance on brand rules.
    factors.push({
      name: "brandFit",
      score: input.compliance.status === "PASS" ? 80 : input.compliance.status === "UNKNOWN" ? null : 25,
      explanation:
        input.compliance.status === "PASS"
          ? "Content conforms to the campaign's brand rules (proxied by compliance)."
          : input.compliance.status === "UNKNOWN"
            ? "Brand fit cannot be judged while compliance is UNKNOWN."
            : "Content violates campaign brand rules.",
    });

    // Audience fit — needs analytics.
    factors.push({
      name: "audienceFit",
      score: null,
      explanation: "INSUFFICIENT_DATA: audience analytics arrive in the analytics phase.",
    });

    // Technical quality — asset must exist.
    factors.push({
      name: "technicalQuality",
      score: input.hasAsset ? 70 : null,
      explanation: input.hasAsset
        ? "Asset present; technical validation (resolution, duration, format) runs in the asset pipeline."
        : "No asset yet — INSUFFICIENT_DATA.",
    });

    // Originality / provenance.
    factors.push({
      name: "originalityProvenance",
      score: input.provenanceClean ? 90 : 40,
      explanation: input.provenanceClean
        ? "Provenance is fully tracked and consistent with the campaign's content mode."
        : "Provenance concerns — asset sources do not match what the campaign requires.",
    });

    const scored = factors.filter((f): f is QualityFactor & { score: number } => f.score !== null);
    const total =
      scored.length >= 3
        ? Math.round(scored.reduce((sum, f) => sum + f.score, 0) / scored.length)
        : null;
    return {
      total,
      factors,
      reasoning:
        (total !== null
          ? `Overall draft quality ${total}/100 across ${scored.length}/${factors.length} measurable factors.`
          : "Fewer than three factors are measurable — total quality withheld (INSUFFICIENT_DATA).") +
        " Every factor is explained; unavailable data stays INSUFFICIENT_DATA instead of being guessed.",
    };
  }
}
