import type { EvidenceKind } from "@amolos/core";
import {
  type CompiledRequirements,
  type ContentRequirements,
  type RequirementEvidenceRecord,
  type RuleAmbiguityFinding,
  type RuleConflictFinding,
  emptyRequirements,
} from "./modes.js";
import {
  type CampaignText,
  type ContentSignal,
  extractContentSignals,
  hasExplicitSignal,
  hasSignal,
} from "./signals.js";

/** Structured rules from the Phase 2 extraction (subset we consume here). */
export interface Phase2RuleLike {
  ruleKey: string;
  value: string | null;
  evidence: string;
}

export interface CompilerCampaignInput extends CampaignText {
  name: string;
  platforms: string[];
  deadline: string | null;
  sourceUrl: string | null;
}

export interface CompileInput {
  campaign: CompilerCampaignInput;
  rules: Phase2RuleLike[];
}

function evidence(
  field: string,
  value: string,
  classification: EvidenceKind,
  sourceText: string | null,
  sourceReference: string,
  interpretation: string,
  confidence: number,
): RequirementEvidenceRecord {
  return { field, value, classification, sourceText, sourceReference, interpretation, confidence };
}

/**
 * RequirementCompiler (§4–§7).
 *
 * Deterministic compilation of campaign material into the structured
 * content-requirement model. Every field keeps its own evidence record;
 * fields without signals stay UNKNOWN (null). Conflicts and ambiguities are
 * detected — never silently resolved.
 */
export class RequirementCompiler {
  compile(input: CompileInput): CompiledRequirements {
    const { campaign } = input;
    const signals = extractContentSignals(campaign);
    const req = emptyRequirements();

    const ev: RequirementEvidenceRecord[] = [];
    const conflicts: RuleConflictFinding[] = [];
    const ambiguities: RuleAmbiguityFinding[] = [];

    // ---- Structured fields (always OBSERVED when present) ----
    const rule = (key: string): Phase2RuleLike | undefined =>
      input.rules.find((r) => r.ruleKey === key);

    if (campaign.platforms.length > 0) {
      req.platforms = campaign.platforms;
      ev.push(
        evidence(
          "platforms",
          campaign.platforms.join(", "),
          "OBSERVED",
          campaign.platforms.join(", "),
          "campaign.platforms",
          "Platforms required by the campaign",
          100,
        ),
      );
    }
    const hashtags = rule("required_hashtags");
    if (hashtags?.value) {
      req.requiredHashtags = hashtags.value.split(/\s+/).filter((t) => t.startsWith("#"));
      ev.push(
        evidence(
          "requiredHashtags",
          req.requiredHashtags.join(" "),
          "OBSERVED",
          hashtags.value,
          "rule:required_hashtags",
          "Hashtags that must appear in the published content",
          100,
        ),
      );
    }
    const mentions = rule("required_mentions");
    if (mentions?.value) {
      req.requiredMentions = mentions.value.split(/\s+/).filter((t) => t.startsWith("@"));
      ev.push(
        evidence(
          "requiredMentions",
          req.requiredMentions.join(" "),
          "OBSERVED",
          mentions.value,
          "rule:required_mentions",
          "Accounts that must be mentioned",
          100,
        ),
      );
    }
    const frequency = rule("posting_frequency");
    if (frequency?.value) {
      req.frequency = frequency.value;
      ev.push(
        evidence("frequency", frequency.value, "OBSERVED", frequency.value, "rule:posting_frequency", "Required posting cadence", 100),
      );
    }
    const forbidden = rule("forbidden_content");
    if (forbidden?.value) {
      req.forbiddenContent = forbidden.value.split(" | ").filter(Boolean);
      ev.push(
        evidence("forbiddenContent", forbidden.value, "OBSERVED", forbidden.value, "rule:forbidden_content", "Prohibited content categories", 100),
      );
    }
    if (campaign.deadline) {
      req.deadline = campaign.deadline;
      ev.push(evidence("deadline", campaign.deadline, "OBSERVED", campaign.deadline, "campaign.deadline", "Campaign deadline", 100));
    }

    // Submission requirements (deterministic patterns).
    const submissionMatch =
      /\b(?:submit|send|provide)\s+(?:us\s+|the\s+|your\s+)?(?:link|url|screenshot|proof|post\s+url|posting\s+proof)\b/i.exec(
        `${campaign.requirements ?? ""}\n${campaign.description ?? ""}`,
      );
    if (submissionMatch) {
      req.submissionRequirements.push(submissionMatch[0].trim());
      ev.push(
        evidence(
          "submissionRequirements",
          submissionMatch[0].trim(),
          "OBSERVED",
          submissionMatch[0].trim(),
          "requirements",
          "Proof of posting required after publishing",
          90,
        ),
      );
    }

    // ---- Content-mode axes from deterministic signals ----
    const provided = hasExplicitSignal(signals, "provided_assets");
    const providedOnly = hasExplicitSignal(signals, "provided_only");
    const original = hasExplicitSignal(signals, "original_content");
    const additions = hasExplicitSignal(signals, "creator_additions");
    const aiReq = hasExplicitSignal(signals, "ai_required");
    const aiOk = hasExplicitSignal(signals, "ai_allowed");
    const aiNo = hasExplicitSignal(signals, "ai_prohibited");
    const editReq = hasExplicitSignal(signals, "editing_required");
    const editOk = hasExplicitSignal(signals, "editing_allowed");
    const editNo = hasExplicitSignal(signals, "editing_prohibited");
    const repostReq = hasExplicitSignal(signals, "repost_required");
    const repostOk = hasExplicitSignal(signals, "repost_permitted");
    const noContent = hasExplicitSignal(signals, "no_content");
    const weakCreate = hasSignal(signals, "weak_create");

    const setTri = (
      field: keyof ContentRequirements & string,
      value: boolean,
      signal: ContentSignal | undefined,
      interpretation: string,
    ) => {
      // Only set if not already set (first explicit signal wins for evidence;
      // conflicts are handled separately).
      if ((req[field] as boolean | null) !== null) return;
      (req[field] as boolean | null) = value;
      ev.push(
        evidence(
          field,
          String(value),
          "OBSERVED",
          signal?.matched ?? null,
          signal?.source ?? "campaign text",
          interpretation,
          signal?.strength === "explicit" ? 90 : 45,
        ),
      );
    };

    if (provided) setTri("providedAssetsRequired", true, provided, "Campaign explicitly supplies assets that must be used");
    if (original) setTri("originalContentRequired", true, original, "Campaign explicitly requires creator-produced original content");
    if (additions) setTri("originalContentRequired", true, additions, "Campaign requires the creator's own narration/commentary/intro — original material");
    if (aiReq) {
      setTri("aiRequired", true, aiReq, "Campaign explicitly requires AI-generated content");
      setTri("aiAllowed", true, aiReq, "AI generation is required, therefore permitted");
    }
    if (aiOk && !aiReq) setTri("aiAllowed", true, aiOk, "Campaign explicitly permits (but does not require) AI content");
    if (aiNo) {
      setTri("aiAllowed", false, aiNo, "Campaign explicitly prohibits AI-generated content");
      setTri("aiRequired", false, aiNo, "AI generation is prohibited, so it cannot be required");
    }
    if (editReq) setTri("editingRequired", true, editReq, "Campaign requires editing/customization of the material");
    if (editOk) setTri("editingAllowed", true, editOk, "Campaign explicitly permits editing");
    if (editNo) setTri("editingAllowed", false, editNo, "Campaign prohibits modification — assets must be used as-is");
    if (repostReq || repostOk) setTri("repostingAllowed", true, (repostReq ?? repostOk)!, "Campaign explicitly permits/requires reposting");
    if (noContent) {
      req.actionOnly = true;
      setTri("newContentRequired", false, noContent, "Campaign explicitly requires no content creation — action only");
      setTri("originalContentRequired", false, noContent, "No content means no original content requirement");
      setTri("aiRequired", false, noContent, "No content means no AI generation");
      setTri("providedAssetsRequired", false, noContent, "No publishing means no asset publishing requirement");
    }
    if (providedOnly) {
      setTri("newContentRequired", false, providedOnly, "Campaign restricts execution to the supplied assets only");
      setTri("originalContentRequired", false, providedOnly, "Original content is excluded by the only-supplied-assets rule");
      setTri("aiRequired", false, providedOnly, "AI generation would create new content, which the campaign excludes");
      setTri("aiAllowed", false, providedOnly, "AI generation would create new content, which the campaign excludes");
    }
    if (original && !providedOnly && !provided) {
      setTri("newContentRequired", true, original, "Original content implies new content must be produced");
    }
    if (additions && provided) {
      setTri("newContentRequired", true, additions, "Creator additions on top of supplied assets mean new material is created");
    }
    if (aiReq) {
      setTri("newContentRequired", true, aiReq, "AI-generated content is new content");
    }

    // ---- Conservative inferences (never upgrades UNKNOWN to positive) ----
    // Original content required and no AI clause: AI generation is not REQUIRED
    // (it may or may not be permitted — that stays its own field).
    if (req.originalContentRequired === true && req.aiRequired === null) {
      req.aiRequired = false;
      ev.push(
        evidence(
          "aiRequired",
          "false",
          "INFERRED",
          original?.matched ?? additions?.matched ?? null,
          "inference:original-content-required",
          "The campaign explicitly requires creator-produced original content, so AI generation is not required (permission is a separate field).",
          60,
        ),
      );
    }
    // AI explicitly permitted but nothing requires it.
    if (req.aiAllowed === true && req.aiRequired === null) {
      req.aiRequired = false;
      ev.push(
        evidence(
          "aiRequired",
          "false",
          "INFERRED",
          aiOk?.matched ?? null,
          "inference:ai-permitted-not-required",
          "AI content is permitted but no rule requires it.",
          65,
        ),
      );
    }

    // ---- Conflict detection (§6) ----
    if (providedOnly && (original || additions)) {
      conflicts.push({
        code: "RULE_CONFLICT",
        conflictingRules: [providedOnly!.matched, (original ?? additions)!.matched],
        severity: "high",
        description:
          "The campaign requires using ONLY the supplied assets while also requiring original creator content. These cannot both hold.",
        possibleInterpretations: [
          "The supplied-asset restriction applies only to the video track, and the creator's original audio/narration is expected on top (HYBRID).",
          "The 'original content' clause is boilerplate and the supplied-asset rule is the real requirement (PROVIDED_CONTENT).",
        ],
        recommendedAction:
          "Ask the campaign operator or brand for clarification before any execution. Do not generate or publish anything yet.",
      });
    }
    if (aiReq && aiNo) {
      conflicts.push({
        code: "RULE_CONFLICT",
        conflictingRules: [aiReq!.matched, aiNo!.matched],
        severity: "high",
        description: "The campaign both REQUIRES and PROHIBITS AI-generated content.",
        possibleInterpretations: [
          "The prohibition targets a specific AI use (e.g. fully-AI avatars) while AI assistance is otherwise required.",
        ],
        recommendedAction: "Human clarification required. AI generation must not be requested while the conflict stands.",
      });
    }
    if (providedOnly && aiReq) {
      conflicts.push({
        code: "RULE_CONFLICT",
        conflictingRules: [providedOnly!.matched, aiReq!.matched],
        severity: "high",
        description: "The campaign allows ONLY supplied assets yet also requires AI-generated content.",
        possibleInterpretations: ["The AI requirement may refer to metadata (captions/thumbnails) rather than the video itself."],
        recommendedAction: "Human clarification required before any generation request.",
      });
    }
    if (editReq && editNo) {
      conflicts.push({
        code: "RULE_CONFLICT",
        conflictingRules: [editReq!.matched, editNo!.matched],
        severity: "medium",
        description: "The campaign requires editing while prohibiting modification of the assets.",
        possibleInterpretations: [
          "Editing of caption/metadata is required while the video file itself must stay unmodified.",
        ],
        recommendedAction: "Treat the asset as unmodified and request clarification about what may be edited.",
      });
    }
    if (repostReq && original && !provided) {
      conflicts.push({
        code: "RULE_CONFLICT",
        conflictingRules: [repostReq!.matched, original!.matched],
        severity: "medium",
        description: "The campaign asks to repost existing material while also requiring original content.",
        possibleInterpretations: [
          "Both are separate deliverables (a repost AND an original post).",
          "One of the two clauses is optional.",
        ],
        recommendedAction: "Request clarification on whether both deliverables are mandatory.",
      });
    }

    // ---- Ambiguity detection (§7) ----
    const contentAxesKnown =
      req.providedAssetsRequired !== null ||
      req.originalContentRequired !== null ||
      req.aiRequired !== null ||
      req.repostingAllowed !== null ||
      req.newContentRequired === false;
    if (!contentAxesKnown && weakCreate) {
      ambiguities.push({
        code: "RULE_AMBIGUITY",
        description:
          "Campaign language only contains vague creation instructions (e.g. \"create engaging content\"). This is not sufficient to determine the required content model, and never justifies assuming AI generation.",
        uncertainFields: ["newContentRequired", "originalContentRequired", "aiAllowed", "contentMode"],
      });
    } else if (!contentAxesKnown) {
      ambiguities.push({
        code: "RULE_AMBIGUITY",
        description:
          "The campaign material does not specify what content is required (no supplied assets, no original-content requirement, no AI clause, no repost permission, no no-content statement).",
        uncertainFields: [
          "newContentRequired",
          "originalContentRequired",
          "aiAllowed",
          "aiRequired",
          "providedAssetsRequired",
          "editingAllowed",
          "repostingAllowed",
          "contentMode",
        ],
      });
    }
    if (provided && !providedOnly && !original && !additions && !aiReq) {
      // Assets are supplied but it is unclear whether anything else is expected.
      ambiguities.push({
        code: "RULE_AMBIGUITY",
        description:
          "The campaign supplies assets but does not state whether they must be used exclusively or whether creator additions are expected.",
        uncertainFields: ["newContentRequired", "originalContentRequired"],
      });
    }

    for (const amb of ambiguities) {
      for (const f of amb.uncertainFields) {
        if (!req.unknownRequirements.includes(f)) req.unknownRequirements.push(f);
      }
    }

    // ---- Confidence (share of explicit evidence among content axes) ----
    const axes: Array<boolean | null> = [
      req.providedAssetsRequired,
      req.originalContentRequired,
      req.aiAllowed,
      req.aiRequired,
      req.editingAllowed,
      req.editingRequired,
      req.repostingAllowed,
    ];
    const known = axes.filter((v) => v !== null).length;
    const weakPenalty = weakCreate && known === 0 ? 0.5 : 1;
    const conflictPenalty = conflicts.length > 0 ? 0.5 : 1;
    req.confidence = Math.round(
      Math.max(0, Math.min(100, (known / axes.length) * 100 * weakPenalty * conflictPenalty)),
    );

    const humanActionRequired =
      conflicts.some((c) => c.severity === "high") || (contentAxesKnown === false && req.confidence < 50);
    const humanActionReason = conflicts.some((c) => c.severity === "high")
      ? "High-severity rule conflict detected — the agent will not choose an interpretation on its own."
      : contentAxesKnown === false
        ? "Content requirements are materially ambiguous — human clarification needed before execution."
        : null;

    // Preliminary mode set by the deterministic classifier (see classifier.ts);
    // the compiler leaves UNKNOWN for the classifier to refine.
    return {
      contentMode: "UNKNOWN",
      requirements: req,
      evidence: ev,
      conflicts,
      ambiguities,
      humanActionRequired,
      humanActionReason,
      candidates: [],
      compiledBy: "deterministic",
      modeReasoning: "Deterministic compilation of campaign material into structured requirements.",
    };
  }
}
