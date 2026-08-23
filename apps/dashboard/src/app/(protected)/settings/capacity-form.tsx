"use client";

import { useState, FormEvent } from "react";

interface CapacitySettings {
  maxDailyContent: number;
  maxDailyGenerations: number;
  maxDailyVideos: number;
  maxDailyImages: number;
  maxDailyStories: number;
  maxDailyMemes: number;
  maxDailyAiRequests: number;
  plannerDayStart: number;
  plannerDayEnd: number;
}

const FIELDS: Array<{ key: keyof CapacitySettings; label: string; max: number }> = [
  { key: "maxDailyContent", label: "MAX_DAILY_CONTENT", max: 500 },
  { key: "maxDailyGenerations", label: "MAX_DAILY_GENERATIONS", max: 100 },
  { key: "maxDailyVideos", label: "MAX_DAILY_VIDEOS", max: 50 },
  { key: "maxDailyImages", label: "MAX_DAILY_IMAGES", max: 200 },
  { key: "maxDailyStories", label: "MAX_DAILY_STORIES", max: 100 },
  { key: "maxDailyMemes", label: "MAX_DAILY_MEMES", max: 50 },
  { key: "maxDailyAiRequests", label: "MAX_DAILY_AI_REQUESTS", max: 1000 },
  { key: "plannerDayStart", label: "Planner start hour", max: 12 },
  { key: "plannerDayEnd", label: "Planner end hour", max: 23 },
];

export default function CapacityForm({ initial }: { initial: CapacitySettings }) {
  const [values, setValues] = useState<CapacitySettings>(initial);
  const [status, setStatus] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; issues?: string[] } | null;
      if (!res.ok || !body?.ok) {
        setStatus({ kind: "err", text: body?.issues?.join("; ") ?? body?.error ?? "Failed to save" });
        return;
      }
      setStatus({ kind: "ok", text: "Capacity limits saved." });
    } catch {
      setStatus({ kind: "err", text: "Network error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
      {FIELDS.map((f) => (
        <div className="field" key={f.key} style={{ marginBottom: 0 }}>
          <label htmlFor={f.key} style={{ fontFamily: "monospace", fontSize: 12 }}>{f.label}</label>
          <input
            id={f.key}
            type="number"
            min={0}
            max={f.max}
            value={values[f.key]}
            onChange={(e) => setValues((v) => ({ ...v, [f.key]: Number(e.target.value) }))}
          />
        </div>
      ))}
      <div style={{ gridColumn: "1 / -1", marginTop: 8 }}>
        {status && (
          <p style={{ color: status.kind === "ok" ? "var(--ok)" : "var(--err)" }}>{status.text}</p>
        )}
        <button type="submit" disabled={busy} style={{ padding: "10px 24px" }}>
          {busy ? "Saving…" : "Save capacity limits"}
        </button>
      </div>
    </form>
  );
}
