import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { mkdtempSync, writeFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppError } from "@amolos/core";

/**
 * SSRF-safe resource fetcher (Phase 5 §3–§5, §43).
 *
 * Every automated download resolves DNS, validates the final IP against
 * private/loopback/metadata ranges, re-checks every redirect, and enforces
 * size / time / content-type limits. Campaign-supplied URLs are untrusted —
 * they cannot force the agent to reach internal infrastructure.
 */

const MAX_RESPONSE_BYTES = 200 * 1024 * 1024; // 200 MB hard cap
const DEFAULT_MAX_BYTES = 50 * 1024 * 1024; // 50 MB default
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 3;

const ALLOWED_SCHEMES = new Set(["http:", "https:"]);
const ALLOWED_MIME_PREFIXES = [
  "image/",
  "video/",
  "application/pdf",
  "text/plain",
  "text/markdown",
  "application/octet-stream",
];

/** Private/loopback/link-local/metadata IP ranges — blocked at fetch time. */
export function isPrivateIp(ip: string): boolean {
  // IPv4 loopback / private / link-local / carrier-grade NAT
  if (
    /^127\./.test(ip) ||
    /^10\./.test(ip) ||
    /^192\.168\./.test(ip) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ||
    /^169\.254\./.test(ip) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip) ||
    /^0\./.test(ip) ||
    /^255\./.test(ip)
  ) {
    return true;
  }
  // IPv6 loopback / private / link-local / unique-local / unspecified
  const lower = ip.toLowerCase();
  if (lower === "::1" || lower === "::" || lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("::ffff:")) {
    return true;
  }
  // AWS/GCP/Azure metadata services
  if (lower === "169.254.169.254" || ip === "169.254.169.254" || lower === "metadata.google.internal") {
    return true;
  }
  return false;
}

export interface FetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Injectable DNS resolver (for tests; defaults to node:dns/promises.lookup). */
  dnsResolver?: (host: string) => Promise<string[]>;
  /** Allowed MIME prefixes (defaults to media/document types). */
  allowedMimePrefixes?: string[];
}

export interface FetchedResource {
  buffer: Buffer;
  mimeType: string;
  size: number;
  checksum: string;
  url: string; // final URL after redirects
  tempPath: string;
}

export class ResourceFetcher {
  async fetch(url: string, opts: FetchOptions = {}): Promise<FetchedResource> {
    const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const fetchImpl = opts.fetchImpl ?? fetch;
    const allowedPrefixes = opts.allowedMimePrefixes ?? ALLOWED_MIME_PREFIXES;
    const finalUrl = await this.validateAndFollow(url, fetchImpl, timeoutMs, 0, opts.dnsResolver);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl(finalUrl, {
        redirect: "manual", // we already validated redirects; no further hops
        signal: controller.signal,
        headers: { "User-Agent": "AmolOS-Agent/1.0 (content-operations)" },
      });
    } catch (err) {
      throw new AppError({
        code: "NETWORK_ERROR",
        message: `Resource fetch failed: ${err instanceof Error ? err.message : String(err)}`,
        source: "resource-fetcher",
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      throw new AppError({
        code: "NETWORK_ERROR",
        message: `Resource fetch returned HTTP ${res.status} for ${finalUrl}`,
        source: "resource-fetcher",
      });
    }
    const contentType = res.headers.get("content-type") ?? "application/octet-stream";
    if (!allowedPrefixes.some((p) => contentType.startsWith(p))) {
      throw new AppError({
        code: "VALIDATION_ERROR",
        message: `Disallowed content-type ${contentType} from ${finalUrl}`,
        source: "resource-fetcher",
      });
    }

    // Read with size cap (avoid memory blowup from oversized responses).
    const reader = res.body?.getReader();
    if (!reader) {
      throw new AppError({ code: "NETWORK_ERROR", message: "Empty response body", source: "resource-fetcher" });
    }
    const chunks: Buffer[] = [];
    let received = 0;
    const cap = Math.min(maxBytes, MAX_RESPONSE_BYTES);
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > cap) {
        await reader.cancel();
        throw new AppError({
          code: "VALIDATION_ERROR",
          message: `Resource exceeds size limit ${cap} bytes (received ${received})`,
          source: "resource-fetcher",
        });
      }
      chunks.push(Buffer.from(value));
    }
    const buffer = Buffer.concat(chunks);
    return {
      buffer,
      mimeType: contentType.split(";")[0]!.trim(),
      size: buffer.length,
      checksum: createHash("sha256").update(buffer).digest("hex"),
      url: finalUrl,
      tempPath: this.persist(buffer),
    };
  }

  /** Validate scheme, resolve DNS, reject private IPs, follow redirects safely. */
  private async validateAndFollow(url: string, fetchImpl: typeof fetch, timeoutMs: number, depth: number, dnsResolver?: (host: string) => Promise<string[]>): Promise<string> {
    if (depth > MAX_REDIRECTS) {
      throw new AppError({ code: "NETWORK_ERROR", message: `Too many redirects (>${MAX_REDIRECTS})`, source: "resource-fetcher" });
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new AppError({ code: "VALIDATION_ERROR", message: `Invalid URL: ${url}`, source: "resource-fetcher" });
    }
    if (!ALLOWED_SCHEMES.has(parsed.protocol)) {
      throw new AppError({ code: "VALIDATION_ERROR", message: `Disallowed scheme ${parsed.protocol}`, source: "resource-fetcher" });
    }
    const host = parsed.hostname;
    if (!host) {
      throw new AppError({ code: "VALIDATION_ERROR", message: `Missing host in ${url}`, source: "resource-fetcher" });
    }
    if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) {
      throw new AppError({ code: "NETWORK_ERROR", message: `Blocked internal hostname ${host}`, source: "resource-fetcher" });
    }
    let addresses: string[];
    try {
      if (dnsResolver) {
        addresses = await dnsResolver(host);
      } else {
        const result = await lookup(host, { all: true });
        addresses = result.map((a) => a.address);
      }
    } catch {
      throw new AppError({ code: "NETWORK_ERROR", message: `DNS resolution failed for ${host}`, source: "resource-fetcher" });
    }
    for (const ip of addresses) {
      if (isPrivateIp(ip)) {
        throw new AppError({
          code: "NETWORK_ERROR",
          message: `Blocked private/internal IP ${ip} for ${host} (SSRF protection)`,
          source: "resource-fetcher",
        });
      }
    }

    // Probe for a redirect without downloading the body.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, { method: "GET", redirect: "manual", signal: controller.signal });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) {
          throw new AppError({ code: "NETWORK_ERROR", message: `Redirect ${res.status} with no Location`, source: "resource-fetcher" });
        }
        const next = new URL(location, url).toString(); // resolve relative
        return this.validateAndFollow(next, fetchImpl, timeoutMs, depth + 1, dnsResolver);
      }
    } finally {
      clearTimeout(timer);
    }
    return url;
  }

  private persist(buffer: Buffer): string {
    const dir = mkdtempSync(join(tmpdir(), "amolos-asset-"));
    const path = join(dir, "resource.bin");
    writeFileSync(path, buffer);
    return path;
  }

  /** Clean up a temp file (best-effort). */
  static cleanup(tempPath: string): void {
    try {
      rmSync(join(tempPath, ".."), { recursive: true, force: true });
    } catch {
      // best-effort
    }
  }
}

// --- File security validation (§5, §44) ---

const MAGIC_BYTES: Array<{ mime: string; sniff: (b: Buffer) => boolean }> = [
  { mime: "image/png", sniff: (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { mime: "image/jpeg", sniff: (b) => b.length > 4 && b[0] === 0xff && b[1] === 0xd8 },
  { mime: "image/gif", sniff: (b) => b.length > 10 && b.toString("ascii", 0, 3) === "GIF" },
  { mime: "image/webp", sniff: (b) => b.length > 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP" },
  { mime: "video/mp4", sniff: (b) => b.length > 12 && b.toString("ascii", 4, 8) === "ftyp" },
  { mime: "video/quicktime", sniff: (b) => b.length > 12 && (b.toString("ascii", 4, 8) === "qt  " || b.toString("ascii", 4, 8) === "moov") },
  { mime: "application/pdf", sniff: (b) => b.length > 5 && b.toString("ascii", 0, 5) === "%PDF-" },
];

export interface FileValidationResult {
  declaredMime: string;
  detectedMime: string | null;
  valid: boolean;
  size: number;
  issues: string[];
}

export function validateDownloadedFile(buffer: Buffer, declaredMime: string): FileValidationResult {
  const issues: string[] = [];
  const detected = MAGIC_BYTES.find((m) => m.sniff(buffer));
  const detectedMime = detected?.mime ?? null;
  if (detectedMime && detectedMime !== declaredMime) {
    // Mismatch between declared and magic-byte MIME — suspicious.
    issues.push(`MIME mismatch: declared ${declaredMime}, detected ${detectedMime}`);
  }
  if (!detectedMime && !declaredMime.startsWith("text/")) {
    issues.push(`Unrecognized magic bytes for declared ${declaredMime}`);
  }
  return {
    declaredMime,
    detectedMime,
    valid: issues.length === 0,
    size: buffer.length,
    issues,
  };
}

export function fileSize(path: string): number {
  return statSync(path).size;
}
