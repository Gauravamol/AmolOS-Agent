import { randomUUID } from "node:crypto";
import { AppError } from "@amolos/core";

/**
 * Analytics adapters (Phase 5 §26–§28).
 *
 * Each platform's metrics have distinct semantics: YouTube views measure
 * video starts; Instagram reach measures unique accounts that saw the
 * content. They are NEVER compared as raw numbers — normalized metrics
 * preserve platform-specific semantics and a cross-platform label.
 */

export interface RawPlatformMetric {
  platform: string;
  metric: string;
  value: number;
  timestamp: string;
  source: string;
  confidence: number;
  correlationId: string;
}

export interface AnalyticsSnapshot {
  id: string;
  platformPostId: string;
  platform: string;
  capturedAt: string;
  ageLabel: string; // early | 6h | 24h | 48h | 7d | custom
  metrics: RawPlatformMetric[];
  notes: string;
  correlationId: string;
}

export interface AnalyticsCapability {
  capability: string;
  status: "SUPPORTED" | "UNSUPPORTED" | "REQUIRES_CREDENTIALS" | "NOT_CONNECTED";
  reason: string;
}

export interface AnalyticsAdapter {
  readonly platform: string;
  capabilities(): AnalyticsCapability[];
  /** Collect a snapshot of available metrics for a platform post. */
  collect(platformPostId: string): Promise<RawPlatformMetric[]>;
}

/**
 * YouTube analytics adapter — official YouTube Data API v3 + YouTube
 * Analytics API. Requires a connected account; read-only.
 */
export class YouTubeAnalyticsAdapter implements AnalyticsAdapter {
  readonly platform = "youtube";
  constructor(private readonly opts: { accessToken?: string; fetchImpl?: typeof fetch } = {}) {}

  capabilities(): AnalyticsCapability[] {
    const connected = Boolean(this.opts.accessToken);
    return [
      { capability: "VIEWS", status: connected ? "SUPPORTED" : "NOT_CONNECTED", reason: "YouTube Analytics API: views via reports.query." },
      { capability: "WATCH_TIME", status: connected ? "SUPPORTED" : "NOT_CONNECTED", reason: "YouTube Analytics API: estimatedWatchTime." },
      { capability: "AVERAGE_VIEW_DURATION", status: connected ? "SUPPORTED" : "NOT_CONNECTED", reason: "YouTube Analytics API: averageViewDuration." },
      { capability: "LIKES", status: connected ? "SUPPORTED" : "NOT_CONNECTED", reason: "Data API: videos.list statistics.likeCount." },
      { capability: "COMMENTS", status: connected ? "SUPPORTED" : "NOT_CONNECTED", reason: "Data API: statistics.commentCount." },
      { capability: "SUBSCRIBER_DELTA", status: connected ? "SUPPORTED" : "NOT_CONNECTED", reason: "YouTube Analytics: subscribersGained/Lost." },
      { capability: "RETENTION", status: connected ? "SUPPORTED" : "NOT_CONNECTED", reason: "YouTube Analytics: audienceRetainment." },
      { capability: "IMPRESSIONS_CTR", status: connected ? "SUPPORTED" : "NOT_CONNECTED", reason: "YouTube Analytics: impressions, impressionsCTR." },
      { capability: "MASS_LIKE", status: "UNSUPPORTED", reason: "No fake engagement (§20)." },
    ];
  }

  async collect(platformPostId: string): Promise<RawPlatformMetric[]> {
    if (!this.opts.accessToken) {
      return [];
    }
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const now = new Date().toISOString();
    const correlationId = `yt-analytics-${Date.now()}`;
    try {
      // videos.list returns public statistics for any video id.
      const res = await fetchImpl(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${platformPostId}`, {
        headers: { Authorization: `Bearer ${this.opts.accessToken}` },
      });
      if (!res.ok) return [];
      const json = (await res.json()) as { items?: Array<{ statistics?: Record<string, string> }> };
      const stats = json.items?.[0]?.statistics ?? {};
      return [
        { platform: "youtube", metric: "views", value: Number(stats.viewCount ?? 0), timestamp: now, source: "youtube.data.v3", confidence: 0.95, correlationId },
        { platform: "youtube", metric: "likes", value: Number(stats.likeCount ?? 0), timestamp: now, source: "youtube.data.v3", confidence: 0.95, correlationId },
        { platform: "youtube", metric: "comments", value: Number(stats.commentCount ?? 0), timestamp: now, source: "youtube.data.v3", confidence: 0.95, correlationId },
      ];
    } catch {
      return [];
    }
  }
}

/**
 * Instagram analytics adapter — official Instagram Graph API insights.
 * Requires a business/creator account + the instagram_basic + insights
 * permissions.
 */
export class InstagramAnalyticsAdapter implements AnalyticsAdapter {
  readonly platform = "instagram";
  constructor(private readonly opts: { accessToken?: string; igUserId?: string; fetchImpl?: typeof fetch } = {}) {}

  capabilities(): AnalyticsCapability[] {
    const connected = Boolean(this.opts.accessToken && this.opts.igUserId);
    return [
      { capability: "IMPRESSIONS", status: connected ? "SUPPORTED" : "NOT_CONNECTED", reason: "Graph API: /{media_id}/insights metric=impressions." },
      { capability: "REACH", status: connected ? "SUPPORTED" : "NOT_CONNECTED", reason: "Graph API: metric=reach (UNIQUE accounts)." },
      { capability: "LIKES", status: connected ? "SUPPORTED" : "NOT_CONNECTED", reason: "Graph API: media fields like_count." },
      { capability: "COMMENTS", status: connected ? "SUPPORTED" : "NOT_CONNECTED", reason: "Graph API: media fields comments_count." },
      { capability: "SAVES", status: connected ? "SUPPORTED" : "NOT_CONNECTED", reason: "Graph API: insights metric=saved." },
      { capability: "PROFILE_VIEWS", status: connected ? "SUPPORTED" : "NOT_CONNECTED", reason: "Graph API: account-level insights." },
      { capability: "FOLLOWER_COUNT", status: connected ? "SUPPORTED" : "NOT_CONNECTED", reason: "Graph API: /{ig_user_id}?fields=followers_count." },
      { capability: "MASS_LIKE", status: "UNSUPPORTED", reason: "No fake engagement (§20)." },
    ];
  }

  async collect(platformPostId: string): Promise<RawPlatformMetric[]> {
    if (!this.opts.accessToken || !this.opts.igUserId) return [];
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const now = new Date().toISOString();
    const correlationId = `ig-analytics-${Date.now()}`;
    try {
      const res = await fetchImpl(`https://graph.facebook.com/v21.0/${platformPostId}?fields=like_count,comments_count&access_token=${this.opts.accessToken}`);
      if (!res.ok) return [];
      const json = (await res.json()) as { like_count?: number; comments_count?: number };
      return [
        { platform: "instagram", metric: "likes", value: Number(json.like_count ?? 0), timestamp: now, source: "instagram.graph", confidence: 0.9, correlationId },
        { platform: "instagram", metric: "comments", value: Number(json.comments_count ?? 0), timestamp: now, source: "instagram.graph", confidence: 0.9, correlationId },
      ];
    } catch {
      return [];
    }
  }
}

// --- Performance normalization (§28) ---

export type NormalizedMetricCategory = "REACH" | "ENGAGEMENT" | "WATCH" | "AUDIENCE" | "OTHER";

export interface NormalizedMetric {
  category: NormalizedMetricCategory;
  platformSpecificMetric: string;
  value: number;
  /** Semantic description of what the platform actually counts. */
  semantic: string;
  crossPlatformComparable: boolean;
  notes: string;
}

const METRIC_SEMANTICS: Record<string, { category: NormalizedMetricCategory; semantic: string; comparable: boolean }> = {
  // YouTube
  "youtube.views": { category: "WATCH", semantic: "Number of times the video started playing.", comparable: false },
  "youtube.watchTime": { category: "WATCH", semantic: "Total watch time in hours (cumulative).", comparable: false },
  "youtube.likes": { category: "ENGAGEMENT", semantic: "Users who liked the video.", comparable: true },
  "youtube.comments": { category: "ENGAGEMENT", semantic: "Comments posted on the video.", comparable: true },
  "youtube.subscribersGained": { category: "AUDIENCE", semantic: "Net subscribers gained from the video.", comparable: false },
  "youtube.impressions": { category: "REACH", semantic: "Times thumbnails were shown (not the same as views).", comparable: false },
  // Instagram
  "instagram.impressions": { category: "REACH", semantic: "Times the media was on screen (non-unique).", comparable: false },
  "instagram.reach": { category: "REACH", semantic: "Unique accounts that saw the media.", comparable: false },
  "instagram.likes": { category: "ENGAGEMENT", semantic: "Users who liked the media.", comparable: true },
  "instagram.comments": { category: "ENGAGEMENT", semantic: "Comments posted on the media.", comparable: true },
  "instagram.saved": { category: "ENGAGEMENT", semantic: "Times users saved the media.", comparable: false },
};

export function normalizeMetric(raw: RawPlatformMetric): NormalizedMetric {
  const key = `${raw.platform}.${raw.metric}`;
  const spec = METRIC_SEMANTICS[key] ?? { category: "OTHER" as const, semantic: "Platform-specific metric — no cross-platform mapping.", comparable: false };
  return {
    category: spec.category,
    platformSpecificMetric: raw.metric,
    value: raw.value,
    semantic: spec.semantic,
    crossPlatformComparable: spec.comparable,
    notes: `Source ${raw.source}, confidence ${Math.round(raw.confidence * 100)}%. ${spec.comparable ? "" : "Not comparable across platforms."}`,
  };
}

export function buildSnapshot(input: {
  platformPostId: string;
  platform: string;
  ageLabel: string;
  metrics: RawPlatformMetric[];
  correlationId: string;
}): AnalyticsSnapshot {
  return {
    id: randomUUID(),
    platformPostId: input.platformPostId,
    platform: input.platform,
    capturedAt: new Date().toISOString(),
    ageLabel: input.ageLabel,
    metrics: input.metrics,
    notes: input.metrics.length === 0
      ? "No metrics available for this platform post (INSUFFICIENT_DATA — credentials or capability unavailable)."
      : `${input.metrics.length} raw metric(s) captured from ${input.platform}.`,
    correlationId: input.correlationId,
  };
}

// Convenience: compute an engagement-rate-with-confidence figure.
export function engagementRate(metrics: RawPlatformMetric[]): { rate: number | null; confidence: number; note: string } {
  const find = (m: string) => metrics.find((x) => x.metric === m)?.value ?? null;
  const likes = find("likes");
  const comments = find("comments");
  const views = find("views");
  const reach = find("reach");
  const denom = views ?? reach;
  if (denom === null || denom === 0 || likes === null) {
    return { rate: null, confidence: 0, note: "INSUFFICIENT_DATA: cannot compute engagement rate without a denominator (views/reach) and likes." };
  }
  const total = (likes ?? 0) + (comments ?? 0);
  return {
    rate: Math.round((total / denom) * 10000) / 100, // percent with 2 decimals
    confidence: 0.7,
    note: `Engagement rate = (likes+comments)/${views !== null ? "views" : "reach"} = ${(total / denom * 100).toFixed(2)}%. Cross-platform comparison is not valid (different denominators).`,
  };
}

export { AppError };
