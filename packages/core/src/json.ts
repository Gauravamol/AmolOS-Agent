/**
 * Extract the first JSON object from LLM text output (handles markdown
 * fences) with a repair pass for the most common LLM JSON defects.
 */

/** Repair common LLM JSON mistakes; applied only after a failed parse. */
export function repairJson(text: string): string {
  return (
    text
      // Unquoted # / @ tokens inside arrays: `["#a", #b"]` → `["#a", "#b"]`
      .replace(/([,[]\s*)(#[A-Za-z0-9_]+|@[A-Za-z0-9_.]+)/g, '$1"$2')
      // Trailing commas before } or ]
      .replace(/,(\s*[}\]])/g, "$1")
  );
}

export function extractJson(text: string): unknown {
  const stripped = text.replace(/```(?:json)?/gi, "").trim();
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("No JSON object found in LLM output");
  const raw = stripped.slice(start, end + 1);
  try {
    return JSON.parse(raw);
  } catch (firstError) {
    // One repair attempt for known LLM defects (unquoted hashtags/mentions in
    // arrays, trailing commas) before giving up.
    try {
      return JSON.parse(repairJson(raw));
    } catch {
      throw firstError;
    }
  }
}
