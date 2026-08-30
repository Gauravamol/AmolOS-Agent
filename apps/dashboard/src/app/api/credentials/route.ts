import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AppError } from "@amolos/core";
import { listPlatformSpecs, getPlatformSpec } from "@amolos/credentials";
import { requireAuth } from "@/lib/api-auth";
import { getVault } from "@/lib/vault";
import { getRepos } from "@/lib/repos";

const KINDS = ["oauth_refresh", "access_token", "api_key", "username_password", "custom_json"] as const;

const createSchema = z.object({
  platform: z.string().trim().min(1).max(64),
  kind: z.enum(KINDS),
  label: z.string().trim().min(1).max(120),
  accountIdentifier: z.string().trim().max(200).optional(),
  fields: z.record(z.string(), z.string().max(8192)),
});

/** GET /api/credentials — masked list + the platform specs the UI renders forms from. */
export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if ("error" in auth) return auth.error;
  const vault = getVault();
  if (!vault) {
    return NextResponse.json(
      { error: "Credential vault unavailable — DB_ENCRYPTION_KEY is not configured on the server." },
      { status: 503 },
    );
  }
  const platformInput = req.nextUrl.searchParams.get("platform");
  return NextResponse.json({
    credentials: vault.list(),
    specs: platformInput ? [getPlatformSpec(platformInput)] : listPlatformSpecs(),
  });
}

/** POST /api/credentials — store a new credential (encrypted; never echoed back). */
export async function POST(req: NextRequest) {
  const auth = await requireAuth(req);
  if ("error" in auth) return auth.error;
  const vault = getVault();
  if (!vault) {
    return NextResponse.json(
      { error: "Credential vault unavailable — DB_ENCRYPTION_KEY is not configured on the server." },
      { status: 503 },
    );
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
      { status: 400 },
    );
  }
  const platform = parsed.data.platform.toLowerCase();
  try {
    const credential = vault.create({
      platform,
      kind: parsed.data.kind,
      label: parsed.data.label,
      accountIdentifier: parsed.data.accountIdentifier ?? null,
      fields: parsed.data.fields,
      actor: `operator:${auth.username}`,
    });
    getRepos().events.audit({
      action: "credentials.create",
      actor: auth.username,
      targetType: "credential",
      targetId: credential.id,
      details: { platform, kind: parsed.data.kind, label: parsed.data.label }, // no secret values
    });
    return NextResponse.json({ credential }, { status: 201 });
  } catch (err) {
    const appErr = err instanceof AppError ? err : null;
    return NextResponse.json(
      { error: appErr?.message ?? (err instanceof Error ? err.message : "Failed to store credential") },
      { status: 400 },
    );
  }
}
