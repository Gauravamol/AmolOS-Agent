import type { ContentMode, ContentRequirements } from "./modes.js";
import { MODE_WORKFLOWS } from "./modes.js";

/**
 * Execution plan model (§9). The plan tells the rest of the system exactly
 * HOW this campaign will be executed — and, critically, whether any content
 * generation is needed AT ALL.
 */
export interface PlanAssetRequirement {
  /** CAMPAIGN_PROVIDED | CREATOR_PRODUCED | AI_GENERATED | EXISTING_MATERIAL */
  type: "CAMPAIGN_PROVIDED" | "CREATOR_PRODUCED" | "AI_GENERATED" | "EXISTING_MATERIAL";
  description: string;
  /** Where the asset comes from / must be produced. */
  source: string | null;
  optional: boolean;
}

export interface ExecutionPlan {
  campaignId: string;
  contentMode: ContentMode;
  status: "ACTIVE" | "HUMAN_ACTION_REQUIRED" | "RULE_CONFLICT";
  workflow: readonly string[];
  platforms: string[];
  requiredAssets: PlanAssetRequirement[];
  optionalAssets: PlanAssetRequirement[];
  /** AI generation needed to fulfil the plan. */
  generationRequired: boolean;
  /** Provider status: null until Phase 4 wires real providers. */
  generationProvider: string | null;
  generationProviderStatus: "NOT_APPLICABLE" | "REQUIRES_EXTERNAL_SERVICE" | "PLANNED";
  strategyRequired: boolean;
  editingRequired: boolean;
  captionPlan: string[];
  hashtagPlan: string[];
  mentionPlan: string[];
  ctaPlan: string[];
  postingSchedule: string | null;
  submissionPlan: string[];
  complianceRequirements: string[];
  humanActions: string[];
  unknowns: string[];
  confidence: number;
  reasoning: string;
}

export interface PlanInput {
  campaignId: string;
  mode: ContentMode;
  modeReasoning: string;
  modeConfidence: number;
  requirements: ContentRequirements;
  humanActionRequired: boolean;
  humanActionReason: string | null;
  hasHighSeverityConflict: boolean;
  /** Campaign source URL for supplied-asset discovery notes. */
  sourceUrl: string | null;
}

export class ExecutionPlanBuilder {
  build(input: PlanInput): ExecutionPlan {
    const { mode, requirements: r } = input;
    const plan: ExecutionPlan = {
      campaignId: input.campaignId,
      contentMode: mode,
      status: "ACTIVE",
      workflow: MODE_WORKFLOWS[mode],
      platforms: [...r.platforms],
      requiredAssets: [],
      optionalAssets: [],
      generationRequired: false,
      generationProvider: null,
      generationProviderStatus: "NOT_APPLICABLE",
      strategyRequired: false,
      editingRequired: r.editingRequired === true,
      captionPlan: [...r.captionRequirements],
      hashtagPlan: [...r.requiredHashtags],
      mentionPlan: [...r.requiredMentions],
      ctaPlan: [...r.ctaRequirements],
      postingSchedule: r.frequency,
      submissionPlan: [...r.submissionRequirements],
      complianceRequirements: [],
      humanActions: [],
      unknowns: [...r.unknownRequirements],
      confidence: input.modeConfidence,
      reasoning: input.modeReasoning,
    };

    // Common compliance requirements derived from the compiled requirements.
    if (r.requiredHashtags.length > 0) {
      plan.complianceRequirements.push(`Required hashtags: ${r.requiredHashtags.join(" ")}`);
    }
    if (r.requiredMentions.length > 0) {
      plan.complianceRequirements.push(`Required mentions: ${r.requiredMentions.join(" ")}`);
    }
    if (r.forbiddenContent.length > 0) {
      plan.complianceRequirements.push(`Forbidden: ${r.forbiddenContent.join(" | ")}`);
    }
    if (r.deadline) {
      plan.complianceRequirements.push(`Deadline: ${r.deadline}`);
    }

    switch (mode) {
      case "PROVIDED_CONTENT": {
        plan.requiredAssets.push({
          type: "CAMPAIGN_PROVIDED",
          description: "Campaign-supplied approved assets",
          source: input.sourceUrl ?? "asset discovery required (campaign source page)",
          optional: false,
        });
        plan.generationRequired = false;
        plan.strategyRequired = false;
        plan.humanActions.push(
          "Verify and import the campaign-supplied assets (Phase 4 asset pipeline); do NOT generate or modify them" +
            (r.editingAllowed === false ? " (editing is prohibited)" : "") +
            ".",
        );
        plan.reasoning += " No content generation will be requested: the campaign supplies everything that must be published.";
        break;
      }
      case "ORIGINAL_CONTENT": {
        plan.requiredAssets.push({
          type: "CREATOR_PRODUCED",
          description: "Original creator content (concept, script, production)",
          source: "creator production (AI assistance optional)",
          optional: false,
        });
        plan.strategyRequired = true;
        plan.generationRequired = false;
        if (r.aiAllowed === true) {
          plan.optionalAssets.push({
            type: "AI_GENERATED",
            description: "AI-assisted elements (permitted, not required)",
            source: "AI generation providers (Phase 4)",
            optional: true,
          });
        }
        plan.reasoning +=
          " Original content requires a content strategy and concept before production; AI generation is only an option if explicitly permitted.";
        break;
      }
      case "AI_GENERATED_CONTENT": {
        plan.requiredAssets.push({
          type: "AI_GENERATED",
          description: "AI-generated content required by the campaign",
          source: "AI generation providers (Phase 4 pipeline)",
          optional: false,
        });
        plan.generationRequired = true;
        plan.generationProvider = null;
        plan.generationProviderStatus = "REQUIRES_EXTERNAL_SERVICE";
        plan.strategyRequired = true;
        plan.humanActions.push(
          "AI generation provider configuration is required before the generation job can run (Phase 4 asset pipeline).",
        );
        plan.reasoning +=
          " The campaign explicitly requires AI-generated content: concept, prompt and generation planning run in Phase 3; the actual generation is executed by the Phase 4 provider pipeline.";
        break;
      }
      case "HYBRID": {
        plan.requiredAssets.push({
          type: "CAMPAIGN_PROVIDED",
          description: "Campaign-supplied assets that must be used",
          source: input.sourceUrl ?? "asset discovery required (campaign source page)",
          optional: false,
        });
        plan.requiredAssets.push(
          r.aiRequired === true
            ? {
                type: "AI_GENERATED",
                description: "AI-generated additions required by the campaign",
                source: "AI generation providers (Phase 4)",
                optional: false,
              }
            : {
                type: "CREATOR_PRODUCED",
                description: "Creator-produced additions (narration/commentary/intro)",
                source: "creator production",
                optional: false,
              },
        );
        plan.generationRequired = r.aiRequired === true;
        plan.generationProviderStatus = r.aiRequired === true ? "REQUIRES_EXTERNAL_SERVICE" : "NOT_APPLICABLE";
        plan.strategyRequired = true;
        plan.humanActions.push(
          "Verify supplied assets AND plan the creator additions — both asset tracks must survive to the final content.",
        );
        plan.reasoning +=
          " Hybrid: supplied assets and creator/AI material must be combined; provenance must be tracked for BOTH asset tracks.";
        break;
      }
      case "REPOST_WITH_REQUIREMENTS": {
        plan.requiredAssets.push({
          type: "EXISTING_MATERIAL",
          description: "Existing campaign material to be reposted",
          source: input.sourceUrl ?? "campaign page",
          optional: false,
        });
        plan.generationRequired = false;
        plan.strategyRequired = false;
        plan.complianceRequirements.push("Repost permission is explicitly granted by the campaign rules");
        plan.reasoning +=
          " Reposting is explicitly permitted: apply the required metadata/modifications and run compliance; no new content is generated.";
        break;
      }
      case "NO_CONTENT_REQUIRED": {
        plan.generationRequired = false;
        plan.strategyRequired = false;
        plan.reasoning +=
          " Action-only campaign: no content will be created, imported or generated. Only the required non-content action and its proof are planned.";
        break;
      }
      case "UNKNOWN": {
        plan.status = input.hasHighSeverityConflict ? "RULE_CONFLICT" : "HUMAN_ACTION_REQUIRED";
        plan.generationRequired = false;
        plan.strategyRequired = false;
        plan.humanActions.push(
          input.humanActionReason ??
            "Campaign requirements are ambiguous — clarify with the campaign operator before any execution.",
        );
        plan.reasoning +=
          " The agent will not plan content work until the required workflow is clarified by a human.";
        break;
      }
    }

    // AI prohibition hard guarantee (§46 AI Prohibition test).
    if (r.aiAllowed === false && plan.generationRequired) {
      // Should be unreachable for consistent inputs — defensive double-check.
      plan.generationRequired = false;
      plan.generationProviderStatus = "NOT_APPLICABLE";
      plan.status = "RULE_CONFLICT";
      plan.humanActions.push("AI generation was requested by one rule but prohibited by another — conflict requires human resolution.");
    }
    if (r.aiAllowed === false) {
      plan.complianceRequirements.push("AI-generated content is PROHIBITED by campaign rules");
    }

    return plan;
  }
}
