/**
 * Research manifest builder and HTTP cache validator helpers (#1166).
 *
 * Computes a deterministic, content-derived ETag over the serialized research
 * adapters and category policies so clients and CDNs can revalidate with
 * `If-None-Match` and receive `304 Not Modified` whenever the manifest is
 * unchanged, while any adapter or category policy change immediately rotates
 * the ETag.
 */

import { createHash } from "node:crypto";
import { NextResponse } from "next/server";

import { RESEARCH_ADAPTERS, type ResearchAdapterManifest } from "./adapters";
import { CATEGORY_POLICIES, type CategoryPolicy } from "./categories";

export const RESEARCH_MANIFEST_SCHEMA_VERSION = 1 as const;

export const RESEARCH_MANIFEST_CACHE_CONTROL =
  "public, max-age=60, s-maxage=300, stale-while-revalidate=600" as const;

export interface ResearchManifestPayload {
  schemaVersion: typeof RESEARCH_MANIFEST_SCHEMA_VERSION;
  adapters: ReadonlyArray<ResearchAdapterManifest>;
  categories: ReadonlyArray<CategoryPolicy>;
}

export interface ResearchManifestOverrides {
  adapters?: ReadonlyArray<ResearchAdapterManifest>;
  categories?: ReadonlyArray<CategoryPolicy>;
}

/** Deterministic canonical JSON serialization (sorted object keys recursively). */
function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        out[key] = canonicalizeValue(entry);
      }
    }
    return out;
  }
  return value;
}

export function buildResearchManifest(
  overrides: ResearchManifestOverrides = {},
): ResearchManifestPayload {
  return {
    schemaVersion: RESEARCH_MANIFEST_SCHEMA_VERSION,
    adapters: overrides.adapters ?? RESEARCH_ADAPTERS,
    categories: overrides.categories ?? CATEGORY_POLICIES,
  };
}

export function serializeResearchManifest(payload: ResearchManifestPayload): string {
  return JSON.stringify(canonicalizeValue(payload));
}

export function computeResearchManifestEtag(serializedJson: string): string {
  const digest = createHash("sha256")
    .update(serializedJson, "utf8")
    .digest("hex")
    .slice(0, 16);
  return `"research-manifest-v${RESEARCH_MANIFEST_SCHEMA_VERSION}-${digest}"`;
}

/**
 * RFC 9110 §13.1.2 weak ETag comparison for `If-None-Match`.
 * Supports wildcard `*`, weak tags (`W/"..."`), and comma-separated lists.
 */
export function isResearchManifestEtagMatch(
  ifNoneMatch: string | null,
  etag: string,
): boolean {
  if (!ifNoneMatch) return false;
  const tokens = ifNoneMatch
    .split(",")
    .map((token) => token.trim())
    .filter(Boolean);
  if (tokens.includes("*")) return true;
  const stripWeak = (tag: string) => tag.replace(/^W\//, "");
  const target = stripWeak(etag);
  return tokens.some((token) => stripWeak(token) === target);
}

export function buildResearchManifestResponse(
  request?: Request,
  overrides?: ResearchManifestOverrides,
): NextResponse {
  const payload = buildResearchManifest(overrides);
  const json = serializeResearchManifest(payload);
  const etag = computeResearchManifestEtag(json);

  const cacheHeaders = {
    "Cache-Control": RESEARCH_MANIFEST_CACHE_CONTROL,
    ETag: etag,
    Vary: "Accept-Encoding",
  };

  const ifNoneMatch = request?.headers.get("if-none-match") ?? null;
  if (isResearchManifestEtagMatch(ifNoneMatch, etag)) {
    return new NextResponse(null, {
      status: 304,
      headers: cacheHeaders,
    });
  }

  return new NextResponse(json, {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      ...cacheHeaders,
    },
  });
}
