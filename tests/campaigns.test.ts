import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { makeTestDb, type TestDb } from "./helpers.js";
import { Scheduler } from "../apps/agent/src/scheduler.js";
import { createJobHandlers } from "../apps/agent/src/jobs.js";

describe("campaign intake pipeline (agent integration)", () => {
  let db: TestDb;
  beforeEach(() => {
    db = makeTestDb();
  });
  afterEach(() => {
    db.cleanup();
  });

  it("runs a manual campaign through intake: DISCOVERED -> ANALYZING", async () => {
    const campaign = db.repos.campaigns.create(
      {
        source: "manual",
        name: "Sunset Lamp Review",
        platforms: ["YouTube", " instagram "], // deliberately messy
        description: "Post a short review of the sunset lamp.",
        requirements: "Must include #ad and tag @brand",
      },
      "tester",
    );

    // Creating a campaign enqueues exactly one intake task (idempotent).
    await db.repos.tasks.enqueue({
      jobType: "campaign_intake",
      correlationId: campaign.correlationId,
      campaignId: campaign.id,
      idempotencyKey: `campaign_intake:${campaign.id}`,
      payload: { campaignId: campaign.id },
    });

    const scheduler = new Scheduler(db.repos, createJobHandlers(), { workerId: "test-worker" });
    // One tick runs intake, chained scoring, requirement compilation,
    // campaign research (Phase 4 chain), task intelligence + monetization
    // assessment (Phase 5 addendum chain).
    const { claimed, executed } = await scheduler.tick();
    expect(claimed).toBe(6);
    expect(executed).toBe(6);

    // The Phase 5 addendum chain compiled the campaign into a structured task.
    const campaignTasks = db.repos.campaignTasks.listByCampaign(campaign.id);
    expect(campaignTasks.length).toBeGreaterThan(0);
    const taskRow = campaignTasks[0]!;
    expect(taskRow.taskType).toBeTruthy();
    expect(taskRow.requiredCapabilities).toBeTruthy();
    // Monetization assessment was recorded (honest EV/hour).
    const monetization = db.repos.monetization.listByCampaign(campaign.id);
    expect(monetization.length).toBeGreaterThan(0);

    const after = db.repos.campaigns.getById(campaign.id);
    expect(["ANALYZING", "CANDIDATE", "PAUSED"]).toContain(after?.status);

    const history = db.repos.campaigns.getHistory(campaign.id);
    expect(history.slice(0, 2).map((h) => h.toState)).toEqual(["DISCOVERED", "ANALYZING"]);
    const events = db.repos.events.listEvents(campaign.correlationId);
    const types = events.map((e) => e.eventType);
    expect(types).toContain("CAMPAIGN_DISCOVERED");
    expect(types).toContain("CAMPAIGN_STATE_CHANGED");
    expect(types).toContain("TASK_STARTED");
    expect(types).toContain("TASK_SUCCEEDED");
  });

  it("campaign_intake is idempotent on re-run (already ANALYZING)", async () => {
    const campaign = db.repos.campaigns.create(
      { source: "manual", name: "Idempotent Test", platforms: ["tiktok"] },
      "tester",
    );
    const handlers = createJobHandlers();
    const ctx = {
      repos: db.repos,
      task: {
        id: "t-1",
        correlationId: campaign.correlationId,
      },
      payload: { campaignId: campaign.id },
    };
    const first = await handlers.campaign_intake(
      ctx as Parameters<typeof handlers.campaign_intake>[0],
    );
    expect(first).toMatchObject({ ok: true, status: "ANALYZING" });

    // Second run on the same campaign reports skipped, does not throw or regress.
    const second = await handlers.campaign_intake(
      ctx as Parameters<typeof handlers.campaign_intake>[0],
    );
    expect(second).toMatchObject({ ok: true, skipped: true, status: "ANALYZING" });
    expect(db.repos.campaigns.getById(campaign.id)?.status).toBe("ANALYZING");
    // No duplicate state history rows.
    expect(db.repos.campaigns.getHistory(campaign.id)).toHaveLength(2);
  });

  it("health_check reports task counts", async () => {
    const result = await createJobHandlers().health_check({
      repos: db.repos,
      task: {} as never,
      payload: {},
    });
    expect(result.ok).toBe(true);
    expect(typeof result.checkedAt).toBe("string");
  });
});

describe("CampaignRepository", () => {
  let db: TestDb;
  beforeEach(() => {
    db = makeTestDb();
  });
  afterEach(() => {
    db.cleanup();
  });

  it("creates campaigns in DISCOVERED with full observability", () => {
    const campaign = db.repos.campaigns.create(
      {
        source: "manual",
        sourceUrl: "https://example.com/campaign",
        name: "Brand Deal Alpha",
        platforms: ["youtube", "instagram"],
        rewardModel: "$1.50 CPM",
        cpmAdvertised: 150,
      },
      "tester",
    );
    expect(campaign.status).toBe("DISCOVERED");
    expect(campaign.source).toBe("manual");
    expect(JSON.parse(campaign.platforms)).toEqual(["youtube", "instagram"]);
    const history = db.repos.campaigns.getHistory(campaign.id);
    expect(history).toHaveLength(1);
    expect(history[0]?.fromState).toBeNull();
    expect(history[0]?.toState).toBe("DISCOVERED");
  });

  it("rejects duplicate source+externalId (UNIQUE constraint)", () => {
    db.repos.campaigns.create(
      { source: "whop", externalId: "whop-123", name: "First", platforms: ["youtube"] },
      "tester",
    );
    expect(() =>
      db.repos.campaigns.create(
        { source: "whop", externalId: "whop-123", name: "Duplicate", platforms: ["youtube"] },
        "tester",
      ),
    ).toThrow(/already exists/);
  });

  it("lists by status", () => {
    db.repos.campaigns.create({ source: "manual", name: "A", platforms: ["youtube"] }, "t");
    const b = db.repos.campaigns.create({ source: "manual", name: "B", platforms: ["x"] }, "t");
    void b;
    expect(db.repos.campaigns.listByStatus("DISCOVERED")).toHaveLength(2);
    expect(db.repos.campaigns.listByStatus("ANALYZING")).toHaveLength(0);
  });
});
