import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import { users, oauthConnections } from "./schema.js";
import { hashPassword, hashPasswordSync, verifyPassword } from "@amolos/security";

export interface UserRow {
  id: string;
  username: string;
  passwordHash: string;
  role: string;
  createdAt: string;
  updatedAt: string;
}

export class UserRepo {
  constructor(private readonly db: DB) {}

  async createAdmin(username: string, password: string): Promise<UserRow> {
    const now = nowIso();
    const row = {
      id: randomUUID(),
      username,
      passwordHash: await hashPassword(password),
      role: "admin",
      createdAt: now,
      updatedAt: now,
    };
    this.db.insert(users).values(row).run();
    return row;
  }

  findByUsername(username: string): UserRow | null {
    const rows = this.db.select().from(users).where(eq(users.username, username)).all();
    return (rows[0] as UserRow | undefined) ?? null;
  }

  count(): number {
    return this.db.select({ id: users.id }).from(users).all().length;
  }

  listAll(): UserRow[] {
    return this.db.select().from(users).all() as UserRow[];
  }

  /** Change an existing user's login password (scrypt hash replaced). */
  updatePassword(userId: string, newPassword: string): void {
    this.db
      .update(users)
      .set({ passwordHash: hashPasswordSync(newPassword), updatedAt: nowIso() })
      .where(eq(users.id, userId))
      .run();
  }

  /** Rename a user's login username. Returns false when the name is taken. */
  updateUsername(userId: string, newUsername: string): boolean {
    if (this.findByUsername(newUsername)?.id === userId) return true; // no-op
    if (this.findByUsername(newUsername) !== null) return false;
    this.db
      .update(users)
      .set({ username: newUsername, updatedAt: nowIso() })
      .where(eq(users.id, userId))
      .run();
    return true;
  }

  /** Verify a password against a stored hash (used by the CLI smoke check). */
  async checkPassword(userId: string, password: string): Promise<boolean> {
    const row = this.db.select().from(users).where(eq(users.id, userId)).all()[0] as
      | UserRow
      | undefined;
    return row !== undefined && (await verifyPassword(password, row.passwordHash));
  }
}

export class OAuthConnectionRepo {
  constructor(private readonly db: DB) {}

  /** Ensure a row exists for each provider, initially NOT_CONNECTED/REQUIRES_CREDENTIALS. */
  ensureProviders(providers: Array<{ provider: string; credentialsConfigured: boolean }>): void {
    for (const p of providers) {
      const existing = this.db
        .select()
        .from(oauthConnections)
        .where(eq(oauthConnections.provider, p.provider))
        .all();
      if (existing.length === 0) {
        const now = nowIso();
        this.db
          .insert(oauthConnections)
          .values({
            id: randomUUID(),
            provider: p.provider,
            status: p.credentialsConfigured ? "NOT_CONNECTED" : "REQUIRES_CREDENTIALS",
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }
    }
  }

  list() {
    // encryptedCredentials intentionally excluded — never returned to frontend
    return this.db
      .select({
        id: oauthConnections.id,
        provider: oauthConnections.provider,
        status: oauthConnections.status,
        accountName: oauthConnections.accountName,
        scopes: oauthConnections.scopes,
        lastCheckedAt: oauthConnections.lastCheckedAt,
        createdAt: oauthConnections.createdAt,
        updatedAt: oauthConnections.updatedAt,
      })
      .from(oauthConnections)
      .all();
  }
}
