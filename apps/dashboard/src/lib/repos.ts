import { createRepos, openDatabase, type Repos } from "@amolos/db";
import { loadEnv } from "@amolos/config";
import { credentialStatus } from "@amolos/config";

/** Server-side repository singleton for the dashboard (Node runtime only). */
const globalForDb = globalThis as unknown as { __amolosRepos?: Repos };

export function getRepos(): Repos {
  if (!globalForDb.__amolosRepos) {
    const env = loadEnv();
    const handle = openDatabase(env.DATABASE_PATH);
    globalForDb.__amolosRepos = createRepos(handle);
  }
  return globalForDb.__amolosRepos;
}

export { credentialStatus };
