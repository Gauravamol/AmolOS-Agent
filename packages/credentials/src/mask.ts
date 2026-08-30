/**
 * Secret masking — previews computed at WRITE time and stored alongside the
 * encrypted blob so the plaintext never needs decrypting to render a list.
 */

export function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) return "(empty)";
  if (trimmed.length <= 4) return "••••";
  if (trimmed.length <= 8) return `${trimmed.slice(0, 1)}…${trimmed.slice(-2)}`;
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

/** Preview for a field: masked when secret, shown as-is when identifying. */
export function previewField(value: string, secret: boolean): string {
  return secret ? maskSecret(value) : value;
}
