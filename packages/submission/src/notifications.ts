/**
 * Notification Engine (Phase 6 §35).
 *
 * Notifications for submission success/rejection, resubmission needs,
 * deadlines, completions, reward approvals/payments, human actions and
 * replacement readiness. The engine NEVER spams: every notification is
 * deduplicated by a deterministic key — the same event re-observed within
 * the cooldown window is dropped.
 */

export type NotificationKind =
  | "SUBMISSION_SUCCEEDED"
  | "SUBMISSION_REJECTED"
  | "RESUBMISSION_NEEDED"
  | "DEADLINE_APPROACHING"
  | "CAMPAIGN_COMPLETED"
  | "REWARD_APPROVED"
  | "REWARD_PAID"
  | "HUMAN_ACTION_REQUIRED"
  | "REPLACEMENT_READY";

export interface Notification {
  id: string;
  kind: NotificationKind;
  campaignId: string | null;
  submissionId: string | null;
  title: string;
  body: string;
  severity: "info" | "warning" | "critical";
  dedupKey: string;
  createdAt: string;
  readAt: string | null;
  correlationId: string;
}

export interface CreateNotificationInput {
  kind: NotificationKind;
  campaignId?: string | null;
  submissionId?: string | null;
  title: string;
  body: string;
  severity?: Notification["severity"];
  correlationId: string;
  /** Dedup window (ms). Identical events within the window are dropped. */
  dedupWindowMs?: number;
}

const DEFAULT_DEDUP_WINDOW_MS = 6 * 3_600_000; // 6 hours

const SEVERITY_BY_KIND: Record<NotificationKind, Notification["severity"]> = {
  SUBMISSION_SUCCEEDED: "info",
  SUBMISSION_REJECTED: "warning",
  RESUBMISSION_NEEDED: "warning",
  DEADLINE_APPROACHING: "warning",
  CAMPAIGN_COMPLETED: "info",
  REWARD_APPROVED: "info",
  REWARD_PAID: "info",
  HUMAN_ACTION_REQUIRED: "critical",
  REPLACEMENT_READY: "info",
};

/** Deterministic dedup key: same event → same key → no spam. */
export function notificationDedupKey(input: Pick<CreateNotificationInput, "kind" | "campaignId" | "submissionId">): string {
  return `${input.kind}:${input.campaignId ?? "-"}:${input.submissionId ?? "-"}`;
}

/**
 * In-memory notification engine (production wraps the DB repo with the same
 * dedup semantics). `notify` returns null when the notification was
 * deduplicated — callers never re-send.
 */
export class NotificationEngine {
  private readonly notifications: Notification[] = [];

  notify(input: CreateNotificationInput): Notification | null {
    const dedupKey = notificationDedupKey(input);
    const window = input.dedupWindowMs ?? DEFAULT_DEDUP_WINDOW_MS;
    const now = Date.now();
    const duplicate = this.notifications.find(
      (n) => n.dedupKey === dedupKey && now - new Date(n.createdAt).getTime() < window,
    );
    if (duplicate) {
      return null; // suppressed — never spam
    }
    const notification: Notification = {
      id: `notif_${now}_${Math.random().toString(36).slice(2, 8)}`,
      kind: input.kind,
      campaignId: input.campaignId ?? null,
      submissionId: input.submissionId ?? null,
      title: input.title,
      body: input.body,
      severity: input.severity ?? SEVERITY_BY_KIND[input.kind],
      dedupKey,
      createdAt: new Date().toISOString(),
      readAt: null,
      correlationId: input.correlationId,
    };
    this.notifications.push(notification);
    return notification;
  }

  markRead(id: string): void {
    const n = this.notifications.find((x) => x.id === id);
    if (n) n.readAt = new Date().toISOString();
  }

  unread(): Notification[] {
    return this.notifications.filter((n) => n.readAt === null);
  }

  list(limit = 100): Notification[] {
    return [...this.notifications].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
  }
}
