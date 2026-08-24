/**
 * @amolos/submission — Phase 6: Autonomous Campaign Submission + Proof
 * Verification + Reward Tracking + Rejection Recovery + Campaign Completion.
 *
 * Layered ON TOP of Phases 1–5. Never fabricates submissions, URLs,
 * screenshots, reward status, approval status, or payment status.
 */

// §3, §4, §17
export {
  DeadlineEngine,
  DEADLINE_THRESHOLDS,
  SubmissionRequirementCompiler,
  type CompiledSubmissionRequirements,
  type DeadlineAssessment,
  type DeadlineRisk,
  type SubmissionEvidenceField,
  type SubmissionMode,
  type SubmissionRequirementInput,
} from "./requirements.js";

// §5–§8
export {
  ProofEngine,
  type Hasher,
  type ProofCollectionResult,
  type ProofRecord,
  type ProofRequirementItem,
  type ProofSource,
  type ProofSourceData,
  type ProofType,
  type ProofVerificationStatus,
} from "./proof.js";

// §9–§12
export {
  InMemorySubmissionIdempotency,
  SubmissionStateMachine,
  SUBMISSION_STATES,
  SUBMISSION_TERMINAL_STATES,
  SUBMISSION_TRANSITIONS,
  buildSubmissionPackage,
  canonicalJson,
  idempotencyDecision,
  isLegalSubmissionTransition,
  submissionHash,
  validateBeforeSubmission,
  type BuildPackageInput,
  type IdempotencyRecord,
  type PreSubmissionValidation,
  type PreSubmissionVerdict,
  type SubmissionHistoryRecord,
  type SubmissionIdempotencyStore,
  type SubmissionPackage,
  type SubmissionState,
} from "./package.js";

// §13, §40, §41
export {
  MockSubmissionProvider,
  WhopSubmissionProvider,
  externalToSubmissionState,
  normalizeExternalStatus,
  type ExternalSubmissionStatus,
  type SubmissionProvider,
  type SubmissionStatusCheck,
  type SubmissionSubmitResult,
} from "./external.js";
export type { ProviderHealth, ProviderInfo, ProviderStatus, CostClass } from "./types-shim.js";

// §14–§16
export {
  MAX_RESUBMISSION_ATTEMPTS,
  classifyRejection,
  resubmissionDecision,
  type RejectionAnalysis,
  type RejectionCategory,
  type RemediationPlan,
} from "./rejection.js";

// §20–§23
export {
  REWARD_STATES,
  REWARD_TRANSITIONS,
  computeRewardEconomics,
  isLegalRewardTransition,
  mapExternalRewardSignal,
  reconcileReward,
  type RewardEconomics,
  type RewardEvent,
  type RewardReconciliation,
  type RewardRecord,
  type RewardState,
} from "./reward.js";

// §24–§27
export {
  CampaignCompletionEngine,
  selectReplacementCampaign,
  type CompletionCondition,
  type CompletionConditionStatus,
  type CompletionEvaluation,
  type CompletionInput,
  type ReplacementCandidate,
  type ReplacementDecision,
} from "./completion.js";

// §28–§30
export {
  buildCampaignPostmortem,
  computeSourceReliability,
  extractCampaignLearning,
  type CampaignLearningEntry,
  type CampaignPostmortemData,
  type SourceReliabilityStats,
} from "./postmortem.js";

// §35
export {
  NotificationEngine,
  notificationDedupKey,
  type CreateNotificationInput,
  type Notification,
  type NotificationKind,
} from "./notifications.js";
