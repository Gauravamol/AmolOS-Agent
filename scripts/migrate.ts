import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { fileURLToPath } from "node:url";
import { openDatabase } from "@amolos/db";
import { loadEnv } from "@amolos/config";

const env = loadEnv();
const handle = openDatabase(env.DATABASE_PATH);
const migrationsFolder = fileURLToPath(new URL("../packages/db/drizzle", import.meta.url));
migrate(handle.db, { migrationsFolder });
console.log(`Migrations applied to ${env.DATABASE_PATH}`);
handle.close();
