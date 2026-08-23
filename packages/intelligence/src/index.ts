export {
  RuleExtractionEngine,
  RULE_KEYS,
  type RuleKey,
  type ExtractedRule,
  type RuleExtractionInput,
} from "./rules.js";
export {
  ScoringService,
  TrustEngine,
  EconomicEngine,
  EffortEngine,
  RiskEngine,
  AudienceFitEngine,
  DEFAULT_THRESHOLDS,
  type CampaignScoreResult,
  type ScoredDimension,
  type ScoringInput,
  type ScoringThresholds,
} from "./scoring.js";
export {
  DecisionEngine,
  type CampaignDecision,
  type DecisionResult,
} from "./decision.js";
