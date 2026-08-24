import type { NextConfig } from "next";
import { loadEnv } from "@amolos/config";

// loadEnv() itself loads the repository-root .env (walking up from cwd), so
// dashboard and agent share configuration without an extra dependency.

const nextConfig: NextConfig = {
  // Production verification builds can run while the dev server is live.
  // Without a separate distDir, `next build` overwrites the dev server's
  // .next chunks and the running server starts failing with
  // "Cannot find module './NNN.js'" from webpack-runtime.js. Builds that
  // set NEXT_DIST_DIR write elsewhere and never corrupt the dev runtime.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  transpilePackages: [
    "@amolos/config",
    "@amolos/intelligence",
    "@amolos/content",
    "@amolos/research",
    "@amolos/core",
    "@amolos/db",
    "@amolos/integrations",
    "@amolos/security",
  ],
  serverExternalPackages: ["better-sqlite3"],
  webpack(config) {
    // The @amolos packages use NodeNext TS convention (imports end in .js,
    // files are .ts). Teach webpack to remap so transpilePackages resolve.
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias ?? {}),
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
    };
    return config;
  },
};

// Fail fast on invalid required config at build/start time.
try {
  loadEnv();
} catch (err) {
  if (process.env.NEXT_PHASE !== "phase-production-build") throw err;
  console.warn(`[dashboard] configuration warning: ${err instanceof Error ? err.message : err}`);
}

export default nextConfig;
