/**
 * Content priority engine (§14), capacity limits (§40) and the daily
 * operations planner (§38–§39). All deterministic and explainable.
 */

export interface PrioritizableCampaignTask {
  campaignId: string;
  campaignName: string;
  deadline: string | null;
  /** 0-100 from the Phase 2 scoring engines. */
  trustScore: number | null;
  economicScore: number | null;
  effortScore: number | null;
  /** true when the campaign supplies assets (fast execution). */
  providedAssets: boolean;
  /** Human-readable label of the task ("supplied asset upload preparation"). */
  taskLabel: string;
}

export interface PrioritizedTask {
  campaignId: string;
  campaignName: string;
  taskLabel: string;
  priorityScore: number;
  reason: string;
}

export class ContentPriorityEngine {
  prioritize(tasks: PrioritizableCampaignTask[]): PrioritizedTask[] {
    return tasks
      .map((t) => this.score(t))
      .sort((a, b) => b.priorityScore - a.priorityScore);
  }

  private score(t: PrioritizableCampaignTask): PrioritizedTask {
    const reasons: string[] = [];
    let score = 40;

    const hoursLeft = t.deadline ? (new Date(t.deadline).getTime() - Date.now()) / 3_600_000 : null;
    if (hoursLeft !== null) {
      if (hoursLeft < 0) {
        score += 50;
        reasons.push("deadline already passed — highest urgency");
      } else if (hoursLeft < 24) {
        score += 40;
        reasons.push(`deadline in ${Math.round(hoursLeft)}h`);
      } else if (hoursLeft < 72) {
        score += 25;
        reasons.push(`deadline in ${Math.round(hoursLeft / 24)}d`);
      } else {
        score += 10;
        reasons.push(`deadline in ${Math.round(hoursLeft / 24)}d`);
      }
    } else {
      reasons.push("no deadline stated");
    }

    if (t.economicScore !== null) {
      score += (t.economicScore - 50) * 0.3;
      reasons.push(`economic score ${t.economicScore}`);
    }
    if (t.trustScore !== null) {
      score += (t.trustScore - 50) * 0.2;
      reasons.push(`trust ${t.trustScore}`);
    }
    if (t.effortScore !== null) {
      // Lower effort ranks higher per unit of value (cheapest reliable path).
      score += (50 - t.effortScore) * 0.2;
      reasons.push(`effort ${t.effortScore} (lower effort ranks earlier)`);
    }
    if (t.providedAssets) {
      score += 15;
      reasons.push("campaign supplies assets — fast, low-effort execution");
    }

    return {
      campaignId: t.campaignId,
      campaignName: t.campaignName,
      taskLabel: t.taskLabel,
      priorityScore: Math.round(Math.max(0, Math.min(100, score))),
      reason: reasons.join("; "),
    };
  }
}

// --- Capacity (§40) ---

export interface CapacityLimits {
  maxDailyContent: number;
  maxDailyGenerations: number;
  maxDailyVideos: number;
  maxDailyImages: number;
  maxDailyStories: number;
  maxDailyMemes: number;
  maxDailyAiRequests: number;
}

export const DEFAULT_CAPACITY_LIMITS: CapacityLimits = {
  maxDailyContent: 20,
  maxDailyGenerations: 5,
  maxDailyVideos: 2,
  maxDailyImages: 10,
  maxDailyStories: 5,
  maxDailyMemes: 2,
  maxDailyAiRequests: 50,
};

export interface CapacityUsage {
  contentItems: number;
  generations: number;
  videos: number;
  images: number;
  stories: number;
  memes: number;
  aiRequests: number;
}

export const EMPTY_CAPACITY_USAGE: CapacityUsage = {
  contentItems: 0,
  generations: 0,
  videos: 0,
  images: 0,
  stories: 0,
  memes: 0,
  aiRequests: 0,
};

export interface CapacityDecision {
  allowed: boolean;
  reason: string;
}

export class CapacityChecker {
  constructor(private readonly limits: CapacityLimits) {}

  checkAddContent(usage: CapacityUsage, type: "STORY" | "MEME" | "other"): CapacityDecision {
    if (usage.contentItems >= this.limits.maxDailyContent) {
      return { allowed: false, reason: `MAX_DAILY_CONTENT (${this.limits.maxDailyContent}) reached — no more content items today.` };
    }
    if (type === "STORY" && usage.stories >= this.limits.maxDailyStories) {
      return { allowed: false, reason: `MAX_DAILY_STORIES (${this.limits.maxDailyStories}) reached.` };
    }
    if (type === "MEME" && usage.memes >= this.limits.maxDailyMemes) {
      return { allowed: false, reason: `MAX_DAILY_MEMES (${this.limits.maxDailyMemes}) reached.` };
    }
    return { allowed: true, reason: "within daily capacity" };
  }

  checkGeneration(usage: CapacityUsage, kind: "video" | "image"): CapacityDecision {
    if (usage.generations >= this.limits.maxDailyGenerations) {
      return { allowed: false, reason: `MAX_DAILY_GENERATIONS (${this.limits.maxDailyGenerations}) reached.` };
    }
    if (kind === "video" && usage.videos >= this.limits.maxDailyVideos) {
      return { allowed: false, reason: `MAX_DAILY_VIDEOS (${this.limits.maxDailyVideos}) reached.` };
    }
    if (kind === "image" && usage.images >= this.limits.maxDailyImages) {
      return { allowed: false, reason: `MAX_DAILY_IMAGES (${this.limits.maxDailyImages}) reached.` };
    }
    return { allowed: true, reason: "within generation capacity" };
  }

  checkAiRequest(usage: CapacityUsage): CapacityDecision {
    if (usage.aiRequests >= this.limits.maxDailyAiRequests) {
      return { allowed: false, reason: `MAX_DAILY_AI_REQUESTS (${this.limits.maxDailyAiRequests}) reached — LLM calls paused for today.` };
    }
    return { allowed: true, reason: "within AI request capacity" };
  }
}

// --- Daily operations planner (§38–§39) ---

export interface PlannedDailyTask {
  time: string;
  type: string;
  description: string;
  campaignId: string | null;
  reason: string;
  priority: number;
}

export interface DailyOperationsPlan {
  date: string;
  tasks: PlannedDailyTask[];
  notes: string[];
}

export class DailyOperationsPlanner {
  /**
   * Build a prioritized day plan. Times are derived from configurable
   * day-start/day-end hours — never hard-coded.
   */
  plan(input: {
    date?: Date;
    prioritizedCampaignTasks: PrioritizedTask[];
    pendingCalendarItems: Array<{ description: string; scheduledAt: string | null; type: string; reason: string; priority: number }>;
    organicTasks: Array<{ description: string; reason: string; priority: number }>;
    analyticsTask: boolean;
    communityTask: boolean;
    dayStartHour: number;
    dayEndHour: number;
  }): DailyOperationsPlan {
    const date = input.date ?? new Date();
    const hours = Math.max(1, input.dayEndHour - input.dayStartHour);
    const notes: string[] = [];

    const queue: Array<{ type: string; description: string; campaignId: string | null; reason: string; priority: number }> = [];

    for (const t of input.prioritizedCampaignTasks) {
      queue.push({
        type: "CAMPAIGN",
        description: `${t.campaignName}: ${t.taskLabel}`,
        campaignId: t.campaignId,
        reason: t.reason,
        priority: t.priorityScore,
      });
    }
    for (const c of input.pendingCalendarItems) {
      queue.push({
        type: c.type,
        description: c.description,
        campaignId: null,
        reason: c.reason,
        priority: c.priority,
      });
    }
    for (const o of input.organicTasks) {
      queue.push({ type: "ORGANIC", description: o.description, campaignId: null, reason: o.reason, priority: o.priority });
    }
    if (input.analyticsTask) {
      queue.push({ type: "ANALYTICS", description: "Analytics collection", campaignId: null, reason: "Daily metrics collection for connected platforms (deferred until analytics phase)", priority: 30 });
    }
    if (input.communityTask) {
      queue.push({ type: "COMMUNITY", description: "Community response processing", campaignId: null, reason: "Reply/comment triage for recent posts", priority: 25 });
    }

    queue.sort((a, b) => b.priority - a.priority);

    const tasks: PlannedDailyTask[] = queue.map((task, i) => {
      const slot = i % hours;
      const hour = input.dayStartHour + slot;
      const hh = String(hour).padStart(2, "0");
      return {
        time: `${hh}:00`,
        type: task.type,
        description: task.description,
        campaignId: task.campaignId,
        reason: task.reason,
        priority: task.priority,
      };
    });

    if (input.prioritizedCampaignTasks.length > 0) {
      notes.push(
        `Campaign obligations are deadline-aware and scheduled before organic content (${input.prioritizedCampaignTasks.length} campaign task(s) prioritized).`,
      );
    }
    if (tasks.length === 0) {
      notes.push("No tasks today: no active campaign obligations and no organic slots approved by the strategy engines.");
    }
    notes.push(`Schedule window ${String(input.dayStartHour).padStart(2, "0")}:00–${String(input.dayEndHour).padStart(2, "0")}:00 (configurable in Settings).`);

    return { date: date.toISOString().slice(0, 10), tasks, notes };
  }
}
