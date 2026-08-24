/**
 * Task Requirement Compiler (Phase 5 addendum §3).
 *
 * Converts a TaskIntelligenceResult into a fully-structured task requirement
 * record: objective / inputs / outputs / required capabilities / required
 * tools / required platform / required account / required credentials /
 * required email / content mode / deadline / quality requirements / campaign
 * rules / submission requirements / constraints / prohibited actions /
 * unknowns / confidence / evidence.
 *
 * Every important decision preserves OBSERVED / INFERRED / UNKNOWN.
 * UNKNOWN must never silently become fact — if a field cannot be determined,
 * it remains null and is surfaced in `unknowns`.
 */

import type { ContentMode } from "@amolos/content";
import type { TaskCapability, TaskEvidence, TaskIntelligenceResult, TaskType } from "./task-intelligence.js";

export interface EvidenceField<T> {
  value: T | null;
  evidence: TaskEvidence;
  reason: string;
}

export interface CompiledTaskRequirements {
  objective: EvidenceField<string>;
  inputs: EvidenceField<string[]>;
  outputs: EvidenceField<string[]>;
  requiredCapabilities: TaskCapability[];
  requiredTools: EvidenceField<string[]>;
  requiredPlatform: EvidenceField<string>;
  requiredAccount: EvidenceField<string>;
  requiredCredentials: EvidenceField<string[]>;
  requiredEmail: EvidenceField<boolean>;
  contentMode: EvidenceField<ContentMode | string>;
  deadline: EvidenceField<string>;
  qualityRequirements: EvidenceField<string[]>;
  campaignRules: EvidenceField<string[]>;
  submissionRequirements: EvidenceField<string[]>;
  constraints: EvidenceField<string[]>;
  prohibitedActions: EvidenceField<TaskCapability[]>;
  unknowns: string[];
  confidence: number;
  evidence: Array<{ field: string; tag: TaskEvidence; reason: string }>;
  /** Final human-action flag compiled across all signals. */
  humanActionRequired: boolean;
  humanActionReason: string | null;
  /** Stable id of the task compile record (assigned by the caller/repo). */
  taskId: string | null;
  /** The originating campaign id. */
  campaignId: string | null;
}

export interface TaskRequirementCompilerInput {
  taskId?: string;
  campaignId?: string;
  /** Raw campaign text — the compiler extracts objective/inputs/outputs from it. */
  campaignText: string;
  /** The structured intelligence result from TaskIntelligenceEngine. */
  intelligence: TaskIntelligenceResult;
  /** Optional Phase 3 content mode (PROVIDED_CONTENT / AI_GENERATED_CONTENT / etc.). */
  contentMode?: ContentMode | string | null;
  /** Platform list (e.g. ["youtube"]). */
  platforms?: string[];
  /** Deadline ISO string if known. */
  deadline?: string | null;
  /** Reward model string (e.g. "CPM $4.50"). */
  rewardModel?: string | null;
  /** Resource URLs already discovered. */
  resourceUrls?: string[];
}

const BLANK: TaskEvidence = "UNKNOWN";

function observed<T>(value: T | null, reason: string): EvidenceField<T> {
  return { value, evidence: value == null ? BLANK : "OBSERVED", reason };
}
function inferred<T>(value: T | null, reason: string): EvidenceField<T> {
  return { value, evidence: value == null ? BLANK : "INFERRED", reason };
}

/**
 * TaskRequirementCompiler.
 *
 * The compiler is deterministic and side-effect-free: the same input always
 * produces the same output. LLM-assist is layered ABOVE this compiler (the
 * caller may merge LLM hints into the input before calling), never inside
 * it — that way the compiler never silently overrides deterministic data.
 */
export class TaskRequirementCompiler {
  compile(input: TaskRequirementCompilerInput): CompiledTaskRequirements {
    const text = input.campaignText ?? "";
    const intel = input.intelligence;

    const objective = this.extractObjective(text, intel.taskType);
    const inputs = this.extractInputs(text, intel.taskType, input.resourceUrls ?? []);
    const outputs = this.extractOutputs(text, intel.taskType, intel.platformCapabilities);
    const requiredTools = this.deriveRequiredTools(intel.requiredCapabilities);
    const requiredPlatform = this.deriveRequiredPlatform(input.platforms ?? [], intel.platformCapabilities);
    const requiredAccount = this.deriveRequiredAccount(intel.requiredCapabilities, input.platforms ?? []);
    const requiredCredentials = this.deriveRequiredCredentials(requiredPlatform.value, requiredAccount.value);
    const requiredEmail = this.deriveRequiredEmail(intel.taskType, requiredAccount.value);
    const contentMode = observed(input.contentMode ?? null, "Phase 3 content mode classifier output");
    const deadline = observed(input.deadline ?? null, "campaign deadline");
    const qualityRequirements = this.extractQualityRequirements(text);
    const campaignRules = this.extractCampaignRules(text);
    const submissionRequirements = this.extractSubmissionRequirements(text, intel.taskType);
    const constraints = this.extractConstraints(text, intel.prohibitedCapabilities);
    const prohibitedActions = observed(intel.prohibitedCapabilities, "from prohibited-capability detection");
    const unknowns: string[] = [];
    if (!objective.value) unknowns.push("objective");
    if (!requiredPlatform.value) unknowns.push("requiredPlatform");
    if (!requiredAccount.value && intel.requiredCapabilities.some((c) => c.includes("UPLOAD") || c.includes("PUBLISH"))) {
      unknowns.push("requiredAccount");
    }
    if (intel.taskType === "OTHER") unknowns.push("taskType (no canonical pattern matched)");

    const evidence: CompiledTaskRequirements["evidence"] = [
      { field: "objective", tag: objective.evidence, reason: objective.reason },
      { field: "inputs", tag: inputs.evidence, reason: inputs.reason },
      { field: "outputs", tag: outputs.evidence, reason: outputs.reason },
      { field: "requiredTools", tag: requiredTools.evidence, reason: requiredTools.reason },
      { field: "requiredPlatform", tag: requiredPlatform.evidence, reason: requiredPlatform.reason },
      { field: "requiredAccount", tag: requiredAccount.evidence, reason: requiredAccount.reason },
      { field: "requiredCredentials", tag: requiredCredentials.evidence, reason: requiredCredentials.reason },
      { field: "requiredEmail", tag: requiredEmail.evidence, reason: requiredEmail.reason },
      { field: "contentMode", tag: contentMode.evidence, reason: contentMode.reason },
      { field: "deadline", tag: deadline.evidence, reason: deadline.reason },
      { field: "qualityRequirements", tag: qualityRequirements.evidence, reason: qualityRequirements.reason },
      { field: "campaignRules", tag: campaignRules.evidence, reason: campaignRules.reason },
      { field: "submissionRequirements", tag: submissionRequirements.evidence, reason: submissionRequirements.reason },
      { field: "constraints", tag: constraints.evidence, reason: constraints.reason },
      { field: "prohibitedActions", tag: prohibitedActions.evidence, reason: prohibitedActions.reason },
    ];

    const humanActionRequired = intel.humanActionRequired || unknowns.length >= 3;
    const humanActionReason = intel.humanActionReason
      ?? (unknowns.length >= 3 ? `Task compile has ${unknowns.length} unknowns: ${unknowns.join(", ")} — confirm the workflow.` : null);

    return {
      objective,
      inputs,
      outputs,
      requiredCapabilities: intel.requiredCapabilities,
      requiredTools,
      requiredPlatform,
      requiredAccount,
      requiredCredentials,
      requiredEmail,
      contentMode,
      deadline,
      qualityRequirements,
      campaignRules,
      submissionRequirements,
      constraints,
      prohibitedActions,
      unknowns,
      confidence: intel.confidence,
      evidence,
      humanActionRequired,
      humanActionReason,
      taskId: input.taskId ?? null,
      campaignId: input.campaignId ?? null,
    };
  }

  private extractObjective(text: string, taskType: TaskType): EvidenceField<string> {
    const firstSentence = text.split(/[.!?\n]/)[0]?.trim() ?? "";
    if (firstSentence.length > 5) {
      return observed(firstSentence.slice(0, 240), `first sentence of campaign text (taskType=${taskType})`);
    }
    return inferred(`Produce ${taskType.toLowerCase().replace(/_/g, " ")} content per the campaign instructions.`, "no explicit objective sentence — inferred from task type");
  }

  private extractInputs(text: string, taskType: TaskType, resourceUrls: string[]): EvidenceField<string[]> {
    const inputs: string[] = [];
    if (resourceUrls.length > 0) {
      inputs.push(...resourceUrls.map((u) => `resource:${u}`));
      return observed(inputs, `discovered ${resourceUrls.length} resource URL(s) in the campaign material`);
    }
    // Heuristic inputs by task type.
    const defaults: Partial<Record<TaskType, string[]>> = {
      PODCAST_CLIPPING: ["podcast_source_video"],
      VIDEO_EDITING: ["source_video"],
      CONTENT_REPURPOSING: ["source_video"],
      SUBMISSION: ["published_post_url"],
      CAMPAIGN_PROVIDED_VIDEO_UPLOAD: ["supplied_video_file"],
      CAMPAIGN_PROVIDED_IMAGE_UPLOAD: ["supplied_image_file"],
      CAMPAIGN_PROVIDED_CREATIVE: ["supplied_creative"],
      OTHER: [],
    };
    const inferredDefaults = defaults[taskType] ?? [];
    if (inferredDefaults.length > 0) {
      return inferred(inferredDefaults, `inferred from task type ${taskType} — no explicit resource URLs discovered`);
    }
    return { value: [], evidence: BLANK, reason: "no inputs identified — confirm resource supply with the campaign operator" };
  }

  private extractOutputs(text: string, taskType: TaskType, platformCaps: TaskCapability[]): EvidenceField<string[]> {
    const out: string[] = [];
    // Explicit count clauses: "five vertical clips", "3 shorts", "10 thumbnails".
    // Word-numbers ("five", "three", "a dozen") are normalized to digits.
    const WORD_NUMBERS: Record<string, string> = {
      one: "1", two: "2", three: "3", four: "4", five: "5", six: "6",
      seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12",
      couple: "2", dozen: "12",
    };
    const countMatch = text.match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|couple|dozen)\s+(vertical clips?|clips?|shorts?|reels?|thumbnails?|images?|videos?|stories?)\b/i);
    if (countMatch) {
      const raw = countMatch[1]!.toLowerCase();
      const n = /^\d+$/.test(raw) ? raw : WORD_NUMBERS[raw] ?? raw;
      out.push(`${n} ${countMatch[2]!.toLowerCase()}`);
    }
    if (platformCaps.includes("YOUTUBE_UPLOAD")) out.push("youtube_post");
    if (platformCaps.includes("INSTAGRAM_PUBLISH")) out.push("instagram_post");
    if (platformCaps.includes("WHOP_SUBMIT")) out.push("whop_submission");
    if (out.length === 0) {
      out.push(`${taskType.toLowerCase().replace(/_/g, " ")}_output`);
      return inferred(out, "no explicit output count or platform inferred — defaulted to task-type output");
    }
    return observed(out, "outputs derived from explicit count/platform signals");
  }

  private deriveRequiredTools(caps: TaskCapability[]): EvidenceField<string[]> {
    if (caps.length === 0) {
      return { value: [], evidence: BLANK, reason: "no capabilities required — no tools selected yet" };
    }
    // Map capability → canonical tool name (the tool registry resolves these to providers).
    const toolMap: Partial<Record<TaskCapability, string>> = {
      TEXT_TO_VIDEO: "video_generator",
      IMAGE_TO_VIDEO: "video_generator",
      TEXT_TO_IMAGE: "image_generator",
      TEXT_GENERATION: "llm",
      TRIM: "video_editor",
      CUT: "video_editor",
      MERGE: "video_editor",
      RESIZE: "video_editor",
      CAPTIONS: "caption_generator",
      AUDIO_MIXING: "audio_mixer",
      TRANSITIONS: "video_editor",
      VERTICAL_FORMAT: "video_editor",
      HORIZONTAL_FORMAT: "video_editor",
      SUBTITLE_BURN: "video_editor",
      TRANSLATION: "llm",
      DUBBING: "audio_mixer",
      VOICEOVER: "audio_mixer",
      FORMAT_CONVERSION: "video_editor",
      ASSET_COMBINATION: "video_editor",
      TRANSCRIPTION: "transcriber",
      SPEAKER_SEGMENTATION: "transcriber",
      HIGHLIGHT_DETECTION: "highlight_ranker",
      SEGMENT_ANALYSIS: "highlight_ranker",
      HIGHLIGHT_RANKING: "highlight_ranker",
      CLIP_EXTRACTION: "video_editor",
      IMAGE_ANALYSIS: "vision_analyzer",
      VIDEO_FRAME_ANALYSIS: "vision_analyzer",
      OCR: "vision_analyzer",
      AUDIO_ANALYSIS: "audio_analyzer",
      VIDEO_SELF_INSPECTION: "video_inspector",
      COMPLIANCE_CHECK: "compliance_engine",
      QUALITY_SCORING: "quality_scorer",
      YOUTUBE_UPLOAD: "youtube_publisher",
      INSTAGRAM_PUBLISH: "instagram_publisher",
      WHOP_SUBMIT: "whop_submitter",
      URL_PROOF_COLLECTION: "proof_collector",
      SSRF_SAFE_DOWNLOAD: "asset_downloader",
      ASSET_ANALYSIS: "asset_analyzer",
      ACCOUNT_LOGIN: "account_connector",
      ACCOUNT_SIGNUP: "account_creator",
      EMAIL_VERIFICATION: "email_provider",
      OAUTH_HANDSHAKE: "oauth_connector",
      HUMAN_VERIFICATION: "human_checkpoint",
    };
    const tools = caps.map((c) => toolMap[c] ?? "unknown_tool");
    return inferred([...new Set(tools)], "tools mapped 1:1 from required capabilities");
  }

  private deriveRequiredPlatform(platforms: string[], platformCaps: TaskCapability[]): EvidenceField<string> {
    if (platforms.length === 1) {
      return observed(platforms[0]!, "single platform declared on the campaign");
    }
    if (platformCaps.length === 1) {
      const cap = platformCaps[0]!;
      const inferredPlatform = cap === "YOUTUBE_UPLOAD" ? "youtube" : cap === "INSTAGRAM_PUBLISH" ? "instagram" : cap === "WHOP_SUBMIT" ? "whop" : null;
      if (inferredPlatform) return inferred(inferredPlatform, "inferred from the only platform capability detected");
    }
    if (platforms.length > 1) {
      return inferred(platforms.join("|"), "multiple platforms declared — split task per platform");
    }
    return { value: null, evidence: BLANK, reason: "no platform declared — confirm with the campaign operator" };
  }

  private deriveRequiredAccount(caps: TaskCapability[], platforms: string[]): EvidenceField<string> {
    if (caps.includes("YOUTUBE_UPLOAD")) return observed("youtube_account", "youtube upload requires a connected account");
    if (caps.includes("INSTAGRAM_PUBLISH")) return observed("instagram_account", "instagram publish requires a connected account");
    if (caps.includes("WHOP_SUBMIT")) return observed("whop_account", "whop submission requires an authenticated account");
    if (caps.includes("ACCOUNT_SIGNUP") || caps.includes("ACCOUNT_LOGIN")) return inferred("new_platform_account", "task explicitly requires account setup");
    if (platforms.length > 0) return inferred(`${platforms[0]}_account`, "platform declared — assumes an account is needed");
    return { value: null, evidence: BLANK, reason: "no account requirement inferred" };
  }

  private deriveRequiredCredentials(platform: string | null, account: string | null): EvidenceField<string[]> {
    if (!platform && !account) return { value: [], evidence: BLANK, reason: "no platform/account → no credentials" };
    const creds: string[] = [];
    if (platform === "youtube" || account === "youtube_account") creds.push("YOUTUBE_OAUTH_TOKEN");
    if (platform === "instagram" || account === "instagram_account") creds.push("INSTAGRAM_ACCESS_TOKEN", "INSTAGRAM_USER_ID");
    if (platform === "whop" || account === "whop_account") creds.push("WHOP_BEARER_TOKEN");
    if (account === "new_platform_account") creds.push("PLATFORM_OAUTH_FLOW");
    if (creds.length === 0) return { value: [], evidence: BLANK, reason: "no credential mapping for the inferred platform" };
    return inferred(creds, "credentials mapped from the inferred platform/account");
  }

  private deriveRequiredEmail(taskType: TaskType, account: string | null): EvidenceField<boolean> {
    if (taskType === "ACCOUNT_SETUP" || account === "new_platform_account") {
      return inferred(true, "new account creation typically requires email verification");
    }
    if (account && account.endsWith("_account")) {
      return inferred(true, "connected account may receive verification/confirmation emails");
    }
    return { value: false, evidence: BLANK, reason: "no email requirement inferred" };
  }

  private extractQualityRequirements(text: string): EvidenceField<string[]> {
    const out: string[] = [];
    const duration = text.match(/\b(\d+)\s*(seconds?|sec|s)\b/i);
    if (duration) out.push(`duration: ${duration[1]}s`);
    const vertical = text.match(/\b(vertical|9:16|9 ?x ?16|portrait)\b/i);
    if (vertical) out.push("aspect_ratio: 9:16");
    const horizontal = text.match(/\b(horizontal|16:9|16 ?x ?9|landscape)\b/i);
    if (horizontal) out.push("aspect_ratio: 16:9");
    const resolution = text.match(/\b(1080p|720p|4k|2160p)\b/i);
    if (resolution) out.push(`resolution: ${resolution[1]}`);
    if (out.length === 0) return { value: [], evidence: BLANK, reason: "no explicit quality requirements" };
    return observed(out, "explicit quality signals matched in campaign text");
  }

  private extractCampaignRules(text: string): EvidenceField<string[]> {
    const rules: string[] = [];
    const hashtag = text.match(/#\w+/g);
    if (hashtag) rules.push(`hashtags: ${[...new Set(hashtag)].slice(0, 12).join(", ")}`);
    const mention = text.match(/@\w+/g);
    if (mention) rules.push(`mentions: ${[...new Set(mention)].slice(0, 12).join(", ")}`);
    const disclosure = text.match(/\b(ad|sponsored|#ad|paid partnership|brand partnership|paid|disclosure)\b/i);
    if (disclosure) rules.push("disclosure: required");
    if (rules.length === 0) return { value: [], evidence: BLANK, reason: "no campaign rules extracted" };
    return observed(rules, "deterministic signal extraction");
  }

  private extractSubmissionRequirements(text: string, taskType: TaskType): EvidenceField<string[]> {
    const out: string[] = [];
    if (/\b(submit.*url|submission url|proof.*url|url.*proof)\b/i.test(text) || taskType === "SUBMISSION" || taskType === "PROOF_COLLECTION") {
      out.push("submit_published_url");
    }
    if (/\b(screenshot|screenshots?|capture)\b/i.test(text)) out.push("screenshot_proof");
    if (out.length === 0) return { value: [], evidence: BLANK, reason: "no explicit submission requirements" };
    return observed(out, "submission requirements extracted from campaign text");
  }

  private extractConstraints(text: string, prohibited: TaskCapability[]): EvidenceField<string[]> {
    const out: string[] = [];
    if (prohibited.length > 0) out.push(`prohibited_capabilities: ${prohibited.join(", ")}`);
    if (/\b(no music|no background music|copyright[- ]free music only)\b/i.test(text)) out.push("music: copyright-free only");
    if (/\b(no faces?|no face|faceless)\b/i.test(text)) out.push("faces: not allowed");
    if (/\b(deadline|by \d|before \d|due by)\b/i.test(text)) out.push("deadline: hard");
    if (out.length === 0) return { value: [], evidence: BLANK, reason: "no explicit constraints" };
    return observed(out, "constraints extracted from campaign text + prohibited capabilities");
  }
}
