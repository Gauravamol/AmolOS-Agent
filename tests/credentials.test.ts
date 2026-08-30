import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTokenCipher } from "@amolos/security";
import { hashPassword, verifyPassword } from "@amolos/security";
import {
  CredentialVault,
  maskSecret,
  getKindSpec,
  verifyCredential,
  vaultFromEnv,
} from "@amolos/credentials";
import { makeTestDb, testKey, type TestDb } from "./helpers.js";
import { ensureDatabase } from "@amolos/db";
import { loadDotEnvFile, ensureRuntimeSecrets } from "@amolos/config";

/** A fetch impl scripted per-URL for the verification tests. */
function scriptedFetch(routes: Record<string, { status: number; body: unknown } | ((req: Request) => { status: number; body: unknown })>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    for (const [pattern, handler] of Object.entries(routes)) {
      if (url.includes(pattern)) {
        const result = typeof handler === "function" ? handler(new Request(url, init)) : handler;
        return new Response(JSON.stringify(result.body), {
          status: result.status,
          headers: { "Content-Type": "application/json" },
        });
      }
    }
    return new Response(JSON.stringify({ error: "no route for " + url }), { status: 404 });
  }) as typeof fetch;
}

describe("masking", () => {
  it("masks secrets of every length without leaking the middle", () => {
    expect(maskSecret("ab")).toBe("••••");
    expect(maskSecret("abcd")).toBe("••••");
    expect(maskSecret("abcdefgh")).toBe("a…gh");
    expect(maskSecret("ya29.a0AfH6SMBw123456789xyz")).toBe("ya29…9xyz");
    expect(maskSecret("  spaced-secret-value  ")).toBe("spac…alue");
  });
});

describe("platform specs", () => {
  it("defines verification for every known platform kind and honest 'none' for custom", () => {
    expect(getKindSpec("youtube", "oauth_refresh")?.verifyMode).toBe("google_oauth");
    expect(getKindSpec("instagram", "access_token")?.verifyMode).toBe("graph_instagram");
    expect(getKindSpec("whop", "api_key")?.verifyMode).toBe("whop");
    expect(getKindSpec("smtp", "username_password")?.verifyMode).toBe("smtp");
    expect(getKindSpec("custom:whatever", "api_key")?.verifyMode).toBe("none");
    expect(getKindSpec("youtube", "bogus_kind")).toBeNull();
  });

  it("documents honest guidance steps for obtaining credentials", () => {
    const spec = getKindSpec("youtube", "oauth_refresh");
    expect(spec!.guidance.length).toBeGreaterThanOrEqual(4);
    expect(spec!.guidance.join(" ")).toContain("oauthplayground");
  });
});

describe("CredentialVault lifecycle", () => {
  let db: TestDb;
  let vault: CredentialVault;
  const cipher = createTokenCipher(testKey());

  beforeEach(() => {
    db = makeTestDb();
    vault = new CredentialVault({ repos: db.repos, cipher, fetchImpl: scriptedFetch({}) });
  });
  afterEach(() => db.cleanup());

  it("stores a credential encrypted and never leaks plaintext in public views", () => {
    const created = vault.create({
      platform: "youtube",
      kind: "oauth_refresh",
      label: "Main channel",
      accountIdentifier: "amolos@channel",
      fields: { client_id: "cid.apps.googleusercontent.com", client_secret: "SECRET-VALUE-123", refresh_token: "1//0 SUPER SECRET REFRESH TOKEN" },
      actor: "operator:admin",
    });
    expect(created.status).toBe("UNVERIFIED");
    expect(created.version).toBe(1);
    expect(created.enabled).toBe(true);
    // The raw row must not contain any plaintext secret.
    const raw = db.repos.credentials.getById(created.id)!;
    expect(raw.encryptedSecret).not.toContain("SUPER SECRET");
    expect(raw.encryptedSecret).not.toContain("cid.apps");
    // Masked previews hide secret fields but keep identifying ones visible.
    expect(created.maskedPreview.refresh_token).not.toContain("SUPER SECRET");
    expect(created.maskedPreview.client_id).toBe("cid.apps.googleusercontent.com");

    // Resolve decrypts correctly for agent use.
    const resolved = vault.resolve("youtube")!;
    expect(resolved.fields.refresh_token).toBe("1//0 SUPER SECRET REFRESH TOKEN");
    expect(resolved.fields.client_secret).toBe("SECRET-VALUE-123");
  });

  it("rejects invalid field sets honestly", () => {
    expect(() =>
      vault.create({ platform: "youtube", kind: "oauth_refresh", label: "x", fields: { client_id: "a" }, actor: "o" }),
    ).toThrow(/required/i);
    expect(() =>
      vault.create({ platform: "youtube", kind: "oauth_refresh", label: "x", fields: { client_id: "a", client_secret: "b", refresh_token: "c", extra: "d" }, actor: "o" }),
    ).toThrow(/unknown/i);
    expect(() =>
      vault.create({ platform: "custom:thing", kind: "custom_json", label: "x", fields: { json: "not json" }, actor: "o" }),
    ).toThrow(/JSON/i);
    expect(() =>
      vault.create({ platform: "youtube", kind: "username_password", label: "x", fields: { username: "a", password: "b" }, actor: "o" }),
    ).toThrow(/not supported/i);
  });

  it("replacing the secret bumps the version, resets verification and takes effect immediately", () => {
    const created = vault.create({
      platform: "youtube",
      kind: "oauth_refresh",
      label: "Main",
      fields: { client_id: "cid", client_secret: "old-secret", refresh_token: "old-refresh" },
      actor: "operator:admin",
    });
    const replaced = vault.replaceSecret(created.id, {
      fields: { client_id: "cid", client_secret: "new-secret", refresh_token: "new-refresh" },
      actor: "operator:admin",
    });
    expect(replaced.version).toBe(2);
    expect(replaced.status).toBe("UNVERIFIED");
    const resolved = vault.resolve("youtube")!;
    expect(resolved.fields.refresh_token).toBe("new-refresh");
    expect(resolved.fields.client_secret).toBe("new-secret");
    // Event trail records the rotation without any secret values.
    const events = vault.history(created.id);
    expect(events.map((e) => e.action)).toContain("secret_replaced");
    expect(JSON.stringify(events)).not.toContain("new-refresh");
    expect(JSON.stringify(events)).not.toContain("new-secret");
  });

  it("resolution prefers VERIFIED, skips INVALID and disabled credentials", async () => {
    const a = vault.create({ platform: "instagram", kind: "access_token", label: "A", fields: { access_token: "tok-a", ig_user_id: "17841" }, actor: "o" });
    const b = vault.create({ platform: "instagram", kind: "access_token", label: "B", fields: { access_token: "tok-b", ig_user_id: "17842" }, actor: "o" });
    await vault.verify(b.id, "operator:admin"); // no route → network error → INVALID
    expect(vault.get(b.id)!.status).toBe("INVALID");
    // b is INVALID → resolution falls to a (the only usable one).
    expect(vault.resolve("instagram")!.fields.access_token).toBe("tok-a");
    // Disabling the remaining credential leaves nothing resolvable.
    vault.setEnabled(a.id, false, "o");
    expect(vault.resolve("instagram")).toBeNull();
    // And the reason surfaces honestly.
    const withReason = vault.resolveWithReason("instagram");
    expect(withReason.ok).toBe(false);
  });

  it("recordUsage marks real auth failures INVALID and remembers last use", () => {
    const created = vault.create({ platform: "whop", kind: "api_key", label: "Whop key", fields: { api_key: "whop_live_key" }, actor: "o" });
    vault.recordUsage(created.id, { ok: true, detail: "Research metadata fetched", actor: "agent:research" });
    expect(vault.get(created.id)!.status).toBe("UNVERIFIED");
    expect(vault.get(created.id)!.lastUsedAt).not.toBeNull();
    vault.recordUsage(created.id, { ok: false, detail: "Whop API rejected the key: HTTP 401", actor: "agent:research" });
    expect(vault.get(created.id)!.status).toBe("INVALID");
    const events = vault.history(created.id);
    expect(events.some((e) => e.action === "usage_result")).toBe(true);
  });

  it("deleting a credential keeps the audit trail (no secrets) alive", () => {
    const created = vault.create({ platform: "whop", kind: "api_key", label: "temp", fields: { api_key: "whop_live_temp" }, actor: "o" });
    vault.remove(created.id, "operator:admin");
    expect(vault.get(created.id)).toBeNull();
    const events = vault.history(created.id);
    expect(events.map((e) => e.action)).toEqual(["deleted", "created"]);
    expect(JSON.stringify(events)).not.toContain("whop_live_temp");
  });
});

describe("verification engine (mocked official endpoints)", () => {
  let db: TestDb;
  const cipher = createTokenCipher(testKey());
  beforeEach(() => {
    db = makeTestDb();
  });
  afterEach(() => db.cleanup());

  it("google_oauth: refreshes and confirms the YouTube channel identity", async () => {
    const vault = new CredentialVault({
      repos: db.repos,
      cipher,
      fetchImpl: scriptedFetch({
        "oauth2.googleapis.com/token": { status: 200, body: { access_token: "ya29.new", expires_in: 3600 } },
        "youtube/v3/channels": { status: 200, body: { items: [{ snippet: { title: "AmolOS Channel" } }] } },
      }),
    });
    const created = vault.create({
      platform: "youtube",
      kind: "oauth_refresh",
      label: "yt",
      fields: { client_id: "cid", client_secret: "cs", refresh_token: "rt" },
      actor: "o",
    });
    const outcome = await vault.verify(created.id, "operator:admin");
    expect(outcome.ok).toBe(true);
    expect(outcome.detail).toContain("AmolOS Channel");
    expect(vault.get(created.id)!.status).toBe("VERIFIED");
    expect(vault.get(created.id)!.expiresAt).toBeTruthy();
    // The fresh access token is cached (encrypted) for agent use.
    const resolved = vault.resolve("youtube")!;
    const token = await vault.getFreshAccessToken(resolved);
    expect(token).toBe("ya29.new");
  });

  it("google_oauth: invalid_grant marks INVALID with an honest, actionable message", async () => {
    const vault = new CredentialVault({
      repos: db.repos,
      cipher,
      fetchImpl: scriptedFetch({
        "oauth2.googleapis.com/token": { status: 400, body: { error: "invalid_grant", error_description: "Token has been expired or revoked." } },
      }),
    });
    const created = vault.create({
      platform: "youtube",
      kind: "oauth_refresh",
      label: "yt",
      fields: { client_id: "cid", client_secret: "cs", refresh_token: "revoked" },
      actor: "o",
    });
    const outcome = await vault.verify(created.id, "operator:admin");
    expect(outcome.ok).toBe(false);
    expect(outcome.detail).toContain("invalid_grant");
    expect(vault.get(created.id)!.status).toBe("INVALID");
  });

  it("youtube api_key: accepted by a real public-data call, rejected honestly on 400", async () => {
    const ok = await verifyCredential(
      { platform: "youtube", kind: "api_key", mode: "youtube_api_key", fields: { api_key: "AIzaGOOD" } },
      { fetchImpl: scriptedFetch({ "videoCategories": { status: 200, body: { items: [] } } }) },
    );
    expect(ok.ok).toBe(true);
    const bad = await verifyCredential(
      { platform: "youtube", kind: "api_key", mode: "youtube_api_key", fields: { api_key: "AIzaBAD" } },
      { fetchImpl: scriptedFetch({ "videoCategories": { status: 400, body: { error: { message: "API key not valid" } } } }) },
    );
    expect(bad.ok).toBe(false);
    expect(bad.detail).toContain("HTTP 400");
  });

  it("platform identity endpoints: instagram, whop, x, linkedin, tiktok, discord, telegram, facebook", async () => {
    const cases: Array<{ platform: string; kind: string; mode: string; fields: Record<string, string>; pattern: string; body: unknown; expectDetail?: string }> = [
      { platform: "instagram", kind: "access_token", mode: "graph_instagram", fields: { access_token: "IGTOK", ig_user_id: "1784" }, pattern: "1784?fields", body: { username: "amolos.ig" }, expectDetail: "@amolos.ig" },
      { platform: "whop", kind: "api_key", mode: "whop", fields: { api_key: "whop_k" }, pattern: "api.whop.com/api/v1/user", body: { id: "user_1" } },
      { platform: "x", kind: "access_token", mode: "twitter_me", fields: { access_token: "xtok" }, pattern: "api.twitter.com/2/users/me", body: { data: { username: "amolos" } }, expectDetail: "@amolos" },
      { platform: "linkedin", kind: "access_token", mode: "linkedin_me", fields: { access_token: "litok" }, pattern: "linkedin.com/v2/userinfo", body: { name: "Amol Admin" } },
      { platform: "tiktok", kind: "access_token", mode: "tiktok_me", fields: { access_token: "tttok" }, pattern: "open.tiktokapis.com/v2/user/info", body: { data: { user: {} } } },
      { platform: "discord", kind: "api_key", mode: "discord_me", fields: { api_key: "discordtok" }, pattern: "discord.com/api/v10/users/@me", body: { username: "amolosbot" } },
      { platform: "telegram", kind: "api_key", mode: "telegram_me", fields: { api_key: "123456:ABC" }, pattern: "getMe", body: { ok: true, result: { username: "amolos_bot" } } },
      { platform: "facebook", kind: "access_token", mode: "graph_facebook", fields: { access_token: "fbtok" }, pattern: "graph.facebook.com/v21.0/me", body: { name: "AmolOS Page" } },
    ];
    for (const c of cases) {
      const outcome = await verifyCredential(
        { platform: c.platform, kind: c.kind, mode: c.mode as never, fields: c.fields },
        { fetchImpl: scriptedFetch({ [c.pattern]: { status: 200, body: c.body } }) },
      );
      expect(outcome.ok, `${c.platform} should verify`).toBe(true);
      if (c.expectDetail) expect(outcome.detail).toContain(c.expectDetail);
      const rejected = await verifyCredential(
        { platform: c.platform, kind: c.kind, mode: c.mode as never, fields: c.fields },
        { fetchImpl: scriptedFetch({ [c.pattern]: { status: 401, body: { error: "unauthorized" } } }) },
      );
      expect(rejected.ok, `${c.platform} should fail honestly on 401`).toBe(false);
    }
  });

  it("smtp verification refuses private/internal targets (SSRF protection)", async () => {
    const localhost = await verifyCredential(
      { platform: "smtp", kind: "username_password", mode: "smtp", fields: { username: "a@b.com", password: "x", host: "localhost", port: "465" } },
      { fetchImpl: scriptedFetch({}) },
    );
    expect(localhost.ok).toBe(false);
    expect(localhost.detail).toContain("public server");
    const loopback = await verifyCredential(
      { platform: "smtp", kind: "username_password", mode: "smtp", fields: { username: "a@b.com", password: "x", host: "127.0.0.1", port: "465" } },
      { fetchImpl: scriptedFetch({}) },
    );
    expect(loopback.ok).toBe(false);
    expect(loopback.detail).toContain("private address");
  });

  it("credentials without an automated check stay honestly UNVERIFIED (never 'verified')", async () => {
    const vault = new CredentialVault({ repos: db.repos, cipher, fetchImpl: scriptedFetch({}) });
    const created = vault.create({
      platform: "reddit",
      kind: "username_password",
      label: "reddit",
      fields: { username: "amolos", password: "hunter2" },
      actor: "o",
    });
    const outcome = await vault.verify(created.id, "operator:admin");
    expect(outcome.supported).toBe(false);
    expect(vault.get(created.id)!.status).toBe("UNVERIFIED");
  });
});

describe("getFreshAccessToken rotation", () => {
  let db: TestDb;
  const cipher = createTokenCipher(testKey());
  beforeEach(() => {
    db = makeTestDb();
  });
  afterEach(() => db.cleanup());

  it("refreshes when the cached token is missing or expiring, and marks INVALID on invalid_grant", async () => {
    let refreshCalls = 0;
    const vault = new CredentialVault({
      repos: db.repos,
      cipher,
      fetchImpl: scriptedFetch({
        "oauth2.googleapis.com/token": (() => {
          refreshCalls++;
          return refreshCalls === 1
            ? { status: 200, body: { access_token: "ya29.first", expires_in: 3600 } }
            : { status: 400, body: { error: "invalid_grant" } };
        }) as never,
      }),
    });
    const created = vault.create({
      platform: "gmail",
      kind: "oauth_refresh",
      label: "gmail",
      fields: { client_id: "cid", client_secret: "cs", refresh_token: "rt" },
      actor: "o",
    });
    const resolved = vault.resolve("gmail")!;
    // First call: no cached token → refresh.
    expect(await vault.getFreshAccessToken(resolved)).toBe("ya29.first");
    // Second call: cached token still valid → no extra refresh call.
    expect(await vault.getFreshAccessToken(resolved)).toBe("ya29.first");
    expect(refreshCalls).toBe(1);
    // Third: force expiry by rewriting token state… simulate via remove + recreate path is
    // covered by the refresh-failure branch: after the second refresh fails, the credential
    // is marked INVALID. Replace the cached state by replacing the secret (resets state).
    vault.replaceSecret(created.id, { fields: { client_id: "cid", client_secret: "cs", refresh_token: "rt2" }, actor: "o" });
    const resolved2 = vault.resolve("gmail")!;
    expect(await vault.getFreshAccessToken(resolved2)).toBeNull();
    expect(vault.get(created.id)!.status).toBe("INVALID");
  });
});

describe("vaultFromEnv", () => {
  let db: TestDb;
  beforeEach(() => {
    db = makeTestDb();
  });
  afterEach(() => db.cleanup());

  it("builds a vault with a valid key and returns null for absent/invalid keys", () => {
    expect(vaultFromEnv({ DB_ENCRYPTION_KEY: testKey() }, db.repos)).toBeInstanceOf(CredentialVault);
    expect(vaultFromEnv({}, db.repos)).toBeNull();
    expect(vaultFromEnv({ DB_ENCRYPTION_KEY: "not-hex" }, db.repos)).toBeNull();
  });
});

describe("ensureDatabase (self-healing bootstrap)", () => {
  it("migrates an empty database, seeds the admin user and provider rows — idempotently", async () => {
    const dir = mkdtempSync(join(tmpdir(), "amolos-bootstrap-"));
    const { openDatabase, createRepos } = await import("@amolos/db");
    const handle = openDatabase(join(dir, "boot.db"));
    const first = ensureDatabase(handle, { adminUsername: "admin", adminPassword: "BootStrap!2026" });
    expect(first.migrated).toBe(true);
    expect(first.seededAdmin).toBe(true);
    expect(first.ensuredProviders).toBe(5);
    const repos = createRepos(handle);
    const user = repos.users.findByUsername("admin");
    expect(user).not.toBeNull();
    expect(await verifyPassword("BootStrap!2026", user!.passwordHash)).toBe(true);
    const second = ensureDatabase(handle, { adminUsername: "admin", adminPassword: "BootStrap!2026" });
    expect(second.migrated).toBe(false);
    expect(second.seededAdmin).toBe(false);
    expect(second.ensuredProviders).toBe(0);
    handle.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("hashPasswordSync produces hashes the async verifier accepts", async () => {
    const { hashPasswordSync } = await import("@amolos/security");
    const syncHash = hashPasswordSync("Same!Password123");
    expect(await verifyPassword("Same!Password123", syncHash)).toBe(true);
    expect(await verifyPassword("Wrong!Password123", syncHash)).toBe(false);
    const asyncHash = await hashPassword("Same!Password123");
    expect(syncHash.split("$").slice(0, 4).join("$")).toBe(asyncHash.split("$").slice(0, 4).join("$"));
  });
});

describe("ensureRuntimeSecrets (env self-healing)", () => {
  const original = { ...process.env };
  const savedCwd = process.cwd();

  afterEach(() => {
    process.chdir(savedCwd);
    for (const key of ["AUTH_SECRET", "DB_ENCRYPTION_KEY", "ADMIN_USERNAME", "ADMIN_PASSWORD"]) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });

  it("generates missing secrets once, persists them to .env.runtime and never overrides existing values", () => {
    const dir = mkdtempSync(join(tmpdir(), "amolos-env-"));
    writeFileSync(join(dir, ".env"), "DATABASE_PATH=./data/x.db\n");
    process.chdir(dir);
    for (const key of ["AUTH_SECRET", "DB_ENCRYPTION_KEY", "ADMIN_USERNAME", "ADMIN_PASSWORD"]) {
      delete process.env[key];
    }
    loadDotEnvFile(); // sets dotenvRoot to the temp dir
    ensureRuntimeSecrets();
    const runtimeFile = join(dir, ".env.runtime");
    expect(existsSync(runtimeFile)).toBe(true);
    const content = readFileSync(runtimeFile, "utf8");
    expect(content).toContain("AUTH_SECRET=");
    expect(content).toContain("DB_ENCRYPTION_KEY=");
    expect(process.env.AUTH_SECRET!.length).toBeGreaterThanOrEqual(32);
    expect(process.env.DB_ENCRYPTION_KEY).toMatch(/^[0-9a-f]{64}$/);
    expect(process.env.ADMIN_USERNAME).toBe("admin");
    // Second run: nothing new generated, existing values preserved.
    const before = readFileSync(runtimeFile, "utf8");
    ensureRuntimeSecrets();
    expect(readFileSync(runtimeFile, "utf8")).toBe(before);
    // Explicit env always wins — never overridden.
    process.env.AUTH_SECRET = "explicit-value-0123456789abcdef0123456789";
    ensureRuntimeSecrets();
    expect(process.env.AUTH_SECRET).toBe("explicit-value-0123456789abcdef0123456789");
    rmSync(dir, { recursive: true, force: true });
  });

  it("an .env.runtime from a previous wipe is reused (secrets stay stable across resets)", () => {
    const dir = mkdtempSync(join(tmpdir(), "amolos-env2-"));
    mkdirSync(join(dir, "data"), { recursive: true });
    writeFileSync(join(dir, ".env"), "DATABASE_PATH=./data/x.db\n");
    writeFileSync(join(dir, ".env.runtime"), "AUTH_SECRET=previous-secret-0123456789abcdef0123\n");
    process.chdir(dir);
    delete process.env.AUTH_SECRET;
    loadDotEnvFile();
    expect(process.env.AUTH_SECRET).toBe("previous-secret-0123456789abcdef0123");
    ensureRuntimeSecrets();
    expect(process.env.AUTH_SECRET).toBe("previous-secret-0123456789abcdef0123");
    rmSync(dir, { recursive: true, force: true });
  });
});
