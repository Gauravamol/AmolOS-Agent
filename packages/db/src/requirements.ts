import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { AppError } from "@amolos/core";
import type {
  CompiledRequirements,
  ContentMode,
  ContentRequirements,
  ExecutionPlan,
} from "@amolos/content";
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import {
  campaignRequirements,
  requirementEvidence,
  contentExecutionPlans,
  campaigns,
} from "./schema.js";

export interface CampaignRequirementsRow {
  id: string;
  campaignId: string;
  contentMode: string;
  contentModeConfidence: number;
  contentModeReasoning: string;
  candidates: string;
  requirements: string;
  conflicts: string;
  ambiguities: string;
  unknownFields: string;
  humanActionRequired: boolean;
  humanActionReason: string | null;
  compiledBy: string;
  correlationId: string;
  createdAt: string;
  updatedAt: string;
}

export interface RequirementEvidenceRow {
  id: string;
  campaignId: string;
  field: string;
  value: string;
  classification: string;
  sourceText: string | null;
  sourceReference: string;
  interpretation: string;
  confidence: number;
  createdAt: string;
}

export interface ExecutionPlanRow {
  id: string;
  campaignId: string;
  contentMode: string;
  status: string;
  workflow: string;
  platforms: string;
  requiredAssets: string;
  optionalAssets: string;
  generationRequired: boolean;
  generationProvider: string | null;
  generationProviderStatus: string;
  strategyRequired: boolean;
  editingRequired: boolean;
  captionPlan: string;
  hashtagPlan: string;
  mentionPlan: string;
  ctaPlan: string;
  postingSchedule: string | null;
  submissionPlan: string;
  complianceRequirements: string;
  humanActions: string;
  unknowns: string;
  confidence: number;
  reasoning: string;
  correlationId: string;
  createdAt: string;
  updatedAt: string;
}

/** Persist compiled campaign requirements + evidence (upsert per campaign). */
export class RequirementsRepo {
  constructor(private readonly db: DB) {}

  save(campaignId: string, compiled: CompiledRequirements & { requirements: ContentRequirements & { contentMode: ContentMode } }, correlationId: string): CampaignRequirementsRow {
    return this.db.transaction(() => {
      const exists = this.db
        .select({ id: campaignRequirements.id })
        .from(campaignRequirements)
        .where(eq(campaignRequirements.campaignId, campaignId))
        .all();
      const now = nowIso();
      const values = {
        campaignId,
        contentMode: compiled.contentMode,
        contentModeConfidence: compiled.requirements.confidence,
        contentModeReasoning: compiled.modeReasoning,
        candidates: JSON.stringify(compiled.candidates ?? []),
        requirements: JSON.stringify(compiled.requirements),
        conflicts: JSON.stringify(compiled.conflicts),
        ambiguities: JSON.stringify(compiled.ambiguities),
        unknownFields: JSON.stringify(compiled.requirements.unknownRequirements),
        humanActionRequired: compiled.humanActionRequired,
        humanActionReason: compiled.humanActionReason,
        compiledBy: compiled.compiledBy,
        correlationId,
        updatedAt: now,
      };
      let id: string;
      if (exists.length > 0) {
        id = exists[0]!.id;
        this.db.update(campaignRequirements).set(values).where(eq(campaignRequirements.id, id)).run();
      } else {
        id = randomUUID();
        this.db.insert(campaignRequirements).values({ id, ...values, createdAt: now }).run();
      }
      // Replace evidence rows on recompile.
      this.db.delete(requirementEvidence).where(eq(requirementEvidence.campaignId, campaignId)).run();
      for (const e of compiled.evidence) {
        this.db
          .insert(requirementEvidence)
          .values({
            id: randomUUID(),
            campaignId,
            field: e.field,
            value: e.value,
            classification: e.classification,
            sourceText: e.sourceText,
            sourceReference: e.sourceReference,
            interpretation: e.interpretation,
            confidence: e.confidence,
            createdAt: now,
          })
          .run();
      }
      return this.getByCampaignId(campaignId)!;
    });
  }

  getByCampaignId(campaignId: string): CampaignRequirementsRow | null {
    const rows = this.db
      .select()
      .from(campaignRequirements)
      .where(eq(campaignRequirements.campaignId, campaignId))
      .all();
    return (rows[0] as CampaignRequirementsRow | undefined) ?? null;
  }

  getEvidence(campaignId: string): RequirementEvidenceRow[] {
    return this.db
      .select()
      .from(requirementEvidence)
      .where(eq(requirementEvidence.campaignId, campaignId))
      .orderBy(requirementEvidence.field)
      .all() as RequirementEvidenceRow[];
  }
}

/** Persist execution plans (upsert per campaign). */
export class ExecutionPlanRepo {
  constructor(private readonly db: DB) {}

  save(campaignId: string, plan: ExecutionPlan, correlationId: string): ExecutionPlanRow {
    return this.db.transaction(() => {
      const exists = this.db
        .select({ id: contentExecutionPlans.id })
        .from(contentExecutionPlans)
        .where(eq(contentExecutionPlans.campaignId, campaignId))
        .all();
      const now = nowIso();
      const values = {
        campaignId,
        contentMode: plan.contentMode,
        status: plan.status,
        workflow: JSON.stringify(plan.workflow),
        platforms: JSON.stringify(plan.platforms),
        requiredAssets: JSON.stringify(plan.requiredAssets),
        optionalAssets: JSON.stringify(plan.optionalAssets),
        generationRequired: plan.generationRequired,
        generationProvider: plan.generationProvider,
        generationProviderStatus: plan.generationProviderStatus,
        strategyRequired: plan.strategyRequired,
        editingRequired: plan.editingRequired,
        captionPlan: JSON.stringify(plan.captionPlan),
        hashtagPlan: JSON.stringify(plan.hashtagPlan),
        mentionPlan: JSON.stringify(plan.mentionPlan),
        ctaPlan: JSON.stringify(plan.ctaPlan),
        postingSchedule: plan.postingSchedule,
        submissionPlan: JSON.stringify(plan.submissionPlan),
        complianceRequirements: JSON.stringify(plan.complianceRequirements),
        humanActions: JSON.stringify(plan.humanActions),
        unknowns: JSON.stringify(plan.unknowns),
        confidence: plan.confidence,
        reasoning: plan.reasoning,
        correlationId,
        updatedAt: now,
      };
      let id: string;
      if (exists.length > 0) {
        id = exists[0]!.id;
        this.db.update(contentExecutionPlans).set(values).where(eq(contentExecutionPlans.id, id)).run();
      } else {
        id = randomUUID();
        this.db.insert(contentExecutionPlans).values({ id, ...values, createdAt: now }).run();
      }
      return this.getByCampaignId(campaignId)!;
    });
  }

  getByCampaignId(campaignId: string): ExecutionPlanRow | null {
    const rows = this.db
      .select()
      .from(contentExecutionPlans)
      .where(eq(contentExecutionPlans.campaignId, campaignId))
      .all();
    return (rows[0] as ExecutionPlanRow | undefined) ?? null;
  }

  /** Campaigns that need requirement compilation (no row yet, non-terminal). */
  campaignsMissingRequirements(activeCampaignIds: string[]): string[] {
    if (activeCampaignIds.length === 0) return [];
    const have = new Set(
      this.db
        .select({ campaignId: campaignRequirements.campaignId })
        .from(campaignRequirements)
        .all()
        .map((r) => r.campaignId),
    );
    return activeCampaignIds.filter((id) => !have.has(id));
  }

  /** ACTIVE plans whose campaign is in a content-producing state. */
  listActiveByCampaignIds(campaignIds: string[]): ExecutionPlanRow[] {
    if (campaignIds.length === 0) return [];
    const rows = this.db
      .select()
      .from(contentExecutionPlans)
      .all() as ExecutionPlanRow[];
    return rows.filter(
      (r) => campaignIds.includes(r.campaignId) && r.status === "ACTIVE",
    );
  }

  count(): number {
    return this.db.select({ id: contentExecutionPlans.id }).from(contentExecutionPlans).all().length;
  }
}

export function assertCampaignExists(db: DB, campaignId: string): void {
  const rows = db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, campaignId)).all();
  if (rows.length === 0) {
    throw new AppError({
      code: "DATABASE_ERROR",
      message: `Campaign not found: ${campaignId}`,
      source: "content-repo",
    });
  }
}

export { desc };
