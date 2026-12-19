/**
 * Focused automated coverage for `/api/research/manifest` cache validators (#1166).
 *
 * Covers:
 *   1. `GET /api/research/manifest` returns 200 with `Cache-Control`, strong
 *      content-derived `ETag`, `Vary: Accept-Encoding`, and expected payload.
 *   2. Conditional `GET` / `HEAD` with matching `If-None-Match` (exact, weak
 *      `W/...`, comma-separated list, or `*`) returns `304 Not Modified` with
 *      empty body and matching `Cache-Control` + `ETag`.
 *   3. Non-matching `If-None-Match` returns `200` with full body and current ETag.
 *   4. ETag deterministically changes whenever adapters OR category policies
 *      change (and remains identical for equivalent content).
 */
import assert from "node:assert/strict";
import test from "node:test";

import { GET, HEAD } from "../../app/api/research/manifest/route";
import { RESEARCH_ADAPTERS } from "../../lib/research/adapters";
import { CATEGORY_POLICIES } from "../../lib/research/categories";
import {
  RESEARCH_MANIFEST_CACHE_CONTROL,
  RESEARCH_MANIFEST_SCHEMA_VERSION,
  buildResearchManifest,
  buildResearchManifestResponse,
  computeResearchManifestEtag,
  isResearchManifestEtagMatch,
  serializeResearchManifest,
} from "../../lib/research/manifest";

test("GET /api/research/manifest: returns 200 with Cache-Control, content-derived ETag, and manifest payload", async () => {
  const res = await GET(new Request("https://mimir.local/api/research/manifest"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), RESEARCH_MANIFEST_CACHE_CONTROL);
  assert.equal(res.headers.get("vary"), "Accept-Encoding");

  const etag = res.headers.get("etag");
  assert.ok(etag && /^"research-manifest-v1-[0-9a-f]{16}"$/.test(etag), `unexpected ETag: ${etag}`);

  const body = (await res.json()) as {
    schemaVersion: number;
    adapters: unknown[];
    categories: unknown[];
  };
  assert.equal(body.schemaVersion, RESEARCH_MANIFEST_SCHEMA_VERSION);
  assert.equal(body.adapters.length, RESEARCH_ADAPTERS.length);
  assert.equal(body.categories.length, CATEGORY_POLICIES.length);

  // Second request produces identical ETag
  const res2 = await GET(new Request("https://mimir.local/api/research/manifest"));
  assert.equal(res2.headers.get("etag"), etag);
});

test("GET and HEAD /api/research/manifest: matching If-None-Match returns 304 Not Modified", async () => {
  const initial = await GET(new Request("https://mimir.local/api/research/manifest"));
  const etag = initial.headers.get("etag")!;

  // Exact match
  const exact304 = await GET(
    new Request("https://mimir.local/api/research/manifest", {
      headers: { "if-none-match": etag },
    }),
  );
  assert.equal(exact304.status, 304);
  assert.equal(await exact304.text(), "");
  assert.equal(exact304.headers.get("etag"), etag);
  assert.equal(exact304.headers.get("cache-control"), RESEARCH_MANIFEST_CACHE_CONTROL);

  // Weak ETag form & comma-separated list
  const list304 = await GET(
    new Request("https://mimir.local/api/research/manifest", {
      headers: { "if-none-match": `"other-tag", W/${etag}` },
    }),
  );
  assert.equal(list304.status, 304);

  // Wildcard `*`
  const star304 = await GET(
    new Request("https://mimir.local/api/research/manifest", {
      headers: { "if-none-match": "*" },
    }),
  );
  assert.equal(star304.status, 304);

  // HEAD with matching ETag returns 304; HEAD without ETag returns 200 with empty body
  const head304 = await HEAD(
    new Request("https://mimir.local/api/research/manifest", {
      method: "HEAD",
      headers: { "if-none-match": etag },
    }),
  );
  assert.equal(head304.status, 304);
  assert.equal(await head304.text(), "");

  const head200 = await HEAD(
    new Request("https://mimir.local/api/research/manifest", { method: "HEAD" }),
  );
  assert.equal(head200.status, 200);
  assert.equal(await head200.text(), "");
  assert.equal(head200.headers.get("etag"), etag);
});

test("GET /api/research/manifest: non-matching If-None-Match returns 200 with full manifest", async () => {
  const res = await GET(
    new Request("https://mimir.local/api/research/manifest", {
      headers: { "if-none-match": '"research-manifest-v1-0000000000000000"' },
    }),
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as { schemaVersion: number };
  assert.equal(body.schemaVersion, RESEARCH_MANIFEST_SCHEMA_VERSION);
});

test("ETag changes when adapters or category policies change", async () => {
  const baseJson = serializeResearchManifest(buildResearchManifest());
  const baseEtag = computeResearchManifestEtag(baseJson);

  // Mutate an adapter
  const modifiedAdapters = RESEARCH_ADAPTERS.map((adapter, idx) =>
    idx === 0 ? { ...adapter, freshnessSeconds: adapter.freshnessSeconds + 60 } : adapter,
  );
  const adapterRes = buildResearchManifestResponse(
    new Request("https://mimir.local/api/research/manifest", {
      headers: { "if-none-match": baseEtag },
    }),
    { adapters: modifiedAdapters },
  );
  const adapterEtag = adapterRes.headers.get("etag")!;
  assert.notEqual(adapterEtag, baseEtag, "ETag must rotate when an adapter changes");
  assert.equal(adapterRes.status, 200, "stale If-None-Match must receive 200 after adapter change");

  // Mutate a category policy
  const modifiedCategories = CATEGORY_POLICIES.map((policy, idx) =>
    idx === 0 ? { ...policy, maxSourceAgeSeconds: policy.maxSourceAgeSeconds + 60 } : policy,
  );
  const categoryRes = buildResearchManifestResponse(
    new Request("https://mimir.local/api/research/manifest", {
      headers: { "if-none-match": baseEtag },
    }),
    { categories: modifiedCategories },
  );
  const categoryEtag = categoryRes.headers.get("etag")!;
  assert.notEqual(categoryEtag, baseEtag, "ETag must rotate when a category policy changes");
  assert.notEqual(categoryEtag, adapterEtag, "distinct mutations produce distinct ETags");
  assert.equal(categoryRes.status, 200, "stale If-None-Match must receive 200 after category change");
});

test("isResearchManifestEtagMatch: boundary cases", () => {
  const tag = '"research-manifest-v1-abcdef0123456789"';
  assert.equal(isResearchManifestEtagMatch(null, tag), false);
  assert.equal(isResearchManifestEtagMatch("", tag), false);
  assert.equal(isResearchManifestEtagMatch('"different"', tag), false);
  assert.equal(isResearchManifestEtagMatch(tag, tag), true);
  assert.equal(isResearchManifestEtagMatch(`W/${tag}`, tag), true);
  assert.equal(isResearchManifestEtagMatch("*", tag), true);
});
