import { describe, it, expect } from "vitest";
import {
  AutonomyGovernor,
  autonomyLevelName,
  loadAutonomyLevel,
  AUTO_JOIN_TRUST_FLOOR,
  AUTO_JOIN_TOTAL_FLOOR,
  aggregateAudienceInsight,
} from "@amolos/operations";

/** System completion: AutonomyGovernor + audience insight aggregation. */

const governor = new AutonomyGovernor();

describe("AutonomyGovernor — level 0 OBSERVE_ONLY", () => {
  it("denies every action at level 0", () => {
    for (const action of ["JOIN_CAMPAIGN", "PUBLISH_CONTENT", "SUBMIT_PROOF", "CREATE_ACCOUNT", "SPEND_MONEY"] as const) {
      const v = governor.evaluate({ level: 0, action });
      expect(v.decision).toBe("DENY");
      expect(v.reason).toContain("OBSERVE_ONLY");
    }
  });
});

describe("AutonomyGovernor — level 1 GUIDED", () => {
  it("requires human approval for every action", () => {
    for (const action of ["JOIN_CAMPAIGN", "PUBLISH_CONTENT", "SUBMIT_PROOF"] as const) {
      const v = governor.evaluate({ level: 1, action });
      expect(v.decision).toBe("REQUIRE_HUMAN_APPROVAL");
      expect(v.reason).toContain("GUIDED");
    }
  });
});

describe("AutonomyGovernor — level 2 SUPERVISED (default)", () => {
  it("joins need human approval; publishing/submission run automatically", () => {
    expect(governor.evaluate({ level: 2, action: "JOIN_CAMPAIGN" }).decision).toBe("REQUIRE_HUMAN_APPROVAL");
    expect(governor.evaluate({ level: 2, action: "PUBLISH_CONTENT" }).decision).toBe("ALLOW");
    expect(governor.evaluate({ level: 2, action: "SUBMIT_PROOF" }).decision).toBe("ALLOW");
  });
});

describe("AutonomyGovernor — level 3 HIGH_AUTONOMY", () => {
  it("auto-joins only above the trust + total floors", () => {
    const cleared = governor.evaluate({ level: 3, action: "JOIN_CAMPAIGN", trustScore: AUTO_JOIN_TRUST_FLOOR, totalScore: AUTO_JOIN_TOTAL_FLOOR });
    expect(cleared.decision).toBe("ALLOW");
    expect(cleared.reason).toContain("auto-join cleared");

    const belowTrust = governor.evaluate({ level: 3, action: "JOIN_CAMPAIGN", trustScore: AUTO_JOIN_TRUST_FLOOR - 1, totalScore: 90 });
    expect(belowTrust.decision).toBe("REQUIRE_HUMAN_APPROVAL");

    const belowTotal = governor.evaluate({ level: 3, action: "JOIN_CAMPAIGN", trustScore: 90, totalScore: AUTO_JOIN_TOTAL_FLOOR - 1 });
    expect(belowTotal.decision).toBe("REQUIRE_HUMAN_APPROVAL");
  });

  it("publishing still requires approval at level 3", () => {
    expect(governor.evaluate({ level: 3, action: "PUBLISH_CONTENT" }).decision).toBe("REQUIRE_HUMAN_APPROVAL");
  });
});

describe("AutonomyGovernor — level 4 AUTONOMOUS", () => {
  it("auto-publishes and auto-submits but NEVER auto-spends or auto-creates accounts", () => {
    expect(governor.evaluate({ level: 4, action: "PUBLISH_CONTENT", trustScore: 90, totalScore: 90 }).decision).toBe("ALLOW");
    expect(governor.evaluate({ level: 4, action: "SUBMIT_PROOF" }).decision).toBe("ALLOW");

    const spend = governor.evaluate({ level: 4, action: "SPEND_MONEY" });
    expect(spend.decision).toBe("REQUIRE_HUMAN_APPROVAL");
    expect(spend.reason).toContain("never auto-spends");

    const account = governor.evaluate({ level: 4, action: "CREATE_ACCOUNT" });
    expect(account.decision).toBe("REQUIRE_HUMAN_APPROVAL");
    expect(account.reason).toContain("operator authorization");
  });

  it("auto-join still respects the floors at level 4 — safety beats autonomy", () => {
    expect(governor.evaluate({ level: 4, action: "JOIN_CAMPAIGN", trustScore: 95, totalScore: 90 }).decision).toBe("ALLOW");
    const low = governor.evaluate({ level: 4, action: "JOIN_CAMPAIGN", trustScore: 50, totalScore: 55 });
    expect(low.decision).toBe("REQUIRE_HUMAN_APPROVAL");
    expect(low.reason).toContain("safety always wins");
  });
});

describe("AutonomyGovernor — safety overrides at EVERY level", () => {
  it("an open blocking checkpoint gates even at level 4", () => {
    for (const level of [0, 1, 2, 3, 4]) {
      const v = governor.evaluate({ level, action: "PUBLISH_CONTENT", blockingCheckpointOpen: true });
      expect(v.decision).toBe("REQUIRE_HUMAN_APPROVAL");
      expect(v.reason).toContain("every autonomy level");
    }
  });

  it("compliance failure denies at every level", () => {
    for (const level of [0, 1, 2, 3, 4]) {
      expect(governor.evaluate({ level, action: "PUBLISH_CONTENT", complianceFailed: true }).decision).toBe("DENY");
    }
  });
});

describe("autonomy level helpers", () => {
  it("clamps invalid levels and names them", () => {
    expect(loadAutonomyLevel(null)).toBe(2);
    expect(loadAutonomyLevel(undefined)).toBe(2);
    expect(loadAutonomyLevel(99)).toBe(4);
    expect(loadAutonomyLevel(-3)).toBe(0);
    expect(loadAutonomyLevel(2.7)).toBe(3);
    expect(autonomyLevelName(4)).toBe("AUTONOMOUS");
    expect(autonomyLevelName(0)).toBe("OBSERVE_ONLY");
  });
});

// ---------------------------------------------------------------------------
// Audience insight aggregation
// ---------------------------------------------------------------------------

describe("aggregateAudienceInsight — honest data handling", () => {
  const snap = (capturedAt: string, metrics: Array<[string, number]>) => ({
    capturedAt,
    metrics: metrics.map(([metric, value]) => ({ platform: "youtube", metric, value, timestamp: capturedAt })),
  });

  it("INSUFFICIENT_DATA when no snapshots exist — nothing inferred", () => {
    const insight = aggregateAudienceInsight("youtube", []);
    expect(insight.dataAvailable).toBe(false);
    expect(insight.engagementPatterns).toBeNull();
    expect(insight.notes).toContain("INSUFFICIENT_DATA");
  });

  it("computes real engagement patterns from actual snapshots", () => {
    const insight = aggregateAudienceInsight("youtube", [
      snap("2026-08-01T10:00:00Z", [["views", 1000], ["likes", 50], ["comments", 5]]),
      snap("2026-08-02T10:00:00Z", [["views", 2000], ["likes", 140], ["comments", 20]]),
    ]);
    expect(insight.dataAvailable).toBe(true);
    // (50+5)/1000 = 5.5%; (140+20)/2000 = 8%
    expect(insight.engagementPatterns!["2026-08-01"]).toBe(5.5);
    expect(insight.engagementPatterns!["2026-08-02"]).toBe(8);
    expect(insight.derivedFrom).toContainEqual({ metric: "views", observations: 2 });
    expect(insight.notes).toContain("REAL");
    // Demographics honestly stay unknown.
    expect(insight.notes).toContain("stay UNKNOWN");
  });

  it("PARTIAL_DATA when views exist but no likes/comments", () => {
    const insight = aggregateAudienceInsight("youtube", [snap("2026-08-01T10:00:00Z", [["views", 1000]])]);
    expect(insight.dataAvailable).toBe(false);
    expect(insight.notes).toContain("PARTIAL_DATA");
  });

  it("filters metrics to the requested platform", () => {
    const mixed = [
      {
        capturedAt: "2026-08-01T10:00:00Z",
        metrics: [
          { platform: "instagram", metric: "reach", value: 500, timestamp: "" },
          { platform: "instagram", metric: "likes", value: 40, timestamp: "" },
        ],
      },
    ];
    const yt = aggregateAudienceInsight("youtube", mixed);
    expect(yt.dataAvailable).toBe(false); // instagram metrics don't count for youtube
    const ig = aggregateAudienceInsight("instagram", mixed);
    expect(ig.dataAvailable).toBe(true);
    expect(ig.engagementPatterns!["2026-08-01"]).toBe(8); // 40/500
  });
});
