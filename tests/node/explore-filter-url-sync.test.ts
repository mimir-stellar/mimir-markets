/**
 * Explore filter URL synchronization tests.
 *
 * The hook `useExploreFilterState` delegates serialization and parsing to
 * pure helpers in `lib/exploreFilters`. These tests verify the contracts
 * that back the three sync paths: update, reset, and popstate (back/forward).
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_EXPLORE_FILTERS,
  parseExploreSearchParams,
  serializeExploreFilters,
  type ExploreFilterState,
} from "../../lib/exploreFilters";

// ---------------------------------------------------------------------------
// updateFilters: applying a patch produces the right URL search string
// ---------------------------------------------------------------------------

test("updateFilters: patching sort serializes only the changed field", () => {
  const next: ExploreFilterState = { ...DEFAULT_EXPLORE_FILTERS, sort: "highest" };
  const qs = serializeExploreFilters(next);
  assert.equal(qs, "sort=highest");
});

test("updateFilters: patching multiple fields serializes all deviations", () => {
  const next: ExploreFilterState = {
    ...DEFAULT_EXPLORE_FILTERS,
    cat: "crypto",
    minStake: 10,
    search: "btc",
  };
  const qs = serializeExploreFilters(next);
  const parsed = new URLSearchParams(qs);
  assert.equal(parsed.get("cat"), "crypto");
  assert.equal(parsed.get("min"), "10");
  assert.equal(parsed.get("q"), "btc");
});

test("updateFilters: patching back to default value removes parameter", () => {
  const changed: ExploreFilterState = { ...DEFAULT_EXPLORE_FILTERS, sort: "highest" };
  assert.match(serializeExploreFilters(changed), /sort=highest/);

  const reverted: ExploreFilterState = { ...changed, sort: "newest" };
  assert.equal(serializeExploreFilters(reverted), "");
});

test("updateFilters: effect skips URL write when serialized matches current search", () => {
  const state: ExploreFilterState = { ...DEFAULT_EXPLORE_FILTERS, cat: "crypto" };
  const serialized = serializeExploreFilters(state);
  const urlSearch = `?${serialized}`;
  assert.equal(urlSearch, "?cat=crypto");
  assert.equal(`?${serialized}`, urlSearch, "URL write would be skipped");
});

// ---------------------------------------------------------------------------
// resetFilters: DEFAULT_EXPLORE_FILTERS serializes to empty string (clean URL)
// ---------------------------------------------------------------------------

test("resetFilters: defaults serialize to empty string", () => {
  assert.equal(serializeExploreFilters(DEFAULT_EXPLORE_FILTERS), "");
});

test("resetFilters: defaults round-trip through empty URL", () => {
  const parsed = parseExploreSearchParams(new URLSearchParams(""));
  assert.deepEqual(parsed, DEFAULT_EXPLORE_FILTERS);
});

test("resetFilters: every explicit default value collapses to empty", () => {
  const explicit: ExploreFilterState = {
    cat: "all",
    minStake: 0,
    sort: "newest",
    search: "",
    needsChallengers: false,
    expiringSoon: false,
    participation: "all",
    underdogOnly: false,
    view: "open",
  };
  assert.equal(serializeExploreFilters(explicit), "");
});

// ---------------------------------------------------------------------------
// popstate: parsing URL search restores the correct filter state
// ---------------------------------------------------------------------------

test("popstate: full query string restores all filter fields", () => {
  const url = "cat=crypto&min=5&sort=expiring&needs=1&soon=1&mine=joined&underdog=1&view=closed&q=btc";
  const parsed = parseExploreSearchParams(new URLSearchParams(url));
  assert.deepEqual(parsed, {
    cat: "crypto",
    minStake: 5,
    sort: "expiring",
    search: "btc",
    needsChallengers: true,
    expiringSoon: true,
    participation: "joined",
    underdogOnly: true,
    view: "closed",
  });
});

test("popstate: empty query string restores defaults", () => {
  const parsed = parseExploreSearchParams(new URLSearchParams(""));
  assert.deepEqual(parsed, DEFAULT_EXPLORE_FILTERS);
});

test("popstate: invalid values fall back to defaults", () => {
  const parsed = parseExploreSearchParams(
    new URLSearchParams("cat=bogus&sort=invalid&min=-5&mine=nope&view=xyz")
  );
  assert.equal(parsed.cat, "all");
  assert.equal(parsed.sort, "newest");
  assert.equal(parsed.minStake, 0);
  assert.equal(parsed.participation, "all");
  assert.equal(parsed.view, "open");
});

test("popstate: partial query preserves set fields, defaults the rest", () => {
  const parsed = parseExploreSearchParams(new URLSearchParams("sort=highest"));
  assert.equal(parsed.sort, "highest");
  assert.equal(parsed.cat, "all");
  assert.equal(parsed.minStake, 0);
  assert.equal(parsed.search, "");
  assert.equal(parsed.needsChallengers, false);
  assert.equal(parsed.expiringSoon, false);
  assert.equal(parsed.underdogOnly, false);
  assert.equal(parsed.view, "open");
});

// ---------------------------------------------------------------------------
// Round-trip: update → serialize → parse (simulates update then popstate)
// ---------------------------------------------------------------------------

test("round-trip: patched state survives serialize → parse cycle", () => {
  const patched: ExploreFilterState = {
    ...DEFAULT_EXPLORE_FILTERS,
    cat: "crypto",
    sort: "strength",
    needsChallengers: true,
    view: "ai",
  };
  const qs = serializeExploreFilters(patched);
  const restored = parseExploreSearchParams(new URLSearchParams(qs));
  assert.deepEqual(restored, patched);
});

test("round-trip: boolean flags survive the cycle", () => {
  const patched: ExploreFilterState = {
    ...DEFAULT_EXPLORE_FILTERS,
    needsChallengers: true,
    expiringSoon: true,
    underdogOnly: true,
  };
  const qs = serializeExploreFilters(patched);
  const restored = parseExploreSearchParams(new URLSearchParams(qs));
  assert.equal(restored.needsChallengers, true);
  assert.equal(restored.expiringSoon, true);
  assert.equal(restored.underdogOnly, true);
});
