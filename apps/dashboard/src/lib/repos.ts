import { createRepos, openDatabase, ensureDatabase, type Repos } from "@amolos/db";
import { loadEnv } from "@amolos/config";
import { credentialStatus } from "@amolos/config";

/** Server-side repository singleton for the dashboard (Node runtime only). */
const globalForDb = globalThis as unknown as { __amolosRepos?: Repos };

export function getRepos(): Repos {
  // Re-create when the cached singleton predates a schema/repo change (e.g.
  // hot reloads during development adding new repositories like credentials
  // or autopilot).
  if (!globalForDb.__amolosRepos || !("browserSessions" in globalForDb.__amolosRepos)) {
    const env = loadEnv();
    const handle = openDatabase(env.DATABASE_PATH);
    // Self-healing boot: if the sandbox was reset (fresh/empty database),
    // migrate + seed here so the dashboard stays usable without manual steps.
    ensureDatabase(handle, {
      adminUsername: env.ADMIN_USERNAME,
      adminPassword: env.ADMIN_PASSWORD,
      providers: Object.entries(credentialStatus(env)).map(([provider, configured]) => ({
        provider,
        credentialsConfigured: configured,
      })),
    });
    globalForDb.__amolosRepos = createRepos(handle);
  }
  return globalForDb.__amolosRepos;
}

export { credentialStatus };
