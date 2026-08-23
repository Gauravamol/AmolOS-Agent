import tseslint from "typescript-eslint";

/**
 * Flat ESLint config for the whole monorepo (packages, agent, dashboard,
 * scripts, tests). Non-type-aware recommended rules keep the gate fast;
 * unused identifiers are warnings except underscore-prefixed ones.
 */
export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/.next/**",
      "**/dist/**",
      "**/coverage/**",
      "**/*.config.js",
      "next-env.d.ts",
    ],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
);
