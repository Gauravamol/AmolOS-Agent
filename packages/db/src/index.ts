export * from "./schema.js";
export { openDatabase, nowIso, type DB, type DbHandle } from "./client.js";
export { ensureDatabase, type EnsureDatabaseOptions } from "./bootstrap.js";
export { createStateMachineStore } from "./state-machine-store.js";
export { TaskRepository, type TaskRow, type NewTask } from "./task-repo.js";
export { ObservabilityRepo } from "./observability.js";
export { UserRepo, OAuthConnectionRepo, type UserRow } from "./users.js";
export {
  AutopilotRepo,
  AUTOPILOT_RUN_STATES,
  AUTOPILOT_LESSON_CATEGORIES,
  type AutopilotRunRow,
  type AutopilotRunState,
  type AutopilotLessonRow,
  type AutopilotLessonCategory,
} from "./autopilot.js";
export { DiscoveryRepo, type DiscoverySourceRow, type ScanSummary } from "./discovery.js";
export {
  BrowserSessionRepo,
  BROWSER_SESSION_STATUSES,
  type BrowserSessionRow,
  type BrowserSessionStatus,
} from "./browser-sessions.js";
export { CampaignRepository, type CampaignRow, type NewCampaignInput } from "./campaigns.js";
export {
  IntelligenceRepo,
  type RuleRow,
  type ScoreRow,
  type DecisionRow,
  type NewRuleInput,
  type NewScoreInput,
  type NewDecisionInput,
} from "./intelligence.js";
export {
  SettingsRepo,
  SETTING_KEYS,
  SETTING_DEFAULTS,
  type SettingRow,
} from "./settings.js";
export {
  RequirementsRepo,
  ExecutionPlanRepo,
  type CampaignRequirementsRow,
  type RequirementEvidenceRow,
  type ExecutionPlanRow,
} from "./requirements.js";
export {
  ContentRepo,
  type ContentStrategyRow,
  type CalendarItemRow,
  type ContentIdeaRow,
  type ContentAssetRow,
  type ComplianceCheckRow,
  type SaveStrategyInput,
} from "./content.js";
export {
  AudienceRepo,
  LlmExecutionRepo,
  type AudienceInsightRow,
  type LlmExecutionRow,
  type LlmExecutionRecord,
} from "./observability-content.js";
export {
  ResearchRepo,
  SelfEvaluationRepo,
  LearningRepo,
  type ResearchReportRow,
  type SelfEvaluationRow,
  type PostmortemRow,
  type LearningHypothesisRow,
} from "./research.js";
export {
  PlatformPostRepo,
  AnalyticsRepo,
  type PlatformPostRow,
  type AnalyticsSnapshotRow,
} from "./publishing.js";
export {
  CampaignTaskRepo,
  ToolchainPlanRepo,
  HumanCheckpointRepo,
  MonetizationRepo,
  EmailClassificationRepo,
  type CampaignTaskRow,
  type ToolchainPlanRow,
  type HumanCheckpointRow,
  type MonetizationAssessmentRow,
  type EmailClassificationRow,
} from "./operations.js";
export {
  CredentialRepo,
  type CredentialRow,
  type CredentialEventRow,
} from "./credentials.js";
export {
  CampaignSubmissionRepo,
  SubmissionProofRepo,
  RejectionAnalysisRepo,
  CampaignRewardRepo,
  CampaignCompletionRepo,
  CampaignPostmortemRepo,
  SourceReliabilityRepo,
  NotificationRepo,
  type CampaignSubmissionRow,
  type SubmissionProofRow,
  type CampaignRewardRow,
} from "./submission.js";

/** Convenience container wiring all repositories to one database handle. */
import type { DbHandle } from "./client.js";
import { TaskRepository } from "./task-repo.js";
import { ObservabilityRepo } from "./observability.js";
import { UserRepo, OAuthConnectionRepo } from "./users.js";
import { CampaignRepository } from "./campaigns.js";
import { IntelligenceRepo } from "./intelligence.js";
import { SettingsRepo } from "./settings.js";
import { RequirementsRepo, ExecutionPlanRepo } from "./requirements.js";
import { ContentRepo } from "./content.js";
import { AudienceRepo, LlmExecutionRepo } from "./observability-content.js";
import { ResearchRepo, SelfEvaluationRepo, LearningRepo } from "./research.js";
import { PlatformPostRepo, AnalyticsRepo } from "./publishing.js";
import { CampaignTaskRepo, ToolchainPlanRepo, HumanCheckpointRepo, MonetizationRepo, EmailClassificationRepo } from "./operations.js";
import { CampaignSubmissionRepo, SubmissionProofRepo, RejectionAnalysisRepo, CampaignRewardRepo, CampaignCompletionRepo, CampaignPostmortemRepo, SourceReliabilityRepo, NotificationRepo } from "./submission.js";
import { CredentialRepo } from "./credentials.js";
import { AutopilotRepo } from "./autopilot.js";
import { DiscoveryRepo } from "./discovery.js";
import { BrowserSessionRepo } from "./browser-sessions.js";
import { StateMachineService } from "@amolos/core";
import { createStateMachineStore } from "./state-machine-store.js";

export interface Repos {
  handle: DbHandle;
  tasks: TaskRepository;
  events: ObservabilityRepo;
  users: UserRepo;
  oauth: OAuthConnectionRepo;
  campaigns: CampaignRepository;
  stateMachine: StateMachineService;
  intelligence: IntelligenceRepo;
  settings: SettingsRepo;
  requirements: RequirementsRepo;
  executionPlans: ExecutionPlanRepo;
  content: ContentRepo;
  audience: AudienceRepo;
  llmExecutions: LlmExecutionRepo;
  research: ResearchRepo;
  selfEvaluations: SelfEvaluationRepo;
  learning: LearningRepo;
  platformPosts: PlatformPostRepo;
  analytics: AnalyticsRepo;
  campaignTasks: CampaignTaskRepo;
  toolchainPlans: ToolchainPlanRepo;
  humanCheckpoints: HumanCheckpointRepo;
  monetization: MonetizationRepo;
  emailClassifications: EmailClassificationRepo;
  submissions: CampaignSubmissionRepo;
  submissionProofs: SubmissionProofRepo;
  rejectionAnalyses: RejectionAnalysisRepo;
  rewards: CampaignRewardRepo;
  completions: CampaignCompletionRepo;
  campaignPostmortems: CampaignPostmortemRepo;
  sourceReliability: SourceReliabilityRepo;
  notifications: NotificationRepo;
  credentials: CredentialRepo;
  autopilot: AutopilotRepo;
  discovery: DiscoveryRepo;
  browserSessions: BrowserSessionRepo;
}

export function createRepos(handle: DbHandle): Repos {
  const events = new ObservabilityRepo(handle.db);
  const tasks = new TaskRepository(handle);
  return {
    handle,
    tasks,
    events,
    users: new UserRepo(handle.db),
    oauth: new OAuthConnectionRepo(handle.db),
    campaigns: new CampaignRepository(handle.db, tasks, events),
    stateMachine: new StateMachineService(createStateMachineStore(handle.db)),
    intelligence: new IntelligenceRepo(handle.db),
    settings: new SettingsRepo(handle.db),
    requirements: new RequirementsRepo(handle.db),
    executionPlans: new ExecutionPlanRepo(handle.db),
    content: new ContentRepo(handle.db),
    audience: new AudienceRepo(handle.db),
    llmExecutions: new LlmExecutionRepo(handle.db),
    research: new ResearchRepo(handle.db),
    selfEvaluations: new SelfEvaluationRepo(handle.db),
    learning: new LearningRepo(handle.db),
    platformPosts: new PlatformPostRepo(handle.db),
    analytics: new AnalyticsRepo(handle.db),
    campaignTasks: new CampaignTaskRepo(handle.db),
    toolchainPlans: new ToolchainPlanRepo(handle.db),
    humanCheckpoints: new HumanCheckpointRepo(handle.db),
    monetization: new MonetizationRepo(handle.db),
    emailClassifications: new EmailClassificationRepo(handle.db),
    submissions: new CampaignSubmissionRepo(handle.db),
    submissionProofs: new SubmissionProofRepo(handle.db),
    rejectionAnalyses: new RejectionAnalysisRepo(handle.db),
    rewards: new CampaignRewardRepo(handle.db),
    completions: new CampaignCompletionRepo(handle.db),
    campaignPostmortems: new CampaignPostmortemRepo(handle.db),
    sourceReliability: new SourceReliabilityRepo(handle.db),
    notifications: new NotificationRepo(handle.db),
    credentials: new CredentialRepo(handle.db),
    autopilot: new AutopilotRepo(handle.db),
    discovery: new DiscoveryRepo(handle.db),
    browserSessions: new BrowserSessionRepo(handle.db),
  };
}
