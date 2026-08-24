/**
 * Content provenance chain (Phase 5 addendum §28).
 *
 * Every asset the agent touches must carry a provenance record explaining
 * where it came from, what produced it, and how it links to the campaign
 * and any parent asset. This is the foundation of auditability: nothing
 * is published or submitted without a complete chain.
 *
 * The provenance types are intentionally narrow — they map 1:1 to the
 * kinds of assets the platform actually handles, so UNKNOWN provenance
 * is a hard error rather than a silent fallback.
 */

export type ProvenanceType =
  | "CAMPAIGN_PROVIDED"
  | "AI_GENERATED"
  | "USER_CREATED"
  | "IMPORTED"
  | "DERIVED";

export interface ContentProvenance {
  /** What kind of source this asset came from. */
  sourceType: ProvenanceType;
  /**
   * External or local reference to the source.
   *   CAMPAIGN_PROVIDED → the campaign asset URL or path the operator supplied
   *   AI_GENERATED      → the provider + generation id / job id
   *   USER_CREATED      → the operator user id
   *   IMPORTED          → the imported URL or path
   *   DERIVED           → parent_asset_id
   */
  sourceReference: string;
  campaignId: string | null;
  parentAssetId: string | null;
  /** Provider name when AI_GENERATED, otherwise null. */
  provider: string | null;
  /** sha256 of the asset bytes (or null for assets not yet materialized). */
  checksum: string | null;
  /** MIME type as detected at ingestion time. */
  mimeType: string | null;
  /** Size in bytes when known. */
  sizeBytes: number | null;
  createdAt: string;
  /**
   * Free-text chain explanation for audit, e.g.
   * "downloaded from campaign URL → ffmpeg transcode → 9:16 crop".
   */
  derivationChain: string[];
}

export function emptyProvenance(): ContentProvenance {
  return {
    sourceType: "IMPORTED",
    sourceReference: "",
    campaignId: null,
    parentAssetId: null,
    provider: null,
    checksum: null,
    mimeType: null,
    sizeBytes: null,
    createdAt: new Date().toISOString(),
    derivationChain: [],
  };
}

/**
 * Compose a new provenance record that derives from a parent asset.
 * The chain explanation is appended — every derivation step must be
 * explicit so that the audit log never loses how B came from A.
 */
export function deriveProvenance(
  parent: ContentProvenance,
  step: string,
  overrides: Partial<ContentProvenance> = {},
): ContentProvenance {
  return {
    ...parent,
    sourceType: "DERIVED",
    parentAssetId: overrides.parentAssetId ?? (parent.sourceReference || null),
    derivationChain: [...parent.derivationChain, step],
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

/**
 * Validate that a provenance record is internally consistent.
 * Used at every asset-ingestion checkpoint.
 */
export function validateProvenance(p: ContentProvenance): { valid: boolean; issues: string[] } {
  const issues: string[] = [];
  if (!p.createdAt) issues.push("createdAt is required");
  if (p.sourceType === "AI_GENERATED" && !p.provider) {
    issues.push("AI_GENERATED provenance requires a provider name");
  }
  if (p.sourceType === "DERIVED" && !p.parentAssetId) {
    issues.push("DERIVED provenance requires a parentAssetId");
  }
  if (p.sourceType === "CAMPAIGN_PROVIDED" && !p.campaignId) {
    issues.push("CAMPAIGN_PROVIDED provenance requires a campaignId");
  }
  if (!p.sourceReference && p.sourceType !== "DERIVED") {
    issues.push("sourceReference is required for non-derived provenance");
  }
  return { valid: issues.length === 0, issues };
}
