import { describe, it, expect } from "vitest";
import {
  createSessionToken,
  verifySessionToken,
  hashPassword,
  verifyPassword,
  SESSION_COOKIE,
} from "@amolos/security";

const SECRET = "test-secret-that-is-long-enough-for-hmac-1234567890";

describe("session tokens (HMAC-SHA-256, stateless)", () => {
  it("round-trips a valid token", async () => {
    const token = await createSessionToken(SECRET, { sub: "user-1", username: "admin" }, 3600);
    const payload = await verifySessionToken(SECRET, token);
    expect(payload).not.toBeNull();
    expect(payload?.sub).toBe("user-1");
    expect(payload?.username).toBe("admin");
    expect(payload?.exp).toBeGreaterThan(payload?.iat ?? 0);
  });

  it("rejects a tampered payload (signature mismatch)", async () => {
    const token = await createSessionToken(SECRET, { sub: "user-1", username: "admin" }, 3600);
    const [body, sig] = token.split(".");
    const tampered = `${Buffer.from(JSON.stringify({ sub: "attacker", username: "admin", iat: 1, exp: 9999999999 })).toString("base64url")}.${sig}`;
    void body;
    expect(await verifySessionToken(SECRET, tampered)).toBeNull();
  });

  it("rejects a token signed with a different secret", async () => {
    const token = await createSessionToken("another-secret-that-is-long-enough-1234567890", { sub: "u", username: "a" }, 3600);
    expect(await verifySessionToken(SECRET, token)).toBeNull();
  });

  it("rejects expired tokens", async () => {
    const token = await createSessionToken(SECRET, { sub: "user-1", username: "admin" }, -10);
    expect(await verifySessionToken(SECRET, token)).toBeNull();
  });

  it("rejects malformed tokens", async () => {
    expect(await verifySessionToken(SECRET, "")).toBeNull();
    expect(await verifySessionToken(SECRET, "not-a-token")).toBeNull();
    expect(await verifySessionToken(SECRET, "a.b.c")).toBeNull();
  });

  it("exports the cookie name", () => {
    expect(SESSION_COOKIE).toBe("amolos_session");
  });
});

describe("password hashing (scrypt)", () => {
  it("hashes and verifies a password", async () => {
    const hash = await hashPassword("correct horse battery staple");
    expect(hash).not.toContain("correct");
    expect(await verifyPassword("correct horse battery staple", hash)).toBe(true);
    expect(await verifyPassword("wrong password", hash)).toBe(false);
  });

  it("produces unique salts per hash", async () => {
    const a = await hashPassword("same-password");
    const b = await hashPassword("same-password");
    expect(a).not.toBe(b);
  });
});
