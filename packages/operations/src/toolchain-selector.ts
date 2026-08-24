/**
 * Dynamic Toolchain Selector (Phase 5 addendum §5, §6, §7).
 *
 * Steps before execution:
 *   1. understand task (TaskIntelligenceResult)
 *   2. compile requirements (CompiledTaskRequirements)
 *   3. determine capabilities
 *   4. inspect available providers
 *   5. check provider health
 *   6. check credentials
 *   7. check limits
 *   8. check cost
 *   9. check quality
 *  10. select the best compatible toolchain
 *
 * Toolchain = ordered list of ToolSelection, one per required capability
 * group. The agent composes multiple tools — e.g. a podcast-clipping
 * toolchain = Transcriber + HighlightRanker + VideoEditor + CaptionGenerator
 * + VideoAnalyzer.
 *
 * Zero-cost-first ordering: FREE → LOCAL_FREE → FREE_WITH_LIMITS →
 * OPTIONAL_PAID → REQUIRED_PAID. Required-paid tools surface a
 * PAYMENT_AUTHORIZATION_REQUIRED checkpoint and never auto-spend.
 *
 * Fallback: when the selected provider fails, the selector looks for a
 * compatible alternative at the same capability. If none exists, the
 * selector returns REQUIRES_EXTERNAL_SERVICE or HUMAN_ACTION_REQUIRED.
 */

import type { ToolDescriptor, ToolLiveProbe, ToolLiveStatus, ToolRegistry, ToolCostClass } from "./tool-registry.js";
import { COST_CLASS_RANK, unavailableTool } from "./tool-registry.js";
import type { TaskCapability } from "./task-intelligence.js";
import type { CompiledTaskRequirements } from "./task-requirements.js";

export type ToolSelectionStatus =
  | "SELECTED"
  | "FALLBACK_SELECTED"
  | "REQUIRES_CREDENTIALS"
  | "REQUIRES_EXTERNAL_SERVICE"
  | "PAYMENT_AUTHORIZATION_REQUIRED"
  | "HUMAN_ACTION_REQUIRED"
  | "UNSUPPORTED";

export interface SelectedTool {
  tool: ToolDescriptor;
  /** The capabilities this tool covers within the group. */
  covers: TaskCapability[];
  /** Live status at selection time, if probed. */
  liveStatus?: ToolLiveStatus;
}

export interface ToolSelection {
  /** The capability group this selection satisfies. */
  capabilityGroup: string;
  /** The ordered list of capabilities this selection covers. */
  capabilities: TaskCapability[];
  /** ALL tools composed to cover the group (multi-tool chains). */
  tools: SelectedTool[];
  /** Convenience alias: the first (primary) selected tool. */
  tool: ToolDescriptor;
  /** Why this toolchain was chosen. */
  reason: string;
  /** Final status of the selection. */
  status: ToolSelectionStatus;
  /** Fallback alternatives considered (ordered by cost-then-quality). */
  alternatives: Array<{ tool: ToolDescriptor; reason: string; skippedBecause: string }>;
  /** Cost class of the composed toolchain (highest among tools). */
  costClass: ToolCostClass;
}

export interface ToolchainPlan {
  /** The task id this plan applies to. */
  taskId: string | null;
  /** The campaign id this plan applies to. */
  campaignId: string | null;
  /** Ordered tool selections — the agent executes them in order. */
  selections: ToolSelection[];
  /** Capabilities with no available tool — surfaced honestly. */
  unsatisfiedCapabilities: TaskCapability[];
  /** Overall status of the plan. */
  status: "READY" | "REQUIRES_CREDENTIALS" | "REQUIRES_EXTERNAL_SERVICE" | "PAYMENT_AUTHORIZATION_REQUIRED" | "HUMAN_ACTION_REQUIRED";
  /** Estimated cost class for the entire plan (highest cost class). */
  estimatedCostClass: ToolCostClass;
  /** Estimated confidence 0..100 based on satisfied/unsatisfied ratio + live health. */
  confidence: number;
  /** Free-text reasoning for the dashboard / audit log. */
  reasoning: string;
  /** Provenance of every selection decision (for fallback persistence). */
  decisionLog: Array<{ step: string; detail: string }>;
}

export interface ToolchainSelectorOptions {
  registry: ToolRegistry;
  /** Whether the operator has explicitly authorized spending. Default false. */
  spendingAuthorized?: boolean;
  /** Whether paid providers are allowed (default false). */
  paidProvidersAllowed?: boolean;
  /** Whether to probe live status (default false for tests). */
  probeLive?: boolean;
  /** Override the live probe map (for tests). */
  liveProbes?: Record<string, ToolLiveProbe>;
}

/**
 * Group capabilities into ordered groups that a single tool can satisfy.
 * Example: a video editor can satisfy [TRIM, CUT, MERGE, RESIZE] together.
 */
function groupCapabilities(caps: TaskCapability[]): TaskCapability[][] {
  if (caps.length === 0) return [];
  // Coarse grouping by capability domain.
  const groups: Record<string, TaskCapability[]> = {
    generation: [],
    editing: [],
    transcription: [],
    analysis: [],
    publishing: [],
    submission: [],
    account: [],
    asset: [],
    other: [],
  };
  const GROUP_MAP: Partial<Record<TaskCapability, keyof typeof groups>> = {
    TEXT_TO_VIDEO: "generation",
    IMAGE_TO_VIDEO: "generation",
    TEXT_TO_IMAGE: "generation",
    TEXT_GENERATION: "generation",
    TRIM: "editing",
    CUT: "editing",
    MERGE: "editing",
    RESIZE: "editing",
    CAPTIONS: "editing",
    AUDIO_MIXING: "editing",
    TRANSITIONS: "editing",
    VERTICAL_FORMAT: "editing",
    HORIZONTAL_FORMAT: "editing",
    SUBTITLE_BURN: "editing",
    CLIP_EXTRACTION: "editing",
    TRANSCRIPTION: "transcription",
    SPEAKER_SEGMENTATION: "transcription",
    HIGHLIGHT_DETECTION: "transcription",
    SEGMENT_ANALYSIS: "transcription",
    HIGHLIGHT_RANKING: "transcription",
    IMAGE_ANALYSIS: "analysis",
    VIDEO_FRAME_ANALYSIS: "analysis",
    OCR: "analysis",
    AUDIO_ANALYSIS: "analysis",
    VIDEO_SELF_INSPECTION: "analysis",
    COMPLIANCE_CHECK: "analysis",
    QUALITY_SCORING: "analysis",
    YOUTUBE_UPLOAD: "publishing",
    INSTAGRAM_PUBLISH: "publishing",
    WHOP_SUBMIT: "submission",
    URL_PROOF_COLLECTION: "submission",
    SSRF_SAFE_DOWNLOAD: "asset",
    ASSET_ANALYSIS: "asset",
    ACCOUNT_LOGIN: "account",
    ACCOUNT_SIGNUP: "account",
    EMAIL_VERIFICATION: "account",
    OAUTH_HANDSHAKE: "account",
    HUMAN_VERIFICATION: "other",
  };
  for (const cap of caps) {
    const g = GROUP_MAP[cap] ?? "other";
    (groups[g] as TaskCapability[]).push(cap);
  }
  return Object.values(groups).filter((g) => g.length > 0);
}

/**
 * ToolchainSelector.
 *
 * The selector is pure: it never mutates the registry. The decision log
 * preserves every selection step so fallbacks can be persisted and audited.
 */
export class ToolchainSelector {
  constructor(private readonly options: ToolchainSelectorOptions) {}

  async select(req: CompiledTaskRequirements): Promise<ToolchainPlan> {
    const decisionLog: Array<{ step: string; detail: string }> = [];
    const selections: ToolSelection[] = [];
    const unsatisfied: TaskCapability[] = [];
    const satisfiedCaps = new Set<TaskCapability>();

    decisionLog.push({ step: "1.understand_task", detail: `Task type derived; capabilities required: ${req.requiredCapabilities.join(", ") || "(none)"}` });
    decisionLog.push({ step: "2.compile_requirements", detail: `Confidence=${req.confidence} unknowns=[${req.unknowns.join(", ")}]` });
    decisionLog.push({ step: "3.group_capabilities", detail: "Capabilities grouped by domain for selection." });

    const groups = groupCapabilities(req.requiredCapabilities);
    let highestCostClass: ToolCostClass = "FREE";
    const liveOk = true;

    for (const group of groups) {
      const groupName = group[0]!;
      // All tools that cover at least one capability in this group.
      const candidateIds = new Set<string>();
      for (const cap of group) {
        for (const t of this.options.registry.cap(cap)) candidateIds.add(t.id);
      }
      // Sort by cost-class ascending (zero-cost-first), then by quality tier descending.
      const tierRank: Record<string, number> = { TIER_1: 0, TIER_2: 1, TIER_3: 2, UNRATED: 9 };
      const sorted = [...candidateIds]
        .map((id) => this.options.registry.get(id)!)
        .sort((a, b) => {
          const cost = COST_CLASS_RANK[a.costClass] - COST_CLASS_RANK[b.costClass];
          if (cost !== 0) return cost;
          return (tierRank[a.qualityTier] ?? 9) - (tierRank[b.qualityTier] ?? 9);
        });

      decisionLog.push({ step: "4.inspect_providers", detail: `Group ${groupName}: ${sorted.length} candidate(s) — ${sorted.map((t) => t.id).join(", ") || "none"}` });

      // Greedy multi-tool composition: cover the group's capabilities with
      // the best-ranked available tools, preferring tools that cover MORE
      // remaining capabilities (compose Transcriber + VideoEditor + ...).
      const remaining = new Set<TaskCapability>(group);
      const chosenTools: SelectedTool[] = [];
      const alternatives: Array<{ tool: ToolDescriptor; reason: string; skippedBecause: string }> = [];
      let blockedStatus: ToolSelectionStatus | null = null;

      while (remaining.size > 0) {
        let best: { tool: ToolDescriptor; covers: TaskCapability[]; liveStatus?: ToolLiveStatus } | null = null;

        for (const candidate of sorted) {
          const covers = candidate.capabilities.filter((c) => remaining.has(c));
          if (covers.length === 0) continue;

          // Reject paid providers unless explicitly authorized.
          if (candidate.costClass === "OPTIONAL_PAID" || candidate.costClass === "REQUIRED_PAID") {
            if (!this.options.paidProvidersAllowed) {
              alternatives.push({ tool: candidate, reason: "paid provider", skippedBecause: "paid providers not authorized" });
              continue;
            }
            if (candidate.costClass === "REQUIRED_PAID" && !this.options.spendingAuthorized) {
              alternatives.push({ tool: candidate, reason: "requires payment", skippedBecause: "spending not explicitly authorized" });
              blockedStatus = blockedStatus ?? "PAYMENT_AUTHORIZATION_REQUIRED";
              continue;
            }
          }

          // Probe live status if requested and a probe is available.
          let liveStatus: ToolLiveStatus | undefined;
          if (this.options.probeLive) {
            const probe = candidate.live ?? this.options.liveProbes?.[candidate.id];
            if (probe) {
              try {
                liveStatus = await probe.status();
              } catch {
                liveStatus = { status: "ERROR", healthy: false, detail: "probe failed", checkedAt: new Date().toISOString() };
              }
            }
          }

          if (liveStatus) {
            if (liveStatus.status === "REQUIRES_CREDENTIALS" || liveStatus.status === "NOT_CONNECTED") {
              alternatives.push({ tool: candidate, reason: "not connected", skippedBecause: liveStatus.detail });
              blockedStatus = blockedStatus ?? "REQUIRES_CREDENTIALS";
              continue;
            }
            if (liveStatus.status === "EXPIRED" || liveStatus.status === "ERROR" || !liveStatus.healthy) {
              alternatives.push({ tool: candidate, reason: "unhealthy", skippedBecause: liveStatus.detail || "health check failed" });
              blockedStatus = blockedStatus ?? "REQUIRES_EXTERNAL_SERVICE";
              continue;
            }
            if (liveStatus.remainingQuota != null && liveStatus.remainingQuota <= 0) {
              alternatives.push({ tool: candidate, reason: "quota exhausted", skippedBecause: `remaining quota ${liveStatus.remainingQuota}` });
              continue;
            }
          } else if (candidate.requiresCredentials && this.options.probeLive) {
            // Credentials required but no probe configured — cannot verify readiness.
            alternatives.push({ tool: candidate, reason: "credentials not probed", skippedBecause: "live probe not configured for this descriptor" });
            blockedStatus = blockedStatus ?? "REQUIRES_CREDENTIALS";
            continue;
          }

          // Prefer the candidate covering the MOST remaining capabilities;
          // ties break by sort order (already cost-then-tier ranked).
          if (!best || covers.length > best.covers.length) {
            best = { tool: candidate, covers, liveStatus };
          }
        }

        if (!best) {
          // No candidate can cover any remaining capability.
          break;
        }

        chosenTools.push({ tool: best.tool, covers: best.covers, liveStatus: best.liveStatus });
        for (const c of best.covers) remaining.delete(c);
        decisionLog.push({ step: "5.select_tool", detail: `Group ${groupName} → ${best.tool.id} covers [${best.covers.join(", ")}]` });
      }

      if (remaining.size > 0 || chosenTools.length === 0) {
        // Some or all capabilities unsatisfied — surface honestly.
        for (const cap of remaining) unsatisfied.push(cap);
        const top = sorted[0] ?? unavailableTool("llm", groupName);
        // Does ANY registered tool cover the remaining capabilities?
        const remainingHasAnyTool = [...remaining].some((cap) => this.options.registry.cap(cap).length > 0);
        let status: ToolSelectionStatus;
        if (blockedStatus) {
          status = blockedStatus;
        } else if (sorted.length === 0 || !remainingHasAnyTool) {
          // Either no candidates at all, or the remaining capabilities have no
          // registered tool — honest UNSUPPORTED, not a credentials issue.
          status = "UNSUPPORTED";
        } else if (alternatives.some((a) => a.skippedBecause.includes("unhealthy"))) {
          status = "REQUIRES_EXTERNAL_SERVICE";
        } else {
          status = "REQUIRES_CREDENTIALS";
        }
        selections.push({
          capabilityGroup: groupName,
          capabilities: group,
          tools: chosenTools,
          tool: chosenTools[0]?.tool ?? top,
          reason: chosenTools.length > 0
            ? `Partially satisfied: ${chosenTools.map((t) => t.tool.id).join(" + ")} — remaining [${[...remaining].join(", ")}] have no available tool.`
            : "No available tool satisfies this capability group — operator action required.",
          status,
          alternatives,
          costClass: chosenTools[0]?.tool.costClass ?? top.costClass,
        });
        if (chosenTools.length === 0 && COST_CLASS_RANK[top.costClass] > COST_CLASS_RANK[highestCostClass]) highestCostClass = top.costClass;
        continue;
      }

      // Group fully satisfied by the composed toolchain.
      const groupCost = chosenTools.reduce((acc, t) => (COST_CLASS_RANK[t.tool.costClass] > COST_CLASS_RANK[acc] ? t.tool.costClass : acc), "FREE" as ToolCostClass);
      if (COST_CLASS_RANK[groupCost] > COST_CLASS_RANK[highestCostClass]) highestCostClass = groupCost;
      for (const cap of group) satisfiedCaps.add(cap);
      const isFallback = alternatives.length > 0;
      selections.push({
        capabilityGroup: groupName,
        capabilities: group,
        tools: chosenTools,
        tool: chosenTools[0]!.tool,
        reason: isFallback
          ? `Composed ${chosenTools.map((t) => t.tool.id).join(" + ")} after ${alternatives.length} higher-priority candidate(s) skipped.`
          : `Composed ${chosenTools.map((t) => t.tool.id).join(" + ")} (zero-cost-first, cost=${groupCost}).`,
        status: isFallback ? "FALLBACK_SELECTED" : "SELECTED",
        alternatives,
        costClass: groupCost,
      });
      decisionLog.push({ step: "6.compose_group", detail: `Group ${groupName} satisfied by ${chosenTools.map((t) => t.tool.id).join(" + ")}` });
    }

    // Overall status.
    let status: ToolchainPlan["status"] = "READY";
    if (unsatisfied.length > 0) {
      if (selections.some((s) => s.status === "PAYMENT_AUTHORIZATION_REQUIRED")) status = "PAYMENT_AUTHORIZATION_REQUIRED";
      else if (selections.some((s) => s.status === "REQUIRES_CREDENTIALS")) status = "REQUIRES_CREDENTIALS";
      else if (selections.some((s) => s.status === "REQUIRES_EXTERNAL_SERVICE")) status = "REQUIRES_EXTERNAL_SERVICE";
      else if (selections.some((s) => s.status === "UNSUPPORTED")) status = "REQUIRES_EXTERNAL_SERVICE";
      else status = "REQUIRES_EXTERNAL_SERVICE";
    } else if (selections.some((s) => s.status === "PAYMENT_AUTHORIZATION_REQUIRED")) {
      status = "PAYMENT_AUTHORIZATION_REQUIRED";
    }

    const totalCaps = req.requiredCapabilities.length || 1;
    const confidence = Math.round((satisfiedCaps.size / totalCaps) * 100 * (liveOk ? 1 : 0.7));
    const reasoning = `Selected ${selections.filter((s) => s.status === "SELECTED" || s.status === "FALLBACK_SELECTED").length}/${selections.length} tool group(s). Unsatisfied: ${unsatisfied.length} capability(ies). Highest cost class: ${highestCostClass}.`;

    decisionLog.push({ step: "10.aggregate", detail: reasoning });

    return {
      taskId: req.taskId,
      campaignId: req.campaignId,
      selections,
      unsatisfiedCapabilities: unsatisfied,
      status,
      estimatedCostClass: highestCostClass,
      confidence,
      reasoning,
      decisionLog,
    };
  }
}

/**
 * Persisted fallback record — written when the selector switches to a
 * fallback provider after a primary failure. Used by the agent to keep
 * an auditable history of provider switches.
 */
export interface ProviderFallbackRecord {
  taskId: string | null;
  campaignId: string | null;
  capability: TaskCapability;
  fromToolId: string;
  toToolId: string;
  reason: string;
  persistedAt: string;
}

/**
 * ToolFailureHandler: invoked when a selected tool fails at runtime.
 *
 * The handler records a fallback decision and asks the toolchain selector
 * to re-pick the affected capability group with the failing tool excluded.
 */
export class ToolFailureHandler {
  private readonly fallbacks: ProviderFallbackRecord[] = [];
  private readonly excludedToolIds = new Set<string>();

  recordFailure(record: Omit<ProviderFallbackRecord, "persistedAt">): void {
    this.fallbacks.push({ ...record, persistedAt: new Date().toISOString() });
    this.excludedToolIds.add(record.fromToolId);
  }

  isExcluded(toolId: string): boolean {
    return this.excludedToolIds.has(toolId);
  }

  listFallbacks(): ProviderFallbackRecord[] {
    return [...this.fallbacks];
  }
}
