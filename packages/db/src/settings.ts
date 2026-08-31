import { eq, inArray } from "drizzle-orm";
import { AppError } from "@amolos/core";
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import { systemSettings } from "./schema.js";

export interface SettingRow {
  key: string;
  value: string;
  description: string | null;
  updatedAt: string;
}

/** Keys with structured defaults managed by the application. */
export const SETTING_KEYS = {
  joinThreshold: "decision.join_threshold",
  skipThreshold: "decision.skip_threshold",
  minTrust: "decision.min_trust",
  minConfidence: "decision.min_confidence",
  autonomyLevel: "agent.autonomy_level",
  maxDailyContent: "capacity.max_daily_content",
  maxDailyGenerations: "capacity.max_daily_generations",
  maxDailyVideos: "capacity.max_daily_videos",
  maxDailyImages: "capacity.max_daily_images",
  maxDailyStories: "capacity.max_daily_stories",
  maxDailyMemes: "capacity.max_daily_memes",
  maxDailyAiRequests: "capacity.max_daily_ai_requests",
  plannerDayStart: "planner.day_start_hour",
  plannerDayEnd: "planner.day_end_hour",
  discoveryEnabled: "discovery.enabled",
  discoveryInterval: "discovery.interval_minutes",
  discoveryMaxCandidates: "discovery.max_candidates_per_scan",
  autopilotLoopEnabled: "autopilot.loop_enabled",
  autopilotLoopInterval: "autopilot.loop_interval_minutes",
  autopilotLoopStaleAwait: "autopilot.loop_stale_await_hours",
  browserEnabled: "browser.enabled",
  browserHeadless: "browser.headless",
  browserLoginInterval: "browser.login_interval_minutes",
} as const;

export const SETTING_DEFAULTS: Record<string, string> = {
  [SETTING_KEYS.joinThreshold]: "65",
  [SETTING_KEYS.skipThreshold]: "40",
  [SETTING_KEYS.minTrust]: "50",
  [SETTING_KEYS.minConfidence]: "40",
  [SETTING_KEYS.autonomyLevel]: "2",
  [SETTING_KEYS.discoveryEnabled]: "true",
  [SETTING_KEYS.discoveryInterval]: "60",
  [SETTING_KEYS.discoveryMaxCandidates]: "5",
  [SETTING_KEYS.autopilotLoopEnabled]: "true",
  [SETTING_KEYS.autopilotLoopInterval]: "30",
  [SETTING_KEYS.autopilotLoopStaleAwait]: "24",
  [SETTING_KEYS.browserEnabled]: "true",
  [SETTING_KEYS.browserHeadless]: "true",
  [SETTING_KEYS.browserLoginInterval]: "30",
};

const SETTING_DESCRIPTIONS: Record<string, string> = {
  [SETTING_KEYS.joinThreshold]: "Total score at or above which the agent decides JOIN",
  [SETTING_KEYS.skipThreshold]: "Total score below which the agent decides SKIP",
  [SETTING_KEYS.minTrust]: "Minimum trust score required for an automatic JOIN",
  [SETTING_KEYS.minConfidence]: "Minimum observed-evidence confidence (%) for an automatic decision",
  [SETTING_KEYS.autonomyLevel]: "Agent autonomy level 0-4 (2 = human approves every join)",
  [SETTING_KEYS.maxDailyContent]: "Maximum content items created per day",
  [SETTING_KEYS.maxDailyGenerations]: "Maximum AI generation jobs per day",
  [SETTING_KEYS.maxDailyVideos]: "Maximum AI video generations per day",
  [SETTING_KEYS.maxDailyImages]: "Maximum AI image generations per day",
  [SETTING_KEYS.maxDailyStories]: "Maximum stories per day",
  [SETTING_KEYS.maxDailyMemes]: "Maximum memes per day",
  [SETTING_KEYS.maxDailyAiRequests]: "Maximum LLM requests per day",
  [SETTING_KEYS.plannerDayStart]: "Daily planner window start hour (0-12)",
  [SETTING_KEYS.plannerDayEnd]: "Daily planner window end hour (13-23)",
  [SETTING_KEYS.discoveryEnabled]: "Automatically scan discovery sources for new campaigns (true/false)",
  [SETTING_KEYS.discoveryInterval]: "Minutes between discovery scans (10-1440)",
  [SETTING_KEYS.discoveryMaxCandidates]: "Maximum candidate detail pages fetched per discovery scan (1-20)",
  [SETTING_KEYS.autopilotLoopEnabled]: "Continuously start new autopilot runs when candidates exist (true/false)",
  [SETTING_KEYS.autopilotLoopInterval]: "Minutes to wait after a run ends before the next automatic run (5-1440)",
  [SETTING_KEYS.autopilotLoopStaleAwait]: "Hours before an unanswered AWAITING_HUMAN run is cancelled so the loop can continue (1-168)",
  [SETTING_KEYS.browserEnabled]: "Enable the real browser automation layer (platform login with your account, Whop discovery/join) (true/false)",
  [SETTING_KEYS.browserHeadless]: "Run the automation browser headless — false only matters locally with npm run login:<platform> (true/false)",
  [SETTING_KEYS.browserLoginInterval]: "Minutes between automatic browser login checks for connected platforms (10-1440)",
};

/**
 * Key-value system settings (spec: editable operating parameters). Values
 * are strings; callers parse with validation. Unknown keys are allowed so
 * later phases can introduce settings without a migration.
 */
export class SettingsRepo {
  constructor(private readonly db: DB) {}

  get(key: string): string | null {
    const rows = this.db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.key, key))
      .all();
    return rows[0]?.value ?? SETTING_DEFAULTS[key] ?? null;
  }

  getNumber(key: string): number | null {
    const raw = this.get(key);
    if (raw === null) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }

  set(key: string, value: string, actor: string): void {
    const existing = this.db
      .select({ key: systemSettings.key })
      .from(systemSettings)
      .where(eq(systemSettings.key, key))
      .all();
    if (existing.length > 0) {
      this.db
        .update(systemSettings)
        .set({ value, updatedAt: nowIso() })
        .where(eq(systemSettings.key, key))
        .run();
    } else {
      this.db
        .insert(systemSettings)
        .values({
          key,
          value,
          description: SETTING_DESCRIPTIONS[key] ?? null,
          updatedAt: nowIso(),
        })
        .run();
    }
    void actor; // audit is emitted by the caller (route/job) with correlation id
  }

  listKnown(): SettingRow[] {
    const keys = Object.values(SETTING_KEYS);
    const rows = this.db
      .select()
      .from(systemSettings)
      .where(inArray(systemSettings.key, [...keys]))
      .all();
    const byKey = new Map(rows.map((r) => [r.key, r]));
    return keys.map((key) => {
      const row = byKey.get(key);
      return {
        key,
        value: row?.value ?? SETTING_DEFAULTS[key] ?? "",
        description: row?.description ?? SETTING_DESCRIPTIONS[key] ?? null,
        updatedAt: row?.updatedAt ?? nowIso(),
      };
    });
  }

  /** Validated numeric update; throws AppError on out-of-range values. */
  setValidatedNumber(key: string, value: number, min: number, max: number): void {
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new AppError({
        code: "VALIDATION_ERROR",
        message: `Setting ${key} must be a number between ${min} and ${max}`,
        source: "settings-repo",
      });
    }
    this.set(key, String(Math.round(value)), "validated");
  }
}
