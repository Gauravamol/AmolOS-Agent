/**
 * Campaign resource discovery & classification (Phase 4 §6).
 *
 * Resources are discovered ONLY from legitimately accessible sources:
 *   - URLs/references present in the campaign's own material
 *   - resource rows an operator explicitly registered
 *   - provider-reported resources (e.g. a verified campaign API)
 * Nothing is scraped or guessed; inaccessible resources are marked
 * RESOURCE_UNAVAILABLE and their contents are never fabricated.
 */

export const RESOURCE_TYPES = [
  "RULE_DOCUMENT",
  "VIDEO",
  "IMAGE",
  "PDF",
  "TEXT",
  "LINK",
  "TEMPLATE",
  "CAPTION_TEMPLATE",
  "HASHTAG_LIST",
  "BRAND_GUIDELINE",
  "PRODUCT_INFORMATION",
  "EXAMPLE_POST",
  "REFERENCE_CONTENT",
  "OTHER",
] as const;

export type ResourceType = (typeof RESOURCE_TYPES)[number];

export const ACCESS_STATUSES = [
  "ACCESSIBLE",
  "RESOURCE_UNAVAILABLE",
  "REQUIRES_CREDENTIALS",
  "UNSUPPORTED",
  "NOT_CHECKED",
] as const;

export type AccessStatus = (typeof ACCESS_STATUSES)[number];

export interface DiscoveredResource {
  resourceId: string;
  campaignId: string;
  source: string;
  sourceUrl: string | null;
  resourceType: ResourceType;
  title: string;
  description: string | null;
  contentHash: string | null;
  mimeType: string | null;
  size: number | null;
  accessStatus: AccessStatus;
  provenance: string;
  discoveredAt: string;
}

export interface ResourceDiscoveryInput {
  campaignId: string;
  name: string;
  description: string | null;
  requirements: string | null;
  rewardModel: string | null;
  sourceUrl: string | null;
  /** Operator-registered resource URLs (already authorized). */
  registeredUrls?: Array<{ url: string; label?: string }>;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  avi: "video/x-msvideo",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

function classifyByExtension(url: string): { resourceType: ResourceType; mimeType: string | null } | null {
  const clean = url.split(/[?#]/)[0] ?? url;
  const ext = clean.split(".").pop()?.toLowerCase() ?? "";
  const mime = MIME_BY_EXTENSION[ext];
  if (!mime) return null;
  if (mime.startsWith("video/")) return { resourceType: "VIDEO", mimeType: mime };
  if (mime.startsWith("image/")) return { resourceType: "IMAGE", mimeType: mime };
  if (mime === "application/pdf") return { resourceType: "PDF", mimeType: mime };
  return { resourceType: "TEXT", mimeType: mime };
}

function classifyByContext(text: string): ResourceType | null {
  const t = text.toLowerCase();
  if (/\b(rules|guidelines|requirements|terms|brief)\b/.test(t)) return "BRAND_GUIDELINE";
  if (/\b(hashtags?|tags?)\b/.test(t)) return "HASHTAG_LIST";
  if (/\b(caption|copy)\b/.test(t)) return "CAPTION_TEMPLATE";
  if (/\b(example|sample|inspiration|reference)\b/.test(t)) return "EXAMPLE_POST";
  if (/\b(product|sku|item)\b/.test(t)) return "PRODUCT_INFORMATION";
  if (/\b(template|preset)\b/.test(t)) return "TEMPLATE";
  return null;
}

const URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/gi;

/**
 * Deterministic resource discovery from campaign material. Extracts every
 * referenced URL, classifies it by extension and surrounding context, and
 * records provenance (which field mentioned it). Access is NOT assumed:
 * resources start NOT_CHECKED and are verified later by the asset importer.
 */
export class ResourceDiscovery {
  discover(input: ResourceDiscoveryInput): DiscoveredResource[] {
    const out: DiscoveredResource[] = [];
    const seen = new Set<string>();
    const now = new Date().toISOString();
    let seq = 0;

    const fields: Array<{ field: string; body: string | null }> = [
      { field: "campaign.sourceUrl", body: input.sourceUrl },
      { field: "campaign.description", body: input.description },
      { field: "campaign.requirements", body: input.requirements },
      { field: "campaign.rewardModel", body: input.rewardModel },
    ];

    for (const { field, body } of fields) {
      if (!body) continue;
      for (const match of body.matchAll(URL_PATTERN)) {
        const url = match[0].replace(/[.,;:!?)]+$/, "");
        if (seen.has(url)) continue;
        seen.add(url);
        seq += 1;
        const byExt = classifyByExtension(url);
        // Context: ~80 chars around the URL in this field.
        const idx = body.indexOf(url);
        const context = body.slice(Math.max(0, idx - 60), Math.min(body.length, idx + url.length + 60));
        const byCtx = classifyByContext(context);
        const resourceType = byExt?.resourceType ?? byCtx ?? "LINK";
        out.push({
          resourceId: `res-${seq}`,
          campaignId: input.campaignId,
          source: field,
          sourceUrl: url,
          resourceType,
          title: inferTitle(url, resourceType),
          description: context.trim().slice(0, 200),
          contentHash: null,
          mimeType: byExt?.mimeType ?? null,
          size: null,
          accessStatus: "NOT_CHECKED",
          provenance: `discovered from ${field}`,
          discoveredAt: now,
        });
      }
    }

    for (const reg of input.registeredUrls ?? []) {
      if (seen.has(reg.url)) continue;
      seen.add(reg.url);
      seq += 1;
      const byExt = classifyByExtension(reg.url);
      out.push({
        resourceId: `res-${seq}`,
        campaignId: input.campaignId,
        source: "operator-registered",
        sourceUrl: reg.url,
        resourceType: byExt?.resourceType ?? classifyByContext(reg.label ?? "") ?? "LINK",
        title: reg.label ?? inferTitle(reg.url, byExt?.resourceType ?? "LINK"),
        description: reg.label ?? null,
        contentHash: null,
        mimeType: byExt?.mimeType ?? null,
        size: null,
        accessStatus: "NOT_CHECKED",
        provenance: "operator registered (authorized)",
        discoveredAt: now,
      });
    }

    return out;
  }
}

function inferTitle(url: string, type: ResourceType): string {
  try {
    const u = new URL(url);
    const last = u.pathname.split("/").filter(Boolean).pop();
    return last ? `${type.toLowerCase().replace(/_/g, " ")}: ${last}` : `${type.toLowerCase().replace(/_/g, " ")} on ${u.hostname}`;
  } catch {
    return `${type.toLowerCase().replace(/_/g, " ")} reference`;
  }
}

/**
 * Provided-content detection from resource signals (§7). If the campaign
 * material references downloadable media assets or explicitly says assets
 * are provided, the supplied-content signal strengthens.
 */
export function providedContentSignal(resources: DiscoveredResource[]): {
  providedAssetCount: number;
  signal: "STRONG" | "WEAK" | "NONE";
  note: string;
} {
  const downloadable = resources.filter((r) => ["VIDEO", "IMAGE", "TEMPLATE"].includes(r.resourceType));
  const strongWords = ["download", "provided", "supplied", "approved content", "our creatives", "these clips"];
  const described = downloadable.filter((r) => strongWords.some((w) => (r.description ?? "").toLowerCase().includes(w)));
  if (described.length > 0) {
    return {
      providedAssetCount: downloadable.length,
      signal: "STRONG",
      note: `${described.length} downloadable media reference(s) with explicit provided-content language.`,
    };
  }
  if (downloadable.length > 0) {
    return {
      providedAssetCount: downloadable.length,
      signal: "WEAK",
      note: `${downloadable.length} media reference(s) found, but the material does not explicitly say the assets must be used.`,
    };
  }
  return { providedAssetCount: 0, signal: "NONE", note: "No downloadable campaign assets referenced in the material." };
}
