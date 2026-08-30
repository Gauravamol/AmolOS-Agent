"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AutopilotStageRecord } from "@amolos/operations";

interface RunInfo {
  id: string;
  status: string;
  summary: string | null;
  error: string | null;
  campaignId: string | null;
  currentStage: string | null;
  finishedAt: string | null;
  createdAt: string;
}

interface LessonInfo {
  id: string;
  category: string;
  lesson: string;
  timesApplied: number;
  createdAt: string;
}

interface Props {
  initialRun: RunInfo | null;
  initialStages: AutopilotStageRecord[];
  initialContext: { campaignId?: string | null; campaignName?: string | null; platform?: string | null };
  initialLessons: LessonInfo[];
  agentOnline: boolean;
}

const ACTIVE_STATES = ["PENDING", "RUNNING", "CANCEL_REQUESTED"];
const RESUMABLE_STATES = ["AWAITING_HUMAN", "FAILED", "CANCELLED"];

function statusBadge(status: string): string {
  if (status === "COMPLETED" || status === "DONE" || status === "ONLINE") return "badge ok";
  if (status === "FAILED") return "badge err";
  if (status === "AWAITING_HUMAN" || status === "PENDING" || status === "RUNNING") return "badge warn";
  return "badge";
}

function stageIcon(status: string): string {
  switch (status) {
    case "DONE":
      return "✅";
    case "RUNNING":
      return "⚙️";
    case "FAILED":
      return "❌";
    case "AWAITING_HUMAN":
      return "🛑";
    case "SKIPPED":
      return "⏭️";
    case "CANCELLED":
      return "🚫";
    default:
      return "⏳";
  }
}

export default function AutopilotConsole({
  initialRun,
  initialStages,
  initialContext,
  initialLessons,
  agentOnline,
}: Props) {
  const [run, setRun] = useState<RunInfo | null>(initialRun);
  const [stages, setStages] = useState<AutopilotStageRecord[]>(initialStages);
  const [context, setContext] = useState(initialContext);
  const [lessons, setLessons] = useState<LessonInfo[]>(initialLessons);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/autopilot", { cache: "no-store" });
      if (!res.ok) return;
      const body = (await res.json()) as {
        run: (RunInfo & { stages: string; context: string }) | null;
        lessons: LessonInfo[];
      };
      if (body.run) {
        setRun({
          id: body.run.id,
          status: body.run.status,
          summary: body.run.summary,
          error: body.run.error,
          campaignId: body.run.campaignId,
          currentStage: body.run.currentStage,
          finishedAt: body.run.finishedAt,
          createdAt: body.run.createdAt,
        });
        try {
          setStages(JSON.parse(body.run.stages) as AutopilotStageRecord[]);
        } catch {
          /* keep previous */
        }
        try {
          setContext(JSON.parse(body.run.context) as Props["initialContext"]);
        } catch {
          /* keep previous */
        }
      }
      if (body.lessons) setLessons(body.lessons);
    } catch {
      /* transient network error — next poll retries */
    }
  }, []);

  // Live progress: poll every 2s while a run is active, else every 10s.
  useEffect(() => {
    const interval = run && ACTIVE_STATES.includes(run.status) ? 2000 : 10000;
    pollRef.current = setInterval(() => void refresh(), interval);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [run?.status, refresh]);

  async function post(body: Record<string, unknown>, successText: string): Promise<void> {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/autopilot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !json?.ok) {
        setMessage({ kind: "err", text: json?.error ?? "Request failed" });
        return;
      }
      setMessage({ kind: "ok", text: successText });
      await refresh();
    } catch {
      setMessage({ kind: "err", text: "Network error" });
    } finally {
      setBusy(false);
    }
  }

  const isActive = run !== null && ACTIVE_STATES.includes(run.status);
  const resumable = run !== null && RESUMABLE_STATES.includes(run.status);

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {/* ---- Control panel ---- */}
      <div className="panel" style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
        <button
          className="btn"
          disabled={busy || isActive || !agentOnline}
          onClick={() => void post({ action: "start" }, "Run started — the agent is taking over.")}
          style={{ fontSize: 18, padding: "12px 34px", fontWeight: 700 }}
        >
          ▶ RUN
        </button>
        {resumable && (
          <button
            className="btn"
            disabled={busy || !agentOnline}
            onClick={() => void post({ action: "resume", runId: run!.id }, "Resuming the run…")}
          >
            ⟳ Resume
          </button>
        )}
        {isActive && (
          <button
            className="btn"
            disabled={busy}
            onClick={() => void post({ action: "cancel", runId: run!.id }, "Cancellation requested.")}
          >
            🚫 Cancel
          </button>
        )}
        {message && (
          <span style={{ color: message.kind === "ok" ? "var(--ok, #2e7d32)" : "#c62828", fontSize: 13 }}>
            {message.text}
          </span>
        )}
        {run && (
          <span style={{ marginLeft: "auto", fontSize: 13 }}>
            Status: <span className={statusBadge(run.status)}>{run.status}</span>
          </span>
        )}
      </div>

      {run && run.status === "PENDING" && !agentOnline && (
        <div className="panel" style={{ borderLeft: "4px solid #ef6c00" }}>
          <strong>Waiting for the agent worker…</strong>
          <p style={{ margin: "6px 0 0", fontSize: 13 }}>
            The run is queued, but no agent heartbeat was detected. Start the agent in a terminal
            (<code>npm run agent</code>) — it will pick this run up automatically.
          </p>
        </div>
      )}

      {run && run.status === "AWAITING_HUMAN" && (
        <div className="panel" style={{ borderLeft: "4px solid #ef6c00" }}>
          <strong>🛑 Your action is needed</strong>
          <p style={{ margin: "6px 0 0", fontSize: 13 }}>
            {run.summary ?? run.error ?? "See the paused stage below for exact instructions."}
          </p>
        </div>
      )}
      {run && run.status === "FAILED" && (
        <div className="panel" style={{ borderLeft: "4px solid #c62828" }}>
          <strong>❌ Run failed</strong>
          <p style={{ margin: "6px 0 0", fontSize: 13 }}>{run.error ?? run.summary}</p>
          <p style={{ margin: "6px 0 0", fontSize: 13 }}>
            The failure was recorded as a lesson — the next run will take it into account. Fix the
            blocker and press <strong>Resume</strong>.
          </p>
        </div>
      )}
      {run && run.status === "COMPLETED" && (
        <div className="panel" style={{ borderLeft: "4px solid #2e7d32" }}>
          <strong>✅ Run completed</strong>
          <p style={{ margin: "6px 0 0", fontSize: 13 }}>{run.summary}</p>
        </div>
      )}

      {/* ---- Stage timeline ---- */}
      {stages.length > 0 && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>Pipeline progress</h3>
          {context.campaignName && (
            <p style={{ fontSize: 13, color: "var(--muted)" }}>
              Campaign: <strong>{context.campaignName}</strong>
              {context.platform ? ` · platform ${context.platform}` : ""}
            </p>
          )}
          <div style={{ display: "grid", gap: 8 }}>
            {stages.map((s) => (
              <div
                key={s.key}
                style={{
                  display: "flex",
                  gap: 10,
                  alignItems: "flex-start",
                  padding: "8px 12px",
                  borderRadius: 6,
                  background:
                    s.status === "RUNNING"
                      ? "rgba(46,125,50,0.08)"
                      : s.status === "FAILED"
                        ? "rgba(198,40,40,0.06)"
                        : s.status === "AWAITING_HUMAN"
                          ? "rgba(239,108,0,0.08)"
                          : "var(--bg-soft, rgba(0,0,0,0.03))",
                  opacity: s.status === "PENDING" ? 0.55 : 1,
                }}
              >
                <span style={{ fontSize: 16, lineHeight: "20px" }}>{stageIcon(s.status)}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 14 }}>{s.label}</strong>
                    <span className={statusBadge(s.status)} style={{ fontSize: 11 }}>{s.status}</span>
                    {s.status === "RUNNING" && <span style={{ fontSize: 12 }}>working…</span>}
                  </div>
                  {s.note && (
                    <div style={{ fontSize: 13, marginTop: 2, wordBreak: "break-word" }}>{s.note}</div>
                  )}
                </div>
              </div>
            ))}
          </div>
          {run?.summary && run.status !== "COMPLETED" && (
            <p style={{ fontSize: 13, marginTop: 12, marginBottom: 0 }}>
              <strong>Summary:</strong> {run.summary}
            </p>
          )}
        </div>
      )}

      {!run && (
        <div className="panel empty">
          No autopilot runs yet. Make sure a candidate campaign exists, your YouTube credential is
          added, and the agent is online — then press <strong>RUN</strong>.
        </div>
      )}

      {/* ---- Lessons (mistake memory) ---- */}
      <div className="panel">
        <h3 style={{ marginTop: 0 }}>Lessons learned 🧠</h3>
        <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 0 }}>
          Every failure becomes a permanent lesson. Future runs consult them — campaign sources that
          ended badly are deprioritized — so the agent does not silently repeat mistakes.
        </p>
        {lessons.length === 0 ? (
          <div className="empty" style={{ padding: 12 }}>
            Nothing learned yet — no failures recorded.
          </div>
        ) : (
          <div style={{ display: "grid", gap: 8 }}>
            {lessons.map((l) => (
              <div
                key={l.id}
                style={{
                  display: "flex",
                  gap: 10,
                  alignItems: "flex-start",
                  fontSize: 13,
                  padding: "8px 12px",
                  borderRadius: 6,
                  background: "var(--bg-soft, rgba(0,0,0,0.03))",
                }}
              >
                <span className="badge">{l.category}</span>
                <span style={{ flex: 1 }}>{l.lesson}</span>
                {l.timesApplied > 0 && (
                  <span className="badge ok" title="How many times this lesson influenced a decision">
                    applied ×{l.timesApplied}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
