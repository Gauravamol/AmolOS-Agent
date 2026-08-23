"use client";

import { useState, FormEvent } from "react";
import { useRouter } from "next/navigation";

const PLATFORM_OPTIONS = ["youtube", "instagram", "tiktok", "x", "other"] as const;

export default function NewCampaignPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [description, setDescription] = useState("");
  const [platforms, setPlatforms] = useState<string[]>(["youtube"]);
  const [rewardModel, setRewardModel] = useState("");
  const [cpm, setCpm] = useState("");
  const [deadline, setDeadline] = useState("");
  const [requirements, setRequirements] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function togglePlatform(p: string) {
    setPlatforms((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          sourceUrl,
          description,
          platforms,
          rewardModel,
          cpmAdvertised: cpm === "" ? undefined : Number(cpm),
          deadline,
          requirements,
        }),
      });
      const body = (await res.json().catch(() => null)) as
        | { ok?: boolean; campaignId?: string; error?: string; issues?: string[] }
        | null;
      if (!res.ok || !body?.ok) {
        setError(body?.issues?.join("; ") ?? body?.error ?? "Failed to create campaign");
        return;
      }
      router.push(`/campaigns/${body.campaignId}`);
    } catch {
      setError("Network error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ maxWidth: 640 }}>
      <h1>New campaign (manual entry)</h1>
      <p style={{ color: "var(--muted)" }}>
        Manually entered campaigns run through the same pipeline as automatically discovered ones:
        normalize → rule extraction → trust → economic → effort → risk → capacity → JOIN/SKIP.
      </p>
      <form onSubmit={onSubmit} className="panel">
        <div className="field">
          <label htmlFor="name">Campaign name *</label>
          <input id="name" value={name} onChange={(e) => setName(e.target.value)} required minLength={3} />
        </div>
        <div className="field">
          <label htmlFor="sourceUrl">Campaign URL</label>
          <input id="sourceUrl" type="url" value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://…" />
        </div>
        <div className="field">
          <label>Platforms *</label>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            {PLATFORM_OPTIONS.map((p) => (
              <label key={p} style={{ display: "flex", gap: 4, alignItems: "center", color: "var(--text)" }}>
                <input
                  type="checkbox"
                  checked={platforms.includes(p)}
                  onChange={() => togglePlatform(p)}
                />
                {p}
              </label>
            ))}
          </div>
        </div>
        <div className="field">
          <label htmlFor="rewardModel">Reward information</label>
          <input id="rewardModel" value={rewardModel} onChange={(e) => setRewardModel(e.target.value)} placeholder="e.g. $1.50 CPM, fixed $20" />
        </div>
        <div className="field">
          <label htmlFor="cpm">CPM in dollars (if known)</label>
          <input id="cpm" type="number" min={0} step="0.01" value={cpm} onChange={(e) => setCpm(e.target.value)} placeholder="e.g. 4.50" />
        </div>
        <div className="field">
          <label htmlFor="deadline">Deadline (if known)</label>
          <input id="deadline" type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="description">Description</label>
          <textarea id="description" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="requirements">Rules / requirements</label>
          <textarea id="requirements" rows={4} value={requirements} onChange={(e) => setRequirements(e.target.value)} placeholder="Required hashtags, mentions, duration, forbidden content…" />
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" disabled={busy || platforms.length === 0} style={{ padding: "10px 24px" }}>
          {busy ? "Creating…" : "Create campaign"}
        </button>
      </form>
    </div>
  );
}
