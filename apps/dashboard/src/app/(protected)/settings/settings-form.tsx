"use client";

import { useState, FormEvent } from "react";

interface Thresholds {
  joinThreshold: number;
  skipThreshold: number;
  minTrust: number;
  minConfidence: number;
  autonomyLevel: number;
}

const FIELDS: Array<{ key: keyof Thresholds; label: string; min: number; max: number; hint: string }> = [
  { key: "joinThreshold", label: "JOIN threshold (total score)", min: 0, max: 100, hint: "At or above this total the agent decides JOIN (default 65)" },
  { key: "skipThreshold", label: "SKIP threshold (total score)", min: 0, max: 100, hint: "Below this total the agent decides SKIP (default 40)" },
  { key: "minTrust", label: "Minimum trust", min: 0, max: 100, hint: "Trust below this always SKIPs, whatever the total (default 50)" },
  { key: "minConfidence", label: "Minimum confidence %", min: 0, max: 100, hint: "Below this the agent defers to a human REVIEW (default 40)" },
  { key: "autonomyLevel", label: "Autonomy level", min: 0, max: 4, hint: "0 = observe only · 2 = recommend + human approval (default) · 4 = full autonomy" },
];

export default function SettingsForm({ initial }: { initial: Thresholds }) {
  const [values, setValues] = useState<Thresholds>(initial);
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
        setStatus({ kind: "err", text: body?.issues?.join("; ") ?? body?.error ?? "Failed to save settings" });
        return;
      }
      setStatus({ kind: "ok", text: "Settings saved. New thresholds apply to future campaign analyses." });
    } catch {
      setStatus({ kind: "err", text: "Network error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="panel" style={{ background: "transparent", border: "none", padding: 0, margin: 0 }}>
      {FIELDS.map((f) => (
        <div className="field" key={f.key}>
          <label htmlFor={f.key}>{f.label}</label>
          <input
            id={f.key}
            type="number"
            min={f.min}
            max={f.max}
            value={values[f.key]}
            onChange={(e) => setValues((v) => ({ ...v, [f.key]: Number(e.target.value) }))}
            style={{ maxWidth: 160 }}
          />
          <span style={{ color: "var(--muted)", fontSize: 12 }}>{f.hint}</span>
        </div>
      ))}
      {status && (
        <p className={status.kind === "ok" ? "" : "error"} style={{ color: status.kind === "ok" ? "var(--ok)" : undefined }}>
          {status.text}
        </p>
      )}
      <button type="submit" disabled={busy} style={{ padding: "10px 24px" }}>
        {busy ? "Saving…" : "Save thresholds"}
      </button>
    </form>
  );
}
