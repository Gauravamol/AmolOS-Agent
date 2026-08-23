import { createRepos, openDatabase } from "@amolos/db";
import { loadEnv, credentialStatus } from "@amolos/config";

const env = loadEnv();
const handle = openDatabase(env.DATABASE_PATH);
const repos = createRepos(handle);

if (repos.users.count() === 0) {
  await repos.users.createAdmin(env.ADMIN_USERNAME, env.ADMIN_PASSWORD);
  console.log(`Seeded admin user '${env.ADMIN_USERNAME}'.`);
} else {
  console.log("Admin user already exists; skipping.");
}

const creds = credentialStatus(env);
repos.oauth.ensureProviders([
  { provider: "youtube", credentialsConfigured: creds.youtube },
  { provider: "instagram", credentialsConfigured: creds.instagram },
  { provider: "gmail", credentialsConfigured: creds.gmail },
  { provider: "whop", credentialsConfigured: creds.whop },
  { provider: "zai", credentialsConfigured: creds.zai },
]);
console.log("OAuth connection rows ensured (disconnected states only; no tokens stored).");
handle.close();
