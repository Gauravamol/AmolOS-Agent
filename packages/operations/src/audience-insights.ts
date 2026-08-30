/**
 * Audience Insight Aggregation (system completion).
 *
 * Builds REAL audience insights from captured analytics snapshots. Every
 * number comes from an actual platform-API snapshot; without snapshots the
 * insight stays INSUFFICIENT_DATA — nothing is inferred or invented.
 *
 * Derived (honestly) from available metrics:
 *   - engagementPatterns: per-platform engagement rates over time, computed
 *     from real views/likes/comments counts
 *   - notes: exactly which metrics informed the insight and their coverage
 * Demographics/age/geography require platform demographics endpoints that
 * are NOT part of the current adapters — those fields stay null with an
 * explicit note (never fabricated).
 */

export interface SnapshotMetric {
  platform: string;
  metric: string;
  value: number;
  timestamp: string;
  capturedAt?: string;
}

export interface AudienceInsightResult {
  platform: string;
  dataAvailable: boolean;
  engagementPatterns: Record<string, number> | null;
  notes: string;
  /** Which real metrics fed this insight (audit trail). */
  derivedFrom: { metric: string; observations: number }[];
}

/**
 * Aggregate snapshots for one platform into an audience insight.
 */
export function aggregateAudienceInsight(platform: string, snapshots: Array<{ capturedAt: string; metrics: SnapshotMetric[] }>): AudienceInsightResult {
  const allMetrics = snapshots.flatMap((s) => s.metrics.map((m) => ({ ...m, capturedAt: s.capturedAt })));
  const platformMetrics = allMetrics.filter((m) => m.platform === platform);

  if (platformMetrics.length === 0) {
    return {
      platform,
      dataAvailable: false,
      engagementPatterns: null,
      notes: "INSUFFICIENT_DATA: no analytics snapshots with metrics for this platform — no audience attributes are inferred without data.",
      derivedFrom: [],
    };
  }

  // Engagement pattern per snapshot: (likes + comments) / views * 100.
  const byCapture = new Map<string, { views?: number; likes?: number; comments?: number }>();
  for (const m of platformMetrics) {
    const bucket = byCapture.get(m.capturedAt) ?? {};
    if (m.metric === "views" || m.metric === "reach") bucket.views = (bucket.views ?? 0) + m.value;
    if (m.metric === "likes") bucket.likes = (bucket.likes ?? 0) + m.value;
    if (m.metric === "comments") bucket.comments = (bucket.comments ?? 0) + m.value;
    byCapture.set(m.capturedAt, bucket);
  }

  const engagementPatterns: Record<string, number> = {};
  let computable = 0;
  for (const [capturedAt, bucket] of byCapture) {
    if (bucket.views != null && bucket.views > 0 && (bucket.likes != null || bucket.comments != null)) {
      const rate = ((bucket.likes ?? 0) + (bucket.comments ?? 0)) / bucket.views * 100;
      engagementPatterns[capturedAt.slice(0, 10)] = Math.round(rate * 100) / 100;
      computable++;
    }
  }

  const metricCounts = new Map<string, number>();
  for (const m of platformMetrics) metricCounts.set(m.metric, (metricCounts.get(m.metric) ?? 0) + 1);
  const derivedFrom = [...metricCounts.entries()].map(([metric, observations]) => ({ metric, observations }));

  if (computable === 0) {
    return {
      platform,
      dataAvailable: false,
      engagementPatterns: null,
      notes: `PARTIAL_DATA: ${platformMetrics.length} metric observation(s) exist but no engagement rate is computable (needs views/reach + likes or comments from the same snapshot).`,
      derivedFrom,
    };
  }

  const avgRate = Object.values(engagementPatterns).reduce((a, b) => a + b, 0) / computable;
  return {
    platform,
    dataAvailable: true,
    engagementPatterns,
    notes: `Derived from ${platformMetrics.length} REAL metric observation(s) across ${byCapture.size} snapshot(s). Average engagement ${(Math.round(avgRate * 100) / 100).toFixed(2)}%. Demographics/age/geography require platform demographics endpoints that are not connected — those dimensions stay UNKNOWN.`,
    derivedFrom,
  };
}
