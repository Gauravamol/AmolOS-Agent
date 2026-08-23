import type { EvidenceKind } from "@amolos/core";

/**
 * Canonical content modes (Phase 3 §3).
 *
 * The agent MUST determine which of these a campaign requires BEFORE any
 * content strategy or generation work. A campaign is never assumed to need
 * newly generated content.
 */
export const CONTENT_MODES = [
  "PROVIDED_CONTENT",
  "ORIGINAL_CONTENT",
  "AI_GENERATED_CONTENT",
  "HYBRID",
  "REPOST_WITH_REQUIREMENTS",
  "NO_CONTENT_REQUIRED",
  "UNKNOWN",
] as const;

export type ContentMode = (typeof CONTENT_MODES)[number];

export const CONTENT_MODE_LABELS: Record<ContentMode, string> = {
  PROVIDED_CONTENT: "Provided Content",
  ORIGINAL_CONTENT: "Original Content",
  AI_GENERATED_CONTENT: "AI-Generated Content",
  HYBRID: "Hybrid (supplied assets + creator content)",
  REPOST_WITH_REQUIREMENTS: "Repost With Requirements",
  NO_CONTENT_REQUIRED: "No Content Required",
  UNKNOWN: "Unknown",
};

/**
 * Canonical workflow steps per mode (§3). The execution planner uses these.
 */
export const MODE_WORKFLOWS: Record<ContentMode, readonly string[]> = {
  PROVIDED_CONTENT: [
    "CAMPAIGN_ASSETS",
    "DOWNLOAD/IMPORT",
    "VALIDATE",
    "METADATA",
    "COMPLIANCE",
    "READY_TO_PUBLISH",
  ],
  ORIGINAL_CONTENT: [
    "AUDIENCE",
    "STRATEGY",
    "CONCEPT",
    "SCRIPT",
    "ASSET_PLAN",
    "GENERATION/PRODUCTION",
    "COMPLIANCE",
    "READY_TO_PUBLISH",
  ],
  AI_GENERATED_CONTENT: [
    "RULES",
    "AI_REQUIREMENT",
    "CONCEPT",
    "PROMPT",
    "VIDEO/IMAGE_GENERATION",
    "QUALITY",
    "COMPLIANCE",
    "READY_TO_PUBLISH",
  ],
  HYBRID: [
    "SUPPLIED_ASSETS",
    "PLUS_ORIGINAL_OR_AI_CONTENT",
    "COMBINE",
    "VALIDATE",
    "COMPLIANCE",
    "READY_TO_PUBLISH",
  ],
  REPOST_WITH_REQUIREMENTS: [
    "SOURCE_MATERIAL",
    "VERIFY_REPOST_PERMISSION",
    "APPLY_REQUIRED_METADATA_OR_MODIFICATIONS",
    "COMPLIANCE",
    "READY_TO_PUBLISH",
  ],
  NO_CONTENT_REQUIRED: ["VERIFY_NON_CONTENT_ACTION", "EXECUTE_ACTION", "SUBMIT_PROOF"],
  UNKNOWN: ["HUMAN_CLARIFICATION_REQUIRED"],
};

/**
 * Structured content requirement model (§4).
 *
 * Booleans are TRI-STATE: true | false | null. null means UNKNOWN — the
 * campaign material does not answer this question. These fields are NEVER
 * collapsed into a single boolean and UNKNOWN is never silently converted
 * into a positive value.
 */
export interface ContentRequirements {
  contentMode: ContentMode;

  /** Must new content be produced at all? null = UNKNOWN. */
  newContentRequired: boolean | null;
  /** Must the creator produce original content? null = UNKNOWN. */
  originalContentRequired: boolean | null;
  /** Is AI-generated content permitted? null = UNKNOWN. */
  aiAllowed: boolean | null;
  /** Is AI-generated content REQUIRED? null = UNKNOWN. */
  aiRequired: boolean | null;
  /** Does the campaign supply assets that must be used? null = UNKNOWN. */
  providedAssetsRequired: boolean | null;
  /** Is editing of supplied assets allowed? null = UNKNOWN. */
  editingAllowed: boolean | null;
  /** Is editing of supplied assets required? null = UNKNOWN. */
  editingRequired: boolean | null;
  /** Is reposting/republishing explicitly permitted? null = UNKNOWN. */
  repostingAllowed: boolean | null;
  /** Explicit action-only campaign (registration/link placement, no posting). */
  actionOnly: boolean;

  platforms: string[];
  contentTypes: string[];
  requiredHashtags: string[];
  requiredMentions: string[];
  captionRequirements: string[];
  ctaRequirements: string[];
  /** Posting frequency requirement (e.g. "2 posts per week"), if stated. */
  frequency: string | null;
  deadline: string | null;
  submissionRequirements: string[];
  forbiddenContent: string[];
  /** Requirement dimensions that could not be determined. */
  unknownRequirements: string[];
  /** 0-100 share of signals that were OBSERVED rather than inferred. */
  confidence: number;
}

export function emptyRequirements(): ContentRequirements {
  return {
    contentMode: "UNKNOWN",
    newContentRequired: null,
    originalContentRequired: null,
    aiAllowed: null,
    aiRequired: null,
    providedAssetsRequired: null,
    editingAllowed: null,
    editingRequired: null,
    repostingAllowed: null,
    actionOnly: false,
    platforms: [],
    contentTypes: [],
    requiredHashtags: [],
    requiredMentions: [],
    captionRequirements: [],
    ctaRequirements: [],
    frequency: null,
    deadline: null,
    submissionRequirements: [],
    forbiddenContent: [],
    unknownRequirements: [],
    confidence: 0,
  };
}

/** Evidence record for one requirement field (§5). */
export interface RequirementEvidenceRecord {
  field: string;
  value: string;
  classification: EvidenceKind;
  /** The campaign text that produced this finding (null for UNKNOWN). */
  sourceText: string | null;
  /** Where the evidence came from: "description" | "requirements" | structured field. */
  sourceReference: string;
  interpretation: string;
  confidence: number;
}

/** A detected contradiction between campaign rules (§6). */
export interface RuleConflictFinding {
  code: "RULE_CONFLICT";
  conflictingRules: string[];
  severity: "medium" | "high";
  description: string;
  possibleInterpretations: string[];
  recommendedAction: string;
}

/** A detected ambiguity — insufficient specification (§7). */
export interface RuleAmbiguityFinding {
  code: "RULE_AMBIGUITY";
  description: string;
  uncertainFields: string[];
}

export interface CompiledRequirements {
  contentMode: ContentMode;
  requirements: ContentRequirements;
  evidence: RequirementEvidenceRecord[];
  conflicts: RuleConflictFinding[];
  ambiguities: RuleAmbiguityFinding[];
  humanActionRequired: boolean;
  humanActionReason: string | null;
  /** Candidate modes when the classifier was not confident. */
  candidates: ContentMode[];
  compiledBy: "deterministic" | "deterministic+llm";
  modeReasoning: string;
}
