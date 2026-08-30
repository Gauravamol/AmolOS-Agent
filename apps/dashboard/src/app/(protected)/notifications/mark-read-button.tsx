"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

export default function MarkReadButton({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [pending, startTransition] = useTransition();

  async function markRead() {
    setBusy(true);
    try {
      await fetch(`/api/notifications/${id}/read`, { method: "POST" });
      startTransition(() => router.refresh());
    } finally {
      setBusy(false);
    }
  }

  return (
    <button onClick={markRead} disabled={busy || pending} style={{ fontSize: 12, padding: "4px 10px" }}>
      {busy || pending ? "…" : "Mark read"}
    </button>
  );
}
