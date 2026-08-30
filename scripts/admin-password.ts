/**
 * Admin login credential changer / reset CLI.
 *
 * Usage (from the repo root):
 *   npm run admin:password                                     # interactive
 *   npm run admin:password -- --password <newPassword>          # change the (single) admin's password
 *   npm run admin:password -- --user admin --password <newPass> # target a specific username
 *   npm run admin:password -- --user admin --set-username amol --password <newPass>
 *
 * This is also the FORGOTTEN-PASSWORD recovery tool: it talks to the local
 * database directly, so the OLD password is never required. All changes are
 * audit-logged; the new password is never printed or stored in plaintext.
 */
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { loadEnv } from "@amolos/config";
import { createRepos, ensureDatabase, openDatabase } from "@amolos/db";

interface Args {
  user?: string;
  setUsername?: string;
  password?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === "--user" && next) {
      args.user = next;
      i++;
    } else if (a === "--set-username" && next) {
      args.setUsername = next.trim();
      i++;
    } else if (a === "--password" && next) {
      args.password = next;
      i++;
    } else {
      throw new Error(`Unknown or incomplete argument: ${a}`);
    }
  }
  return args;
}

function usage(): string {
  return [
    "Usage:",
    "  npm run admin:password                                             (interactive)",
    "  npm run admin:password -- --password <newPassword>",
    "  npm run admin:password -- --user <username> --password <newPassword>",
    "  npm run admin:password -- --user <username> --set-username <newName> --password <newPassword>",
    "",
    "Options:",
    "  --user <username>        which login to change (default: the admin user)",
    "  --set-username <name>    also rename the login username",
    "  --password <password>    new password (min 8 chars)",
  ].join("\n");
}

async function ask(question: string, fallback?: string): Promise<string> {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const answer = (await rl.question(question)).trim();
    if (answer.length === 0 && fallback !== undefined) return fallback;
    return answer;
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(usage());
    return;
  }
  const args = parseArgs(argv);

  const env = loadEnv();
  const handle = openDatabase(env.DATABASE_PATH);
  // Self-healing boot (same as agent/dashboard): migrate + seed admin if empty.
  ensureDatabase(handle, {
    adminUsername: env.ADMIN_USERNAME,
    adminPassword: env.ADMIN_PASSWORD,
    providers: [],
  });
  const repos = createRepos(handle);

  const all = repos.users.listAll();
  if (all.length === 0) {
    console.error("No users exist in the database — the seed step failed. Run `npm run db:push`.");
    process.exitCode = 1;
    handle.close();
    return;
  }

  // Resolve the target user.
  const target = args.user
    ? (repos.users.findByUsername(args.user) ?? null)
    : (all.find((u) => u.role === "admin") ?? all[0] ?? null);
  if (target === null && args.user) {
    console.error(`User '${args.user}' not found. Existing users: ${all.map((u) => u.username).join(", ")}`);
    process.exitCode = 1;
    handle.close();
    return;
  }
  if (target === null) {
    console.error("No users found in the database.");
    process.exitCode = 1;
    handle.close();
    return;
  }

  console.log(`Changing login credentials for user '${target.username}' (${target.role}).`);
  console.log("The OLD password is NOT required — this tool writes the new hash directly.\n");

  // Interactive mode fills whatever was not passed as a flag.
  let newUsername = args.setUsername;
  let newPassword = args.password;

  if (newUsername === undefined && args.user === undefined) {
    const answer = await ask(`New username [keep '${target.username}']: `, target.username);
    newUsername = answer;
  }
  if (newPassword === undefined) {
    newPassword = await ask("New password (min 8 chars, input is visible — run with --password to hide): ");
  }
  if (newPassword === undefined || newPassword.length < 8) {
    console.error("Password must be at least 8 characters.");
    process.exitCode = 1;
    handle.close();
    return;
  }

  let changedUser = false;
  if (newUsername && newUsername !== target.username) {
    const ok = repos.users.updateUsername(target.id, newUsername);
    if (!ok) {
      console.error(`Username '${newUsername}' is already taken.`);
      process.exitCode = 1;
      handle.close();
      return;
    }
    repos.events.audit({
      action: "auth.admin_username_changed",
      actor: "admin:password-cli",
      targetType: "user",
      targetId: target.id,
      details: { from: target.username, to: newUsername },
    });
    console.log(`Username changed: '${target.username}' -> '${newUsername}'.`);
    changedUser = true;
  }

  repos.users.updatePassword(target.id, newPassword);
  repos.events.audit({
    action: "auth.admin_password_changed",
    actor: "admin:password-cli",
    targetType: "user",
    targetId: target.id,
    details: { username: newUsername ?? target.username, via: "cli" },
  });
  console.log(`Password ${changedUser ? "also " : ""}updated for '${newUsername ?? target.username}'.`);

  // Honest smoke check: the new password must verify against the stored hash.
  const verifies = await repos.users.checkPassword(target.id, newPassword);
  if (!verifies) {
    console.error("INTERNAL ERROR: new password does not verify against the stored hash.");
    process.exitCode = 1;
  } else {
    console.log("Verified: the new password works with the stored hash.");
  }
  console.log("\nIf the dashboard is open in a browser, log out and log back in with the new credentials.");
  handle.close();
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
