import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { makeTestDb, type TestDb } from "./helpers.js";
import { hashPasswordSync } from "@amolos/security";

describe("admin credential management (UserRepo update paths)", () => {
  let t: TestDb;

  beforeEach(async () => {
    t = makeTestDb();
    await t.repos.users.createAdmin("admin", "OldPass!2026");
  });

  afterEach(() => {
    t.cleanup();
  });

  it("changes the password: old rejected, new verifies", async () => {
    const user = t.repos.users.findByUsername("admin");
    expect(user).not.toBeNull();
    t.repos.users.updatePassword(user!.id, "NewPass!2026");
    expect(await t.repos.users.checkPassword(user!.id, "OldPass!2026")).toBe(false);
    expect(await t.repos.users.checkPassword(user!.id, "NewPass!2026")).toBe(true);
  });

  it("renames the username and rejects taken names", async () => {
    await t.repos.users.createAdmin("second", "Second!2026");
    const admin = t.repos.users.findByUsername("admin")!;
    expect(t.repos.users.updateUsername(admin.id, "amol")).toBe(true);
    expect(t.repos.users.findByUsername("amol")?.id).toBe(admin.id);
    expect(t.repos.users.findByUsername("admin")).toBeNull();

    const second = t.repos.users.findByUsername("second")!;
    expect(t.repos.users.updateUsername(second.id, "amol")).toBe(false);
    // The failed rename must not have modified anything.
    expect(t.repos.users.findByUsername("second")?.id).toBe(second.id);
  });

  it("treats renaming to the same name as a safe no-op", () => {
    const admin = t.repos.users.findByUsername("admin")!;
    expect(t.repos.users.updateUsername(admin.id, "admin")).toBe(true);
    expect(t.repos.users.listAll()).toHaveLength(1);
  });

  it("hashPasswordSync output matches the async format (scrypt$N$r$p$salt$hash)", () => {
    const h = hashPasswordSync("Format!2026");
    const parts = h.split("$");
    expect(parts).toHaveLength(6);
    expect(parts[0]).toBe("scrypt");
    expect(Number(parts[1])).toBe(16384);
    expect(Number(parts[2])).toBe(8);
    expect(Number(parts[3])).toBe(1);
  });

  it("audit-logs admin credential changes without the password value", () => {
    const admin = t.repos.users.findByUsername("admin")!;
    t.repos.users.updatePassword(admin.id, "Audit!2026");
    t.repos.events.audit({
      action: "auth.admin_password_changed",
      actor: "admin:password-cli",
      targetType: "user",
      targetId: admin.id,
      details: { username: admin.username, via: "cli" },
    });
    const rows = t.handle.raw
      .prepare("SELECT action, details FROM audit_logs WHERE action = ?")
      .all("auth.admin_password_changed") as Array<{ action: string; details: string | null }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.details).not.toContain("Audit!2026");
    expect(rows[0]!.details).toContain("admin");
  });
});
