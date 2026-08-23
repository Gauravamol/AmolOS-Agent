import type { ComplianceEngine, ComplianceResult, ComplianceSubject, ContentRequirements } from "./index.js";

/**
 * Content self-evaluation (Phase 4 §21–§23).
 *
 * MANDATORY pre-publication inspection combining:
 *   - local technical inspection (dimensions, duration, black/corrupted checks)
 *   - optional vision analysis (OCR, branding, artifacts) — untrusted-data prompts
 *   - deterministic campaign compliance
 * Output: ContentSelfEvaluation with per-dimension scores and a decision:
 * PASS / REVISE / REGENERATE / HUMAN_ACTION_REQUIRED.
 */

export interface SelfEvaluationInput {
  contentId: string;
  requirements: ContentRequirements;
  /** Local technical facts (already inspected). */
  technical: {
    kind: "image" | "video";
    width: number | null;
    height: number | null;
    durationSeconds: number | null;
    hasAudio: boolean | null;
    fileSizeBytes: number | null;
    /** Frame count or first-frame darkness detected locally (optional). */
    blackFrameSuspected: boolean | null;
  };
  /** Vision analysis results (optional — provider may be unavailable). */
  vision: {
    ocrText: string | null;
    hasBranding: boolean | null;
    hasProduct: boolean | null;
    hasCta: boolean | null;
    obviousArtifacts: boolean | null;
    textReadability: "GOOD" | "MODERATE" | "POOR" | "NO_TEXT" | null;
  } | null;
  /** Caption/hashtags planned for publication. */
  plannedCaption: string | null;
  plannedHashtags: string[];
  plannedMentions: string[];
}

export interface SelfEvaluationIssue {
  severity: "low" | "medium" | "high";
  dimension: string;
  issue: string;
  recommendation: string;
}

export interface ContentSelfEvaluation {
  contentId: string;
  technicalScore: number | null;
  visualScore: number | null;
  audioScore: number | null;
  hookScore: number | null;
  campaignFitScore: number | null;
  platformFitScore: number | null;
  brandFitScore: number | null;
  originalityScore: number | null;
  complianceScore: number | null;
  overallScore: number | null;
  decision: "PASS" | "REVISE" | "REGENERATE" | "HUMAN_ACTION_REQUIRED";
  issues: SelfEvaluationIssue[];
  recommendations: string[];
  complianceStatus: "PASS" | "FAIL" | "UNKNOWN";
  confidence: number;
  createdAt: string;
}

export interface VisionAnalyzerPort {
  ocr(imagePath: string): Promise<{ text: string; hasVisibleText: boolean }>;
  inspectVisual(imagePath: string): Promise<{
    description: string;
    hasBranding: boolean;
    hasProduct: boolean;
    hasCta: boolean;
    obviousArtifacts: boolean;
    qualityAssessment: string;
    textReadability: "GOOD" | "MODERATE" | "POOR" | "NO_TEXT" | null;
  }>;
}

export const SELF_EVALUATION_VERSION = "self-evaluation-v1";
export const MAX_REVISION_ATTEMPTS = 3;

export class ContentSelfEvaluator {
  constructor(
    private readonly complianceEngine: ComplianceEngine,
    private readonly vision: VisionAnalyzerPort | null = null,
  ) {}

  /**
   * Evaluate local + vision facts deterministically. Vision analysis is
   * performed here when an analyzer and asset path are provided; every
   * unavailable dimension stays null (never guessed).
   */
  async evaluate(input: SelfEvaluationInput & { assetPath?: string | null }): Promise<ContentSelfEvaluation> {
    const issues: SelfEvaluationIssue[] = [];
    const recommendations: string[] = [];
    let vision = input.vision;

    // --- Optional live vision analysis (§21) ---
    if (!vision && this.vision && input.assetPath && input.technical.kind === "image") {
      try {
        const [ocr, visual] = await Promise.all([
          this.vision.ocr(input.assetPath),
          this.vision.inspectVisual(input.assetPath),
        ]);
        vision = {
          ocrText: ocr.text,
          hasBranding: visual.hasBranding,
          hasProduct: visual.hasProduct,
          hasCta: visual.hasCta,
          obviousArtifacts: visual.obviousArtifacts,
          textReadability: visual.textReadability,
        };
      } catch (err) {
        // Honest degradation: vision unavailable → dimensions stay null.
        recommendations.push(
          `Vision analysis unavailable — visual/OCR dimensions evaluated as UNKNOWN. (${err instanceof Error ? err.message : String(err)})`,
        );
      }
    }

    // --- Technical score ---
    let technicalScore: number | null = 0;
    if (input.technical.width && input.technical.height) {
      technicalScore += input.technical.width >= 720 ? 50 : 25;
      const aspect = input.technical.width / input.technical.height;
      // 9:16 vertical (0.5625) and 1:1 are the common creator formats.
      technicalScore += Math.abs(aspect - 9 / 16) < 0.05 || Math.abs(aspect - 1) < 0.05 ? 50 : 25;
    } else {
      technicalScore = null;
    }
    if (input.technical.blackFrameSuspected === true) {
      technicalScore = (technicalScore ?? 50) - 40;
      issues.push({
        severity: "high",
        dimension: "technical",
        issue: "Black/corrupted frame suspected",
        recommendation: "REGENERATE: the asset appears corrupted or starts with black frames.",
      });
    }
    if (input.technical.kind === "video" && input.technical.durationSeconds !== null) {
      const d = input.technical.durationSeconds;
      if (d < 5 || d > 180) {
        issues.push({
          severity: "medium",
          dimension: "technical",
          issue: `Duration ${d}s outside the typical 5-180s creator range`,
          recommendation: "REVISE: trim or extend the video into the campaign-appropriate range.",
        });
        technicalScore = Math.max(0, (technicalScore ?? 60) - 15);
      }
    }

    // --- Visual score (vision-based; null without analyzer) ---
    let visualScore: number | null = null;
    if (vision) {
      visualScore = 60;
      if (vision.obviousArtifacts === true) {
        visualScore -= 40;
        issues.push({
          severity: "high",
          dimension: "visual",
          issue: "Obvious visual artifacts detected (garbled text, distortion)",
          recommendation: "REGENERATE: visual artifacts fail quality inspection.",
        });
      }
      if (vision.textReadability === "POOR") {
        visualScore -= 15;
        issues.push({
          severity: "medium",
          dimension: "visual",
          issue: "On-image text readability is poor",
          recommendation: "REVISE: increase text size/contrast in the next render.",
        });
      }
      if (vision.hasBranding === true) visualScore += 15;
      if (vision.hasProduct === true) visualScore += 15;
      visualScore = clamp(visualScore);
    }

    // --- Audio score ---
    let audioScore: number | null = null;
    if (input.technical.kind === "video") {
      audioScore = input.technical.hasAudio === null ? null : input.technical.hasAudio ? 75 : 45;
      if (input.technical.hasAudio === false) {
        recommendations.push("Video has no audio track — confirm music/voice-over is intentionally absent per campaign style.");
      }
    }

    // --- Hook / CTA ---
    let hookScore: number | null = null;
    const captionText = `${input.plannedCaption ?? ""} ${vision?.ocrText ?? ""}`;
    const hasHookLanguage = /\b(pov|how|why|secret|mistake|never|stop|wait|watch)\b/i.test(captionText);
    hookScore = captionText.trim().length > 0 ? (hasHookLanguage ? 80 : 55) : null;
    const ctaPresent = vision?.hasCta === true || /\b(link in bio|check out|shop now|tap the link|learn more|comment)\b/i.test(captionText);
    if (ctaPresent === false && input.requirements.ctaRequirements.length > 0) {
      issues.push({
        severity: "medium",
        dimension: "hook",
        issue: "Campaign requires a CTA but none is present in caption or on-image text",
        recommendation: "REVISE: add the campaign-required call to action.",
      });
      hookScore = Math.max(0, (hookScore ?? 50) - 20);
    }

    // --- Compliance (deterministic, §24 integration) ---
    const subject: ComplianceSubject = {
      label: `self-eval-${input.contentId}`,
      contentMode: input.requirements.contentMode,
      caption: input.plannedCaption,
      hashtags: input.plannedHashtags,
      mentions: input.plannedMentions,
      script: vision?.ocrText ?? null,
      durationSeconds: input.technical.durationSeconds,
      assetSources: [],
      platform: input.requirements.platforms[0] ?? null,
    };
    const compliance = this.complianceEngine.check(subject, input.requirements);
    const complianceScore = compliance.status === "PASS" ? 100 : compliance.status === "UNKNOWN" ? 50 : 0;
    for (const check of compliance.checks.filter((c) => c.status === "FAIL")) {
      issues.push({
        severity: check.severity === "high" ? "high" : "medium",
        dimension: "compliance",
        issue: `${check.rule} — observed: ${check.observed}`,
        recommendation: check.fix ?? "REVISE to satisfy the campaign rule.",
      });
    }

    // --- Campaign/platform/brand fit ---
    const campaignFitScore = complianceScore === 100 ? 85 : complianceScore;
    const platform = input.requirements.platforms[0] ?? null;
    const platformFitScore = platform
      ? input.technical.kind === "video"
        ? Math.abs((input.technical.width ?? 0) / (input.technical.height ?? 1) - 9 / 16) < 0.06
          ? 90
          : 60
        : 75
      : null;
    const brandFitScore = vision ? (vision.hasBranding ? 90 : vision.hasBranding === false ? 60 : null) : null;
    const originalityScore = null; // provenance-based originality is scored at asset level

    // --- Overall + decision ---
    const scored = [
      technicalScore,
      visualScore,
      audioScore,
      hookScore,
      campaignFitScore,
      platformFitScore,
      brandFitScore,
      complianceScore,
    ].filter((s): s is number => s !== null);
    const overallScore = scored.length >= 3 ? Math.round(scored.reduce((a, b) => a + b, 0) / scored.length) : null;

    const highIssues = issues.filter((i) => i.severity === "high");
    let decision: ContentSelfEvaluation["decision"];
    if (compliance.status === "FAIL" && highIssues.length > 0) {
      decision = "REGENERATE";
    } else if (compliance.status === "FAIL" || (overallScore !== null && overallScore < 55)) {
      decision = "REVISE";
    } else if (compliance.status === "UNKNOWN" && scored.length < 3) {
      decision = "HUMAN_ACTION_REQUIRED";
    } else {
      decision = "PASS";
    }
    if (highIssues.some((i) => i.recommendation.startsWith("REGENERATE"))) decision = "REGENERATE";

    if (decision === "REGENERATE") recommendations.push("Regenerate the asset fixing the high-severity issues (max 3 attempts, then human review).");
    if (decision === "REVISE") recommendations.push("Revise caption/metadata to resolve the listed issues.");
    if (decision === "HUMAN_ACTION_REQUIRED") recommendations.push("Inspection data insufficient — human review required before publication.");

    const confidence = Math.round((scored.length / 8) * 100);

    return {
      contentId: input.contentId,
      technicalScore,
      visualScore,
      audioScore,
      hookScore,
      campaignFitScore,
      platformFitScore,
      brandFitScore,
      originalityScore,
      complianceScore,
      overallScore,
      decision,
      issues,
      recommendations,
      complianceStatus: compliance.status,
      confidence,
      createdAt: new Date().toISOString(),
    };
  }
}

function clamp(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}

export type { ComplianceResult };
