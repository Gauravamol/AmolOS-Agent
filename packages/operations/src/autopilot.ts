/**
 * Autopilot conductor (Phase 8): ONE CLICK → the full campaign pipeline.
 *
 * SELECT → JOIN → REQUIREMENTS → PLAN → GENERATE → VERIFY → PUBLISH →
 * SUBMIT → LEARN
 *
 * Design rules (honest system, no fakes):
 *  - The conductor NEVER performs pipeline work itself. It enqueues the SAME
 *    real jobs the agent already runs (same job types, same idempotency keys
 *    → dedup with the natural chain) and waits for their results. If the
 *    agent has no capability (no credentials, no media provider, no official
 *    submission API) the stage reports the honest status and the run pauses
 *    for human action — nothing is fabricated.
 *  - Every stage transition is persisted to autopilot_runs so the dashboard
 *    renders live progress and a run can RESUME after human action without
 *    redoing completed stages (enqueue idempotency makes re-runs safe).
 *  - Failures become append-only lessons; future SELECT stages consult them
 *    (campaign sources that ended badly are deprioritized) — the agent learns
 *    from its mistakes and never silently repeats them.
 */
import type { Repos } from "@amolos/db";
import type { TaskRow } from "@amolos/db";
import { AutonomyGovernor, loadAutonomyLevel, autonomyLevelName } from "./autonomy.js";
import { publishPlatformOrder } from "./discovery.js";

export const AUTOPILOT_STAGES = [
  "SELECT",
  "JOIN",
  "REQUIREMENTS",
  "PLAN",
  "GENERATE",
  "VERIFY",
  "PUBLISH",
  "SUBMIT",
  "LEARN",
] as const;
export type AutopilotStageKey = (typeof AUTOPILOT_STAGES)[number];

export type AutopilotStageStatus =
  | "PENDING"
  | "RUNNING"
  | "DONE"
  | "SKIPPED"
  | "FAILED"
  | "AWAITING_HUMAN"
  | "CANCELLED";

export interface AutopilotStageRecord {
  key: AutopilotStageKey;
  label: string;
  status: AutopilotStageStatus;
  note: string;
  startedAt: string | null;
  finishedAt: string | null;
  taskId?: string | null;
  /** 1-based attempt counter — a retried stage (resume) increments it so the
   * job runs again instead of returning a stale task result. */
  attempt?: number;
}

/** Context carried across stages and persisted for resume. */
export interface AutopilotContext {
  campaignId?: string | null;
  campaignName?: string | null;
  assetId?: string | null;
  platform?: string | null;
  /** Phase 9: platforms published to during PUBLISH (multi-platform). */
  publishedPlatforms?: string[];
  nextStage?: AutopilotStageKey | null;
  selectedByLesson?: string | null;
}

const STAGE_LABELS: Record<AutopilotStageKey, string> = {
  SELECT: "Select best campaign",
  JOIN: "Join campaign",
  REQUIREMENTS: "Analyze requirements",
  PLAN: "Plan content",
  GENERATE: "Create video/content",
  VERIFY: "Self-inspect & verify",
  PUBLISH: "Upload to your account",
  SUBMIT: "Attach proof & submit",
  LEARN: "Record learnings",
};

/** Lesson category per stage — where a failure teaches something. */
const STAGE_LESSON_CATEGORY: Record<AutopilotStageKey, string> = {
  SELECT: "CAMPAIGN_SELECTION",
  JOIN: "JOIN",
  REQUIREMENTS: "REQUIREMENTS",
  PLAN: "CONTENT",
  GENERATE: "CONTENT",
  VERIFY: "CONTENT",
  PUBLISH: "PUBLISHING",
  SUBMIT: "SUBMISSION",
  LEARN: "OPERATIONS",
};

export interface AutopilotRunResult {
  runId: string;
  status: string;
  summary: string;
}

interface ConductorOpts {
  repos: Repos;
  runId: string;
  resume?: boolean;
  /**
   * Test seam: called while the conductor waits for a stage task. In
   * production the agent's own scheduler executes the queued jobs; tests pass
   * a scheduler tick here so the pipeline advances deterministically.
   */
  drive?: () => Promise<void> | void;
  /** Per-stage poll timeout overrides (ms). */
  timeouts?: Partial<Record<AutopilotStageKey, number>>;
}

const DEFAULT_TIMEOUTS: Record<AutopilotStageKey, number> = {
  SELECT: 30_000,
  JOIN: 30_000,
  REQUIREMENTS: 10 * 60_000,
  PLAN: 5 * 60_000,
  GENERATE: 30 * 60_000,
  VERIFY: 10 * 60_000,
  PUBLISH: 10 * 60_000,
  SUBMIT: 10 * 60_000,
  LEARN: 30_000,
};

const TERMINAL_TASK_STATES = ["SUCCEEDED", "FAILED", "CANCELLED"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Hostname of a URL ("" when unparseable) — used for browser-eligibility. */
function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** Parse a task result JSON payload (markSucceeded stores a JSON string). */
function taskResult(task: TaskRow): Record<string, unknown> {
  if (!task.result) return {};
  try {
    return JSON.parse(task.result) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export class AutopilotConductor {
  private readonly repos: Repos;
  private readonly runId: string;
  private readonly drive?: () => Promise<void> | void;
  private readonly timeouts: Record<AutopilotStageKey, number>;
  private readonly governor = new AutonomyGovernor();
  private stages: AutopilotStageRecord[] = [];
  private ctx: AutopilotContext = {};
  private correlationId = "";
  private cancelled = false;

  private constructor(opts: ConductorOpts) {
    this.repos = opts.repos;
    this.runId = opts.runId;
    this.drive = opts.drive;
    this.timeouts = { ...DEFAULT_TIMEOUTS, ...opts.timeouts };
  }

  /**
   * Execute (or resume) a run. Public entry point — spawned by the
   * autopilot_start job as a background coroutine.
   */
  static async run(opts: ConductorOpts): Promise<AutopilotRunResult> {
    const conductor = new AutopilotConductor(opts);
    return conductor.execute(opts.resume === true);
  }

  // ---- persistence helpers ----

  private patch(patch: Record<string, unknown>): void {
    this.repos.autopilot.patch(this.runId, {
      ...patch,
      stages: JSON.stringify(this.stages),
      context: JSON.stringify(this.ctx),
      campaignId: this.ctx.campaignId ?? null,
    });
  }

  private stageRecord(key: AutopilotStageKey): AutopilotStageRecord {
    let rec = this.stages.find((s) => s.key === key);
    if (!rec) {
      rec = {
        key,
        label: STAGE_LABELS[key],
        status: "PENDING",
        note: "",
        startedAt: null,
        finishedAt: null,
        taskId: null,
      };
      this.stages.push(rec);
    }
    return rec;
  }

  private beginStage(key: AutopilotStageKey): AutopilotStageRecord {
    const rec = this.stageRecord(key);
    rec.status = "RUNNING";
    rec.startedAt = new Date().toISOString();
    rec.finishedAt = null;
    rec.note = "";
    this.patch({ currentStage: key });
    return rec;
  }

  private endStage(
    key: AutopilotStageKey,
    status: AutopilotStageStatus,
    note: string,
    extra?: { taskId?: string | null },
  ): void {
    const rec = this.stageRecord(key);
    rec.status = status;
    rec.note = note;
    rec.finishedAt = new Date().toISOString();
    if (extra?.taskId !== undefined) rec.taskId = extra.taskId;
    this.patch({});
  }

  private async refreshCancelFlag(): Promise<void> {
    const run = this.repos.autopilot.get(this.runId);
    if (run && run.status === "CANCEL_REQUESTED") this.cancelled = true;
  }

  // ---- task waiting ----

  private async waitForTask(taskId: string, timeoutMs: number): Promise<TaskRow> {
    const start = Date.now();
    for (;;) {
      const task = this.repos.tasks.getById(taskId);
      if (task && TERMINAL_TASK_STATES.includes(task.state)) return task;
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Stage task ${taskId} did not finish within ${Math.round(timeoutMs / 1000)}s (state ${task?.state ?? "unknown"})`);
      }
      if (this.drive) await this.drive();
      else await sleep(300);
    }
  }

  /** Enqueue + wait + return the parsed result. The idempotency key is
   * namespaced by the stage's ATTEMPT number so a resume-after-fix retry
   * runs a FRESH task instead of returning the previous SUCCEEDED task's
   * stale soft-failure result (e.g. REQUIRES_CREDENTIALS). Task-internal
   * idempotency (existing assets, platformPosts, submission hashes) still
   * prevents duplicate real work. */
  private async runJob(
    stageKey: AutopilotStageKey,
    jobType: string,
    payload: Record<string, unknown>,
    idempotencyKey: string,
    timeoutMs: number,
  ): Promise<{ task: TaskRow; result: Record<string, unknown> }> {
    const stageRec = this.stageRecord(stageKey);
    const attempt = (stageRec.attempt ?? 0) + 1;
    stageRec.attempt = attempt;
    this.patch({});
    const task = await this.repos.tasks.enqueue({
      jobType,
      payload,
      idempotencyKey: `${idempotencyKey}:a${attempt}`,
      correlationId: this.correlationId,
      campaignId: this.ctx.campaignId ?? undefined,
    });
    const finished = await this.waitForTask(task.id, timeoutMs);
    return { task: finished, result: taskResult(finished) };
  }

  // ---- main loop ----

  private async execute(resume: boolean): Promise<AutopilotRunResult> {
    const run = this.repos.autopilot.get(this.runId);
    if (!run) throw new Error(`Autopilot run ${this.runId} not found`);
    this.correlationId = run.correlationId;
    try {
      this.stages = JSON.parse(run.stages) as AutopilotStageRecord[];
    } catch {
      this.stages = [];
    }
    try {
      this.ctx = JSON.parse(run.context) as AutopilotContext;
    } catch {
      this.ctx = {};
    }
    if (!this.stages.length) {
      this.stages = AUTOPILOT_STAGES.map((key) => ({
        key,
        label: STAGE_LABELS[key],
        status: "PENDING",
        note: "",
        startedAt: null,
        finishedAt: null,
        taskId: null,
      }));
    }
    this.patch({
      status: "RUNNING",
      startedAt: run.startedAt ?? new Date().toISOString(),
      error: null,
      finishedAt: null,
    });
    this.repos.events.emitEvent({
      eventType: "AUTOPILOT_RUN_STARTED",
      actor: "agent:autopilot",
      correlationId: this.correlationId,
      campaignId: this.ctx.campaignId ?? null,
      payload: { runId: this.runId, resume, stages: AUTOPILOT_STAGES },
    });

    // Determine the starting stage (fresh run starts at SELECT).
    let index = 0;
    if (resume && this.ctx.nextStage) {
      const idx = AUTOPILOT_STAGES.indexOf(this.ctx.nextStage);
      if (idx >= 0) index = idx;
    }

    let finalStatus = "COMPLETED";
    let failureStage: AutopilotStageKey | null = null;
    let failureNote = "";

    for (; index < AUTOPILOT_STAGES.length; index++) {
      await this.refreshCancelFlag();
      if (this.cancelled) {
        this.endStage(AUTOPILOT_STAGES[index]!, "CANCELLED", "Cancelled by the operator before this stage ran.");
        finalStatus = "CANCELLED";
        break;
      }
      const key = AUTOPILOT_STAGES[index]!;
      // A stage already DONE/SKIPPED from a previous attempt is not redone.
      const existing = this.stages.find((s) => s.key === key);
      if (existing && (existing.status === "DONE" || existing.status === "SKIPPED")) continue;

      const outcome = await this.runStage(key);
      if (outcome.kind === "DONE") {
        this.endStage(key, "DONE", outcome.note);
        continue;
      }
      if (outcome.kind === "SKIPPED") {
        this.endStage(key, "SKIPPED", outcome.note);
        continue;
      }
      if (outcome.kind === "AWAITING_HUMAN") {
        this.endStage(key, "AWAITING_HUMAN", outcome.note);
        this.ctx.nextStage = outcome.resumeFrom ?? null;
        finalStatus = "AWAITING_HUMAN";
        failureStage = key;
        failureNote = outcome.note;
        break;
      }
      if (outcome.kind === "CANCELLED") {
        this.endStage(key, "CANCELLED", outcome.note);
        finalStatus = "CANCELLED";
        break;
      }
      // FAILED
      this.endStage(key, "FAILED", outcome.note);
      this.ctx.nextStage = key; // resume retries the failed stage
      finalStatus = "FAILED";
      failureStage = key;
      failureNote = outcome.note;
      break;
    }

    // LEARN stage only on completed runs (failures record their own lesson below).
    if (finalStatus === "COMPLETED") {
      const learn = await this.runStage("LEARN");
      this.endStage("LEARN", learn.kind === "DONE" ? "DONE" : "SKIPPED", learn.note);
    }

    const summary = this.buildSummary(finalStatus, failureNote);
    this.patch({
      status: finalStatus,
      currentStage: null,
      summary,
      error: finalStatus === "FAILED" ? failureNote : null,
      finishedAt: new Date().toISOString(),
    });

    // Mistake memory: failures/awaits become lessons consulted by future runs.
    if (failureStage && finalStatus !== "CANCELLED") {
      this.recordLesson(failureStage, failureNote);
    }

    this.repos.events.emitEvent({
      eventType:
        finalStatus === "COMPLETED"
          ? "AUTOPILOT_RUN_COMPLETED"
          : finalStatus === "AWAITING_HUMAN"
            ? "AUTOPILOT_RUN_AWAITING_HUMAN"
            : "AUTOPILOT_RUN_ENDED",
      actor: "agent:autopilot",
      correlationId: this.correlationId,
      campaignId: this.ctx.campaignId ?? null,
      payload: { runId: this.runId, status: finalStatus, stage: failureStage, summary },
    });
    this.repos.notifications.notify({
      kind:
        finalStatus === "COMPLETED"
          ? "AUTOPILOT_COMPLETED"
          : finalStatus === "AWAITING_HUMAN"
            ? "AUTOPILOT_AWAITING_HUMAN"
            : "AUTOPILOT_ENDED",
      campaignId: this.ctx.campaignId ?? null,
      title:
        finalStatus === "COMPLETED"
          ? "Autopilot run completed"
          : finalStatus === "AWAITING_HUMAN"
            ? "Autopilot needs your action"
            : `Autopilot run ${finalStatus.toLowerCase()}`,
      body: summary,
      severity: finalStatus === "COMPLETED" ? "info" : finalStatus === "AWAITING_HUMAN" ? "warning" : "critical",
      correlationId: this.correlationId,
    });
    return { runId: this.runId, status: finalStatus, summary };
  }

  private buildSummary(status: string, failureNote: string): string {
    const name = this.ctx.campaignName ? `"${this.ctx.campaignName}"` : "the selected campaign";
    const parts: string[] = [];
    if (status === "COMPLETED") {
      parts.push(`Full pipeline done for ${name}.`);
      const publish = this.stages.find((s) => s.key === "PUBLISH");
      if (publish?.note) parts.push(publish.note);
      const submit = this.stages.find((s) => s.key === "SUBMIT");
      if (submit?.note) parts.push(submit.note);
    } else if (status === "AWAITING_HUMAN") {
      parts.push(`Run paused at ${failureNote}`);
    } else if (status === "CANCELLED") {
      parts.push("Run cancelled by the operator.");
    } else {
      parts.push(`Run failed: ${failureNote}`);
    }
    const lessons = this.repos.autopilot.listLessons(1);
    if (status !== "COMPLETED" && lessons.length > 0) {
      parts.push("A lesson was recorded — the next run will take it into account.");
    }
    return parts.join(" ");
  }

  private recordLesson(stage: AutopilotStageKey, note: string): void {
    const campaign = this.ctx.campaignId ? this.repos.campaigns.getById(this.ctx.campaignId) : null;
    this.repos.autopilot.appendLesson({
      runId: this.runId,
      category: STAGE_LESSON_CATEGORY[stage]! as never,
      lesson: `Autopilot ${stage} stage did not complete: ${note.slice(0, 300)}`,
      detail: {
        runId: this.runId,
        stage,
        campaignId: this.ctx.campaignId ?? null,
        platform: this.ctx.platform ?? null,
        status: "RECORDED",
      },
      sourceUrl: campaign?.sourceUrl ?? null,
    });
  }

  // ---- individual stages ----

  private async runStage(
    key: AutopilotStageKey,
  ): Promise<
    | { kind: "DONE"; note: string }
    | { kind: "SKIPPED"; note: string }
    | { kind: "AWAITING_HUMAN"; note: string; resumeFrom?: AutopilotStageKey }
    | { kind: "FAILED"; note: string }
    | { kind: "CANCELLED"; note: string }
  > {
    this.beginStage(key);
    switch (key) {
      case "SELECT":
        return this.stageSelect();
      case "JOIN":
        return this.stageJoin();
      case "REQUIREMENTS":
        return this.stageRequirements();
      case "PLAN":
        return this.stagePlan();
      case "GENERATE":
        return this.stageGenerate();
      case "VERIFY":
        return this.stageVerify();
      case "PUBLISH":
        return this.stagePublish();
      case "SUBMIT":
        return this.stageSubmit();
      case "LEARN":
        return this.stageLearn();
    }
  }

  /** SELECT: rank CANDIDATE campaigns, consult lessons, pick the best. */
  private stageSelect(): { kind: "DONE"; note: string } | { kind: "FAILED"; note: string } {
    // Resume with a campaign already selected → selection stands.
    if (this.ctx.campaignId) {
      const c = this.repos.campaigns.getById(this.ctx.campaignId);
      if (!c) return { kind: "FAILED", note: `Campaign ${this.ctx.campaignId} from the previous attempt no longer exists.` };
      this.ctx.campaignName = c.name;
      return { kind: "DONE", note: `Continuing with previously selected campaign "${c.name}" (status ${c.status}).` };
    }
    const candidates = this.repos.campaigns.listByStatus("CANDIDATE");
    if (candidates.length === 0) {
      const anyCampaign = this.repos.campaigns.list();
      return {
        kind: "FAILED",
        note: anyCampaign.length
          ? `No CANDIDATE campaigns (existing campaigns are not joinable right now — statuses: ${[...new Set(anyCampaign.map((c) => c.status))].join(", ")}). Add or re-add a campaign on the Campaigns page first.`
          : "No campaigns in the system yet. The Discovery page can scan public listing sources automatically (Whop has no public discovery API — verified live — so Whop campaigns are added once by the operator); everything after that is automatic.",
      };
    }
    const scores = this.repos.intelligence.latestScoreByCampaign();
    const ranked = candidates
      .map((c) => ({ campaign: c, score: scores.get(c.id) }))
      .filter((x) => x.score && x.score.totalScore !== null)
      .sort((a, b) => (b.score!.totalScore ?? 0) - (a.score!.totalScore ?? 0));
    const pool = ranked.length > 0 ? ranked : candidates.map((c) => ({ campaign: c, score: undefined }));

    // Mistake memory: deprioritize sources that recently taught a lesson.
    const withLessons = pool.map((entry) => {
      const lessons = entry.campaign.sourceUrl
        ? this.repos.autopilot.lessonsForSource(entry.campaign.sourceUrl)
        : [];
      if (lessons.length > 0) {
        for (const lesson of lessons) this.repos.autopilot.lessonApplied(lesson.id);
      }
      return { ...entry, lessons };
    });
    const clean = withLessons.filter((x) => x.lessons.length === 0);
    const tainted = withLessons.filter((x) => x.lessons.length > 0);
    const ordered = clean.length > 0 ? [...clean, ...tainted] : withLessons;

    const chosen = ordered[0]!;
    this.ctx.campaignId = chosen.campaign.id;
    this.ctx.campaignName = chosen.campaign.name;
    this.ctx.selectedByLesson =
      chosen.lessons.length > 0
        ? `${chosen.lessons.length} prior lesson(s) exist for this source but no cleaner candidate was available — proceeding with caution.`
        : clean.length === 0 && tainted.length > 0
          ? null
          : null;
    const lessonNote =
      chosen.lessons.length > 0
        ? ` (note: ${chosen.lessons.length} prior lesson(s) for this source — only candidate left)`
        : tainted.length > 0
          ? ` (${tainted.length} lower-priority candidate(s) skipped: prior failures)`
          : "";
    const scoreNote = chosen.score
      ? `score ${chosen.score.totalScore}, trust ${chosen.score.trustScore}`
      : "no score yet";
    this.patch({});
    return {
      kind: "DONE",
      note: `Selected "${chosen.campaign.name}" (${scoreNote}) from ${candidates.length} candidate(s)${lessonNote}.`,
    };
  }

  /**
   * JOIN: autonomy-governed join (CANDIDATE → APPROVED → JOINING → ACTIVE).
   * Phase 10: for whop.com campaigns the join ALSO happens FOR REAL on the
   * platform — a browser_join task drives the operator's logged-in Whop
   * session (free checkouts only; paid ones stop for approval). Honest
   * pauses when the login or a challenge is missing — never faked joins.
   */
  private async stageJoin(): Promise<
    { kind: "DONE"; note: string } | { kind: "SKIPPED"; note: string } | { kind: "AWAITING_HUMAN"; note: string; resumeFrom: "JOIN" } | { kind: "FAILED"; note: string }
  > {
    const campaign = this.repos.campaigns.getById(this.ctx.campaignId!);
    if (!campaign) return { kind: "FAILED", note: "Selected campaign disappeared." };
    if (["ACTIVE", "CONTENT_PLANNING", "CONTENT_CREATING"].includes(campaign.status)) {
      return { kind: "SKIPPED", note: `Campaign already joined (status ${campaign.status}).` };
    }
    if (campaign.status !== "CANDIDATE") {
      return { kind: "FAILED", note: `Campaign is in status ${campaign.status} — cannot join from here.` };
    }
    const score = this.repos.intelligence.latestScoreByCampaign().get(campaign.id);
    const level = loadAutonomyLevel(this.repos.settings.getNumber("agent.autonomy_level"));
    const verdict = this.governor.evaluate({
      level,
      action: "JOIN_CAMPAIGN",
      trustScore: score?.trustScore ?? null,
      totalScore: score?.totalScore ?? null,
    });
    if (verdict.decision === "ALLOW") {
      // Step 1: the internal state walk up to JOINING.
      try {
        for (const step of ["APPROVED", "JOINING"] as const) {
          this.repos.stateMachine.transition(campaign.id, step, {
            actor: "agent:autopilot",
            reason: `Autopilot join (${autonomyLevelName(level)}): ${verdict.reason}`,
            correlationId: this.correlationId,
          });
        }
      } catch {
        return { kind: "FAILED", note: "State walk to JOINING failed — see campaign history for the blocking transition." };
      }

      // Step 2 (Phase 10): the REAL join on whop.com with the operator's
      // logged-in session. Non-Whop sources have no external join step —
      // the internal record stands (honest note below).
      const whopCampaign = campaign.sourceUrl
        ? /(^|\.)whop\.com$/i.test(safeHost(campaign.sourceUrl))
        : false;
      let externalNote = "";
      if (whopCampaign) {
        const { task, result } = await this.runJob(
          "JOIN",
          "browser_join",
          { campaignId: campaign.id },
          `browser_join:${campaign.id}`,
          Math.max(this.timeouts.JOIN, 180_000),
        );
        this.stageRecord("JOIN").taskId = task.id;
        if (result.ok === true) {
          externalNote = result.alreadyMember === true
            ? ` Already a member on Whop (${String(result.reason).slice(0, 160)}).`
            : ` Real join completed on Whop with your logged-in account (${String(result.reason).slice(0, 160)}).`;
        } else {
          // Honest pause: login missing / challenge / paid checkout / drift.
          const code = String(result.code ?? "UNKNOWN");
          return {
            kind: "AWAITING_HUMAN",
            note: `Whop join did not complete (${code}): ${String(result.reason ?? "unknown reason").slice(0, 320)} — fix the reported blocker (login window / credential / approval) and press Resume.`,
            resumeFrom: "JOIN",
          };
        }
      } else if (campaign.sourceUrl) {
        externalNote = " External join is not automated for this source (only whop.com has a browser flow) — the internal join record stands.";
      }

      // Step 3: ACTIVE.
      try {
        this.repos.stateMachine.transition(campaign.id, "ACTIVE", {
          actor: "agent:autopilot",
          reason: `Autopilot join (${autonomyLevelName(level)}): ${verdict.reason}`,
          correlationId: this.correlationId,
        });
      } catch {
        return { kind: "FAILED", note: "State walk to ACTIVE failed — see campaign history for the blocking transition." };
      }
      if (this.repos.campaigns.getById(campaign.id)?.status === "ACTIVE") {
        return { kind: "DONE", note: `Joined campaign (level ${level}, ${autonomyLevelName(level)}): ${verdict.reason}${externalNote}` };
      }
      return { kind: "FAILED", note: "State walk to ACTIVE failed — see campaign history for the blocking transition." };
    }
    if (verdict.decision === "REQUIRE_HUMAN_APPROVAL") {
      this.repos.humanCheckpoints.pause({
        campaignId: campaign.id,
        taskId: null,
        correlationId: this.correlationId,
        checkpoint: "JOIN_APPROVAL",
        reason: "CAMPAIGN_AMBIGUITY",
        question: `Autopilot wants to join "${campaign.name}" but autonomy level ${level} (${autonomyLevelName(level)}) requires your approval. Raise the autonomy level in Settings (4 = full autonomy) or approve this campaign, then press Resume.`,
        requiredInput: "join approval (raise autonomy level or approve)",
        workflowState: { runId: this.runId, campaignId: campaign.id },
      });
      return {
        kind: "AWAITING_HUMAN",
        note: `Join requires your approval at autonomy level ${level} (${autonomyLevelName(level)}): ${verdict.reason} — raise autonomy to 4 in Settings for fully automatic runs, or approve the campaign and press Resume.`,
        resumeFrom: "JOIN",
      };
    }
    return { kind: "FAILED", note: `Join denied by the autonomy governor: ${verdict.reason}` };
  }

  /** REQUIREMENTS: compile rules + research the requirement doc + task intelligence. */
  private async stageRequirements(): Promise<
    { kind: "DONE"; note: string } | { kind: "AWAITING_HUMAN"; note: string; resumeFrom: "REQUIREMENTS" } | { kind: "FAILED"; note: string }
  > {
    const campaignId = this.ctx.campaignId!;
    const { task, result } = await this.runJob(
      "REQUIREMENTS",
      "requirement_compilation",
      { campaignId },
      `requirement_compilation:${campaignId}`,
      this.timeouts.REQUIREMENTS,
    );
    this.stageRecord("REQUIREMENTS").taskId = task.id;
    if (task.state === "FAILED") {
      return { kind: "FAILED", note: `Requirement compilation failed: ${task.error ?? "unknown error"}` };
    }
    if (result.ok !== true) {
      return { kind: "FAILED", note: `Requirement compilation did not complete: ${JSON.stringify(result).slice(0, 250)}` };
    }
    // The compilation job chains research + task intelligence itself; wait for both
    // (idempotent keys dedupe with the chained enqueues).
    const research = await this.runJob(
      "REQUIREMENTS",
      "campaign_research",
      { campaignId },
      `campaign_research:${campaignId}`,
      this.timeouts.REQUIREMENTS,
    );
    const intel = await this.runJob(
      "REQUIREMENTS",
      "task_intelligence",
      { campaignId },
      `task_intelligence:${campaignId}`,
      this.timeouts.REQUIREMENTS,
    );
    const researchStatus = String((research.result as { researchStatus?: string }).researchStatus ?? "unknown");
    const notes = [
      `Requirements compiled (content mode: ${String((result as { contentMode?: string }).contentMode ?? "n/a")}).`,
      `Requirement-doc research: ${researchStatus}.`,
    ];
    if (research.task.state === "FAILED") {
      return { kind: "FAILED", note: `Campaign research task failed: ${research.task.error ?? "unknown"}` };
    }
    if (intel.task.state === "FAILED") {
      return { kind: "FAILED", note: `Task intelligence task failed: ${intel.task.error ?? "unknown"}` };
    }
    return { kind: "DONE", note: notes.join(" ") };
  }

  /** PLAN: strategy + execution plan for the joined campaign. */
  private async stagePlan(): Promise<
    { kind: "DONE"; note: string } | { kind: "FAILED"; note: string } | { kind: "AWAITING_HUMAN"; note: string; resumeFrom: "PLAN" }
  > {
    const campaignId = this.ctx.campaignId!;
    const { task, result } = await this.runJob(
      "PLAN",
      "content_planning",
      { campaignId },
      `content_planning:${campaignId}`,
      this.timeouts.PLAN,
    );
    this.stageRecord("PLAN").taskId = task.id;
    if (task.state === "FAILED") {
      return { kind: "FAILED", note: `Content planning failed: ${task.error ?? "unknown error"}` };
    }
    const planned = (result.planned as Array<Record<string, unknown>> | undefined) ?? [];
    const entry = planned.find((p) => p.campaignId === campaignId) ?? planned[0];
    if (result.ok !== true || !entry) {
      return { kind: "FAILED", note: `Content planning returned no plan: ${JSON.stringify(result).slice(0, 250)}` };
    }
    const skipped = entry.skipped === true || entry.reason;
    if (skipped) {
      return { kind: "FAILED", note: `Content planning skipped: ${String(entry.reason ?? "unknown reason")}` };
    }
    return {
      kind: "DONE",
      note: `Strategy planned: ${String(entry.summary ?? entry.status ?? "plan created")}`.slice(0, 300),
    };
  }

  /** GENERATE: real media generation (video/image) per the strategy. */
  private async stageGenerate(): Promise<
    { kind: "DONE"; note: string } | { kind: "AWAITING_HUMAN"; note: string; resumeFrom: "GENERATE" } | { kind: "FAILED"; note: string }
  > {
    const campaignId = this.ctx.campaignId!;
    // NOTE: a run-scoped key, NOT `content_generation:${campaignId}`. The
    // natural chain enqueues that key during requirement compilation —
    // BEFORE the strategy exists — so it completes as "skipped: no strategy
    // yet". This run-scoped key guarantees generation runs AFTER planning,
    // while the job's own internal idempotency (existing GENERATED asset)
    // keeps resumes and re-runs safe.
    const { task, result } = await this.runJob(
      "GENERATE",
      "content_generation",
      { campaignId },
      `content_generation:${campaignId}:autopilot:${this.runId}`,
      this.timeouts.GENERATE,
    );
    this.stageRecord("GENERATE").taskId = task.id;
    if (task.state === "FAILED") {
      return { kind: "FAILED", note: `Content generation task failed: ${task.error ?? "unknown error"}` };
    }
    const assetId = (result.assetId as string | undefined) ?? null;
    if (result.generationStatus === "GENERATED" && assetId) {
      this.ctx.assetId = assetId;
      this.patch({});
      return {
        kind: "DONE",
        note: `Content generated (asset ${assetId.slice(0, 8)}, provider ${String(result.provider ?? "n/a")}, ${String(result.attempts ?? 1)} attempt(s)).`,
      };
    }
    // Idempotent skip: an asset may already exist from a previous attempt.
    if (result.skipped === true) {
      const existing = this.repos.content
        .listAssets(200)
        .find((a) => a.campaignId === campaignId && ["GENERATED", "VALIDATED", "READY"].includes(a.status));
      if (existing) {
        this.ctx.assetId = existing.id;
        this.patch({});
        return { kind: "DONE", note: `Reusing already-generated asset ${existing.id.slice(0, 8)} (${String(result.reason ?? "prior generation")}).` };
      }
      return { kind: "FAILED", note: `Generation skipped and no reusable asset: ${String(result.reason ?? "unknown")}` };
    }
    const reason = String(result.reasoning ?? result.reason ?? JSON.stringify(result).slice(0, 200));
    return {
      kind: "AWAITING_HUMAN",
      note: `Generation did not complete (${String(result.generationStatus ?? "unknown status")}): ${reason} — fix the blocker (e.g. media provider/API key) and press Resume.`,
      resumeFrom: "GENERATE",
    };
  }

  /** VERIFY: mandatory self-inspection, following bounded regeneration loops. */
  private async stageVerify(): Promise<
    { kind: "DONE"; note: string } | { kind: "AWAITING_HUMAN"; note: string; resumeFrom: "VERIFY" } | { kind: "FAILED"; note: string }
  > {
    let assetId = this.ctx.assetId ?? null;
    if (!assetId) {
      const existing = this.repos.content
        .listAssets(200)
        .find((a) => a.campaignId === this.ctx.campaignId && ["GENERATED", "VALIDATED", "READY"].includes(a.status));
      if (!existing) return { kind: "FAILED", note: "No asset to verify — GENERATE stage did not produce one." };
      assetId = existing.id;
      this.ctx.assetId = assetId;
    }
    for (let round = 1; round <= 4; round++) {
      const { task, result } = await this.runJob(
        "VERIFY",
        "content_self_evaluation",
        { campaignId: this.ctx.campaignId, assetId },
        `content_self_evaluation:${assetId}`,
        this.timeouts.VERIFY,
      );
      this.stageRecord("VERIFY").taskId = task.id;
      if (task.state === "FAILED") {
        return { kind: "FAILED", note: `Self-inspection task failed: ${task.error ?? "unknown error"}` };
      }
      const decision = String(result.decision ?? "unknown");
      if (decision === "PASS") {
        return {
          kind: "DONE",
          note: `Self-inspection PASS (score ${String(result.overallScore ?? "n/a")}/100, compliance ${String(result.compliance ?? "n/a")}).`,
        };
      }
      if (decision === "REGENERATE" && round < 4) {
        // The job enqueues a regeneration retry; wait for the new asset.
        const nextAsset = await this.waitForNewAsset(assetId, this.timeouts.VERIFY);
        if (nextAsset) {
          assetId = nextAsset;
          this.ctx.assetId = assetId;
          this.patch({});
          continue;
        }
        return { kind: "FAILED", note: "Self-inspection asked for regeneration but no new asset appeared in time." };
      }
      return {
        kind: "AWAITING_HUMAN",
        note: `Self-inspection verdict ${decision} (score ${String(result.overallScore ?? "n/a")}/100) — content needs a human decision. Review the asset and press Resume.`,
        resumeFrom: "VERIFY",
      };
    }
    return { kind: "FAILED", note: "Self-inspection did not pass after 4 rounds of regeneration." };
  }

  /** Poll for a regenerated asset for this campaign (retry chain follower). */
  private async waitForNewAsset(previousAssetId: string, timeoutMs: number): Promise<string | null> {
    const start = Date.now();
    for (;;) {
      const assets = this.repos.content
        .listAssets(200)
        .filter((a) => a.campaignId === this.ctx.campaignId && ["GENERATED", "VALIDATED", "READY"].includes(a.status));
      const fresh = assets.find((a) => a.id !== previousAssetId);
      if (fresh) return fresh.id;
      if (Date.now() - start > timeoutMs) return null;
      if (this.drive) await this.drive();
      else await sleep(500);
    }
  }

  /** PUBLISH: upload to the operator's own accounts via official APIs — one
   * task per campaign platform (youtube → instagram → tiktok → x priority),
   * all results aggregated honestly. */
  private async stagePublish(): Promise<
    { kind: "DONE"; note: string } | { kind: "AWAITING_HUMAN"; note: string; resumeFrom: "PUBLISH" } | { kind: "FAILED"; note: string }
  > {
    const campaign = this.repos.campaigns.getById(this.ctx.campaignId!);
    if (!campaign) return { kind: "FAILED", note: "Campaign disappeared before publishing." };
    const platforms = publishPlatformOrder(JSON.parse(campaign.platforms) as string[]);
    this.ctx.platform = platforms[0] ?? "youtube";
    this.patch({});

    const published: string[] = [];
    const publishedUrls: string[] = [];
    let credentialNeed: string | null = null;
    let approvalNeed: string | null = null;
    let hardFailure: string | null = null;
    for (const platform of platforms) {
      const { task, result } = await this.runJob(
        "PUBLISH",
        "publishing",
        { campaignId: this.ctx.campaignId, assetId: this.ctx.assetId, platform },
        `publish:${platform}:${this.ctx.assetId}`,
        this.timeouts.PUBLISH,
      );
      this.stageRecord("PUBLISH").taskId = task.id;
      if (task.state === "FAILED") {
        hardFailure = `Publishing task for ${platform} failed: ${task.error ?? "unknown error"}`;
        break;
      }
      const status = String(result.status ?? "unknown");
      if (status === "PUBLISHED") {
        published.push(platform);
        if (result.url) publishedUrls.push(`${platform}: ${String(result.url)}`);
      } else if (status === "REQUIRES_CREDENTIALS") {
        credentialNeed ??= `${platform} — ${String(result.reason ?? "add a credential")}`;
      } else if (status === "REQUIRE_HUMAN_APPROVAL") {
        approvalNeed ??= `${platform} — ${String(result.reason ?? "autonomy gate")}`;
      } else {
        hardFailure ??= `Publishing to ${platform} returned status ${status}: ${String(result.reason ?? JSON.stringify(result).slice(0, 200))}`;
      }
    }

    this.ctx.publishedPlatforms = published;
    this.patch({});

    const doneNote = published.length > 0
      ? `Published to ${published.join(", ")}${publishedUrls.length ? ` — ${publishedUrls.join(" | ")}` : ""}.`
      : "";
    if (credentialNeed) {
      return {
        kind: "AWAITING_HUMAN",
        note: `${doneNote ? doneNote + " " : ""}Publishing still needs credentials: ${credentialNeed} — add the credential on the Credentials page, then press Resume (the agent picks it up instantly, no restart).`,
        resumeFrom: "PUBLISH",
      };
    }
    if (approvalNeed) {
      return {
        kind: "AWAITING_HUMAN",
        note: `${doneNote ? doneNote + " " : ""}Publishing requires your approval (${approvalNeed}) — resolve the checkpoint on the Human Checkpoints page or raise autonomy to 4 in Settings, then press Resume.`,
        resumeFrom: "PUBLISH",
      };
    }
    if (published.length > 0) {
      return { kind: "DONE", note: doneNote };
    }
    return { kind: "FAILED", note: hardFailure ?? "Publishing produced no results." };
  }

  /** SUBMIT: proof collection + submission package (honest about platform APIs). */
  private async stageSubmit(): Promise<
    { kind: "DONE"; note: string } | { kind: "AWAITING_HUMAN"; note: string; resumeFrom: "SUBMIT" } | { kind: "FAILED"; note: string }
  > {
    const campaignId = this.ctx.campaignId!;
    const { task, result } = await this.runJob(
      "SUBMIT",
      "submission_pipeline",
      { campaignId },
      `submission_pipeline:${campaignId}`,
      this.timeouts.SUBMIT,
    );
    this.stageRecord("SUBMIT").taskId = task.id;
    if (task.state === "FAILED") {
      return { kind: "FAILED", note: `Submission pipeline task failed: ${task.error ?? "unknown error"}` };
    }
    const status = String(result.status ?? "unknown");
    if (status === "HUMAN_ACTION_REQUIRED") {
      return {
        kind: "AWAITING_HUMAN",
        note: `Submission needs a human step: ${String(result.reason ?? "see submission record")} — the complete package (video link + proof evidence) is prepared; submit it on the campaign's official channel and record the reference, then press Resume.`,
        resumeFrom: "SUBMIT",
      };
    }
    if (status === "MANUAL_ASSISTED") {
      // No official submission API for the platform (e.g. Whop): the package
      // is prepared and validated, but the final submission is the operator's
      // step — honest pause, never a workaround.
      return {
        kind: "AWAITING_HUMAN",
        note: `Submission package ready (${String(result.proofCount ?? "?")} proof(s), hash ${String(result.packageHash ?? "").slice(0, 12)}) — the platform has no official submission API, so submit the video link through the campaign's official channel yourself, record the external reference on the Submissions page, then press Resume to continue tracking.`,
        resumeFrom: "SUBMIT",
      };
    }
    if (status === "VALIDATION_FAILED") {
      return {
        kind: "FAILED",
        note: `Submission validation failed: ${JSON.stringify((result as { blockingIssues?: string[] }).blockingIssues ?? result).slice(0, 300)}`,
      };
    }
    if (status === "DUPLICATE_PREVENTED") {
      return {
        kind: "DONE",
        note: `Submission already recorded earlier (idempotency guard) — submission ${String(result.submissionId ?? "n/a")}. If this was a manual submission, record the external reference on the Submissions page so reward tracking continues.`,
      };
    }
    if (result.ok === true) {
      return { kind: "DONE", note: `Submission processed (status ${status}, submission ${String(result.submissionId ?? "n/a")}).` };
    }
    return { kind: "FAILED", note: `Submission returned status ${status}: ${String(result.reason ?? JSON.stringify(result).slice(0, 200))}` };
  }

  /** LEARN: record what this run observed for the scoring feedback loop. */
  private stageLearn(): { kind: "DONE"; note: string } {
    const lessons = this.repos.autopilot.listLessons(50);
    const applied = lessons.filter((l) => l.timesApplied > 0).length;
    return {
      kind: "DONE",
      note: `${lessons.length} lesson(s) in memory (${applied} influenced decisions). Campaign-level learning (source reliability, postmortems) continues in the background jobs.`,
    };
  }
}
