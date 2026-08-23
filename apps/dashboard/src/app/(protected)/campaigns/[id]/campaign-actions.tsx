"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Human campaign actions (autonomy level 2). Every join is approved by a
 * human; the agent only analyzes, plans and prepares draft content.
 */
export default function CampaignActions({ campaignId, status }: { campaignId: string; status: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function act(action: "approve" | "join" | "pause") {
    setBusy(action);
    setError(null);
    try {
      const res = await fetch(`/api/campaigns/${campaignId}/transition`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !body?.ok) {
        setError(body?.error ?? "Action failed");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error");
    } finally {
      setBusy(null);
    }
  }

  const canApprove = ["ANALYZING", "CANDIDATE", "ELIGIBILITY_CHECK"].includes(status);
  const canJoin = status === "APPROVED";
  const canPause = !["PAUSED", "COMPLETED", "EXPIRED", "REJECTED", "FAILED", "DISCOVERED"].includes(status);

  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      {canApprove && (
        <button onClick={() => act("approve")} disabled={busy !== null}>
          {busy === "approve" ? "Approving…" : "Approve (human)"}
        </button>
      )}
      {canJoin && (
        <button onClick={() => act("join")} disabled={busy !== null}>
          {busy === "join" ? "Marking joined…" : "Mark joined & activate"}
        </button>
      )}
      {canPause && (
        <button onClick={() => act("pause")} disabled={busy !== null} style={{ background: "var(--warn)" }}>
          {busy === "pause" ? "Pausing…" : "Pause"}
        </button>
      )}
      {error && <span className="error" role="alert">{error}</span>}
      {!canApprove && !canJoin && !canPause && (
        <span style={{ color: "var(--muted)", fontSize: 13 }}>No human actions available in this state.</span>
      )}
    </div>
  );
}
