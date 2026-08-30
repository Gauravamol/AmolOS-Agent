import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { AppError } from "@amolos/core";

const execFileP = promisify(execFile) as unknown as (
  cmd: string,
  args: string[],
  opts?: { timeout?: number },
) => Promise<{ stdout: string; stderr: string }>;

/**
 * REAL Z.AI audio providers (SDK audio module): ASR (speech-to-text) and
 * TTS (text-to-speech). Discovered lazily from the local SDK session —
 * honest UNVERIFIED/ERROR status when the capability is absent.
 *
 * ASR feeds the video self-inspection transcript; TTS enables voiceover
 * tasks. Neither is ever faked: when the SDK is unavailable the provider
 * reports its status honestly and callers degrade to UNKNOWN.
 */

export interface ZaiAudioModule {
  tts: {
    create(body: { input: string; model?: string; voice?: string; response_format?: string; speed?: number }): Promise<Response | { audio?: string; data?: string } | Record<string, unknown>>;
  };
  asr: {
    create(body: { file?: string; file_base64?: string; model?: string }): Promise<{ text?: string; created?: number; id?: string } | Record<string, unknown>>;
  };
}

/** ASR accepts WAV/WebM only; we normalize every input to 16 kHz mono WAV. */
const ASR_SAMPLE_RATE = 16000;

export interface AsrTranscription {
  text: string;
  segments: Array<{ start: number; end: number; text: string }>;
  confidence: number;
}

export interface TtsResult {
  audioBase64: string;
  bytes: number;
}

export interface ZaiAudioProviderOptions {
  audioModule?: ZaiAudioModule;
}

export class ZaiAudioProvider {
  private readonly injected?: ZaiAudioModule;
  private discovered: ZaiAudioModule | null = null;
  private lastError: string | null = null;

  constructor(opts: ZaiAudioProviderOptions = {}) {
    this.injected = opts.audioModule;
  }

  info() {
    const ready = this.injected || this.discovered;
    return {
      name: "zai-audio",
      status: ready ? ("READY" as const) : this.lastError ? ("ERROR" as const) : ("UNVERIFIED" as const),
      costClass: "FREE_WITH_LIMITS" as const,
      capabilities: ["TRANSCRIPTION", "TTS"],
      statusReason: ready
        ? "Real ASR + TTS through the local Z.AI SDK audio session."
        : this.lastError
          ? `Audio unavailable: ${this.lastError}`
          : "SDK audio capability verified on first use.",
    };
  }

  async health(): Promise<{ healthy: boolean; checkedAt: string; detail?: string }> {
    const mod = await this.getAudio();
    return {
      healthy: !!mod,
      checkedAt: new Date().toISOString(),
      detail: mod ? "Z.AI audio session available." : `Z.AI audio unavailable: ${this.lastError ?? "not discovered"}`,
    };
  }

  private async getAudio(): Promise<ZaiAudioModule | null> {
    if (this.injected) return this.injected;
    if (this.discovered) return this.discovered;
    try {
      const mod = (await import("z-ai-web-dev-sdk")) as unknown as {
        default?: { create(): Promise<{ audio?: { tts?: unknown; asr?: unknown } }> };
      };
      const ZAICtor = mod.default ?? (mod as unknown as { create(): Promise<{ audio?: { tts?: unknown; asr?: unknown } }> });
      const zai = await ZAICtor.create();
      const audio = zai?.audio as { tts?: { create?: unknown }; asr?: { create?: unknown } } | undefined;
      if (!audio?.tts || typeof audio.tts.create !== "function" || !audio.asr || typeof audio.asr.create !== "function") {
        this.lastError = "SDK session has no audio.tts/audio.asr capability";
        return null;
      }
      this.discovered = { tts: audio.tts as ZaiAudioModule["tts"], asr: audio.asr as ZaiAudioModule["asr"] };
      return this.discovered;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      return null;
    }
  }

  /**
   * REAL transcription through SDK audio.asr (speech → text). The input is
   * a local audio file (any ffmpeg-readable format); it is normalized to
   * 16 kHz mono WAV before upload because the ASR endpoint accepts only
   * WAV/WebM. Failures throw EXTERNAL_SERVICE_ERROR — never faked.
   */
  async transcribe(audioPath: string): Promise<AsrTranscription> {
    const audio = await this.getAudio();
    if (!audio) {
      throw new AppError({
        code: "EXTERNAL_SERVICE_ERROR",
        message: `Z.AI ASR unavailable: ${this.lastError ?? "not discovered"}`,
        source: "zai-audio",
      });
    }
    // Normalize to 16 kHz mono WAV (ASR requirement), verbatim in a temp file.
    let wavBase64: string;
    try {
      const tmp = await import("node:fs");
      const { mkdtempSync, writeFileSync, rmSync } = tmp;
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const dir = mkdtempSync(join(tmpdir(), "amolos-asr-"));
      try {
        const wavPath = join(dir, "asr-input.wav");
        await execFileP("ffmpeg", ["-y", "-i", audioPath, "-ar", String(ASR_SAMPLE_RATE), "-ac", "1", "-f", "wav", wavPath], { timeout: 60_000 });
        wavBase64 = (await readFile(wavPath)).toString("base64");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    } catch (err) {
      throw new AppError({
        code: "EXTERNAL_SERVICE_ERROR",
        message: `Audio normalization failed for ${audioPath}: ${err instanceof Error ? err.message : String(err)}`,
        source: "zai-audio",
      });
    }
    try {
      const parsed = await audio.asr.create({ file_base64: wavBase64 });
      const text = typeof (parsed as { text?: string }).text === "string" ? ((parsed as { text: string }).text ?? "") : "";
      return {
        text,
        segments: [], // provider returns plain text; segment timing is derived by callers
        confidence: text.length > 0 ? 0.8 : 0.3,
      };
    } catch (err) {
      throw new AppError({
        code: "EXTERNAL_SERVICE_ERROR",
        message: `Z.AI ASR failed: ${err instanceof Error ? err.message : String(err)}`,
        source: "zai-audio",
      });
    }
  }

  /**
   * REAL text-to-speech through SDK audio.tts. Returns base64 audio bytes.
   */
  async synthesize(input: string, opts: { voice?: string; speed?: number } = {}): Promise<TtsResult> {
    const audio = await this.getAudio();
    if (!audio) {
      throw new AppError({
        code: "EXTERNAL_SERVICE_ERROR",
        message: `Z.AI TTS unavailable: ${this.lastError ?? "not discovered"}`,
        source: "zai-audio",
      });
    }
    try {
      // response_format wav — verified live: the endpoint returns a Response
      // whose body is the WAV audio.
      const raw = await audio.tts.create({ input, response_format: "wav", ...(opts.voice ? { voice: opts.voice } : {}), ...(opts.speed ? { speed: opts.speed } : {}) });
      // The SDK returns a Response whose body IS the audio (audio/wav), or
      // an object with a base64 payload. Handle both honestly.
      let audioBase64: string | null = null;
      if (raw instanceof Response) {
        if (!raw.ok) {
          throw new Error(`TTS HTTP ${raw.status}`);
        }
        const buf = Buffer.from(await raw.arrayBuffer());
        audioBase64 = buf.length > 0 ? buf.toString("base64") : null;
      } else {
        const obj = raw as { audio?: string; data?: string };
        audioBase64 = typeof obj.audio === "string" ? obj.audio : typeof obj.data === "string" ? obj.data : null;
      }
      if (!audioBase64) {
        throw new Error("TTS response contained no audio payload");
      }
      return { audioBase64, bytes: Math.floor((audioBase64.length * 3) / 4) };
    } catch (err) {
      throw new AppError({
        code: "EXTERNAL_SERVICE_ERROR",
        message: `Z.AI TTS failed: ${err instanceof Error ? err.message : String(err)}`,
        source: "zai-audio",
      });
    }
  }
}
