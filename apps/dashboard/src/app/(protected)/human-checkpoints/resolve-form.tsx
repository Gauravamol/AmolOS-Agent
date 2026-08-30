"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Real checkpoint resolution: the response is recorded and the paused
 * workflow is re-enqueued server-side. Empty responses cannot resume — the
 * agent never proceeds on an unanswered question.
 */
export default function ResolveForm({ checkpointId }: { checkpointId: string }) {
  const router = useRouter();
  const [response, setResponse] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function resolve(outcome: "RESUMED" | "CANCELLED") {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const res = await fetch(`/api/checkpoints/${checkpointId}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ response, outcome }),
      });
      const body = (await res.json()) as { error?: string; resumedJobs?: string[] };
      if (!res.ok) {
        setError(body.error ?? "Failed to resolve checkpoint");
        return;
      }
      setDone(
        outcome === "CANCELLED"
          ? "Checkpoint cancelled."
          : `Resolved — workflow resumed (${(body.resumedJobs ?? []).join(", ") || "no re-enqueue needed"}).`,
      );
      setResponse("");
      router.refresh();
    } catch {
      setError("Network error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ marginTop: 10 }}>
      <textarea
        value={response}
        onChange={(e) => setResponse(e.target.value)}
        placeholder="Your response / the required input (e.g. the external submission reference, or the confirmation the question asks for)…"
        rows={2}
        style={{ width: "100%", fontSize: 13, boxSizing: "border-box", padding: 8 }}
      />
      <div style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button onClick={() => resolve("RESUMED")} disabled={busy || response.trim().length === 0}>
          {busy ? "…" : "Resolve & resume workflow"}
        </button>
        <button onClick={() => resolve("CANCELLED")} disabled={busy} style={{ fontSize: 12 }}>
          Cancel workflow
        </button>
        {error ? <span className="error" style={{ fontSize: 12 }}>{error}</span> : null}
        {done ? <span className="muted" style={{ fontSize: 12 }}>{done}</span> : null}
      </div>
    </div>
  );
}
