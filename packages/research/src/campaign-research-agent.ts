import type { ContentMode, ContentRequirements } from "@amolos/content";
import {
  ResourceDiscovery,
  providedContentSignal,
  type DiscoveredResource,
} from "./resources.js";
import {
  CampaignPatternEngine,
  observeExample,
  type CampaignCreativePattern,
  type CreatorExample,
  type ExampleObservations,
  type ResearchFinding,
} from "./examples.js";
import type { ResearchProvider } from "./whop-research.js";

/**
 * CampaignResearchAgent (§3).
 *
 * Orchestrates legitimate campaign research: inspect metadata, rules,
 * referenced resources, provided-asset signals and accessible creator
 * examples; extract patterns; and produce an evidence-classified
 * CampaignResearchReport that strengthens or weakens the Phase 3 content
 * mode decision. Inaccessible resources are marked, never guessed.
 */

export type ResearchStatus =
  | "COMPLETED"
  | "COMPLETED_WITH_GAPS"
  | "BLOCKED"
  | "HUMAN_ACTION_REQUIRED";

export interface ResearchReport {
  campaignId: string;
  researchStatus: ResearchStatus;
  sources: Array<{ name: string; status: string; note: string }>;
  rules: string[];
  resources: DiscoveredResource[];
  providedAssets: DiscoveredResource[];
  creatorExamples: CreatorExample[];
  patterns: CampaignCreativePattern[];
  observations: string[];
  inferences: ResearchFinding[];
  unknowns: string[];
  conflicts: string[];
  recommendations: string[];
  /** Research-informed content mode (with evidence-based confidence delta). */
  recommendedMode: ContentMode | null;
  recommendedModeReasoning: string;
  modeConfidenceDelta: number;
  estimatedEffort: {
    effort: "SIMPLE_REPOST" | "LIGHT_EDIT" | "VOICEOVER" | "ORIGINAL_SCRIPT" | "COMPLEX_EDITING" | "AI_GENERATION" | "HYBRID_PRODUCTION";
    confidence: number;
    reasoning: string;
  } | null;
  confidence: number;
  createdAt: string;
  updatedAt: string;
}

export interface ResearchInput {
  campaignId: string;
  name: string;
  description: string | null;
  requirementsText: string | null;
  rewardModel: string | null;
  sourceUrl: string | null;
  platforms: string[];
  /** Phase 3 compiled requirements + mode (may be UNKNOWN). */
  contentMode: ContentMode;
  requirements: ContentRequirements;
  /** Extra example references the operator marked accessible (URL + context). */
  operatorExamples?: Array<{ url: string; context: string; platform?: string }>;
  /** Research providers (e.g. Whop). */
  providers?: ResearchProvider[];
}

export class CampaignResearchAgent {
  private readonly discovery = new ResourceDiscovery();
  private readonly patternsEngine = new CampaignPatternEngine();

  research(input: ResearchInput): ResearchReport {
    const now = new Date().toISOString();
    const sources: ResearchReport["sources"] = [];
    const observations: string[] = [];
    const inferences: ResearchFinding[] = [];
    const unknowns: string[] = [];
    const conflicts: string[] = [];
    const recommendations: string[] = [];

    // --- Provider capability audit (honest, never fabricated) ---
    for (const provider of input.providers ?? []) {
      for (const cap of provider.capabilities()) {
        sources.push({
          name: `${provider.name}:${cap.capability}`,
          status: cap.status,
          note: cap.reason,
        });
        if (cap.status === "UNSUPPORTED" || cap.status === "RESOURCE_UNAVAILABLE") {
          unknowns.push(`${provider.name} ${cap.capability}: ${cap.status} — not fabricated.`);
        }
      }
    }
    sources.push({
      name: "campaign-material",
      status: "ACCESSIBLE",
      note: "Campaign name/description/requirements/reward model supplied by the operator or verified source.",
    });

    // --- Resource discovery from the campaign material ---
    const resources = this.discovery.discover({
      campaignId: input.campaignId,
      name: input.name,
      description: input.description,
      requirements: input.requirementsText,
      rewardModel: input.rewardModel,
      sourceUrl: input.sourceUrl,
    });
    observations.push(`${resources.length} resource reference(s) discovered in the campaign material.`);

    const provided = providedContentSignal(resources);
    const providedAssets = resources.filter((r) => ["VIDEO", "IMAGE", "TEMPLATE"].includes(r.resourceType));
    if (provided.signal === "STRONG") {
      observations.push(provided.note);
      recommendations.push("Campaign supplies downloadable assets — import and validate them before considering any new content.");
    } else if (provided.signal === "WEAK") {
      observations.push(provided.note);
      unknowns.push("Whether the referenced media assets are mandatory is not explicit in the material.");
    }

    // --- Rules recap (from the Phase 3 compiled requirements) ---
    const rules: string[] = [];
    const r: ContentRequirements = input.requirements;
    if (r.requiredHashtags.length > 0) rules.push(`Required hashtags: ${r.requiredHashtags.join(" ")}`);
    if (r.requiredMentions.length > 0) rules.push(`Required mentions: ${r.requiredMentions.join(" ")}`);
    if (r.frequency) rules.push(`Posting frequency: ${r.frequency}`);
    if (r.deadline) rules.push(`Deadline: ${r.deadline}`);
    if (r.forbiddenContent.length > 0) rules.push(`Forbidden: ${r.forbiddenContent.join(" | ")}`);
    if (r.aiAllowed === false) rules.push("AI-generated content is PROHIBITED");
    if (r.aiRequired === true) rules.push("AI-generated content is REQUIRED");
    if (r.editingAllowed === false) rules.push("Editing/modification is PROHIBITED (as-is assets)");

    // --- Creator examples: only campaign-referenced / operator-authorized ---
    const examples: CreatorExample[] = [];
    const exampleContexts: Array<{ example: CreatorExample; context: string }> = [];

    // Example links referenced in the material.
    const exampleLinks = resources.filter((res) => res.resourceType === "EXAMPLE_POST");
    for (const link of exampleLinks) {
      const example: CreatorExample = {
        creatorExampleId: `ex-${examples.length + 1}`,
        campaignId: input.campaignId,
        source: `campaign-material (${link.provenance})`,
        platform: inferPlatform(link.sourceUrl),
        contentReference: link.sourceUrl,
        assetReference: null,
        contentType: "PUBLIC_LINK",
        observedMetadata: {},
        analysisStatus: "PENDING",
      };
      examples.push(example);
      exampleContexts.push({ example, context: `${link.title} ${link.description ?? ""}` });
    }

    // Operator-authorized examples.
    for (const op of input.operatorExamples ?? []) {
      const example: CreatorExample = {
        creatorExampleId: `ex-${examples.length + 1}`,
        campaignId: input.campaignId,
        source: "operator-authorized",
        platform: op.platform ?? inferPlatform(op.url),
        contentReference: op.url,
        assetReference: null,
        contentType: "PUBLIC_LINK",
        observedMetadata: {},
        analysisStatus: "PENDING",
      };
      examples.push(example);
      exampleContexts.push({ example, context: op.context });
    }

    if (examples.length === 0) {
      unknowns.push(
        "No accessible creator examples found: the campaign material references none and no platform API exposes them (UNSUPPORTED). No examples are fabricated.",
      );
    }

    // --- Example analysis (observable signals only) ---
    const observationsList: ExampleObservations[] = [];
    for (const { example, context } of exampleContexts) {
      const obs = observeExample(example, context);
      observationsList.push(obs);
      example.observedMetadata = {
        usesSuppliedAssets: obs.usesSuppliedAssets,
        format: obs.format,
        durationSeconds: obs.durationSeconds,
        aspectRatio: obs.aspectRatio,
        hookStyle: obs.hookStyle,
        ctaPresent: obs.ctaPresent,
        hashtags: obs.hashtags,
      };
      example.analysisStatus = "ANALYZED";
    }
    if (observationsList.length > 0) {
      observations.push(
        `${observationsList.length} accessible example(s) analyzed for observable creative characteristics.`,
      );
    }

    // --- Pattern extraction ---
    const patterns = this.patternsEngine.analyze(observationsList, examples.length);
    for (const p of patterns) {
      if (p.classification === "OBSERVED") observations.push(`PATTERN (OBSERVED): ${p.pattern}`);
      if (p.classification === "INFERRED") {
        inferences.push({
          classification: "INFERRED",
          statement: p.pattern,
          evidence: `${p.evidenceCount} of ${p.sourceCount} analyzed examples`,
          confidence: p.confidence,
        });
      }
      if (p.classification === "UNKNOWN") unknowns.push(p.pattern);
    }

    // --- Research-informed content mode re-evaluation (§14) ---
    const modeResult = this.refineMode(input, provided, patterns, providedAssets.length);

    // --- Effort analysis (§35, observable evidence only) ---
    const effort = this.estimateEffort(input, modeResult.mode, patterns);

    // --- Recommendations (§15 execution strategy) ---
    if (modeResult.mode === "PROVIDED_CONTENT") {
      recommendations.push("Existing campaign-supplied content can satisfy this campaign — do NOT generate replacement content.");
    }
    if (modeResult.mode === "ORIGINAL_CONTENT") {
      recommendations.push("Original content is required: generate a strategy first, then produce the minimum compliant content.");
    }
    if (modeResult.mode === "AI_GENERATED_CONTENT") {
      recommendations.push("AI generation is explicitly required: run the generation workflow (provider capability permitting).");
    }
    if (modeResult.mode === "HYBRID") {
      recommendations.push("Combine supplied assets with creator additions; track provenance for both tracks.");
    }
    if (modeResult.mode === "REPOST_WITH_REQUIREMENTS") {
      recommendations.push("Reposting is explicitly permitted: apply the required metadata and validate compliance.");
    }
    if (modeResult.mode === "NO_CONTENT_REQUIRED") {
      recommendations.push("No content production needed — complete the required action and its proof.");
    }
    if (modeResult.mode === "UNKNOWN") {
      recommendations.push("Content requirements remain ambiguous — request human clarification before any production.");
    }
    if (input.requirements.aiAllowed === false) {
      recommendations.push("AI generation is prohibited: never request it for this campaign.");
    }

    const researchStatus: ResearchStatus =
      unknowns.length > 0 && examples.length === 0
        ? "COMPLETED_WITH_GAPS"
        : modeResult.mode === "UNKNOWN"
          ? "HUMAN_ACTION_REQUIRED"
          : "COMPLETED";

    // Overall research confidence: coverage of sources, examples, resources.
    const providerSupported = (input.providers ?? []).length === 0 ? 0.5 : 0.3;
    const exampleCoverage = Math.min(1, examples.length / 10);
    const resourceCoverage = Math.min(1, resources.length / 5);
    const confidence = round2(
      Math.max(0.1, Math.min(0.95, 0.3 * providerSupported + 0.35 * exampleCoverage + 0.2 * resourceCoverage + 0.15 * (patterns.length > 0 ? 1 : 0.3))),
    );

    return {
      campaignId: input.campaignId,
      researchStatus,
      sources,
      rules,
      resources,
      providedAssets,
      creatorExamples: examples,
      patterns,
      observations,
      inferences,
      unknowns,
      conflicts,
      recommendations,
      recommendedMode: modeResult.mode,
      recommendedModeReasoning: modeResult.reasoning,
      modeConfidenceDelta: modeResult.confidenceDelta,
      estimatedEffort: effort,
      confidence,
      createdAt: now,
      updatedAt: now,
    };
  }

  /** Evidence-based mode refinement — never contradicts explicit rules. */
  private refineMode(
    input: ResearchInput,
    provided: { signal: "STRONG" | "WEAK" | "NONE"; note: string },
    patterns: CampaignCreativePattern[],
    providedAssetCount: number,
  ): { mode: ContentMode; reasoning: string; confidenceDelta: number } {
    const base = input.contentMode;

    // Explicit rules always win; research only adjusts confidence.
    const suppliedPattern = patterns.find((p) => p.pattern.includes("use supplied campaign assets"));
    const originalPattern = patterns.find((p) => p.classification === "INFERRED" && p.pattern.includes("original creator material"));

    let delta = 0;
    const notes: string[] = [];

    if (base === "PROVIDED_CONTENT" && provided.signal === "STRONG") {
      delta = +0.08;
      notes.push("Rules require supplied assets AND the material references downloadable provided assets (corroborating evidence).");
    }
    if (base === "PROVIDED_CONTENT" && suppliedPattern && suppliedPattern.classification === "OBSERVED") {
      delta += +0.05;
      notes.push(`Example evidence corroborates: ${suppliedPattern.pattern}.`);
    }
    if (base === "UNKNOWN" && provided.signal === "STRONG" && providedAssetCount > 0) {
      // Corroborating resource evidence may PROMOTE an UNKNOWN mode only —
      // this is the single evidence-based promotion path.
      notes.push("Rules were ambiguous, but the campaign explicitly supplies assets; PROVIDED_CONTENT becomes the evidence-backed recommendation (still requires human confirmation of the only-assets rule).");
      return { mode: "PROVIDED_CONTENT", reasoning: notes.join(" "), confidenceDelta: +0.2 };
    }
    if (base === "ORIGINAL_CONTENT" && originalPattern) {
      delta += +0.04;
      notes.push(`Example evidence corroborates original-creator execution: ${originalPattern.pattern}.`);
    }
    if (base === "UNKNOWN" && !provided.signal.startsWith("STRONG")) {
      notes.push("Research found no decisive evidence to resolve the ambiguous mode; human clarification remains required.");
      return { mode: "UNKNOWN", reasoning: notes.join(" "), confidenceDelta: 0 };
    }
    if (delta === 0) {
      notes.push("Research evidence is consistent with the rule-derived mode; confidence unchanged.");
    }
    return { mode: base, reasoning: notes.join(" "), confidenceDelta: round2(delta) };
  }

  /** Effort estimate from observable evidence only (§35). */
  private estimateEffort(
    input: ResearchInput,
    mode: ContentMode,
    patterns: CampaignCreativePattern[],
  ): ResearchReport["estimatedEffort"] {
    const r = input.requirements;
    switch (mode) {
      case "PROVIDED_CONTENT":
        return {
          effort: r.editingRequired === true ? "LIGHT_EDIT" : "SIMPLE_REPOST",
          confidence: 0.8,
          reasoning: "Campaign supplies the content; effort is import, validate and publish (plus optional light edit if required).",
        };
      case "REPOST_WITH_REQUIREMENTS":
        return { effort: "SIMPLE_REPOST", confidence: 0.8, reasoning: "Reposting existing material with metadata requirements." };
      case "NO_CONTENT_REQUIRED":
        return { effort: "SIMPLE_REPOST", confidence: 0.85, reasoning: "Action-only campaign; no production effort." };
      case "AI_GENERATED_CONTENT":
        return {
          effort: "AI_GENERATION",
          confidence: 0.7,
          reasoning: "AI generation workflow: concept, prompt, generation, inspection, compliance.",
        };
      case "HYBRID":
        return {
          effort: "HYBRID_PRODUCTION",
          confidence: 0.65,
          reasoning: "Supplied assets plus creator additions; both tracks are produced and combined.",
        };
      case "ORIGINAL_CONTENT": {
        const narrationCommon = patterns.some((p) => p.pattern.includes("narration"));
        return {
          effort: narrationCommon ? "VOICEOVER" : "ORIGINAL_SCRIPT",
          confidence: 0.55,
          reasoning: narrationCommon
            ? "Original content with observed narration patterns among examples (observable evidence only)."
            : "Original content requiring script and production; private creator processes are not assumed.",
        };
      }
      default:
        return null;
    }
  }
}

function inferPlatform(url: string | null): string | null {
  if (!url) return null;
  const u = url.toLowerCase();
  if (u.includes("instagram.com")) return "instagram";
  if (u.includes("youtube.com") || u.includes("youtu.be")) return "youtube";
  if (u.includes("tiktok.com")) return "tiktok";
  if (u.includes("x.com") || u.includes("twitter.com")) return "x";
  return null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
