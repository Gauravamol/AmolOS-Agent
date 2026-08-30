export * from "./types.js";
export {
  PLATFORM_SPECS,
  customPlatformSpec,
  getPlatformSpec,
  getKindSpec,
  listPlatformSpecs,
} from "./specs.js";
export { maskSecret, previewField } from "./mask.js";
export {
  verifyCredential,
  googleTokenRefresh,
  type VerifyContext,
  type VerifierOptions,
} from "./verify.js";
export { CredentialVault, type VaultDeps, type ResolutionResult } from "./vault.js";
export {
  vaultFromEnv,
  resolvePublisher,
  resolveAnalyticsAdapter,
  isAuthFailure,
  type PublisherResolution,
  type AnalyticsResolution,
} from "./agent.js";
