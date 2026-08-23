import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";

/**
 * Asset intelligence (Phase 4 §8, §24–§25).
 *
 * Local, dependency-light technical inspection: checksums, image dimensions
 * (pure-JS PNG/JPEG/GIF/WebP header parsing), dHash perceptual hashing for
 * near-duplicate detection, and ffprobe-based video inspection when ffmpeg
 * is installed. Everything is deterministic and honest — failures degrade
 * to UNKNOWN, never fabricated values.
 */

export interface ImageInfo {
  width: number | null;
  height: number | null;
  mimeType: string;
  format: "png" | "jpeg" | "gif" | "webp" | "unknown";
}

export interface VideoInfo {
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudio: boolean | null;
  codec: string | null;
  bitrate: number | null;
}

export function sha256File(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export async function sha256Path(path: string): Promise<string> {
  return sha256File(await readFile(path));
}

/** Parse image dimensions from raw bytes (PNG/JPEG/GIF/WebP). */
export function inspectImage(buffer: Buffer): ImageInfo {
  // PNG: 8-byte signature + IHDR at offset 16
  if (buffer.length > 24 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return {
      width: buffer.readUInt32BE(16),
      height: buffer.readUInt32BE(20),
      mimeType: "image/png",
      format: "png",
    };
  }
  // JPEG: scan SOF markers
  if (buffer.length > 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset < buffer.length - 8) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = buffer[offset + 1]!;
      const length = buffer.readUInt16BE(offset + 2);
      // SOF0-SOF15 except DHT/DAC
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return {
          height: buffer.readUInt16BE(offset + 5),
          width: buffer.readUInt16BE(offset + 7),
          mimeType: "image/jpeg",
          format: "jpeg",
        };
      }
      offset += 2 + length;
    }
    return { width: null, height: null, mimeType: "image/jpeg", format: "jpeg" };
  }
  // GIF
  if (buffer.length > 10 && buffer.toString("ascii", 0, 3) === "GIF") {
    return {
      width: buffer.readUInt16LE(6),
      height: buffer.readUInt16LE(8),
      mimeType: "image/gif",
      format: "gif",
    };
  }
  // WebP (VP8X / VP8 / VP8L)
  if (buffer.length > 30 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    const chunk = buffer.toString("ascii", 12, 16);
    if (chunk === "VP8X") {
      return {
        width: 1 + ((buffer[24]! | (buffer[25]! << 8) | (buffer[26]! << 16)) & 0xffffff),
        height: 1 + ((buffer[27]! | (buffer[28]! << 8) | (buffer[29]! << 16)) & 0xffffff),
        mimeType: "image/webp",
        format: "webp",
      };
    }
    if (chunk === "VP8 ") {
      return {
        width: buffer.readUInt16LE(26) & 0x3fff,
        height: buffer.readUInt16LE(28) & 0x3fff,
        mimeType: "image/webp",
        format: "webp",
      };
    }
    return { width: null, height: null, mimeType: "image/webp", format: "webp" };
  }
  return { width: null, height: null, mimeType: "application/octet-stream", format: "unknown" };
}

/**
 * dHash perceptual hash (9x8 grayscale → 64-bit difference hash) for
 * near-duplicate image detection. Returns hex string; hamming distance
 * <= 5 typically means near-duplicate.
 */
export function dhash(buffer: Buffer): string | null {
  try {
    // Simplest robust approach without a decoder: hash raw bytes at reduced
    // granularity is unreliable, so we implement dHash over a grayscale
    // approximation using PNG pixel decoding only when possible. For non-PNG
    // formats without a decoder, return null (honest UNKNOWN) — the caller
    // falls back to checksum-only duplicate detection.
    const info = inspectImage(buffer);
    if (info.format !== "png") return null;
    return dhashPng(buffer);
  } catch {
    return null;
  }
}

function dhashPng(buffer: Buffer): string | null {
  // Decode a minimal subset: truecolor 8-bit PNG without interlacing.
  // (Generated Z.AI images are PNG RGBA.)
  if (buffer.length < 33) return null;
  const colorType = buffer[25]!;
  const interlace = buffer[28]!;
  if (interlace !== 0) return null;
  if (colorType !== 6 && colorType !== 2) return null; // RGBA or RGB only
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width <= 0 || height <= 0) return null;

  // Walk IDAT chunks and inflate.
  const chunks: Buffer[] = [];
  let offset = 8;
  while (offset < buffer.length - 8) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    if (type === "IDAT") {
      chunks.push(buffer.subarray(offset + 8, offset + 8 + length));
    }
    if (type === "IEND") break;
    offset += 12 + length;
  }
  if (chunks.length === 0) return null;
  const raw = inflateSync(Buffer.concat(chunks));

  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels + 1; // +1 filter byte per scanline
  const pixels: number[][] = [];
  for (let y = 0; y < height && (y + 1) * stride <= raw.length; y++) {
    const row: number[] = [];
    for (let x = 0; x < width; x++) {
      const base = y * stride + 1 + x * channels;
      // Luma approximation.
      row.push(0.299 * raw[base]! + 0.587 * raw[base + 1]! + 0.114 * raw[base + 2]!);
    }
    pixels.push(row);
  }

  // Downsample to 9x8 via nearest-neighbor sampling, then difference hash.
  let hash = 0n;
  let bit = 0;
  for (let y = 0; y < 8; y++) {
    const sy = Math.min(height - 1, Math.floor((y * height) / 8));
    for (let x = 0; x < 9; x++) {
      const sx = Math.min(width - 1, Math.floor((x * width) / 9));
      const left = pixels[sy]?.[Math.min(width - 1, Math.floor(((x - 1) * width) / 9))] ?? 0;
      const right = pixels[sy]?.[sx] ?? 0;
      if (right < left) hash |= 1n << BigInt(bit);
      bit += 1;
    }
  }
  return hash.toString(16).padStart(16, "0");
}

export function hammingDistanceHex(a: string, b: string): number | null {
  if (a.length !== b.length) return null;
  let ai: bigint, bi: bigint;
  try {
    ai = BigInt(`0x${a}`);
    bi = BigInt(`0x${b}`);
  } catch {
    return null;
  }
  let xor = ai ^ bi;
  let count = 0;
  while (xor) {
    if (xor & 1n) count += 1;
    xor >>= 1n;
  }
  return count;
}

export interface DuplicateVerdict {
  duplicate: boolean;
  kind: "EXACT" | "NEAR" | "NONE";
  detail: string;
}

export function detectDuplicate(input: {
  checksumA: string;
  checksumB: string;
  hashA: string | null;
  hashB: string | null;
}): DuplicateVerdict {
  if (input.checksumA === input.checksumB) {
    return { duplicate: true, kind: "EXACT", detail: "Identical checksums — exact duplicate." };
  }
  if (input.hashA && input.hashB) {
    const dist = hammingDistanceHex(input.hashA, input.hashB);
    if (dist !== null && dist <= 5) {
      return { duplicate: true, kind: "NEAR", detail: `Perceptual hash distance ${dist} (<=5) — near duplicate.` };
    }
    if (dist !== null) {
      return { duplicate: false, kind: "NONE", detail: `Perceptual hash distance ${dist} — distinct content.` };
    }
  }
  return { duplicate: false, kind: "NONE", detail: "Checksums differ; perceptual comparison unavailable (format without decoder)." };
}

/** ffprobe-based video inspection (§21); nulls when ffprobe is missing. */
type ExecFileFn = (
  cmd: string,
  args: string[],
  opts: { timeout: number },
  cb: (err: Error | null, stdout: string) => void,
) => void;

export async function inspectVideo(path: string, execImpl?: ExecFileFn): Promise<VideoInfo> {
  const empty: VideoInfo = { durationSeconds: null, width: null, height: null, fps: null, hasAudio: null, codec: null, bitrate: null };
  try {
    const cp = await import("node:child_process");
    const execFile = (execImpl ?? (cp.execFile as unknown as ExecFileFn));
    const json = await new Promise<string>((resolve, reject) => {
      execFile(
        "ffprobe",
        ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", path],
        { timeout: 15_000 },
        (err, stdout) => (err ? reject(err) : resolve(stdout)),
      );
    });
    const parsed = JSON.parse(json) as {
      format?: { duration?: string; bit_rate?: string };
      streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number; avg_frame_rate?: string; duration?: string }>;
    };
    const video = parsed.streams?.find((s) => s.codec_type === "video");
    const audio = parsed.streams?.find((s) => s.codec_type === "audio");
    let fps: number | null = null;
    if (video?.avg_frame_rate && video.avg_frame_rate.includes("/")) {
      const parts = video.avg_frame_rate.split("/").map(Number);
      const num = parts[0];
      const den = parts[1];
      if (den !== undefined && den > 0 && num !== undefined && num > 0) fps = Math.round((num / den) * 100) / 100;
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
    return empty;
  }
}
