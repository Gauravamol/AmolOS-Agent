import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AppError } from "@amolos/core";
import { requireAuth } from "@/lib/api-auth";
import { getVault } from "@/lib/vault";
import { getRepos } from "@/lib/repos";

const patchSchema = z
  .object({
    label: z.string().trim().min(1).max(120).optional(),
    accountIdentifier: z.string().trim().max(200).nullable().optional(),
    enabled: z.boolean().optional(),
    /** Full replacement of the secret (rotate) — write-only fields. */
    fields: z.record(z.string(), z.string().max(8192)).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to update" });

/**
 * PATCH /api/credentials/[id] — update the label/identifier, enable/disable,
 * or REPLACE the secret (password/token changed on the platform: paste the
 * new values; version bumps and the agent picks them up on the next run).
 */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth(req);
  if ("error" in auth) return auth.error;
  const vault = getVault();
  if (!vault) {
    return NextResponse.json({ error: "Credential vault unavailable." }, { status: 503 });
  }
  const { id } = await ctx.params;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
      { status: 400 },
    );
  }
  try {
    let credential = vault.get(id);
    if (!credential) return NextResponse.json({ error: "Credential not found" }, { status: 404 });
    if (parsed.data.fields) {
      credential = vault.replaceSecret(id, {
        fields: parsed.data.fields,
        actor: `operator:${auth.username}`,
      });
      getRepos().events.audit({
        action: "credentials.replace",
        actor: auth.username,
        targetType: "credential",
        targetId: id,
        details: { platform: credential.platform, version: credential.version },
      });
    }
    if (parsed.data.label !== undefined || parsed.data.accountIdentifier !== undefined) {
      credential = vault.updateMeta(id, {
        label: parsed.data.label,
        accountIdentifier: parsed.data.accountIdentifier,
        actor: `operator:${auth.username}`,
      });
    }
    if (parsed.data.enabled !== undefined) {
      credential = vault.setEnabled(id, parsed.data.enabled, `operator:${auth.username}`);
      getRepos().events.audit({
        action: parsed.data.enabled ? "credentials.enable" : "credentials.disable",
        actor: auth.username,
        targetType: "credential",
        targetId: id,
        details: { platform: credential.platform },
      });
    }
    return NextResponse.json({ credential });
  } catch (err) {
    const appErr = err instanceof AppError ? err : null;
    return NextResponse.json(
      { error: appErr?.message ?? (err instanceof Error ? err.message : "Failed to update credential") },
      { status: 400 },
    );
  }
}

/** DELETE /api/credentials/[id] — remove the secret; the audit trail survives. */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth(req);
  if ("error" in auth) return auth.error;
  const vault = getVault();
  if (!vault) {
    return NextResponse.json({ error: "Credential vault unavailable." }, { status: 503 });
  }
  const { id } = await ctx.params;
  try {
    const existing = vault.get(id);
    if (!existing) return NextResponse.json({ error: "Credential not found" }, { status: 404 });
    vault.remove(id, `operator:${auth.username}`);
    getRepos().events.audit({
      action: "credentials.delete",
      actor: auth.username,
      targetType: "credential",
      targetId: id,
      details: { platform: existing.platform, kind: existing.kind, label: existing.label },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    const appErr = err instanceof AppError ? err : null;
    return NextResponse.json(
      { error: appErr?.message ?? (err instanceof Error ? err.message : "Failed to delete credential") },
      { status: 400 },
    );
  }
}
