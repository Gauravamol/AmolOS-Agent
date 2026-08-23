import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { makeTestDb, type TestDb } from "./helpers.js";

describe("TaskRepository", () => {
  let db: TestDb;
  beforeEach(() => {
    db = makeTestDb();
  });
  afterEach(() => {
    db.cleanup();
  });

  it("claims a due task exactly once (atomic single claim)", async () => {
    await db.repos.tasks.enqueue({
      jobType: "health_check",
      correlationId: "corr-1",
    });
    const first = db.repos.tasks.claimNextDueTask("worker-a");
    const second = db.repos.tasks.claimNextDueTask("worker-b");
    expect(first).not.toBeNull();
    expect(second).toBeNull(); // nothing else due
    expect(first?.state).toBe("CLAIMED");
    expect(first?.claimedBy).toBe("worker-a");
    expect(first?.attempts).toBe(1);
  });

  it("returns mapped camelCase fields (regression: snake_case RETURNING bug)", async () => {
    await db.repos.tasks.enqueue({
      jobType: "health_check",
      correlationId: "corr-1",
      campaignId: "c-99",
      payload: { x: 1 },
    });
    const claimed = db.repos.tasks.claimNextDueTask("worker-a");
    expect(claimed).not.toBeNull();
    expect(claimed?.correlationId).toBe("corr-1");
    expect(claimed?.campaignId).toBe("c-99");
    expect(typeof claimed?.nextRunAt).toBe("string");
    expect(claimed?.payload).toBe(JSON.stringify({ x: 1 }));
  });

  it("does not claim tasks that are not yet due", async () => {
    await db.repos.tasks.enqueue({
      jobType: "health_check",
      correlationId: "corr-1",
      nextRunAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(db.repos.tasks.claimNextDueTask("worker-a")).toBeNull();
  });

  it("marks success and failure with retry semantics", async () => {
    const task = await db.repos.tasks.enqueue({
      jobType: "health_check",
      correlationId: "corr-1",
      maxAttempts: 2,
    });
    db.repos.tasks.markSucceeded(task.id, { ok: true });
    const done = db.repos.tasks.getById(task.id);
    expect(done?.state).toBe("SUCCEEDED");
    expect(JSON.parse(done?.result ?? "{}")).toEqual({ ok: true });

    const task2 = await db.repos.tasks.enqueue({
      jobType: "health_check",
      correlationId: "corr-2",
      maxAttempts: 2,
    });
    db.repos.tasks.claimNextDueTask("worker-a"); // attempts -> 1
    db.repos.tasks.markFailed(task2.id, { code: "NETWORK_ERROR" }, true, 1, 2);
    const retried = db.repos.tasks.getById(task2.id);
    expect(retried?.state).toBe("PENDING"); // back to pending for retry
    expect(retried?.attempts).toBe(1);

    db.repos.tasks.claimNextDueTask("worker-a"); // attempts -> 2
    db.repos.tasks.markFailed(task2.id, { code: "NETWORK_ERROR" }, true, 2, 2);
    const dead = db.repos.tasks.getById(task2.id);
    expect(dead?.state).toBe("FAILED"); // exhausted attempts
  });

  it("recovers stale CLAIMED/RUNNING tasks after a crash", async () => {
    const task = await db.repos.tasks.enqueue({
      jobType: "health_check",
      correlationId: "corr-1",
    });
    db.repos.tasks.claimNextDueTask("worker-a");
    // Nothing recovered yet (claimed moments ago).
    expect(db.repos.tasks.recoverStaleTasks()).toBe(0);
    // Simulate a 6-minute-old crash by rewinding claimed_at.
    db.handle.raw
      .prepare("UPDATE agent_tasks SET claimed_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 6 * 60_000).toISOString(), task.id);
    expect(db.repos.tasks.recoverStaleTasks()).toBe(1);
    const recovered = db.repos.tasks.getById(task.id);
    expect(recovered?.state).toBe("PENDING");
    expect(recovered?.claimedBy).toBeNull();
  });

  it("enqueue is idempotent per idempotency key", async () => {
    const a = await db.repos.tasks.enqueue({
      jobType: "health_check",
      correlationId: "corr-1",
      idempotencyKey: "slot-1",
    });
    const b = await db.repos.tasks.enqueue({
      jobType: "health_check",
      correlationId: "corr-1",
      idempotencyKey: "slot-1",
    });
    expect(b.id).toBe(a.id);
    const counts = db.repos.tasks.countByState();
    expect(counts["PENDING"]).toBe(1);
  });
});
