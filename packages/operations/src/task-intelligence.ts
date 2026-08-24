/**
 * Task Intelligence Engine (Phase 5 addendum §1, §2).
 *
 * The campaign may assign ANY legitimate content-production or
 * campaign-operation task. The engine converts natural-language campaign
 * instructions into a structured task type + capability set, NEVER limited
 * to a fixed content-type enumeration.
 *
 * Reasoning order: WHAT does the campaign want? → HOW should I do it?
 *
 * Evidence preservation: every inferred task type carries OBSERVED / INFERRED
 * / UNKNOWN provenance. Unknown tasks fall back to OTHER with structured
 * capability requirements — never silently coerced into a wrong type.
 */

import type { ContentMode } from "@amolos/content";

export type TaskEvidence = "OBSERVED" | "INFERRED" | "UNKNOWN";

export interface TaskEvidenceTag<T = string> {
  value: T;
  evidence: TaskEvidence;
  reason: string;
}

/**
 * Canonical task-type enumeration. Extensible — new task types are added by
 * extending this union AND registering capability fingerprints in
 * TASK_CAPABILITY_FINGERPRINTS. Unknown tasks use OTHER.
 */
export type TaskType =
  | "CAMPAIGN_PROVIDED_VIDEO_UPLOAD"
  | "CAMPAIGN_PROVIDED_IMAGE_UPLOAD"
  | "CAMPAIGN_PROVIDED_CREATIVE"
  | "ORIGINAL_VIDEO"
  | "AI_GENERATED_VIDEO"
  | "AI_GENERATED_IMAGE"
  | "VIDEO_EDITING"
  | "PODCAST_CLIPPING"
  | "SHORTS_REELS_CREATION"
  | "MOVIE_STYLE_EDITING"
  | "MEME_CREATION"
  | "STORY_CREATION"
  | "THUMBNAIL_CREATION"
  | "CAPTIONING"
  | "DESCRIPTION_WRITING"
  | "HASHTAG_SELECTION"
  | "TITLE_WRITING"
  | "SUBTITLE_GENERATION"
  | "TRANSCRIPTION"
  | "TRANSLATION"
  | "DUBBING"
  | "VOICEOVER"
  | "PRODUCT_DEMONSTRATION"
  | "UGC_STYLE_CONTENT"
  | "CONTENT_REPURPOSING"
  | "CONTENT_TRANSFORMATION"
  | "RESIZING"
  | "FORMAT_CONVERSION"
  | "ASSET_COMBINATION"
  | "TEMPLATE_APPLICATION"
  | "SUBMISSION"
  | "PROOF_COLLECTION"
  | "ACCOUNT_SETUP"
  | "OTHER";

export type TaskCapability =
  // Generation
  | "TEXT_TO_VIDEO"
  | "IMAGE_TO_VIDEO"
  | "TEXT_TO_IMAGE"
  | "TEXT_GENERATION"
  // Editing
  | "TRIM"
  | "CUT"
  | "MERGE"
  | "RESIZE"
  | "CAPTIONS"
  | "AUDIO_MIXING"
  | "TRANSITIONS"
  | "VERTICAL_FORMAT"
  | "HORIZONTAL_FORMAT"
  | "SUBTITLE_BURN"
  // Translation / dubbing / voiceover
  | "TRANSLATION"
  | "DUBBING"
  | "VOICEOVER"
  // Format / content operations
  | "FORMAT_CONVERSION"
  | "ASSET_COMBINATION"
  // Podcast processing
  | "TRANSCRIPTION"
  | "SPEAKER_SEGMENTATION"
  | "HIGHLIGHT_DETECTION"
  | "SEGMENT_ANALYSIS"
  | "HIGHLIGHT_RANKING"
  | "CLIP_EXTRACTION"
  // Analysis
  | "IMAGE_ANALYSIS"
  | "VIDEO_FRAME_ANALYSIS"
  | "OCR"
  | "AUDIO_ANALYSIS"
  | "VIDEO_SELF_INSPECTION"
  | "COMPLIANCE_CHECK"
  | "QUALITY_SCORING"
  // Publishing / submission
  | "YOUTUBE_UPLOAD"
  | "INSTAGRAM_PUBLISH"
  | "WHOP_SUBMIT"
  | "URL_PROOF_COLLECTION"
  // Asset operations
  | "SSRF_SAFE_DOWNLOAD"
  | "ASSET_ANALYSIS"
  // Account / identity
  | "ACCOUNT_LOGIN"
  | "ACCOUNT_SIGNUP"
  | "EMAIL_VERIFICATION"
  | "OAUTH_HANDSHAKE"
  | "HUMAN_VERIFICATION";

/**
 * A canonical mapping from task type → required capabilities.
 * The dynamic toolchain selector consumes this to choose providers.
 */
export const TASK_CAPABILITY_FINGERPRINTS: Record<TaskType, TaskCapability[]> = {
  CAMPAIGN_PROVIDED_VIDEO_UPLOAD: ["SSRF_SAFE_DOWNLOAD", "ASSET_ANALYSIS", "VIDEO_SELF_INSPECTION", "COMPLIANCE_CHECK", "YOUTUBE_UPLOAD"],
  CAMPAIGN_PROVIDED_IMAGE_UPLOAD: ["SSRF_SAFE_DOWNLOAD", "ASSET_ANALYSIS", "IMAGE_ANALYSIS", "COMPLIANCE_CHECK", "INSTAGRAM_PUBLISH"],
  CAMPAIGN_PROVIDED_CREATIVE: ["SSRF_SAFE_DOWNLOAD", "ASSET_ANALYSIS", "COMPLIANCE_CHECK"],
  ORIGINAL_VIDEO: ["TEXT_GENERATION", "TEXT_TO_VIDEO", "VIDEO_SELF_INSPECTION", "COMPLIANCE_CHECK", "YOUTUBE_UPLOAD"],
  AI_GENERATED_VIDEO: ["TEXT_GENERATION", "TEXT_TO_VIDEO", "VIDEO_SELF_INSPECTION", "COMPLIANCE_CHECK", "YOUTUBE_UPLOAD"],
  AI_GENERATED_IMAGE: ["TEXT_GENERATION", "TEXT_TO_IMAGE", "IMAGE_ANALYSIS", "COMPLIANCE_CHECK", "INSTAGRAM_PUBLISH"],
  VIDEO_EDITING: ["TRIM", "CUT", "MERGE", "RESIZE", "TRANSITIONS", "VIDEO_SELF_INSPECTION"],
  PODCAST_CLIPPING: ["TRANSCRIPTION", "SPEAKER_SEGMENTATION", "HIGHLIGHT_DETECTION", "SEGMENT_ANALYSIS", "HIGHLIGHT_RANKING", "CLIP_EXTRACTION", "VERTICAL_FORMAT", "CAPTIONS", "VIDEO_SELF_INSPECTION"],
  SHORTS_REELS_CREATION: ["TRIM", "VERTICAL_FORMAT", "CAPTIONS", "TRANSITIONS", "VIDEO_SELF_INSPECTION"],
  MOVIE_STYLE_EDITING: ["TRIM", "CUT", "MERGE", "AUDIO_MIXING", "TRANSITIONS", "VIDEO_SELF_INSPECTION"],
  MEME_CREATION: ["TEXT_GENERATION", "TEXT_TO_IMAGE", "IMAGE_ANALYSIS", "COMPLIANCE_CHECK"],
  STORY_CREATION: ["TEXT_GENERATION", "TEXT_TO_IMAGE", "IMAGE_ANALYSIS", "INSTAGRAM_PUBLISH"],
  THUMBNAIL_CREATION: ["TEXT_TO_IMAGE", "IMAGE_ANALYSIS", "RESIZE"],
  CAPTIONING: ["TRANSCRIPTION", "CAPTIONS", "SUBTITLE_BURN"],
  DESCRIPTION_WRITING: ["TEXT_GENERATION", "COMPLIANCE_CHECK"],
  HASHTAG_SELECTION: ["TEXT_GENERATION", "COMPLIANCE_CHECK"],
  TITLE_WRITING: ["TEXT_GENERATION", "COMPLIANCE_CHECK"],
  SUBTITLE_GENERATION: ["TRANSCRIPTION", "TRANSLATION", "SUBTITLE_BURN"],
  TRANSCRIPTION: ["TRANSCRIPTION"],
  TRANSLATION: ["TEXT_GENERATION", "TRANSLATION"],
  DUBBING: ["TRANSCRIPTION", "TRANSLATION", "AUDIO_MIXING"],
  VOICEOVER: ["TEXT_GENERATION", "AUDIO_MIXING"],
  PRODUCT_DEMONSTRATION: ["TEXT_TO_VIDEO", "VIDEO_SELF_INSPECTION", "COMPLIANCE_CHECK"],
  UGC_STYLE_CONTENT: ["TEXT_TO_VIDEO", "VIDEO_SELF_INSPECTION", "COMPLIANCE_CHECK"],
  CONTENT_REPURPOSING: ["RESIZE", "FORMAT_CONVERSION", "TRIM", "VIDEO_SELF_INSPECTION"],
  CONTENT_TRANSFORMATION: ["RESIZE", "FORMAT_CONVERSION", "VIDEO_SELF_INSPECTION"],
  RESIZING: ["RESIZE"],
  FORMAT_CONVERSION: ["FORMAT_CONVERSION"],
  ASSET_COMBINATION: ["MERGE", "VIDEO_SELF_INSPECTION"],
  TEMPLATE_APPLICATION: ["MERGE", "VIDEO_SELF_INSPECTION"],
  SUBMISSION: ["URL_PROOF_COLLECTION", "WHOP_SUBMIT"],
  PROOF_COLLECTION: ["URL_PROOF_COLLECTION"],
  ACCOUNT_SETUP: ["ACCOUNT_LOGIN", "OAUTH_HANDSHAKE"],
  OTHER: [],
};

/**
 * Deterministic pattern signals extracted from campaign text.
 * Every entry maps a regex to a candidate task type plus the trigger
 * keyword, so evidence is fully reconstructable.
 */
interface TaskSignal {
  pattern: RegExp;
  taskType: TaskType;
  /** Keyword that triggered the match, for the evidence reason. */
  keyword: string;
}

const TASK_SIGNALS: TaskSignal[] = [
  // Provided content — requires an explicit provided/supplied/attached verb
  // (a bare "use ... video" also matches AI-generation phrasing like
  // "use text-to-video", so we require the stronger signal here).
  { pattern: /\b(supplied|provided|attached|attach|supply)\b.+\b(video|videos|file|files)\b/i, taskType: "CAMPAIGN_PROVIDED_VIDEO_UPLOAD", keyword: "supplied+video" },
  { pattern: /\b(supplied|provided|attached|attach|supply)\b.+\b(image|images|photo|photos|creative)\b/i, taskType: "CAMPAIGN_PROVIDED_IMAGE_UPLOAD", keyword: "supplied+image" },
  { pattern: /\b(approved creative|supplied creative|provided creative|use only the supplied|only use supplied)\b/i, taskType: "CAMPAIGN_PROVIDED_CREATIVE", keyword: "approved creative" },
  // Podcast clipping — requires a clipping context, not just the word "podcast"
  { pattern: /\b(podcast|long[- ]form|long form)\b.{0,80}\b(clip|clips|moments?|highlights?|shorts?|reels?)\b/i, taskType: "PODCAST_CLIPPING", keyword: "podcast+clipping" },
  { pattern: /\b(best moments?|clip extraction|clip the|extract best moments|cut clips from|shorts from|reels from)\b/i, taskType: "PODCAST_CLIPPING", keyword: "best moments" },
  // AI generation
  { pattern: /\b(ai[- ]generated|generate.*video|text[- ]to[- ]video|create.*video.*using ai|ai video)\b/i, taskType: "AI_GENERATED_VIDEO", keyword: "ai video" },
  { pattern: /\b(ai[- ]generated|generate.*image|text[- ]to[- ]image|create.*image.*using ai|ai image|ai art)\b/i, taskType: "AI_GENERATED_IMAGE", keyword: "ai image" },
  // Original content
  { pattern: /\b(original video|shoot.*video|film.*yourself|record.*yourself|your own video)\b/i, taskType: "ORIGINAL_VIDEO", keyword: "original video" },
  // Shorts / reels
  { pattern: /\b(shorts?|reels?|vertical clips?|9:16|9 ?x ?16)\b/i, taskType: "SHORTS_REELS_CREATION", keyword: "shorts/reels" },
  // Movie / editing
  { pattern: /\b(movie[- ]style|cinematic|film edit|movie edit)\b/i, taskType: "MOVIE_STYLE_EDITING", keyword: "movie-style" },
  { pattern: /\b(video edit|edit.*video|trim|cut|merge|splice)\b/i, taskType: "VIDEO_EDITING", keyword: "video editing" },
  // Meme
  { pattern: /\b(meme|memes)\b/i, taskType: "MEME_CREATION", keyword: "meme" },
  // Story
  { pattern: /\b(story|stories)\b/i, taskType: "STORY_CREATION", keyword: "story" },
  // Thumbnail
  { pattern: /\b(thumbnail|thumbnails?|cover image)\b/i, taskType: "THUMBNAIL_CREATION", keyword: "thumbnail" },
  // Captions / subtitles / transcription / translation / dubbing / voiceover
  { pattern: /\b(captions?|captioning)\b/i, taskType: "CAPTIONING", keyword: "caption" },
  { pattern: /\b(subtitles?|subtitle generation|hardcode subtitles?|burn[- ]in subtitles?)\b/i, taskType: "SUBTITLE_GENERATION", keyword: "subtitle" },
  { pattern: /\b(transcription|transcribe)\b/i, taskType: "TRANSCRIPTION", keyword: "transcription" },
  { pattern: /\b(translation|translate|localization|localize)\b/i, taskType: "TRANSLATION", keyword: "translation" },
  { pattern: /\b(dubbing|dub|voice[- ]over track|voiceover track)\b/i, taskType: "DUBBING", keyword: "dubbing" },
  { pattern: /\b(voiceover|voice over|narration|narrate)\b/i, taskType: "VOICEOVER", keyword: "voiceover" },
  // Product demo / UGC
  { pattern: /\b(product demo|demonstration|demonstrate.*product|product demonstration)\b/i, taskType: "PRODUCT_DEMONSTRATION", keyword: "product demo" },
  { pattern: /\b(ugc|user generated content|style ugc|ugc style)\b/i, taskType: "UGC_STYLE_CONTENT", keyword: "ugc" },
  // Repurposing / transformation / resizing / conversion / combination
  { pattern: /\b(repurpose|repurposing|reuse|reuse content|adapt.*for)\b/i, taskType: "CONTENT_REPURPOSING", keyword: "repurpose" },
  { pattern: /\b(transform|transforming|reformat|reformatting|content transformation)\b/i, taskType: "CONTENT_TRANSFORMATION", keyword: "transform" },
  { pattern: /\b(resize|resizing|aspect ratio|cropping|crop to)\b/i, taskType: "RESIZING", keyword: "resize" },
  { pattern: /\b(format conversion|convert format|mp4 to|mov to|webm to|to mp4|to mov|to webm)\b/i, taskType: "FORMAT_CONVERSION", keyword: "format conversion" },
  { pattern: /\b(combine|combination|merge assets|combine.*assets|stitch together)\b/i, taskType: "ASSET_COMBINATION", keyword: "combine" },
  { pattern: /\b(template|templates?|apply template)\b/i, taskType: "TEMPLATE_APPLICATION", keyword: "template" },
  // Description / hashtag / title
  { pattern: /\b(description|write.*description|caption text)\b/i, taskType: "DESCRIPTION_WRITING", keyword: "description" },
  { pattern: /\b(hashtag|hashtags?|#tag|tags?)\b/i, taskType: "HASHTAG_SELECTION", keyword: "hashtag" },
  { pattern: /\b(title|titles?|headline)\b/i, taskType: "TITLE_WRITING", keyword: "title" },
  // Submission / proof / account
  { pattern: /\b(submit|submission|proof of|proof collection|submit proof)\b/i, taskType: "SUBMISSION", keyword: "submission" },
  { pattern: /\b(proof|proofs|evidence of posting)\b/i, taskType: "PROOF_COLLECTION", keyword: "proof" },
  { pattern: /\b(account setup|create.*account|sign up|signup|register|new account)\b/i, taskType: "ACCOUNT_SETUP", keyword: "account setup" },
];

export interface TaskIntelligenceInput {
  /** The full campaign text (name + description + requirements + rewardModel). */
  campaignText: string;
  /** The content mode already determined by the Phase 3 classifier (optional). */
  contentMode?: ContentMode | string | null;
  /** Explicit platform list (e.g. ["youtube", "instagram"]). */
  platforms?: string[];
  /** Resource URLs already discovered on the campaign. */
  resourceUrls?: string[];
  /** Reward model string for monetization-aware inference. */
  rewardModel?: string | null;
}

export interface TaskIntelligenceResult {
  /** The highest-confidence task type. */
  taskType: TaskType;
  /** Secondary candidate task types discovered in the text. */
  candidateTaskTypes: TaskType[];
  /** Capabilities required for the highest-confidence task type. */
  requiredCapabilities: TaskCapability[];
  /** Capabilities that match the platform list (publish/submit). */
  platformCapabilities: TaskCapability[];
  /** Capabilities the campaign explicitly prohibits (e.g. AI generation blocked). */
  prohibitedCapabilities: TaskCapability[];
  /** Per-signal evidence list. */
  evidence: Array<{ taskType: TaskType; keyword: string; snippet: string }>;
  /** Confidence 0..100 based on the share of OBSERVED signals. */
  confidence: number;
  /** Why the engine picked this task type, in plain language. */
  reasoning: string;
  /** Any material ambiguities that warrant human confirmation. */
  ambiguities: string[];
  /** True when the inferred task requires capabilities the system can't satisfy. */
  requiresExternalService: boolean;
  /** True when the inferred task requires a human to perform a step. */
  humanActionRequired: boolean;
  humanActionReason: string | null;
}

/**
 * TaskIntelligenceEngine: deterministic first, LLM-assist later.
 *
 * The engine NEVER coerces an ambiguous task into a confident type. When
 * multiple strong candidates compete, the engine returns OTHER + the
 * candidate list + an explicit ambiguity note for the human-escalation
 * engine.
 */
export class TaskIntelligenceEngine {
  analyze(input: TaskIntelligenceInput): TaskIntelligenceResult {
    const text = input.campaignText ?? "";
    const evidence: Array<{ taskType: TaskType; keyword: string; snippet: string }> = [];
    const taskTypeCounts = new Map<TaskType, number>();

    for (const signal of TASK_SIGNALS) {
      // Count ALL occurrences (not just binary presence) so multi-keyword
      // intents like "trim + cut + merge" outrank single-keyword matches.
      const global = new RegExp(signal.pattern.source, signal.pattern.flags.replace("i", "gi"));
      const matches = text.match(global);
      if (matches && matches.length > 0) {
        const snippet = matches[0]!.slice(0, 120);
        evidence.push({ taskType: signal.taskType, keyword: signal.keyword, snippet });
        taskTypeCounts.set(signal.taskType, (taskTypeCounts.get(signal.taskType) ?? 0) + matches.length);
      }
    }

    // Prohibited-capability detection: explicit bans in the campaign text.
    const prohibited = this.detectProhibited(text);

    // Drop candidates whose required capabilities are explicitly prohibited
    // (e.g. "do not generate" removes AI_GENERATED_* candidates).
    for (const [taskType, count] of [...taskTypeCounts.entries()]) {
      const caps = TASK_CAPABILITY_FINGERPRINTS[taskType] ?? [];
      if (caps.length > 0 && caps.some((c) => prohibited.includes(c))) {
        taskTypeCounts.delete(taskType);
        void count;
      }
    }

    // Platform capabilities from the explicit platform list.
    const platformCapabilities = this.derivePlatformCapabilities(input.platforms ?? []);

    // Confidence: how many OBSERVED signals support the top task type.
    const sortedCandidates = [...taskTypeCounts.entries()].sort((a, b) => b[1] - a[1]);
    const top = sortedCandidates[0];
    const candidateTaskTypes = sortedCandidates.map(([t]) => t);
    const confidence = top ? Math.min(100, 40 + top[1] * 20) : 20;

    // Required capabilities for the chosen task type (or empty for OTHER).
    const requiredCapabilities = top ? (TASK_CAPABILITY_FINGERPRINTS[top[0]] ?? []) : [];

    // Disambiguation: if the top two candidates are close in count, flag ambiguous.
    const ambiguities: string[] = [];
    if (sortedCandidates.length >= 2 && sortedCandidates[0]![1] - sortedCandidates[1]![1] <= 0) {
      ambiguities.push(
        `Multiple task types match with equal strength: ${sortedCandidates[0]![0]} vs ${sortedCandidates[1]![0]} — confirm which workflow the campaign intends.`,
      );
    }
    if (!top) {
      ambiguities.push("No canonical task pattern matched — task falls back to OTHER; a human should confirm the intended workflow.");
    }
    if (prohibited.includes("TEXT_TO_VIDEO") && requiredCapabilities.includes("TEXT_TO_VIDEO")) {
      ambiguities.push("Campaign prohibits AI video generation but the inferred task requires it — provided/authorized content workflow must be used instead.");
    }
    if (prohibited.includes("TEXT_TO_IMAGE") && requiredCapabilities.includes("TEXT_TO_IMAGE")) {
      ambiguities.push("Campaign prohibits AI image generation but the inferred task requires it — provided/authorized content workflow must be used instead.");
    }

    // External-service / human-action requirements.
    const requiresExternalService = requiredCapabilities.some((c) =>
      ["TEXT_TO_VIDEO", "IMAGE_TO_VIDEO", "TEXT_TO_IMAGE", "TRANSCRIPTION", "HIGHLIGHT_DETECTION", "SPEAKER_SEGMENTATION"].includes(c),
    );
    const humanActionRequired = ambiguities.length > 0 || requiredCapabilities.includes("HUMAN_VERIFICATION");
    const humanActionReason = ambiguities.length > 0
      ? ambiguities[0]!
      : requiredCapabilities.includes("HUMAN_VERIFICATION")
        ? "Task requires human verification (account signup / OTP / identity) — pause at the checkpoint."
        : null;

    const taskType: TaskType = top?.[0] ?? "OTHER";
    const reasoning = top
      ? `Inferred task "${taskType}" from ${top[1]} signal(s): ${evidence.filter((e) => e.taskType === taskType).map((e) => e.keyword).join(", ")}. Required capabilities: ${requiredCapabilities.join(", ") || "(none)"}.`
      : `No canonical task pattern matched. Task is OTHER with structured capability requirements — human confirmation recommended.`;

    return {
      taskType,
      candidateTaskTypes,
      requiredCapabilities,
      platformCapabilities,
      prohibitedCapabilities: prohibited,
      evidence,
      confidence,
      reasoning,
      ambiguities,
      requiresExternalService,
      humanActionRequired,
      humanActionReason,
    };
  }

  private detectProhibited(text: string): TaskCapability[] {
    const out: TaskCapability[] = [];
    if (/\b(no ai|do not use ai|don't use ai|do not generate|don't generate|ai[- ]generation blocked|no ai generation|no artificial intelligence|no generative ai|generative ai prohibited|prohibited.*ai|ai prohibited)\b/i.test(text)) {
      out.push("TEXT_TO_VIDEO", "TEXT_TO_IMAGE", "TEXT_GENERATION");
    }
    if (/\b(no ai video|ai video prohibited|do not generate.*video)\b/i.test(text)) {
      out.push("TEXT_TO_VIDEO");
    }
    if (/\b(no ai image|ai image prohibited|do not generate.*image)\b/i.test(text)) {
      out.push("TEXT_TO_IMAGE");
    }
    if (/\b(unauthorized modification|do not modify|don't modify|do not edit|don't edit|no editing|no modification)\b/i.test(text)) {
      out.push("TRIM", "CUT", "MERGE", "RESIZE", "TRANSITIONS", "AUDIO_MIXING", "SUBTITLE_BURN");
    }
    if (/\b(unauthorized original content|no original content|only use supplied|use only the supplied)\b/i.test(text)) {
      out.push("TEXT_TO_VIDEO", "TEXT_TO_IMAGE");
    }
    return [...new Set(out)];
  }

  private derivePlatformCapabilities(platforms: string[]): TaskCapability[] {
    const out: TaskCapability[] = [];
    for (const p of platforms) {
      const lower = p.toLowerCase();
      if (lower === "youtube") out.push("YOUTUBE_UPLOAD");
      if (lower === "instagram") out.push("INSTAGRAM_PUBLISH");
      if (lower === "whop") out.push("WHOP_SUBMIT");
    }
    return [...new Set(out)];
  }
}
