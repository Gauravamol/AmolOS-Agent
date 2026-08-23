/**
 * Postmortem & learning foundation (§28–§29).
 *
 * Postmortems compare expected vs actual results — with INSUFFICIENT_DATA
 * whenever analytics are not connected. Learning hypotheses are never
 * declared proven from a single post.
 */

export const POSTMORTEM_STATUSES = ["PENDING", "INSUFFICIENT_DATA", "COMPLETE"] as const;
export type PostmortemStatus = (typeof POSTMORTEM_STATUSES)[number];

export interface ContentPostmortem {
  id: string;
  contentId: string;
  campaignId: string | null;
  strategyId: string | null;
  expectedResult: string;
  actualResult: string | null;
  performanceMetrics: Record<string, number> | null;
  observedOutcome: string | null;
  comparisonToCampaignExamples: string | null;
  hypotheses: string[];
  confidence: number;
  recommendations: string[];
  status: PostmortemStatus;
  createdAt: string;
}

export function pendingPostmortem(input: {
  contentId: string;
  campaignId: string | null;
  strategyId: string | null;
  expectedResult: string;
  hypotheses: string[];
  comparisonToCampaignExamples?: string | null;
}): ContentPostmortem {
  return {
    id: `pm-${input.contentId}`,
    contentId: input.contentId,
    campaignId: input.campaignId,
    strategyId: input.strategyId,
    expectedResult: input.expectedResult,
    actualResult: null,
    performanceMetrics: null,
    observedOutcome: null,
    comparisonToCampaignExamples: input.comparisonToCampaignExamples ?? null,
    hypotheses: input.hypotheses,
    confidence: 0,
    recommendations: [],
    status: "INSUFFICIENT_DATA",
    createdAt: new Date().toISOString(),
  };
}

export const HYPOTHESIS_STATUSES = ["PROPOSED", "TESTING", "SUPPORTED", "WEAKENED", "REJECTED"] as const;
export type HypothesisStatus = (typeof HYPOTHESIS_STATUSES)[number];

export interface ContentLearningHypothesis {
  id: string;
  hypothesis: string;
  evidence: string;
  evidenceCount: number;
  confidence: number;
  status: HypothesisStatus;
  strategyId: string | null;
  campaignId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Conservative status transitions: one post never proves a hypothesis. */
export function nextHypothesisStatus(current: HypothesisStatus, evidence: { supports: boolean; posts: number }): HypothesisStatus {
  if (evidence.posts <= 0) return current;
  if (evidence.posts === 1) {
    // A single post may at most move PROPOSED → TESTING.
    return current === "PROPOSED" ? "TESTING" : current;
  }
  if (evidence.posts < 5) {
    // Fewer than 5 observations: never more than TESTING.
    return current === "PROPOSED" ? "TESTING" : current;
  }
  const share = evidence.supports ? 1 : 0;
  void share;
  // With >=5 posts the hypothesis may graduate based on consistency.
  return evidence.supports ? "SUPPORTED" : "WEAKENED";
}
