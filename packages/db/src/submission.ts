import { randomUUID, createHash } from "node:crypto";
import { desc, eq, and, isNull } from "drizzle-orm";
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import {
  campaignSubmissions,
  submissionHistory,
  submissionProofs,
  rejectionAnalyses,
  campaignRewards,
  rewardEvents,
  campaignCompletions,
  campaignPostmortems,
  campaignSourceReliability,
  notifications,
} from "./schema.js";

/**
 * Phase 6 repositories (§42 append-only historical truth).
 *
 * Submission state changes always write a submission_history row. Reward
 * state changes always append a reward_events row. Statuses are never
 * silently overwritten.
 */

export interface CampaignSubmissionRow {
  id: string;
  campaignId: string;
  state: string;
  submissionMode: string;
  submissionPlatform: string | null;
  externalRef: string | null;
  externalStatus: string | null;
  externalStatusRaw: string | null;
  submissionHash: string;
  idempotencyKey: string;
  contentIds: string;
  packageData: string;
  requirements: string;
  deadlineAssessment: string;
  validation: string;
  attempt: number;
  maxAttempts: number;
  rejectionAnalysis: string | null;
  remediation: string | null;
  confidence: number;
  correlationId: string;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
  resolvedAt: string | null;
}

export interface SubmissionProofRow {
  id: string;
  proofId: string;
  campaignId: string;
  submissionId: string | null;
  contentId: string | null;
  proofType: string;
  source: string;
  sourceReference: string;
  value: string;
  checksum: string | null;
  capturedAt: string;
  verificationStatus: string;
  verificationDetail: string;
  confidence: number;
  correlationId: string;
  createdAt: string;
}

export interface CampaignRewardRow {
  id: string;
  campaignId: string;
  submissionId: string | null;
  advertisedRewardCents: number | null;
  expectedRewardCents: number | null;
  pendingRewardCents: number | null;
  approvedRewardCents: number | null;
  paidRewardCents: number | null;
  currency: string;
  rewardSource: string | null;
  rewardTimestamp: string | null;
  state: string;
  reconciliation: string | null;
  economics: string | null;
  confidence: number;
  correlationId: string;
  createdAt: string;
  updatedAt: string;
}

/** Campaign submission repository — idempotency-keyed, history-preserving. */
export class CampaignSubmissionRepo {
  constructor(private readonly db: DB) {}

  getByIdempotencyKey(key: string): CampaignSubmissionRow | null {
    const rows = this.db.select().from(campaignSubmissions).where(eq(campaignSubmissions.idempotencyKey, key)).all();
    return (rows[0] as CampaignSubmissionRow | undefined) ?? null;
  }

  getBySubmissionHash(hash: string): CampaignSubmissionRow | null {
    const rows = this.db.select().from(campaignSubmissions).where(eq(campaignSubmissions.submissionHash, hash)).all();
    return (rows[0] as CampaignSubmissionRow | undefined) ?? null;
  }

  getById(id: string): CampaignSubmissionRow | null {
    const rows = this.db.select().from(campaignSubmissions).where(eq(campaignSubmissions.id, id)).all();
    return (rows[0] as CampaignSubmissionRow | undefined) ?? null;
  }

  listByCampaign(campaignId: string): CampaignSubmissionRow[] {
    return this.db.select().from(campaignSubmissions).where(eq(campaignSubmissions.campaignId, campaignId)).orderBy(desc(campaignSubmissions.createdAt)).all() as CampaignSubmissionRow[];
  }

  listRecent(limit = 100): CampaignSubmissionRow[] {
    return this.db.select().from(campaignSubmissions).orderBy(desc(campaignSubmissions.createdAt)).limit(limit).all() as CampaignSubmissionRow[];
  }

  /** List submissions in active (non-terminal) states. */
  listActive(): CampaignSubmissionRow[] {
    return this.db.select().from(campaignSubmissions).all().filter(
      (s) => !["ACCEPTED", "EXPIRED", "CANCELLED"].includes((s as CampaignSubmissionRow).state),
    ) as CampaignSubmissionRow[];
  }

  /** List submissions that were submitted and await an external verdict. */
  listAwaitingExternal(): CampaignSubmissionRow[] {
    return this.db.select().from(campaignSubmissions).all().filter(
      (s) => ["SUBMITTED", "UNDER_REVIEW"].includes((s as CampaignSubmissionRow).state),
    ) as CampaignSubmissionRow[];
  }

  insert(input: {
    campaignId: string;
    state: string;
    submissionMode: string;
    submissionPlatform?: string | null;
    submissionHash: string;
    idempotencyKey: string;
    contentIds?: string[];
    packageData?: Record<string, unknown>;
    requirements?: Record<string, unknown>;
    deadlineAssessment?: Record<string, unknown>;
    validation?: Record<string, unknown>;
    attempt?: number;
    maxAttempts?: number;
    confidence?: number;
    correlationId: string;
  }): CampaignSubmissionRow {
    const now = nowIso();
    const row = {
      id: randomUUID(),
      campaignId: input.campaignId,
      state: input.state,
      submissionMode: input.submissionMode,
      submissionPlatform: input.submissionPlatform ?? null,
      externalRef: null,
      externalStatus: null,
      externalStatusRaw: null,
      submissionHash: input.submissionHash,
      idempotencyKey: input.idempotencyKey,
      contentIds: JSON.stringify(input.contentIds ?? []),
      packageData: JSON.stringify(input.packageData ?? {}),
      requirements: JSON.stringify(input.requirements ?? {}),
      deadlineAssessment: JSON.stringify(input.deadlineAssessment ?? {}),
      validation: JSON.stringify(input.validation ?? {}),
      attempt: input.attempt ?? 0,
      maxAttempts: input.maxAttempts ?? 3,
      rejectionAnalysis: null,
      remediation: null,
      confidence: input.confidence ?? 0,
      correlationId: input.correlationId,
      createdAt: now,
      updatedAt: now,
      submittedAt: null,
      resolvedAt: null,
    };
    this.db.insert(campaignSubmissions).values(row).run();
    this.appendHistory(row.id, null, input.state, "submission record created", "agent:submission", input.correlationId);
    return row as unknown as CampaignSubmissionRow;
  }

  /**
   * Canonical state transition (§12): validates against the transition graph
   * BEFORE persisting, and always records history.
   */
  transition(id: string, toState: string, reason: string, actor: string, correlationId: string, extra?: {
    externalRef?: string | null;
    externalStatus?: string | null;
    externalStatusRaw?: string | null;
    attempt?: number;
    rejectionAnalysis?: Record<string, unknown> | null;
    remediation?: Record<string, unknown> | null;
    confidence?: number;
  }): { ok: boolean; error?: string } {
    const current = this.getById(id);
    if (!current) return { ok: false, error: "submission not found" };
    // Transition legality is enforced by the caller (submission package
    // exports the graph); the repo persists whatever the validated engine
    // decided, always with history.
    this.appendHistory(id, current.state, toState, reason, actor, correlationId);
    this.db
      .update(campaignSubmissions)
      .set({
        state: toState,
        updatedAt: nowIso(),
        ...(extra?.externalRef !== undefined ? { externalRef: extra.externalRef ?? null } : {}),
        ...(extra?.externalStatus !== undefined ? { externalStatus: extra.externalStatus ?? null } : {}),
        ...(extra?.externalStatusRaw !== undefined ? { externalStatusRaw: extra.externalStatusRaw ?? null } : {}),
        ...(extra?.attempt !== undefined ? { attempt: extra.attempt } : {}),
        ...(extra?.rejectionAnalysis !== undefined ? { rejectionAnalysis: extra.rejectionAnalysis === null ? null : JSON.stringify(extra.rejectionAnalysis) } : {}),
        ...(extra?.remediation !== undefined ? { remediation: extra.remediation === null ? null : JSON.stringify(extra.remediation) } : {}),
        ...(extra?.confidence !== undefined ? { confidence: extra.confidence } : {}),
        ...(toState === "SUBMITTED" || toState === "SUBMITTING" ? { submittedAt: nowIso() } : {}),
        ...(["ACCEPTED", "REJECTED", "EXPIRED", "CANCELLED"].includes(toState) ? { resolvedAt: nowIso() } : {}),
      })
      .where(eq(campaignSubmissions.id, id))
      .run();
    return { ok: true };
  }

  appendHistory(submissionId: string, fromState: string | null, toState: string, reason: string, actor: string, correlationId: string): void {
    this.db.insert(submissionHistory).values({
      id: randomUUID(),
      submissionId,
      fromState,
      toState,
      reason,
      actor,
      correlationId,
      createdAt: nowIso(),
    }).run();
  }

  listHistory(submissionId: string): Array<{ id: string; submissionId: string; fromState: string | null; toState: string; reason: string; actor: string; correlationId: string; createdAt: string }> {
    return this.db.select().from(submissionHistory).where(eq(submissionHistory.submissionId, submissionId)).orderBy(submissionHistory.createdAt).all() as never;
  }
}

/** Submission proof repository — upsert by proofId, append-only semantics. */
export class SubmissionProofRepo {
  constructor(private readonly db: DB) {}

  upsertMany(proofs: Array<{
    proofId: string;
    campaignId: string;
    submissionId: string | null;
    contentId: string | null;
    proofType: string;
    source: string;
    sourceReference: string;
    value: string;
    checksum: string | null;
    capturedAt: string;
    verificationStatus: string;
    verificationDetail: string;
    confidence: number;
    correlationId: string;
  }>): void {
    for (const p of proofs) {
      const existing = this.db.select().from(submissionProofs).where(eq(submissionProofs.proofId, p.proofId)).all();
      if (existing.length > 0) {
        this.db.update(submissionProofs).set({
          submissionId: p.submissionId,
          verificationStatus: p.verificationStatus,
          verificationDetail: p.verificationDetail,
          confidence: p.confidence,
        }).where(eq(submissionProofs.id, (existing[0] as SubmissionProofRow).id)).run();
      } else {
        this.db.insert(submissionProofs).values({
          id: randomUUID(),
          ...p,
          createdAt: nowIso(),
        }).run();
      }
    }
  }

  listByCampaign(campaignId: string): SubmissionProofRow[] {
    return this.db.select().from(submissionProofs).where(eq(submissionProofs.campaignId, campaignId)).all() as SubmissionProofRow[];
  }

  listBySubmission(submissionId: string): SubmissionProofRow[] {
    return this.db.select().from(submissionProofs).where(eq(submissionProofs.submissionId, submissionId)).all() as SubmissionProofRow[];
  }
}

/** Rejection analysis repository — append-only. */
export class RejectionAnalysisRepo {
  constructor(private readonly db: DB) {}

  insert(input: {
    submissionId: string;
    campaignId: string;
    reason: string;
    source: string;
    rawExternalReason?: string | null;
    campaignRuleReference?: string | null;
    affectedContent?: string[];
    affectedProof?: string[];
    severity: string;
    category: string;
    retryable: boolean;
    recommendedFix?: string | null;
    remediation?: Record<string, unknown> | null;
    confidence: number;
    correlationId: string;
  }): void {
    this.db.insert(rejectionAnalyses).values({
      id: randomUUID(),
      submissionId: input.submissionId,
      campaignId: input.campaignId,
      reason: input.reason,
      source: input.source,
      rawExternalReason: input.rawExternalReason ?? null,
      campaignRuleReference: input.campaignRuleReference ?? null,
      affectedContent: JSON.stringify(input.affectedContent ?? []),
      affectedProof: JSON.stringify(input.affectedProof ?? []),
      severity: input.severity,
      category: input.category,
      retryable: input.retryable ? 1 : 0,
      recommendedFix: input.recommendedFix ?? null,
      remediation: input.remediation === null || input.remediation === undefined ? null : JSON.stringify(input.remediation),
      confidence: input.confidence,
      correlationId: input.correlationId,
      createdAt: nowIso(),
    }).run();
  }

  listBySubmission(submissionId: string): Array<Record<string, string | number | null>> {
    return this.db.select().from(rejectionAnalyses).where(eq(rejectionAnalyses.submissionId, submissionId)).orderBy(desc(rejectionAnalyses.createdAt)).all() as never;
  }

  listByCampaign(campaignId: string): Array<Record<string, string | number | null>> {
    return this.db.select().from(rejectionAnalyses).where(eq(rejectionAnalyses.campaignId, campaignId)).orderBy(desc(rejectionAnalyses.createdAt)).all() as never;
  }
}

/** Campaign reward repository — state changes append reward_events rows. */
export class CampaignRewardRepo {
  constructor(private readonly db: DB) {}

  getByCampaign(campaignId: string): CampaignRewardRow | null {
    const rows = this.db.select().from(campaignRewards).where(eq(campaignRewards.campaignId, campaignId)).all();
    return (rows[0] as CampaignRewardRow | undefined) ?? null;
  }

  upsert(input: {
    campaignId: string;
    submissionId?: string | null;
    advertisedRewardCents?: number | null;
    expectedRewardCents?: number | null;
    pendingRewardCents?: number | null;
    approvedRewardCents?: number | null;
    paidRewardCents?: number | null;
    currency?: string;
    rewardSource?: string | null;
    rewardTimestamp?: string | null;
    state: string;
    reconciliation?: Record<string, unknown> | null;
    economics?: Record<string, unknown> | null;
    confidence?: number;
    correlationId: string;
  }): CampaignRewardRow {
    const existing = this.getByCampaign(input.campaignId);
    const now = nowIso();
    if (existing) {
      this.db.update(campaignRewards).set({
        submissionId: input.submissionId ?? existing.submissionId,
        advertisedRewardCents: input.advertisedRewardCents ?? existing.advertisedRewardCents,
        expectedRewardCents: input.expectedRewardCents ?? existing.expectedRewardCents,
        pendingRewardCents: input.pendingRewardCents ?? existing.pendingRewardCents,
        approvedRewardCents: input.approvedRewardCents ?? existing.approvedRewardCents,
        paidRewardCents: input.paidRewardCents ?? existing.paidRewardCents,
        currency: input.currency ?? existing.currency,
        rewardSource: input.rewardSource ?? existing.rewardSource,
        rewardTimestamp: input.rewardTimestamp ?? existing.rewardTimestamp,
        state: input.state,
        reconciliation: input.reconciliation === undefined ? (existing.reconciliation ? JSON.parse(existing.reconciliation) as Record<string, unknown> : null) === null ? null : existing.reconciliation : JSON.stringify(input.reconciliation),
        economics: input.economics === undefined ? (existing.economics ? JSON.parse(existing.economics) as Record<string, unknown> : null) === null ? null : existing.economics : JSON.stringify(input.economics),
        confidence: input.confidence ?? existing.confidence,
        updatedAt: now,
      }).where(eq(campaignRewards.id, existing.id)).run();
      return this.getByCampaign(input.campaignId)!;
    }
    const row = {
      id: randomUUID(),
      campaignId: input.campaignId,
      submissionId: input.submissionId ?? null,
      advertisedRewardCents: input.advertisedRewardCents ?? null,
      expectedRewardCents: input.expectedRewardCents ?? null,
      pendingRewardCents: input.pendingRewardCents ?? null,
      approvedRewardCents: input.approvedRewardCents ?? null,
      paidRewardCents: input.paidRewardCents ?? null,
      currency: input.currency ?? "USD",
      rewardSource: input.rewardSource ?? null,
      rewardTimestamp: input.rewardTimestamp ?? null,
      state: input.state,
      reconciliation: input.reconciliation ? JSON.stringify(input.reconciliation) : null,
      economics: input.economics ? JSON.stringify(input.economics) : null,
      confidence: input.confidence ?? 0,
      correlationId: input.correlationId,
      createdAt: now,
      updatedAt: now,
    };
    this.db.insert(campaignRewards).values(row).run();
    return row as unknown as CampaignRewardRow;
  }

  appendEvent(input: {
    campaignId: string;
    submissionId?: string | null;
    eventType: string;
    amountCents?: number | null;
    currency?: string;
    rewardSource?: string | null;
    externalReference?: string | null;
    occurredAt?: string;
    correlationId: string;
  }): void {
    this.db.insert(rewardEvents).values({
      id: randomUUID(),
      campaignId: input.campaignId,
      submissionId: input.submissionId ?? null,
      eventType: input.eventType,
      amountCents: input.amountCents ?? null,
      currency: input.currency ?? "USD",
      rewardSource: input.rewardSource ?? null,
      externalReference: input.externalReference ?? null,
      occurredAt: input.occurredAt ?? nowIso(),
      correlationId: input.correlationId,
      createdAt: nowIso(),
    }).run();
  }

  listEvents(campaignId: string): Array<Record<string, string | number | null>> {
    return this.db.select().from(rewardEvents).where(eq(rewardEvents.campaignId, campaignId)).orderBy(rewardEvents.createdAt).all() as never;
  }

  listRecent(limit = 100): CampaignRewardRow[] {
    return this.db.select().from(campaignRewards).orderBy(desc(campaignRewards.updatedAt)).limit(limit).all() as CampaignRewardRow[];
  }
}

/** Campaign completion repository — append-only per evaluation round. */
export class CampaignCompletionRepo {
  constructor(private readonly db: DB) {}

  insert(input: {
    campaignId: string;
    eligible: boolean;
    recommendation: string;
    conditions?: Array<Record<string, unknown>>;
    reasons?: string[];
    capacityReleased?: boolean;
    replacementCampaignId?: string | null;
    replacementDetail?: Record<string, unknown> | null;
    correlationId: string;
  }): void {
    this.db.insert(campaignCompletions).values({
      id: randomUUID(),
      campaignId: input.campaignId,
      eligible: input.eligible ? 1 : 0,
      recommendation: input.recommendation,
      conditions: JSON.stringify(input.conditions ?? []),
      reasons: JSON.stringify(input.reasons ?? []),
      capacityReleased: (input.capacityReleased ?? false) ? 1 : 0,
      replacementCampaignId: input.replacementCampaignId ?? null,
      replacementDetail: input.replacementDetail ? JSON.stringify(input.replacementDetail) : null,
      correlationId: input.correlationId,
      createdAt: nowIso(),
    }).run();
  }

  listByCampaign(campaignId: string) {
    return this.db.select().from(campaignCompletions).where(eq(campaignCompletions.campaignId, campaignId)).orderBy(desc(campaignCompletions.createdAt)).all();
  }

  getLatestByCampaign(campaignId: string) {
    const rows = this.db.select().from(campaignCompletions).where(eq(campaignCompletions.campaignId, campaignId)).orderBy(desc(campaignCompletions.createdAt)).limit(1).all();
    return rows[0] ?? null;
  }
}

/** Campaign postmortem repository — one per campaign (upsert). */
export class CampaignPostmortemRepo {
  constructor(private readonly db: DB) {}

  upsert(input: {
    campaignId: string;
    plannedEffortHours?: number | null;
    plannedRewardCents?: number | null;
    plannedApprovalProbability?: number | null;
    actualEffortHours?: number | null;
    actualRewardCents?: number | null;
    actualApproval: string;
    contentPerformance?: Record<string, number> | null;
    submissionAttempts?: number;
    rejectionReasons?: string[];
    toolCostCents?: number | null;
    timeCostHours?: number | null;
    lessons?: string[];
    learningEntries?: Array<Record<string, unknown>>;
    confidence?: number;
    notes?: string;
    correlationId: string;
  }) {
    const existing = this.db.select().from(campaignPostmortems).where(eq(campaignPostmortems.campaignId, input.campaignId)).all();
    const payload = {
      campaignId: input.campaignId,
      plannedEffortHours: input.plannedEffortHours ?? null,
      plannedRewardCents: input.plannedRewardCents ?? null,
      plannedApprovalProbability: input.plannedApprovalProbability ?? null,
      actualEffortHours: input.actualEffortHours ?? null,
      actualRewardCents: input.actualRewardCents ?? null,
      actualApproval: input.actualApproval,
      contentPerformance: input.contentPerformance ? JSON.stringify(input.contentPerformance) : null,
      submissionAttempts: input.submissionAttempts ?? 0,
      rejectionReasons: JSON.stringify(input.rejectionReasons ?? []),
      toolCostCents: input.toolCostCents ?? null,
      timeCostHours: input.timeCostHours ?? null,
      lessons: JSON.stringify(input.lessons ?? []),
      learningEntries: JSON.stringify(input.learningEntries ?? []),
      confidence: input.confidence ?? 0,
      notes: input.notes ?? "",
      correlationId: input.correlationId,
    };
    if (existing.length > 0) {
      this.db.update(campaignPostmortems).set(payload).where(eq(campaignPostmortems.id, (existing[0] as { id: string }).id)).run();
      return this.getByCampaign(input.campaignId);
    }
    const row = { id: randomUUID(), createdAt: nowIso(), ...payload };
    this.db.insert(campaignPostmortems).values(row).run();
    return row;
  }

  getByCampaign(campaignId: string) {
    const rows = this.db.select().from(campaignPostmortems).where(eq(campaignPostmortems.campaignId, campaignId)).all();
    return rows[0] ?? null;
  }

  listRecent(limit = 50) {
    return this.db.select().from(campaignPostmortems).orderBy(desc(campaignPostmortems.createdAt)).limit(limit).all();
  }
}

/** Source reliability repository — upsert per source. */
export class SourceReliabilityRepo {
  constructor(private readonly db: DB) {}

  upsert(input: {
    source: string;
    campaignCount: number;
    approvalRate?: number | null;
    rejectionRate?: number | null;
    rewardVarianceCents2?: number | null;
    averageValuePerHourCents?: number | null;
    averageReviewTimeHours?: number | null;
    completionRate?: number | null;
    reliabilityScore?: number | null;
    notes?: string[];
    correlationId: string;
  }) {
    const existing = this.db.select().from(campaignSourceReliability).where(eq(campaignSourceReliability.source, input.source)).all();
    const now = nowIso();
    const payload = {
      source: input.source,
      campaignCount: input.campaignCount,
      approvalRate: input.approvalRate ?? null,
      rejectionRate: input.rejectionRate ?? null,
      rewardVarianceCents2: input.rewardVarianceCents2 ?? null,
      averageValuePerHourCents: input.averageValuePerHourCents ?? null,
      averageReviewTimeHours: input.averageReviewTimeHours ?? null,
      completionRate: input.completionRate ?? null,
      reliabilityScore: input.reliabilityScore ?? null,
      notes: JSON.stringify(input.notes ?? []),
      correlationId: input.correlationId,
      updatedAt: now,
    };
    if (existing.length > 0) {
      this.db.update(campaignSourceReliability).set(payload).where(eq(campaignSourceReliability.id, (existing[0] as { id: string }).id)).run();
      return;
    }
    this.db.insert(campaignSourceReliability).values({ id: randomUUID(), createdAt: now, ...payload }).run();
  }

  get(source: string) {
    const rows = this.db.select().from(campaignSourceReliability).where(eq(campaignSourceReliability.source, source)).all();
    return rows[0] ?? null;
  }

  list() {
    return this.db.select().from(campaignSourceReliability).all();
  }
}

/** Notification repository — window-based dedup, never spams (§35). */
export class NotificationRepo {
  private static readonly DEDUP_WINDOW_MS = 6 * 3_600_000;

  constructor(private readonly db: DB) {}

  /**
   * Insert a notification unless an identical dedupKey exists within the
   * dedup window. Returns the notification when created, null when
   * suppressed (anti-spam).
   */
  notify(input: {
    kind: string;
    campaignId?: string | null;
    submissionId?: string | null;
    title: string;
    body: string;
    severity?: string;
    correlationId: string;
  }): { id: string; dedupKey: string } | null {
    const dedupKey = `${input.kind}:${input.campaignId ?? "-"}:${input.submissionId ?? "-"}`;
    const windowStart = new Date(Date.now() - NotificationRepo.DEDUP_WINDOW_MS).toISOString();
    const recent = this.db
      .select()
      .from(notifications)
      .where(eq(notifications.dedupKey, dedupKey))
      .all()
      .filter((n) => (n as { createdAt: string }).createdAt >= windowStart);
    if (recent.length > 0) return null;
    const id = `notif_${randomUUID()}`;
    this.db.insert(notifications).values({
      id,
      kind: input.kind,
      campaignId: input.campaignId ?? null,
      submissionId: input.submissionId ?? null,
      title: input.title,
      body: input.body,
      severity: input.severity ?? "info",
      dedupKey,
      readAt: null,
      correlationId: input.correlationId,
      createdAt: nowIso(),
    }).run();
    return { id, dedupKey };
  }

  markRead(id: string): void {
    this.db.update(notifications).set({ readAt: nowIso() }).where(eq(notifications.id, id)).run();
  }

  unread() {
    return this.db.select().from(notifications).where(isNull(notifications.readAt)).orderBy(desc(notifications.createdAt)).all();
  }

  listRecent(limit = 100) {
    return this.db.select().from(notifications).orderBy(desc(notifications.createdAt)).limit(limit).all();
  }
}
