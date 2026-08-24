import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { AppError } from "@amolos/core";
import type { VisualInspection, OcrResult } from "@amolos/integrations";

/**
 * Video self-inspection (Phase 5 §6–§10).
 *
 * Phase 4 only inspected images visually. Phase 5 extracts representative
 * frames with ffmpeg, runs vision analysis (OCR + visual) on each, transcribes
 * the audio with ASR where available, and aggregates a video-level evaluation.
 * Technical metadata ≠ visual quality: both layers are scored independently.
 */

const execFileP = promisify(execFile) as unknown as (
  cmd: string,
  args: string[],
  opts?: { timeout?: number },
) => Promise<{ stdout: string; stderr: string }>;

export type ExecFn = (
  cmd: string,
  args: string[],
  opts?: { timeout?: number },
) => Promise<{ stdout: string; stderr: string }>;

export interface VideoFrameAnalysis {
  timestamp: number; // seconds
  framePath: string;
  ocr: OcrResult | null;
  visual: VisualInspection | null;
  issues: string[];
  confidence: number;
}

export interface VideoTranscript {
  text: string;
  segments: Array<{ start: number; end: number; text: string }>;
  confidence: number;
}

export interface VideoAudioAnalysis {
  hasAudio: boolean | null;
  transcript: VideoTranscript | null;
  speechClarity: "GOOD" | "MODERATE" | "POOR" | "SILENT" | "UNKNOWN";
  forbiddenClaimsFound: string[];
  issues: string[];
}

export interface VideoVisualReport {
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudio: boolean | null;
  codec: string | null;
  bitrate: number | null;
  blackFrameSuspected: boolean;
  frozenFrameSuspected: boolean;
  frames: VideoFrameAnalysis[];
  audio: VideoAudioAnalysis;
  hookAnalysis: { first3SecondsText: string; hookStrength: "STRONG" | "WEAK" | "NONE" | "UNKNOWN"; note: string };
  aggregateIssues: string[];
}

export interface VideoVisionPort {
  ocr(imagePath: string): Promise<OcrResult>;
  inspectVisual(imagePath: string): Promise<VisualInspection>;
}

export interface VideoAsrPort {
  transcribe(audioPath: string): Promise<{ text: string; segments?: Array<{ start: number; end: number; text: string }>; confidence?: number }>;
}

const SAMPLE_TIMESTAMPS_STEPS = [0, 0.5, 1, 2, 3];

function sampleTimestamps(durationSeconds: number): number[] {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return [];
  const ts: number[] = [];
  for (const t of SAMPLE_TIMESTAMPS_STEPS) {
    if (t <= durationSeconds) ts.push(t);
  }
  ts.push(durationSeconds * 0.25);
  ts.push(durationSeconds * 0.5);
  ts.push(durationSeconds * 0.75);
  if (!ts.includes(durationSeconds - 0.5) && durationSeconds > 1) ts.push(Math.max(0, durationSeconds - 0.5));
  return [...new Set(ts)].sort((a, b) => a - b);
}

/**
 * VideoSelfInspector: extracts representative frames, runs vision analysis
 * per frame, transcribes audio with ASR, and aggregates a video-level
 * report. Vision/ASR degrade honestly to UNKNOWN when the ports are absent.
 */
export class VideoSelfInspector {
  constructor(
    private readonly vision: VideoVisionPort | null = null,
    private readonly asr: VideoAsrPort | null = null,
    private readonly execImpl: ExecFn = execFileP as ExecFn,
  ) {}

  async inspect(videoPath: string): Promise<VideoVisualReport> {
    if (!existsSync(videoPath)) {
      throw new AppError({ code: "VALIDATION_ERROR", message: `Video not found: ${videoPath}`, source: "video-inspector" });
    }

    const tech = await this.probe(videoPath);
    const durationSeconds = tech.durationSeconds ?? 0;
    const frameDir = mkdtempSync(join(tmpdir(), "amolos-frames-"));
    const audioPath = join(frameDir, "audio.wav");
    const aggregateIssues: string[] = [];
    const frames: VideoFrameAnalysis[] = [];

    try {
      // Extract representative frames.
      const timestamps = sampleTimestamps(durationSeconds);
      for (const t of timestamps) {
        const framePath = join(frameDir, `frame_${t.toFixed(2)}.png`);
        try {
          await this.execImpl("ffmpeg", ["-y", "-ss", String(t), "-i", videoPath, "-frames:v", "1", "-vf", "scale=512:-1", framePath], { timeout: 15_000 });
          if (existsSync(framePath)) {
            const analysis: VideoFrameAnalysis = {
              timestamp: t,
              framePath,
              ocr: null,
              visual: null,
              issues: [],
              confidence: 0,
            };
            if (this.vision) {
              try {
                analysis.ocr = await this.vision.ocr(framePath);
                analysis.visual = await this.vision.inspectVisual(framePath);
                if (analysis.visual.obviousArtifacts) analysis.issues.push("Visual artifacts detected at frame");
                analysis.confidence = 0.7;
              } catch {
                analysis.issues.push("Vision analysis failed for this frame (UNKNOWN)");
                analysis.confidence = 0.2;
              }
            } else {
              analysis.issues.push("No vision analyzer configured (visual/OCR UNKNOWN)");
            }
            frames.push(analysis);
          }
        } catch {
          // frame extraction failed at this timestamp — skip, do not crash
        }
      }

      // Black/frozen frame detection: check the very first frame's mean luma.
      let blackFrameSuspected = false;
      let frozenFrameSuspected = false;
      if (frames.length >= 2 && frames[0]?.framePath) {
        try {
          // Use ffmpeg's signalstats to detect black/freeze.
          const result = await this.execImpl(
            "ffmpeg",
            ["-i", videoPath, "-vf", "blackdetect=d=0.5,freezedetect=d=0.5", "-an", "-f", "null", "-"],
            { timeout: 30_000 },
          );
          const output = `${result.stdout} ${result.stderr}`;
          if (/blackdetect/i.test(output)) blackFrameSuspected = true;
          if (/freezedetect/i.test(output)) frozenFrameSuspected = true;
        } catch {
          // detection optional
        }
      }
      if (blackFrameSuspected) aggregateIssues.push("Black frame segment detected");
      if (frozenFrameSuspected) aggregateIssues.push("Frozen frame segment detected");

      // Audio extraction + transcription.
      const audio = await this.analyzeAudio(videoPath, audioPath);
      if (audio.issues.length > 0) aggregateIssues.push(...audio.issues);

      // Hook analysis from first 3 seconds (frame OCR + audio transcript).
      const hookAnalysis = this.analyzeHook(frames, audio);

      return {
        durationSeconds: tech.durationSeconds,
        width: tech.width,
        height: tech.height,
        fps: tech.fps,
        hasAudio: tech.hasAudio,
        codec: tech.codec,
        bitrate: tech.bitrate,
        blackFrameSuspected,
        frozenFrameSuspected,
        frames,
        audio,
        hookAnalysis,
        aggregateIssues,
      };
    } finally {
      // Isolated temp directory — clean up after processing (§44).
      rmSync(frameDir, { recursive: true, force: true });
    }
  }

  private async probe(videoPath: string): Promise<{
    durationSeconds: number | null;
    width: number | null;
    height: number | null;
    fps: number | null;
    hasAudio: boolean | null;
    codec: string | null;
    bitrate: number | null;
  }> {
    try {
      const { stdout } = await this.execImpl("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", videoPath], { timeout: 15_000 });
      const parsed = JSON.parse(stdout) as {
        format?: { duration?: string; bit_rate?: string };
        streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number; avg_frame_rate?: string; duration?: string }>;
      };
      const video = parsed.streams?.find((s) => s.codec_type === "video");
      const audio = parsed.streams?.find((s) => s.codec_type === "audio");
      let fps: number | null = null;
      if (video?.avg_frame_rate?.includes("/")) {
        const parts = video.avg_frame_rate.split("/").map(Number);
        if (parts[1] && parts[1] > 0 && parts[0]) fps = Math.round((parts[0] / parts[1]) * 100) / 100;
      }
      const duration = parsed.format?.duration ? Number(parsed.format.duration) : video?.duration ? Number(video.duration) : null;
      return {
        durationSeconds: duration != null && Number.isFinite(duration) ? Math.round(duration * 100) / 100 : null,
        width: video?.width ?? null,
        height: video?.height ?? null,
        fps,
        hasAudio: audio != null,
        codec: video?.codec_name ?? null,
        bitrate: parsed.format?.bit_rate ? Number(parsed.format.bit_rate) : null,
      };
    } catch {
      return { durationSeconds: null, width: null, height: null, fps: null, hasAudio: null, codec: null, bitrate: null };
    }
  }

  private async analyzeAudio(videoPath: string, audioPath: string): Promise<VideoAudioAnalysis> {
    const result: VideoAudioAnalysis = {
      hasAudio: null,
      transcript: null,
      speechClarity: "UNKNOWN",
      forbiddenClaimsFound: [],
      issues: [],
    };
    try {
      await this.execImpl("ffmpeg", ["-y", "-i", videoPath, "-vn", "-ac", "1", "-ar", "16000", "-f", "wav", audioPath], { timeout: 30_000 });
      result.hasAudio = existsSync(audioPath);
      if (!result.hasAudio) {
        result.speechClarity = "SILENT";
        return result;
      }
      if (!this.asr) {
        result.issues.push("No ASR provider configured — transcript UNKNOWN");
        return result;
      }
      try {
        const asrResult = await this.asr.transcribe(audioPath);
        result.transcript = {
          text: asrResult.text,
          segments: asrResult.segments ?? [],
          confidence: asrResult.confidence ?? 0.5,
        };
        result.speechClarity = asrResult.text.length > 50 ? "GOOD" : asrResult.text.length > 0 ? "MODERATE" : "SILENT";
      } catch {
        result.issues.push("ASR transcription failed — transcript UNKNOWN");
      }
    } catch {
      result.hasAudio = false;
      result.speechClarity = "SILENT";
    }
    return result;
  }

  private analyzeHook(frames: VideoFrameAnalysis[], audio: VideoAudioAnalysis): VideoVisualReport["hookAnalysis"] {
    const first3 = frames.filter((f) => f.timestamp <= 3);
    const ocrText = first3.map((f) => f.ocr?.text ?? "").join(" ").trim();
    const transcript = audio.transcript?.text.slice(0, 300) ?? "";
    const combined = `${ocrText} ${transcript}`;
    if (!combined.trim()) {
      return { first3SecondsText: "", hookStrength: "UNKNOWN", note: "No OCR or transcript data for the first 3 seconds." };
    }
    const strong = /\b(pov|how|why|secret|mistake|never|stop|wait|watch|did you know|truth)\b/i.test(combined);
    const hasProductMention = /\b(product|brand|lamp|drink|serum|coffee|review)\b/i.test(combined);
    if (strong && hasProductMention) {
      return { first3SecondsText: combined.slice(0, 200), hookStrength: "STRONG", note: "Strong hook pattern in the opening 3 seconds with product context." };
    }
    if (combined.length > 30 || hasProductMention) {
      return { first3SecondsText: combined.slice(0, 200), hookStrength: "WEAK", note: "Some content in the opening 3 seconds but no strong hook pattern." };
    }
    return { first3SecondsText: combined.slice(0, 200), hookStrength: "NONE", note: "Opening 3 seconds contain minimal content." };
  }
}

/** Aggregate frame + audio findings into a per-dimension self-evaluation score. */
export function aggregateVideoScores(report: VideoVisualReport): {
  technicalScore: number | null;
  visualScore: number | null;
  audioScore: number | null;
  hookScore: number | null;
  issues: string[];
} {
  const issues: string[] = [];
  let technicalScore: number | null = 0;
  if (report.width && report.height) {
    technicalScore += report.width >= 720 ? 50 : 25;
    const aspect = report.width / report.height;
    technicalScore += Math.abs(aspect - 9 / 16) < 0.06 || Math.abs(aspect - 1) < 0.05 ? 50 : 25;
  } else {
    technicalScore = null;
  }
  if (report.blackFrameSuspected) {
    technicalScore = Math.max(0, (technicalScore ?? 60) - 40);
    issues.push("Black frame segment detected — REGENERATE recommended");
  }
  if (report.frozenFrameSuspected) {
    technicalScore = Math.max(0, (technicalScore ?? 60) - 30);
    issues.push("Frozen frame segment detected — REVISE recommended");
  }

  // Visual score from frames with vision results.
  const visualFrames = report.frames.filter((f) => f.visual !== null);
  let visualScore: number | null = null;
  if (visualFrames.length > 0) {
    visualScore = Math.round(visualFrames.reduce((sum, f) => {
      let s = 60;
      if (f.visual!.obviousArtifacts) s -= 40;
      if (f.visual!.hasBranding) s += 15;
      if (f.visual!.hasProduct) s += 15;
      if (f.visual!.textReadability === "POOR") s -= 15;
      return sum + Math.max(0, Math.min(100, s));
    }, 0) / visualFrames.length);
  } else {
    issues.push("No vision-analyzed frames — visual score UNKNOWN");
  }

  // Audio score.
  let audioScore: number | null = null;
  if (report.hasAudio !== null) {
    if (report.hasAudio) {
      audioScore = report.audio.speechClarity === "GOOD" ? 85 : report.audio.speechClarity === "MODERATE" ? 60 : report.audio.speechClarity === "SILENT" ? 40 : null;
    } else {
      audioScore = 30;
      issues.push("Video has no audio track — confirm music/voice-over is intentionally absent");
    }
  }

  // Hook score from opening analysis.
  const hookScore =
    report.hookAnalysis.hookStrength === "STRONG" ? 85 :
    report.hookAnalysis.hookStrength === "WEAK" ? 50 :
    report.hookAnalysis.hookStrength === "NONE" ? 25 : null;

  for (const f of report.frames) {
    for (const issue of f.issues) issues.push(`frame@${f.timestamp.toFixed(1)}s: ${issue}`);
  }
  for (const issue of report.audio.issues) issues.push(`audio: ${issue}`);

  return { technicalScore, visualScore, audioScore, hookScore, issues };
}
