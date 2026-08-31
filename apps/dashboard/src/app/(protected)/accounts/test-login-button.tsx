"use client";

import { useState } from "react";

/**
 * Test-login button (Phase 10): queues a REAL browser login task for the
 * agent worker. Never performs the login in the dashboard process — the
 * agent owns the browser profiles.
 */
export default function TestLoginButton({ platform }: { platform: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [ok, setOk] = useState(true);

  const run = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/accounts/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform }),
      });
      const data = (await res.json()) as { note?: string; error?: string };
      setOk(res.ok);
      setMessage(data.note ?? data.error ?? "Queued.");
    } catch (err) {
      setOk(false);
      setMessage(err instanceof Error ? err.message : "Request failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <span>
      <button type="button" onClick={run} disabled={busy} className={busy ? "btn muted" : "btn"}>
        {busy ? "Queuing…" : "Test login now"}
      </button>
      {message ? (
        <div className={`note ${ok ? "" : "err"}`} style={{ marginTop: 6, fontSize: 12 }}>
          {message}
        </div>
      ) : null}
    </span>
  );
}
