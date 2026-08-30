import { listPlatformSpecs } from "@amolos/credentials";
import { getVault } from "@/lib/vault";
import CredentialsManager from "./credentials-manager";
import type { PlatformSpec } from "@amolos/credentials";
import type { CredentialPublic } from "@amolos/credentials";

export const dynamic = "force-dynamic";

export default async function CredentialsPage() {
  const vault = getVault();
  const credentials: CredentialPublic[] = vault ? vault.list() : [];
  const specs: PlatformSpec[] = listPlatformSpecs();

  return (
    <div>
      <h1>Credentials</h1>
      <div className="panel">
        <p style={{ color: "var(--muted)", marginTop: 0 }}>
          Add or replace platform credentials at any time — YouTube, Instagram, Gmail, Whop, X and more.
          Secrets are encrypted (AES-256-GCM) before storage and never displayed again; change a password
          or token on the platform first, then paste the new value here. The agent picks it up on the
          very next job — <strong>no restart needed</strong>.
        </p>
        {!vault && (
          <p className="error" style={{ marginBottom: 0 }}>
            The credential vault is unavailable: DB_ENCRYPTION_KEY is not configured on the server, so
            credentials cannot be stored. Environment-based credentials remain in effect.
          </p>
        )}
      </div>
      <CredentialsManager initial={credentials} specs={specs} vaultAvailable={Boolean(vault)} />
    </div>
  );
}
