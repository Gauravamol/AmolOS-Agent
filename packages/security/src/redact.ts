/**
 * Secret redaction for logs and API responses (spec §20).
 * Plaintext tokens must never appear in logs or reach the frontend.
 */

const REDACTED = "[REDACTED]";

const SENSITIVE_KEYS = [
  "password",
  "secret",
  "token",
  "access_token",
  "refresh_token",
  "client_secret",
  "api_key",
  "apikey",
  "authorization",
  "cookie",
  "db_encryption_key",
  "auth_secret",
];

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  return SENSITIVE_KEYS.some((s) => lower === s || lower.includes(s));
}

/** Deep-clone a value replacing sensitive fields with [REDACTED]. */
export function redact<T>(value: T): T {
  return redactValue(value, new WeakSet()) as T;
}

function redactValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value as object)) return value;
  seen.add(value as object);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = isSensitiveKey(k) ? REDACTED : redactValue(v, seen);
  }
  return out;
}

/** Replace any bearer/token-like strings in free text. */
export function redactString(text: string): string {
  return text
    .replace(/(bearer\s+)[a-z0-9._-]+/gi, "$1" + REDACTED)
    .replace(/\b(?:sk|ya29|ghp|gho|xox)[a-zA-Z0-9_-]{10,}\b/g, REDACTED);
}
