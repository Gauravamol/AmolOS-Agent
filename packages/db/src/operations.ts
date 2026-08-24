import { randomUUID } from "node:crypto";
import { desc, eq, isNull } from "drizzle-orm";
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import { campaignTasks, toolchainPlans, humanCheckpoints, monetizationAssessments, emailClassifications } from "./schema.js";

/**
 * Phase 5 addendum repositories.
 *
 * Every write is idempotent where the domain allows (campaign_tasks keyed by
 * campaign+taskType; email_classifications keyed by messageId; human
 * checkpoints append-only with explicit resolve). JSON columns are always
 * stored as serialized strings and parsed on read.
 */

export interface CampaignTaskRow {
  id: string;
  campaignId: string;
  taskType: string;
  candidateTaskTypes: string;
  requiredCapabilities: string;
  platformCapabilities: string;
  prohibitedCapabilities: string;
  evidence: string;
  confidence: number;
  reasoning: string;
  ambiguities: string;
  requirements: string;
  humanActionRequired: number;
  humanActionReason: string | null;
  status: string;
  correlationId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ToolchainPlanRow {
  id: string;
  taskId: string | null;
  campaignId: string | null;
  selections: string;
  unsatisfiedCapabilities: string;
  status: string;
  estimatedCostClass: string;
  confidence: number;
  reasoning: string;
  decisionLog: string;
  correlationId: string;
  createdAt: string;
}

export interface HumanCheckpointRow {
  id: string;
  campaignId: string | null;
  taskId: string | null;
  correlationId: string;
  checkpoint: string;
  reason: string;
  question: string;
  requiredInput: string;
  workflowState: string;
  resolvedAt: string | null;
  response: string | null;
  resumeOutcome: string | null;
  createdAt: string;
}

export interface MonetizationAssessmentRow {
  id: string;
  campaignId: string;
  advertisedRewardCents: number | null;
  approvalProbability: number;
  productionEffortHours: number;
  productionTimeHours: number;
  toolCostCents: number;
  expectedRewardCents: number;
  expectedValuePerHourCents: number;
  audienceFitScore: number | null;
  reachPotentialScore: number;
  reuseValueScore: number;
  platformMonetizationPotential: number;
  campaignDurationDays: number | null;
  accountEligibility: number;
  risk: number;
  confidence: number;
  dominantObjective: string;
  reasoning: string;
  unknowns: string;
  correlationId: string;
  createdAt: string;
}

export interface EmailClassificationRow {
  id: string;
  messageId: string;
  subject: string;
  receivedAt: string;
  snippet: string;
  classification: string;
  campaignId: string | null;
  accountProvider: string | null;
  confidence: number;
  reasoning: string;
  actionItems: string;
  containsVerificationCode: number;
  correlationId: string;
  createdAt: string;
}

/** Campaign task repository — upsert by (campaignId, taskType). */
export class CampaignTaskRepo {
  constructor(private readonly db: DB) {}

  upsert(input: {
    campaignId: string;
    taskType: string;
    candidateTaskTypes?: string[];
    requiredCapabilities?: string[];
    platformCapabilities?: string[];
    prohibitedCapabilities?: string[];
    evidence?: Array<Record<string, unknown>>;
    confidence?: number;
    reasoning?: string;
    ambiguities?: string[];
    requirements?: Record<string, unknown>;
    humanActionRequired?: boolean;
    humanActionReason?: string | null;
    status?: string;
    correlationId: string;
  }): CampaignTaskRow {
    const now = nowIso();
    const existing = this.db
      .select()
      .from(campaignTasks)
      .where(eq(campaignTasks.campaignId, input.campaignId))
      .all()
      .find((r) => (r as CampaignTaskRow).taskType === input.taskType);
    const fields = {
      campaignId: input.campaignId,
      taskType: input.taskType,
      candidateTaskTypes: JSON.stringify(input.candidateTaskTypes ?? []),
      requiredCapabilities: JSON.stringify(input.requiredCapabilities ?? []),
      platformCapabilities: JSON.stringify(input.platformCapabilities ?? []),
      prohibitedCapabilities: JSON.stringify(input.prohibitedCapabilities ?? []),
      evidence: JSON.stringify(input.evidence ?? []),
      confidence: input.confidence ?? 0,
      reasoning: input.reasoning ?? "",
      ambiguities: JSON.stringify(input.ambiguities ?? []),
      requirements: JSON.stringify(input.requirements ?? {}),
      humanActionRequired: input.humanActionRequired ? 1 : 0,
      humanActionReason: input.humanActionReason ?? null,
      status: input.status ?? "COMPILED",
      correlationId: input.correlationId,
      updatedAt: now,
    };
    if (existing) {
      this.db.update(campaignTasks).set(fields).where(eq(campaignTasks.id, existing.id)).run();
      return this.getById(existing.id)!;
    }
    const row = { id: randomUUID(), createdAt: now, ...fields };
    this.db.insert(campaignTasks).values(row).run();
    return row as unknown as CampaignTaskRow;
  }

  listByCampaign(campaignId: string): CampaignTaskRow[] {
    return this.db
      .select()
      .from(campaignTasks)
      .where(eq(campaignTasks.campaignId, campaignId))
      .orderBy(desc(campaignTasks.createdAt))
      .all() as CampaignTaskRow[];
  }

  listRecent(limit = 100): CampaignTaskRow[] {
    return this.db.select().from(campaignTasks).orderBy(desc(campaignTasks.createdAt)).limit(limit).all() as CampaignTaskRow[];
  }

  getById(id: string): CampaignTaskRow | null {
    const rows = this.db.select().from(campaignTasks).where(eq(campaignTasks.id, id)).all();
    return (rows[0] as CampaignTaskRow | undefined) ?? null;
  }

  updateStatus(id: string, status: string): void {
    this.db.update(campaignTasks).set({ status, updatedAt: nowIso() }).where(eq(campaignTasks.id, id)).run();
  }
}

/** Toolchain plan repository — append-only per task selection round. */
export class ToolchainPlanRepo {
  constructor(private readonly db: DB) {}

  insert(input: {
    taskId?: string | null;
    campaignId?: string | null;
    selections: Array<Record<string, unknown>>;
    unsatisfiedCapabilities: string[];
    status: string;
    estimatedCostClass?: string;
    confidence?: number;
    reasoning?: string;
    decisionLog?: Array<Record<string, unknown>>;
    correlationId: string;
  }): ToolchainPlanRow {
    const now = nowIso();
    const row = {
      id: randomUUID(),
      taskId: input.taskId ?? null,
      campaignId: input.campaignId ?? null,
      selections: JSON.stringify(input.selections),
      unsatisfiedCapabilities: JSON.stringify(input.unsatisfiedCapabilities),
      status: input.status,
      estimatedCostClass: input.estimatedCostClass ?? "FREE",
      confidence: input.confidence ?? 0,
      reasoning: input.reasoning ?? "",
      decisionLog: JSON.stringify(input.decisionLog ?? []),
      correlationId: input.correlationId,
      createdAt: now,
    };
    this.db.insert(toolchainPlans).values(row).run();
    return row as unknown as ToolchainPlanRow;
  }

  listByTask(taskId: string): ToolchainPlanRow[] {
    return this.db.select().from(toolchainPlans).where(eq(toolchainPlans.taskId, taskId)).orderBy(desc(toolchainPlans.createdAt)).all() as ToolchainPlanRow[];
  }

  listRecent(limit = 50): ToolchainPlanRow[] {
    return this.db.select().from(toolchainPlans).orderBy(desc(toolchainPlans.createdAt)).limit(limit).all() as ToolchainPlanRow[];
  }
}

/** Human checkpoint repository — pause/resume persistence (§21). */
export class HumanCheckpointRepo {
  constructor(private readonly db: DB) {}

  pause(input: {
    campaignId?: string | null;
    taskId?: string | null;
    correlationId: string;
    checkpoint: string;
    reason: string;
    question: string;
    requiredInput: string;
    workflowState?: Record<string, unknown>;
  }): HumanCheckpointRow {
    const row = {
      id: `ckpt_${randomUUID()}`,
      campaignId: input.campaignId ?? null,
      taskId: input.taskId ?? null,
      correlationId: input.correlationId,
      checkpoint: input.checkpoint,
      reason: input.reason,
      question: input.question,
      requiredInput: input.requiredInput,
      workflowState: JSON.stringify(input.workflowState ?? {}),
      resolvedAt: null,
      response: null,
      resumeOutcome: null,
      createdAt: nowIso(),
    };
    this.db.insert(humanCheckpoints).values(row).run();
    return row as unknown as HumanCheckpointRow;
  }

  resolve(id: string, response: string, resumeOutcome: "RESUMED" | "CANCELLED" | "ESCALATED_FURTHER"): HumanCheckpointRow | null {
    this.db
      .update(humanCheckpoints)
      .set({ resolvedAt: nowIso(), response, resumeOutcome })
      .where(eq(humanCheckpoints.id, id))
      .run();
    return this.getById(id);
  }

  getById(id: string): HumanCheckpointRow | null {
    const rows = this.db.select().from(humanCheckpoints).where(eq(humanCheckpoints.id, id)).all();
    return (rows[0] as HumanCheckpointRow | undefined) ?? null;
  }

  open(): HumanCheckpointRow[] {
    return this.db
      .select()
      .from(humanCheckpoints)
      .where(isNull(humanCheckpoints.resolvedAt))
      .orderBy(desc(humanCheckpoints.createdAt))
      .all() as HumanCheckpointRow[];
  }

  listRecent(limit = 100): HumanCheckpointRow[] {
    return this.db.select().from(humanCheckpoints).orderBy(desc(humanCheckpoints.createdAt)).limit(limit).all() as HumanCheckpointRow[];
  }

  listByCampaign(campaignId: string): HumanCheckpointRow[] {
    return this.db
      .select()
      .from(humanCheckpoints)
      .where(eq(humanCheckpoints.campaignId, campaignId))
      .orderBy(desc(humanCheckpoints.createdAt))
      .all() as HumanCheckpointRow[];
  }
}

/** Monetization assessment repository — append-only per assessment round. */
export class MonetizationRepo {
  constructor(private readonly db: DB) {}

  insert(input: {
    campaignId: string;
    advertisedRewardCents?: number | null;
    approvalProbability: number;
    productionEffortHours: number;
    productionTimeHours: number;
    toolCostCents: number;
    expectedRewardCents: number;
    expectedValuePerHourCents: number;
    audienceFitScore?: number | null;
    reachPotentialScore: number;
    reuseValueScore: number;
    platformMonetizationPotential: number;
    campaignDurationDays?: number | null;
    accountEligibility: number;
    risk: number;
    confidence: number;
    dominantObjective: string;
    reasoning: string;
    unknowns: string[];
    correlationId: string;
  }): MonetizationAssessmentRow {
    const row = {
      id: randomUUID(),
      campaignId: input.campaignId,
      advertisedRewardCents: input.advertisedRewardCents ?? null,
      approvalProbability: input.approvalProbability,
      productionEffortHours: input.productionEffortHours,
      productionTimeHours: input.productionTimeHours,
      toolCostCents: input.toolCostCents,
      expectedRewardCents: input.expectedRewardCents,
      expectedValuePerHourCents: input.expectedValuePerHourCents,
      audienceFitScore: input.audienceFitScore ?? null,
      reachPotentialScore: input.reachPotentialScore,
      reuseValueScore: input.reuseValueScore,
      platformMonetizationPotential: input.platformMonetizationPotential,
      campaignDurationDays: input.campaignDurationDays ?? null,
      accountEligibility: input.accountEligibility,
      risk: input.risk,
      confidence: input.confidence,
      dominantObjective: input.dominantObjective,
      reasoning: input.reasoning,
      unknowns: JSON.stringify(input.unknowns),
      correlationId: input.correlationId,
      createdAt: nowIso(),
    };
    this.db.insert(monetizationAssessments).values(row).run();
    return row as unknown as MonetizationAssessmentRow;
  }

  listByCampaign(campaignId: string): MonetizationAssessmentRow[] {
    return this.db
      .select()
      .from(monetizationAssessments)
      .where(eq(monetizationAssessments.campaignId, campaignId))
      .orderBy(desc(monetizationAssessments.createdAt))
      .all() as MonetizationAssessmentRow[];
  }

  listRecent(limit = 50): MonetizationAssessmentRow[] {
    return this.db.select().from(monetizationAssessments).orderBy(desc(monetizationAssessments.createdAt)).limit(limit).all() as MonetizationAssessmentRow[];
  }
}

/** Email classification repository — upsert by messageId. */
export class EmailClassificationRepo {
  constructor(private readonly db: DB) {}

  upsert(input: {
    messageId: string;
    subject: string;
    receivedAt: string;
    snippet?: string;
    classification: string;
    campaignId?: string | null;
    accountProvider?: string | null;
    confidence?: number;
    reasoning?: string;
    actionItems?: string[];
    containsVerificationCode?: boolean;
    correlationId: string;
  }): EmailClassificationRow {
    const existing = this.db.select().from(emailClassifications).where(eq(emailClassifications.messageId, input.messageId)).all();
    const fields = {
      messageId: input.messageId,
      subject: input.subject,
      receivedAt: input.receivedAt,
      snippet: input.snippet ?? "",
      classification: input.classification,
      campaignId: input.campaignId ?? null,
      accountProvider: input.accountProvider ?? null,
      confidence: input.confidence ?? 0,
      reasoning: input.reasoning ?? "",
      actionItems: JSON.stringify(input.actionItems ?? []),
      containsVerificationCode: input.containsVerificationCode ? 1 : 0,
      correlationId: input.correlationId,
    };
    if (existing.length > 0) {
      this.db.update(emailClassifications).set(fields).where(eq(emailClassifications.id, (existing[0] as EmailClassificationRow).id)).run();
      return (existing[0] as EmailClassificationRow);
    }
    const row = { id: randomUUID(), createdAt: nowIso(), ...fields };
    this.db.insert(emailClassifications).values(row).run();
    return row as unknown as EmailClassificationRow;
  }

  listRecent(limit = 100): EmailClassificationRow[] {
    return this.db.select().from(emailClassifications).orderBy(desc(emailClassifications.createdAt)).limit(limit).all() as EmailClassificationRow[];
  }
}
