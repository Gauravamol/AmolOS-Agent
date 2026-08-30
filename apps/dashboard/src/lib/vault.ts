import { CredentialVault } from "@amolos/credentials";
import { createTokenCipher } from "@amolos/security";
import { loadEnv } from "@amolos/config";
import { getRepos } from "./repos";

/**
 * Credential Vault accessor for the dashboard. The vault is stateless
 * (repo + cipher + fetch), so it is built per call — this also survives hot
 * reloads and repository upgrades cleanly. Null only when DB_ENCRYPTION_KEY
 * is missing/invalid — routes then respond honestly with "vault unavailable".
 */
export function getVault(): CredentialVault | null {
  try {
    const env = loadEnv();
    const cipher = createTokenCipher(env.DB_ENCRYPTION_KEY);
    return new CredentialVault({ repos: getRepos(), cipher });
  } catch {
    return null;
  }
}
