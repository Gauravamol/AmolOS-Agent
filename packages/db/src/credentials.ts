import { randomUUID } from "node:crypto";
import { desc, eq, and } from "drizzle-orm";
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import { platformCredentials, platformCredentialEvents } from "./schema.js";

export interface CredentialRow {
  id: string;
  platform: string;
  kind: string;
  label: string;
  status: string;
  enabled: boolean;
  version: number;
  encryptedSecret: string;
  fieldNames: string;
  maskedPreview: string;
  accountIdentifier: string | null;
  tokenState: string | null;
  expiresAt: string | null;
  lastVerifiedAt: string | null;
  lastVerifiedResult: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CredentialEventRow {
  id: string;
  credentialId: string;
  action: string;
  actor: string;
  detail: string | null;
  createdAt: string;
}

/**
 * Credential Vault repository. Secrets are written only as the caller's
 * AES-256-GCM blob; this layer never sees plaintext. The events table is
 * append-only and deliberately has no FK so the audit trail survives
 * credential deletion.
 */
export class CredentialRepo {
  constructor(private readonly db: DB) {}

  insert(input: {
    platform: string;
    kind: string;
    label: string;
    encryptedSecret: string;
    fieldNames: string[];
    maskedPreview: Record<string, string>;
    accountIdentifier?: string | null;
  }): CredentialRow {
    const now = nowIso();
    const row = {
      id: randomUUID(),
      platform: input.platform,
      kind: input.kind,
      label: input.label,
      status: "UNVERIFIED",
      enabled: true,
      version: 1,
      encryptedSecret: input.encryptedSecret,
      fieldNames: JSON.stringify(input.fieldNames),
      maskedPreview: JSON.stringify(input.maskedPreview),
      accountIdentifier: input.accountIdentifier ?? null,
      tokenState: null,
      expiresAt: null,
      lastVerifiedAt: null,
      lastVerifiedResult: null,
      lastUsedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.db.insert(platformCredentials).values(row).run();
    return row as unknown as CredentialRow;
  }

  getById(id: string): CredentialRow | null {
    const rows = this.db.select().from(platformCredentials).where(eq(platformCredentials.id, id)).all();
    return (rows[0] as CredentialRow | undefined) ?? null;
  }

  list(): CredentialRow[] {
    return this.db.select().from(platformCredentials).orderBy(desc(platformCredentials.updatedAt)).all() as CredentialRow[];
  }

  /** Enabled credentials for a platform, newest verification first (the vault ranks further). */
  listEnabledByPlatform(platform: string): CredentialRow[] {
    return this.db
      .select()
      .from(platformCredentials)
      .where(and(eq(platformCredentials.platform, platform), eq(platformCredentials.enabled, true)))
      .all() as CredentialRow[];
  }

  count(): number {
    return this.db.select({ id: platformCredentials.id }).from(platformCredentials).all().length;
  }

  /** Replace the secret blob wholesale (rotate) — bumps the version. */
  replaceSecret(
    id: string,
    input: { encryptedSecret: string; fieldNames: string[]; maskedPreview: Record<string, string>; version: number },
  ): void {
    this.db
      .update(platformCredentials)
      .set({
        encryptedSecret: input.encryptedSecret,
        fieldNames: JSON.stringify(input.fieldNames),
        maskedPreview: JSON.stringify(input.maskedPreview),
        version: input.version,
        // A replaced secret is a NEW secret — honest reset of all derived state.
        status: "UNVERIFIED",
        tokenState: null,
        expiresAt: null,
        lastVerifiedAt: null,
        lastVerifiedResult: null,
        updatedAt: nowIso(),
      })
      .where(eq(platformCredentials.id, id))
      .run();
  }

  updateMeta(id: string, input: { label?: string; accountIdentifier?: string | null }): void {
    const patch: Record<string, unknown> = { updatedAt: nowIso() };
    if (input.label !== undefined) patch.label = input.label;
    if (input.accountIdentifier !== undefined) patch.accountIdentifier = input.accountIdentifier;
    this.db.update(platformCredentials).set(patch).where(eq(platformCredentials.id, id)).run();
  }

  updateStatus(id: string, status: string): void {
    this.db.update(platformCredentials).set({ status, updatedAt: nowIso() }).where(eq(platformCredentials.id, id)).run();
  }

  setEnabled(id: string, enabled: boolean): void {
    this.db
      .update(platformCredentials)
      .set({ enabled, status: enabled ? "UNVERIFIED" : "DISABLED", updatedAt: nowIso() })
      .where(eq(platformCredentials.id, id))
      .run();
  }

  updateVerification(
    id: string,
    input: { status: string; lastVerifiedAt: string; lastVerifiedResult: Record<string, unknown>; expiresAt?: string | null },
  ): void {
    this.db
      .update(platformCredentials)
      .set({
        status: input.status,
        lastVerifiedAt: input.lastVerifiedAt,
        lastVerifiedResult: JSON.stringify(input.lastVerifiedResult),
        ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
        updatedAt: nowIso(),
      })
      .where(eq(platformCredentials.id, id))
      .run();
  }

  updateTokenState(id: string, tokenState: string | null, expiresAt?: string | null): void {
    this.db
      .update(platformCredentials)
      .set({
        tokenState,
        ...(expiresAt !== undefined ? { expiresAt } : {}),
        updatedAt: nowIso(),
      })
      .where(eq(platformCredentials.id, id))
      .run();
  }

  touchUsed(id: string): void {
    this.db.update(platformCredentials).set({ lastUsedAt: nowIso() }).where(eq(platformCredentials.id, id)).run();
  }

  remove(id: string): void {
    this.db.delete(platformCredentials).where(eq(platformCredentials.id, id)).run();
  }

  appendEvent(credentialId: string, action: string, actor: string, detail?: Record<string, unknown> | null): CredentialEventRow {
    const row = {
      id: randomUUID(),
      credentialId,
      action,
      actor,
      detail: detail ? JSON.stringify(detail) : null,
      createdAt: nowIso(),
    };
    this.db.insert(platformCredentialEvents).values(row).run();
    return row as unknown as CredentialEventRow;
  }

  listEvents(credentialId: string, limit = 100): CredentialEventRow[] {
    return this.db
      .select()
      .from(platformCredentialEvents)
      .where(eq(platformCredentialEvents.credentialId, credentialId))
      .orderBy(desc(platformCredentialEvents.createdAt))
      .limit(limit)
      .all() as CredentialEventRow[];
  }
}
