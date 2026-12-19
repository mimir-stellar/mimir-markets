/**
 * Focused automated coverage for exact 7-decimal atomic USDC parsing and
 * clamping in `lib/mirror-prefill.ts` (#1181).
 *
 * Covers:
 *   1. `parseMirrorAmountAtomic` rejecting exponent notation (`1e2`, `1E-1`),
 *      >7 fractional digits (`1.12345678`, `0.00000001`), hex/signs/dots/NaN.
 *   2. `resolvePerMarketCapAtomic` and `resolvePerMarketCap` rejecting invalid
 *      or non-positive caps and falling back to `DEFAULT_PER_MARKET_ATOMIC`.
 *   3. `parseMirrorPrefill` clamping in exact `bigint` atomic units (preserving
 *      up to 7 decimal places and values above `2^53` atomic units without
 *      IEEE-754 float truncation) and enforcing `MIN_MIRROR_PREFILL_ATOMIC`.
 *   4. `buildMirrorPrefillHref` round-tripping 7-decimal mirror amounts without
 *      losing sub-cent precision.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_PER_MARKET_ATOMIC,
  DEFAULT_PER_MARKET_USDC,
  MIN_MIRROR_PREFILL_ATOMIC,
  buildMirrorPrefillHref,
  parseMirrorAmountAtomic,
  parseMirrorPrefill,
  resolvePerMarketCap,
  resolvePerMarketCapAtomic,
} from "../../lib/mirror-prefill";

test("parseMirrorAmountAtomic: rejects exponent notation, >7 fraction digits, and malformed strings", () => {
  const rejected: unknown[] = [
    "",
    "   ",
    "1e2",
    "1E2",
    "1e-2",
    "5e0",
    "1.5e+3",
    "1.12345678",
    "0.00000001",
    "2.00000000",
    "-1",
    "+1",
    "0x10",
    "0b10",
    "0o10",
    ".5",
    "1.",
    "1,000",
    "NaN",
    "Infinity",
    Number.NaN,
    Number.POSITIVE_INFINITY,
    -5,
    1e-7, // String(1e-7) === "1e-7"
    -1n,
    null,
    undefined,
  ];

  for (const input of rejected) {
    assert.equal(
      parseMirrorAmountAtomic(input),
      undefined,
      `expected ${String(input)} to be rejected`,
    );
  }
});

test("parseMirrorAmountAtomic: accepts exact 7-decimal strings, plain numbers, and non-negative bigints", () => {
  assert.equal(parseMirrorAmountAtomic("0"), 0n);
  assert.equal(parseMirrorAmountAtomic("2"), 20_000_000n);
  assert.equal(parseMirrorAmountAtomic("  1.2345678  "), 12_345_678n);
  assert.equal(parseMirrorAmountAtomic("0.0000001"), 1n);
  assert.equal(parseMirrorAmountAtomic("900719925.4740993"), 9_007_199_254_740_993n);
  assert.equal(parseMirrorAmountAtomic(2.5), 25_000_000n);
  assert.equal(parseMirrorAmountAtomic(12_345_678n), 12_345_678n);
});

test("resolvePerMarketCapAtomic and resolvePerMarketCap: clamp invalid caps to default and preserve 7dp caps", () => {
  assert.equal(resolvePerMarketCapAtomic(undefined), DEFAULT_PER_MARKET_ATOMIC);
  assert.equal(resolvePerMarketCapAtomic(0), DEFAULT_PER_MARKET_ATOMIC);
  assert.equal(resolvePerMarketCapAtomic("0"), DEFAULT_PER_MARKET_ATOMIC);
  assert.equal(resolvePerMarketCapAtomic("1e5"), DEFAULT_PER_MARKET_ATOMIC);
  assert.equal(resolvePerMarketCapAtomic("2.12345678"), DEFAULT_PER_MARKET_ATOMIC);
  assert.equal(resolvePerMarketCap("1e5"), DEFAULT_PER_MARKET_USDC);
  assert.equal(resolvePerMarketCap("2.12345678"), DEFAULT_PER_MARKET_USDC);

  assert.equal(resolvePerMarketCapAtomic("5.1234567"), 51_234_567n);
  assert.equal(resolvePerMarketCap("5.1234567"), 5.1234567);
  assert.equal(resolvePerMarketCapAtomic(9_007_199_254_740_993n), 9_007_199_254_740_993n);
});

test("parseMirrorPrefill: clamps in exact atomic units and preserves sub-cent precision", () => {
  // Exact 7dp amount within cap is preserved without 2dp rounding
  const exact = parseMirrorPrefill({ side: "YES", amount: "1.2345678" }, "5");
  assert.equal(exact.side, "yes");
  assert.equal(exact.amountAtomic, 12_345_678n);
  assert.equal(exact.amountFormatted, "1.2345678");
  assert.equal(exact.amount, 1.2345678);

  // Amount above cap is clamped to cap in exact atomic units
  const clamped = parseMirrorPrefill({ side: "no", amount: "99.9999999" }, "1.5000001");
  assert.equal(clamped.side, "no");
  assert.equal(clamped.amountAtomic, 15_000_001n);
  assert.equal(clamped.amountFormatted, "1.5000001");
  assert.equal(clamped.amount, 1.5000001);

  // Amounts above 2^53 atomic units clamp cleanly without float loss
  const largeCap = 9_007_199_254_740_993n;
  const aboveCap = parseMirrorPrefill(
    { side: "1", amount: "900719925.4740999" },
    largeCap,
  );
  assert.equal(aboveCap.amountAtomic, largeCap);
  assert.equal(aboveCap.amountFormatted, "900719925.4740993");

  // Minimum boundary: 0.0099999 dropped, 0.01 accepted
  const belowMin = parseMirrorPrefill({ side: "yes", amount: "0.0099999" }, "10");
  assert.equal(belowMin.amountAtomic, undefined);
  assert.equal(belowMin.amount, undefined);
  assert.equal(belowMin.side, "yes");

  const atMin = parseMirrorPrefill({ side: "yes", amount: "0.01" }, "10");
  assert.equal(atMin.amountAtomic, MIN_MIRROR_PREFILL_ATOMIC);
  assert.equal(atMin.amountFormatted, "0.01");

  // Exponent notation and >7 fraction digits are dropped (never passed through Number)
  assert.equal(parseMirrorPrefill({ side: "yes", amount: "1e2" }, "500").amountAtomic, undefined);
  assert.equal(parseMirrorPrefill({ side: "yes", amount: "1.12345678" }, "500").amountAtomic, undefined);
});

test("buildMirrorPrefillHref: preserves exact 7-decimal mirror amounts through URL round-trip", () => {
  const href = buildMirrorPrefillHref({
    claimId: 42,
    side: "no",
    mirrorAmountAtomic: "12345678",
  });
  assert.equal(href, "/vs/42?side=no&amount=1.2345678");

  const query = new URLSearchParams(href.split("?")[1]);
  const parsed = parseMirrorPrefill(
    { side: query.get("side"), amount: query.get("amount") },
    "2",
  );
  assert.equal(parsed.side, "no");
  assert.equal(parsed.amountAtomic, 12_345_678n);
  assert.equal(parsed.amountFormatted, "1.2345678");
});
