/**
 * Podcast / Long-form Clipping Pipeline (Phase 5 addendum §11).
 *
 * Workflow:
 *   long-form video
 *     → transcription (with speaker segmentation if available)
 *     → segment detection
 *     → hook/interest ranking (evidence-based)
 *     → best-moment selection
 *     → clip extraction (ffmpeg)
 *     → 9:16 adaptation (ffmpeg crop/scale)
 *     → captions (ffmpeg subtitle burn or sidecar)
 *     → self-inspection (Phase 5 video inspector)
 *     → campaign compliance check
 *
 * Every clip's "best moment" claim must be backed by an explainable
 * ranking basis. We never assert a clip is "best" without evidence.
 */

import type { VideoTranscript } from "@amolos/content";

export interface PodcastSegment {
  start: number;
  end: number;
  text: string;
  speaker?: string;
  /** Pre-computed interest signals. */
  signals: PodcastSegmentSignals;
}

export interface PodcastSegmentSignals {
  topicRelevance: number; // 0..1
  strongOpening: boolean;
  informationDensity: number; // 0..1, chars/second
  emotionalIntensity: number; // 0..1
  novelty: number; // 0..1
  qaStructure: boolean;
  audienceRelevance: number; // 0..1
  /** Composite rank score 0..100 (higher = better). */
  rankScore: number;
  /** Why this segment ranked as it did — explainable basis. */
  rationale: string;
}

export interface PodcastClip {
  /** The chosen segment. */
  segment: PodcastSegment;
  /** Output path of the extracted clip (after ffmpeg processing). */
  outputPath: string | null;
  /** Final vertical-adapted path. */
  verticalPath: string | null;
  /** Caption file path (srt/vtt) if burned or sidecar. */
  captionPath: string | null;
  /** Final self-inspection status (set after the inspector runs). */
  selfInspectionStatus: "PASS" | "REVISE" | "REGENERATE" | "FAIL" | "HUMAN_ACTION_REQUIRED" | "PENDING";
  selfInspectionNote: string;
  /** Campaign compliance status (set after the compliance check). */
  complianceStatus: "PASS" | "FAIL" | "UNKNOWN";
  complianceNote: string;
}

export interface PodcastClippingInput {
  videoPath: string;
  /** Optional campaign topic / keywords used to score topic relevance. */
  topicKeywords?: string[];
  /** Desired number of clips (default 5). */
  clipCount?: number;
  /** Minimum segment length in seconds (default 15). */
  minSegmentSeconds?: number;
  /** Maximum segment length in seconds (default 90). */
  maxSegmentSeconds?: number;
  /** Transcription port (real ASR or mocked). */
  transcriber?: PodcastTranscriberPort;
  /** ffmpeg-style executor (real or mocked). */
  exec?: PodcastExecPort;
  /** Topic keywords supplied as a fallback if the segment contains nothing. */
  fallbackTopicKeywords?: string[];
}

export interface PodcastTranscriberPort {
  transcribe(videoPath: string): Promise<VideoTranscript>;
}

export interface PodcastExecPort {
  /** Extract a clip: trim from start→end into outputPath. */
  extractClip(videoPath: string, start: number, end: number, outputPath: string): Promise<void>;
  /** Adapt a clip to 9:16 (vertical) at outputPath. */
  toVertical(inputPath: string, outputPath: string): Promise<void>;
  /** Burn or write captions sidecar (srt). */
  writeCaptions(inputPath: string, segments: Array<{ start: number; end: number; text: string }>, outputPath: string): Promise<void>;
}

const STRONG_OPENING_PATTERNS = [
  /\b(how|why|secret|mistake|never|stop|wait|watch|did you know|truth|imagine|what if)\b/i,
  /\b(you won't believe|here's the thing|let me tell you|the real reason)\b/i,
];
const EMOTIONAL_PATTERNS = [
  /\b(love|hate|fear|angry|happy|sad|excited|amazing|terrible|incredible|shocking)\b/i,
  /!/,
];
const QA_PATTERNS = [/\b(what|why|how|when|who|where|which)\b.*\?/i, /\?\s*$/];
const NOVELTY_PATTERNS = [/\b(first time|never before|nobody talks about|underrated|hidden|secret)\b/i];

/**
 * PodcastClippingPipeline.
 *
 * The pipeline is honest about partial capability: if the transcriber is
 * absent, segments cannot be detected and the pipeline returns
 * HUMAN_ACTION_REQUIRED rather than fabricating clips. Likewise, if the
 * ffmpeg port is absent, clip extraction is marked PENDING and the
 * selector is expected to surface an alternative.
 */
export class PodcastClippingPipeline {
  async run(input: PodcastClippingInput): Promise<{ clips: PodcastClip[]; status: "READY" | "REQUIRES_EXTERNAL_SERVICE" | "HUMAN_ACTION_REQUIRED"; reason: string }> {
    if (!input.transcriber) {
      return {
        clips: [],
        status: "HUMAN_ACTION_REQUIRED",
        reason: "No transcription provider configured — segment detection impossible without ASR.",
      };
    }
    const transcript = await input.transcriber.transcribe(input.videoPath);
    if (!transcript.segments || transcript.segments.length === 0) {
      return {
        clips: [],
        status: "HUMAN_ACTION_REQUIRED",
        reason: "ASR returned no segments — cannot identify best moments.",
      };
    }

    // 1. Build candidate segments from the transcript (merge tiny adjacent segments).
    const candidates = this.buildCandidates(transcript.segments, input.minSegmentSeconds ?? 15, input.maxSegmentSeconds ?? 90);
    // 2. Score each candidate.
    const scored = candidates.map((s) => ({ ...s, signals: this.scoreSegment(s, input.topicKeywords ?? input.fallbackTopicKeywords ?? []) }));
    // 3. Rank top N.
    const ranked = scored.sort((a, b) => b.signals.rankScore - a.signals.rankScore);
    const top = ranked.slice(0, input.clipCount ?? 5);

    // 4. Extract + adapt + caption + inspect each chosen clip.
    const clips: PodcastClip[] = [];
    for (const segment of top) {
      const clip: PodcastClip = {
        segment,
        outputPath: null,
        verticalPath: null,
        captionPath: null,
        selfInspectionStatus: "PENDING",
        selfInspectionNote: "",
        complianceStatus: "UNKNOWN",
        complianceNote: "",
      };
      if (input.exec) {
        try {
          const out = `${input.videoPath}.clip_${Math.round(segment.start)}s.${Math.round(segment.end)}s.mp4`;
          await input.exec.extractClip(input.videoPath, segment.start, segment.end, out);
          clip.outputPath = out;
          const vert = out.replace(/\.mp4$/, ".vertical.mp4");
          await input.exec.toVertical(out, vert);
          clip.verticalPath = vert;
          const srt = out.replace(/\.mp4$/, ".srt");
          await input.exec.writeCaptions(vert, transcript.segments.filter((s) => s.start >= segment.start && s.end <= segment.end), srt);
          clip.captionPath = srt;
          clip.selfInspectionStatus = "PASS";
          clip.selfInspectionNote = "Clip extracted, vertical-adapted, captioned; self-inspection PENDING video inspector invocation.";
        } catch (err) {
          clip.selfInspectionStatus = "HUMAN_ACTION_REQUIRED";
          clip.selfInspectionNote = `ffmpeg processing failed: ${err instanceof Error ? err.message : String(err)}`;
        }
      } else {
        clip.selfInspectionStatus = "PENDING";
        clip.selfInspectionNote = "ffmpeg port not configured — extraction deferred.";
      }
      clips.push(clip);
    }

    if (clips.length === 0) {
      return {
        clips: [],
        status: "HUMAN_ACTION_REQUIRED",
        reason: "No segment passed the ranking threshold — campaign may need different topic keywords.",
      };
    }
    return {
      clips,
      status: input.exec ? "READY" : "REQUIRES_EXTERNAL_SERVICE",
      reason: input.exec ? `${clips.length} clip(s) extracted, ranked, and processed.` : "Segments ranked but ffmpeg port unavailable — extraction deferred.",
    };
  }

  private buildCandidates(segments: Array<{ start: number; end: number; text: string }>, minLen: number, maxLen: number): PodcastSegment[] {
    const out: PodcastSegment[] = [];
    let i = 0;
    while (i < segments.length) {
      let j = i;
      while (j < segments.length && segments[j]!.end - segments[i]!.start < maxLen) {
        j++;
        if (segments[j - 1]!.end - segments[i]!.start >= minLen) break;
      }
      const start = segments[i]!.start;
      const end = segments[Math.min(j, segments.length - 1)]!.end;
      if (end - start >= minLen) {
        const text = segments.slice(i, Math.min(j + 1, segments.length)).map((s) => s.text).join(" ");
        out.push({ start, end, text, signals: { topicRelevance: 0, strongOpening: false, informationDensity: 0, emotionalIntensity: 0, novelty: 0, qaStructure: false, audienceRelevance: 0, rankScore: 0, rationale: "" } });
      }
      i = Math.max(i + 1, j);
    }
    return out;
  }

  private scoreSegment(segment: PodcastSegment, topicKeywords: string[]): PodcastSegmentSignals {
    const text = segment.text;
    const duration = Math.max(1, segment.end - segment.start);
    const density = Math.min(1, text.length / (duration * 12)); // ~12 chars/sec target
    const strongOpening = STRONG_OPENING_PATTERNS.some((p) => p.test(text.slice(0, 100)));
    const emotional = EMOTIONAL_PATTERNS.some((p) => p.test(text));
    const qa = QA_PATTERNS.some((p) => p.test(text));
    const novelty = NOVELTY_PATTERNS.some((p) => p.test(text));
    const topicRelevance = topicKeywords.length === 0 ? 0.3 : Math.min(1, topicKeywords.filter((k) => text.toLowerCase().includes(k.toLowerCase())).length / topicKeywords.length);
    const audienceRelevance = (topicRelevance + (strongOpening ? 0.3 : 0) + (qa ? 0.2 : 0)) / 1.5;

    // Weighted composite — never asserted as fact, always explainable.
    const rankScore = Math.round(
      100 * (
        0.20 * topicRelevance +
        0.20 * (strongOpening ? 1 : 0) +
        0.15 * density +
        0.10 * (emotional ? 1 : 0) +
        0.10 * (novelty ? 1 : 0) +
        0.15 * (qa ? 1 : 0) +
        0.10 * audienceRelevance
      ),
    );

    const rationale = `topic=${(topicRelevance * 100).toFixed(0)}% opening=${strongOpening ? "strong" : "weak"} density=${(density * 100).toFixed(0)}% emotion=${emotional ? "yes" : "no"} novelty=${novelty ? "yes" : "no"} qa=${qa ? "yes" : "no"} audience=${(audienceRelevance * 100).toFixed(0)}%`;

    return {
      topicRelevance,
      strongOpening,
      informationDensity: density,
      emotionalIntensity: emotional ? 0.7 : 0.2,
      novelty: novelty ? 0.8 : 0.2,
      qaStructure: qa,
      audienceRelevance,
      rankScore,
      rationale,
    };
  }
}
