/**
 * @amolos/operations — Phase 5 addendum: open-ended task intelligence,
 * dynamic toolchain, podcast clipping, account/email/payment intelligence,
 * monetization intelligence, human escalation, payment safety, live
 * verification, content provenance.
 *
 * This package layers ABOVE the existing Phase 5 base (publishing,
 * analytics, video inspection, SSRF). It does NOT replace it.
 */

// Live verification + provenance
export {
  LIVE_VERIFICATION_MATRIX,
  LIVE_VERIFICATION_ORDER,
  lookupLiveVerification,
  liveVerificationSummary,
  type LiveVerificationRecord,
  type LiveVerificationStatus,
} from "./live-verification.js";

export {
  emptyProvenance,
  deriveProvenance,
  validateProvenance,
  type ContentProvenance,
  type ProvenanceType,
} from "./provenance.js";

// Task intelligence + requirement compiler
export {
  TASK_CAPABILITY_FINGERPRINTS,
  TaskIntelligenceEngine,
  type TaskCapability,
  type TaskEvidence,
  type TaskEvidenceTag,
  type TaskIntelligenceInput,
  type TaskIntelligenceResult,
  type TaskType,
} from "./task-intelligence.js";

export {
  TaskRequirementCompiler,
  type CompiledTaskRequirements,
  type EvidenceField,
  type TaskRequirementCompilerInput,
} from "./task-requirements.js";

// Dynamic tool registry + toolchain selector
export {
  COST_CLASS_RANK,
  ToolRegistry,
  buildDefaultToolRegistry,
  unavailableTool,
  type ToolCategory,
  type ToolConnectionStatus,
  type ToolCostClass,
  type ToolDescriptor,
  type ToolLiveProbe,
  type ToolLiveStatus,
} from "./tool-registry.js";

export {
  ToolchainSelector,
  ToolFailureHandler,
  type ProviderFallbackRecord,
  type SelectedTool,
  type ToolSelection,
  type ToolSelectionStatus,
  type ToolchainPlan,
  type ToolchainSelectorOptions,
} from "./toolchain-selector.js";

// Podcast clipping
export {
  PodcastClippingPipeline,
  type PodcastClip,
  type PodcastClippingInput,
  type PodcastExecPort,
  type PodcastSegment,
  type PodcastSegmentSignals,
  type PodcastTranscriberPort,
} from "./podcast-clipping.js";

// Account requirements + safety
export {
  AccountCreationSafety,
  AccountRequirementAnalyzer,
  type AccountCheckpoint,
  type AccountRequirementEvidence,
  type AccountRequirementInput,
  type AccountRequirementResult,
} from "./account-requirements.js";

// Email intelligence
export {
  EmailIdentityProvisioning,
  EmailIntelligenceEngine,
  type ClassifiedEmail,
  type EmailClass,
  type EmailIntelligenceInput,
  type NewEmailIdentityRequest,
} from "./email-intelligence.js";

// Monetization
export {
  MonetizationIntelligenceEngine,
  rankByEvPerHour,
  type MonetizationAssessment,
  type MonetizationInput,
  type MonetizationObjective,
} from "./monetization.js";

// Human escalation + pause/resume
export {
  HumanEscalationEngine,
  ResumeGuard,
  type EscalationReason,
  type EscalationRequest,
  type HumanCheckpoint,
} from "./human-escalation.js";

// Payment safety
export {
  PaymentSafety,
  type PaymentDecision,
  type PaymentDecisionResult,
  type PaymentRequest,
  type PaymentSafetyConfig,
} from "./payment-safety.js";

// Autonomy governor (system completion)
export {
  AutonomyGovernor,
  AUTO_JOIN_TRUST_FLOOR,
  AUTO_JOIN_TOTAL_FLOOR,
  AUTONOMY_LEVELS,
  autonomyLevelName,
  loadAutonomyLevel,
  type AutonomyAction,
  type AutonomyContext,
  type AutonomyDecision,
  type AutonomyVerdict,
} from "./autonomy.js";

// Audience insight aggregation (system completion)
export {
  aggregateAudienceInsight,
  type AudienceInsightResult,
  type SnapshotMetric,
} from "./audience-insights.js";

// Autopilot conductor (Phase 8): one-click end-to-end runs
export {
  AUTOPILOT_STAGES,
  AutopilotConductor,
  type AutopilotStageKey,
  type AutopilotStageStatus,
  type AutopilotStageRecord,
  type AutopilotContext,
  type AutopilotRunResult,
} from "./autopilot.js";

// Automated campaign discovery (Phase 9): agent finds campaigns itself
export {
  CampaignDiscoveryService,
  extractAnchors,
  extractMeta,
  extractText,
  extractJsonListing,
  parseRobots,
  robotsAllows,
  rewardSignalScore,
  detectPlatforms,
  detectCpmUsd,
  PUBLISHABLE_PLATFORMS,
  publishPlatformOrder,
  type AnchorLink,
  type LlmEnrichment,
  type DiscoveryCandidate,
  type SourceScanResult,
  type ScanAllResult,
  type DiscoveryDeps,
} from "./discovery.js";
