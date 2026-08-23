/** Extract the first JSON object from LLM text output (handles markdown fences). */
export function extractJson(text: string): unknown {
  const stripped = text.replace(/```(?:json)?/gi, "").trim();
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("No JSON object found in LLM output");
  return JSON.parse(stripped.slice(start, end + 1));
}
