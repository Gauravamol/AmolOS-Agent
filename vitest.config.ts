import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const root = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * Vitest resolves the @amolos/* workspace packages directly to their
 * TypeScript sources (they ship as .ts entry points, no build step).
 */
export default defineConfig({
  resolve: {
    alias: {
      "@amolos/core": root("./packages/core/src/index.ts"),
      "@amolos/db": root("./packages/db/src/index.ts"),
      "@amolos/security": root("./packages/security/src/index.ts"),
      "@amolos/integrations": root("./packages/integrations/src/index.ts"),
      "@amolos/config": root("./packages/config/src/index.ts"),
      "@amolos/intelligence": root("./packages/intelligence/src/index.ts"),
      "@amolos/content": root("./packages/content/src/index.ts"),
      "@amolos/research": root("./packages/research/src/index.ts"),
      "@amolos/operations": root("./packages/operations/src/index.ts"),
      "@amolos/submission": root("./packages/submission/src/index.ts"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    hookTimeout: 30000,
    testTimeout: 30000,
  },
});
