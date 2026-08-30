"use client";

import { useMemo, useState } from "react";
import type { CredentialPublic, PlatformSpec } from "@amolos/credentials";

interface Props {
  initial: CredentialPublic[];
  specs: PlatformSpec[];
  vaultAvailable: boolean;
}

type Status = { kind: "ok" | "err"; text: string } | null;

interface EventRow {
  id: string;
  action: string;
  actor: string;
  detail: string | null;
  createdAt: string;
}

function statusBadge(status: string): string {
  if (status === "VERIFIED") return "badge ok";
  if (status === "INVALID") return "badge err";
  if (status === "EXPIRED") return "badge warn";
  if (status === "DISABLED") return "badge";
  return "badge warn";
}

function timeAgo(iso: string | null): string {
  if (!iso) return "never";
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export default function CredentialsManager({ initial, specs, vaultAvailable }: Props) {
  const [credentials, setCredentials] = useState<CredentialPublic[]>(initial);
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [replaceFor, setReplaceFor] = useState<CredentialPublic | null>(null);
  const [historyFor, setHistoryFor] = useState<{ credential: CredentialPublic; events: EventRow[] } | null>(null);
  const [verifyNote, setVerifyNote] = useState<Record<string, string>>({});

  // ---- add form state
  const [platform, setPlatform] = useState<string>(specs[0]?.key ?? "youtube");
  const [kind, setKind] = useState<string>(specs[0]?.kinds[0]?.kind ?? "api_key");
  const [label, setLabel] = useState("");
  const [accountIdentifier, setAccountIdentifier] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [customPlatform, setCustomPlatform] = useState("");
  const [showGuidance, setShowGuidance] = useState(true);

  const activeSpec = useMemo(() => {
    const effectivePlatform = platform === "__custom__" ? `custom:${customPlatform.trim().toLowerCase().replace(/\s+/g, "-") || "platform"}` : platform;
    const spec = specs.find((s) => s.key === effectivePlatform);
    return { effectivePlatform, spec };
  }, [platform, customPlatform, specs]);

  const kindSpec = useMemo(
    () => activeSpec.spec?.kinds.find((k) => k.kind === kind) ?? null,
    [activeSpec, kind],
  );

  function refreshList() {
    fetch("/api/credentials")
      .then((r) => r.json())
      .then((body: { credentials?: CredentialPublic[] }) => {
        if (body.credentials) setCredentials(body.credentials);
      })
      .catch(() => undefined);
  }

  function onPlatformChange(value: string) {
    setPlatform(value);
    const first = specs.find((s) => s.key === value)?.kinds[0]?.kind ?? "api_key";
    setKind(first);
    setFields({});
  }

  async function createCredential() {
    if (!kindSpec) return;
    setBusy("create");
    setStatus(null);
    try {
      const res = await fetch("/api/credentials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: activeSpec.effectivePlatform,
          kind,
          label: label.trim() || `${activeSpec.spec?.label ?? platform} credential`,
          accountIdentifier: accountIdentifier.trim() || undefined,
          fields,
        }),
      });
      const body = (await res.json().catch(() => null)) as { credential?: CredentialPublic; error?: string; issues?: string[] } | null;
      if (!res.ok || !body?.credential) {
        setStatus({ kind: "err", text: body?.issues?.join("; ") ?? body?.error ?? "Failed to store credential" });
        return;
      }
      setStatus({ kind: "ok", text: `Stored '${body.credential.label}' (encrypted). Verify it now to confirm it works.` });
      setCredentials((list) => [body.credential!, ...list]);
      setShowAdd(false);
      setLabel("");
      setAccountIdentifier("");
      setFields({});
    } catch {
      setStatus({ kind: "err", text: "Network error" });
    } finally {
      setBusy(null);
    }
  }

  async function verify(id: string) {
    setBusy(`verify:${id}`);
    setVerifyNote((n) => ({ ...n, [id]: "Verifying against the platform…" }));
    try {
      const res = await fetch(`/api/credentials/${id}/verify`, { method: "POST" });
      const body = (await res.json().catch(() => null)) as {
        outcome?: { ok: boolean; supported?: boolean; detail: string };
        credential?: CredentialPublic;
        error?: string;
      } | null;
      if (!res.ok || !body?.outcome) {
        setVerifyNote((n) => ({ ...n, [id]: body?.error ?? "Verification failed" }));
        return;
      }
      setVerifyNote((n) => ({ ...n, [id]: body.outcome!.detail }));
      refreshList();
    } catch {
      setVerifyNote((n) => ({ ...n, [id]: "Network error" }));
    } finally {
      setBusy(null);
    }
  }

  async function patch(id: string, payload: Record<string, unknown>, okText: string) {
    setBusy(`patch:${id}`);
    setStatus(null);
    try {
      const res = await fetch(`/api/credentials/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => null)) as { credential?: CredentialPublic; error?: string } | null;
      if (!res.ok || !body?.credential) {
        setStatus({ kind: "err", text: body?.error ?? "Update failed" });
        return;
      }
      setStatus({ kind: "ok", text: okText });
      setCredentials((list) => list.map((c) => (c.id === id ? body.credential! : c)));
    } catch {
      setStatus({ kind: "err", text: "Network error" });
    } finally {
      setBusy(null);
    }
  }

  async function replaceSecret() {
    if (!replaceFor) return;
    setBusy("replace");
    setStatus(null);
    try {
      const res = await fetch(`/api/credentials/${replaceFor.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fields }),
      });
      const body = (await res.json().catch(() => null)) as { credential?: CredentialPublic; error?: string; issues?: string[] } | null;
      if (!res.ok || !body?.credential) {
        setStatus({ kind: "err", text: body?.issues?.join("; ") ?? body?.error ?? "Replacement failed" });
        return;
      }
      const updated = body.credential;
      setCredentials((list) => list.map((c) => (c.id === updated.id ? updated : c)));
      setStatus({ kind: "ok", text: `Secret replaced (v${updated.version}). The agent uses the new value on its next run — verify it to confirm.` });
      setReplaceFor(null);
      setFields({});
    } catch {
      setStatus({ kind: "err", text: "Network error" });
    } finally {
      setBusy(null);
    }
  }

  async function removeCredential(id: string, name: string) {
    if (!window.confirm(`Delete '${name}'? The stored secret is removed; the audit history survives.`)) return;
    setBusy(`delete:${id}`);
    try {
      const res = await fetch(`/api/credentials/${id}`, { method: "DELETE" });
      if (res.ok) {
        setCredentials((list) => list.filter((c) => c.id !== id));
        setStatus({ kind: "ok", text: `Deleted '${name}'.` });
      } else {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setStatus({ kind: "err", text: body?.error ?? "Delete failed" });
      }
    } catch {
      setStatus({ kind: "err", text: "Network error" });
    } finally {
      setBusy(null);
    }
  }

  async function loadHistory(id: string) {
    setBusy(`history:${id}`);
    try {
      const res = await fetch(`/api/credentials/${id}/events`);
      const body = (await res.json().catch(() => null)) as { events?: EventRow[] } | null;
      const credential = credentials.find((c) => c.id === id) ?? null;
      if (credential && body?.events) {
        setHistoryFor({ credential, events: body.events });
      }
    } catch {
      setStatus({ kind: "err", text: "Network error" });
    } finally {
      setBusy(null);
    }
  }

  const replaceSpec = useMemo(() => {
    if (!replaceFor) return null;
    const spec = specs.find((s) => s.key === replaceFor.platform);
    return spec?.kinds.find((k) => k.kind === replaceFor.kind) ?? null;
  }, [replaceFor, specs]);

  return (
    <div>
      {status && (
        <div className="panel" style={{ borderColor: status.kind === "ok" ? "var(--ok)" : "var(--err)" }}>
          <p style={{ margin: 0, color: status.kind === "ok" ? "var(--ok)" : "var(--err)" }}>{status.text}</p>
        </div>
      )}

      <div className="panel">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h3 style={{ margin: 0 }}>Stored credentials ({credentials.length})</h3>
          <button disabled={!vaultAvailable || busy === "create"} onClick={() => { setShowAdd((v) => !v); setFields({}); }}>
            {showAdd ? "Close" : "+ Add credential"}
          </button>
        </div>

        {showAdd && (
          <form
            onSubmit={(e) => { e.preventDefault(); createCredential(); }}
            style={{ marginTop: 16, borderTop: "1px solid var(--border)", paddingTop: 16 }}
          >
            <div className="field">
              <label>Platform</label>
              <select value={platform} onChange={(e) => onPlatformChange(e.target.value)}>
                {specs.map((s) => (
                  <option key={s.key} value={s.key}>{s.label}</option>
                ))}
                <option value="__custom__">Custom…</option>
              </select>
            </div>
            {platform === "__custom__" && (
              <div className="field">
                <label>Custom platform name (e.g. my-service)</label>
                <input value={customPlatform} onChange={(e) => setCustomPlatform(e.target.value)} placeholder="my-service" required />
              </div>
            )}
            {activeSpec.spec?.note && (
              <p style={{ color: "var(--muted)", fontSize: 13, margin: "4px 0 12px" }}>{activeSpec.spec.note}</p>
            )}
            <div className="field">
              <label>Credential type</label>
              <select value={kind} onChange={(e) => { setKind(e.target.value); setFields({}); }}>
                {(activeSpec.spec?.kinds ?? []).map((k) => (
                  <option key={k.kind} value={k.kind}>{k.title}</option>
                ))}
              </select>
              {kindSpec && <p style={{ color: "var(--muted)", fontSize: 13, margin: "4px 0 0" }}>{kindSpec.description}</p>}
            </div>
            <div className="field">
              <label>Label</label>
              <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Main YouTube channel" />
            </div>
            <div className="field">
              <label>Account identifier (optional, not secret)</label>
              <input value={accountIdentifier} onChange={(e) => setAccountIdentifier(e.target.value)} placeholder="channel / email / handle" />
            </div>
            {kindSpec && (
              <>
                {kindSpec.fields.map((f) => (
                  <div className="field" key={f.name}>
                    <label>{f.label}{!f.required && " (optional)"}</label>
                    <input
                      type={f.secret ? "password" : "text"}
                      autoComplete="off"
                      value={fields[f.name] ?? ""}
                      placeholder={f.placeholder}
                      onChange={(e) => setFields((v) => ({ ...v, [f.name]: e.target.value }))}
                      required={f.required}
                    />
                  </div>
                ))}
                <button type="button" style={{ background: "transparent", border: "1px solid var(--border)", color: "var(--muted)", fontWeight: 400 }} onClick={() => setShowGuidance((v) => !v)}>
                  {showGuidance ? "Hide" : "How do I get these?"}
                </button>
                {showGuidance && (
                  <ol style={{ color: "var(--muted)", fontSize: 13, paddingLeft: 20 }}>
                    {kindSpec.guidance.map((g, i) => (
                      <li key={i} style={{ marginBottom: 4 }}>{g}</li>
                    ))}
                  </ol>
                )}
              </>
            )}
            <div style={{ marginTop: 12 }}>
              <button type="submit" disabled={busy === "create"}>
                {busy === "create" ? "Storing…" : "Store credential (encrypted)"}
              </button>
            </div>
          </form>
        )}

        {credentials.length === 0 && !showAdd && (
          <p className="empty" style={{ marginTop: 16 }}>
            No credentials stored yet. Add a YouTube refresh token or an Instagram Graph token to activate live publishing.
          </p>
        )}

        <div style={{ marginTop: 16 }}>
          {credentials.map((c) => (
            <div key={c.id} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 14, marginBottom: 12 }}>
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <strong>{c.label}</strong>
                <span className="badge">{c.platformLabel}</span>
                <span className={statusBadge(c.status)}>{c.status}</span>
                {!c.enabled && <span className="badge">disabled</span>}
                <span style={{ color: "var(--muted)", fontSize: 12 }}>v{c.version} · updated {timeAgo(c.updatedAt)}</span>
              </div>
              {c.accountIdentifier && <p style={{ margin: "6px 0 0", color: "var(--muted)", fontSize: 13 }}>Account: {c.accountIdentifier}</p>}
              <div style={{ display: "flex", gap: 14, flexWrap: "wrap", margin: "8px 0", fontSize: 13 }}>
                {Object.entries(c.maskedPreview).map(([name, preview]) => (
                  <span key={name} style={{ color: "var(--muted)" }}>
                    <code style={{ color: "var(--text)" }}>{name}</code>: {preview}
                  </span>
                ))}
              </div>
              <p style={{ margin: "4px 0", color: "var(--muted)", fontSize: 12 }}>
                {c.lastVerifiedAt
                  ? `Last verified ${timeAgo(c.lastVerifiedAt)}${c.lastVerifiedResult?.ok ? " ✓" : ""}${c.expiresAt ? ` · expires ${new Date(c.expiresAt).toLocaleString()}` : ""}`
                  : "Never verified"}
                {c.lastUsedAt ? ` · last used ${timeAgo(c.lastUsedAt)}` : ""}
              </p>
              {verifyNote[c.id] && (
                <p style={{ margin: "6px 0", fontSize: 13, color: c.status === "INVALID" ? "var(--err)" : "var(--ok)" }}>{verifyNote[c.id]}</p>
              )}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                <button disabled={busy === `verify:${c.id}`} onClick={() => verify(c.id)}>
                  {busy === `verify:${c.id}` ? "Verifying…" : "Verify"}
                </button>
                <button
                  style={{ background: "transparent", border: "1px solid var(--border)", color: "var(--text)", fontWeight: 400 }}
                  disabled={busy === `patch:${c.id}`}
                  onClick={() => { setReplaceFor(c); setFields({}); }}
                >
                  Replace secret
                </button>
                <button
                  style={{ background: "transparent", border: "1px solid var(--border)", color: "var(--text)", fontWeight: 400 }}
                  onClick={() => patch(c.id, { enabled: !c.enabled }, c.enabled ? "Credential disabled — the agent will skip it." : "Credential re-enabled (status honestly reset to UNVERIFIED).")}
                >
                  {c.enabled ? "Disable" : "Enable"}
                </button>
                <button
                  style={{ background: "transparent", border: "1px solid var(--border)", color: "var(--text)", fontWeight: 400 }}
                  disabled={busy === `history:${c.id}`}
                  onClick={() => loadHistory(c.id)}
                >
                  {busy === `history:${c.id}` ? "Loading…" : "History"}
                </button>
                <button
                  style={{ background: "transparent", border: "1px solid var(--err)", color: "var(--err)", fontWeight: 400 }}
                  disabled={busy === `delete:${c.id}`}
                  onClick={() => removeCredential(c.id, c.label)}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {replaceFor && replaceSpec && (
        <div className="panel" style={{ borderColor: "var(--accent)" }}>
          <h3 style={{ marginTop: 0 }}>Replace secret — {replaceFor.label} ({replaceFor.platformLabel})</h3>
          <p style={{ color: "var(--muted)", marginTop: 0 }}>
            Changed the password/token on the platform? Paste the new values below. The current values are
            never shown (write-only). Version {replaceFor.version} → {replaceFor.version + 1}, effective immediately.
          </p>
          <form onSubmit={(e) => { e.preventDefault(); replaceSecret(); }}>
            {replaceSpec.fields.map((f) => (
              <div className="field" key={f.name}>
                <label>{f.label}{!f.required && " (optional)"}</label>
                <input
                  type={f.secret ? "password" : "text"}
                  autoComplete="off"
                  value={fields[f.name] ?? ""}
                  placeholder={f.placeholder ?? (f.secret ? "new value" : "")}
                  onChange={(e) => setFields((v) => ({ ...v, [f.name]: e.target.value }))}
                  required={f.required}
                />
              </div>
            ))}
            <div style={{ display: "flex", gap: 8 }}>
              <button type="submit" disabled={busy === "replace"}>{busy === "replace" ? "Replacing…" : "Save new secret"}</button>
              <button type="button" style={{ background: "transparent", border: "1px solid var(--border)", color: "var(--text)", fontWeight: 400 }} onClick={() => setReplaceFor(null)}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {historyFor && (
        <div className="panel">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h3 style={{ margin: 0 }}>History — {historyFor.credential.label}</h3>
            <button style={{ background: "transparent", border: "1px solid var(--border)", color: "var(--text)", fontWeight: 400 }} onClick={() => setHistoryFor(null)}>
              Close
            </button>
          </div>
          <table style={{ marginTop: 12 }}>
            <thead>
              <tr><th>When</th><th>Action</th><th>Actor</th><th>Detail</th></tr>
            </thead>
            <tbody>
              {historyFor.events.map((e) => (
                <tr key={e.id}>
                  <td style={{ whiteSpace: "nowrap" }}>{new Date(e.createdAt).toLocaleString()}</td>
                  <td>{e.action}</td>
                  <td style={{ color: "var(--muted)" }}>{e.actor}</td>
                  <td style={{ color: "var(--muted)", fontSize: 12 }}>{e.detail ? truncateDetail(e.detail) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {historyFor.events.length === 0 && <p className="empty">No events recorded.</p>}
        </div>
      )}
    </div>
  );
}

function truncateDetail(detail: string): string {
  try {
    const parsed = JSON.parse(detail) as Record<string, unknown>;
    const flat = Object.entries(parsed)
      .filter(([k]) => k !== "note" && k !== "reason")
      .map(([k, v]) => `${k}=${String(v).slice(0, 80)}`)
      .join(", ");
    const note = typeof parsed.note === "string" ? parsed.note : typeof parsed.reason === "string" ? parsed.reason : "";
    return [note, flat].filter(Boolean).join(" — ").slice(0, 200);
  } catch {
    return detail.slice(0, 200);
  }
}
