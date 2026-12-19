/**
 * Focused automated coverage for strict market-creator numeric env validation (#1192).
 *
 * Covers:
 *   1. Default resolution when env vars are unset or whitespace-only.
 *   2. Valid custom overrides across stake, run limits, intervals, delays,
 *      preflight settings, challenger cap, and crypto threshold ratios.
 *   3. Fail-closed startup rejection on malformed (`abc`, `NaN`, `Infinity`),
 *      non-integer, and out-of-range values for every numeric setting.
 *   4. Cross-field validation rejecting `CRYPTO_MIN_THRESHOLD_RATIO > CRYPTO_MAX_THRESHOLD_RATIO`
 *      while allowing boundary equality (`min === max`).
 *   5. `requireMarketCreatorNumericConfig` throwing with `[market-creator]` prefix
 *      and naming every offending variable.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  MARKET_CREATOR_CONTRACT_MAX_CHALLENGERS,
  MARKET_CREATOR_NUMERIC_DEFAULTS,
  parseMarketCreatorNumericConfig,
  requireMarketCreatorNumericConfig,
} from "../../lib/market-creator/numeric-config";

test("parseMarketCreatorNumericConfig: applies safe defaults when env is empty or blank", () => {
  const empty = parseMarketCreatorNumericConfig({});
  assert.equal(empty.ok, true);
  if (empty.ok) {
    assert.deepEqual(empty.config, {
      ...MARKET_CREATOR_NUMERIC_DEFAULTS,
      runIntervalMs: MARKET_CREATOR_NUMERIC_DEFAULTS.runIntervalHours * 3600 * 1000,
    });
  }

  const blanks = parseMarketCreatorNumericConfig({
    CREATOR_STAKE_USDC: "   ",
    MAX_CLAIMS_PER_RUN: "",
    MARKET_CREATOR_MAX_CHALLENGERS: "  ",
    CRYPTO_MIN_THRESHOLD_RATIO: "",
    CRYPTO_MAX_THRESHOLD_RATIO: " ",
  });
  assert.equal(blanks.ok, true);
  if (blanks.ok) {
    assert.equal(blanks.config.creatorStakeUsdc, 2);
    assert.equal(blanks.config.maxChallengers, 10);
    assert.equal(blanks.config.cryptoMinThresholdRatio, 0.65);
    assert.equal(blanks.config.cryptoMaxThresholdRatio, 1.35);
  }
});

test("parseMarketCreatorNumericConfig: accepts valid custom settings and boundary values", () => {
  const result = parseMarketCreatorNumericConfig({
    CREATOR_STAKE_USDC: "5.5",
    MAX_CLAIMS_PER_RUN: "1",
    MAX_ACTIVE_CLAIMS: "50",
    RUN_INTERVAL_HOURS: "0.5",
    MARKET_CREATOR_MAX_CHALLENGERS: String(MARKET_CREATOR_CONTRACT_MAX_CHALLENGERS),
    CRYPTO_MIN_THRESHOLD_RATIO: "0.8",
    CRYPTO_MAX_THRESHOLD_RATIO: "0.8", // equal boundary is valid
    MARKET_CREATE_DELAY_MS: "0",
    MARKET_CANCEL_DELAY_MS: "0",
    MARKET_CREATOR_PREFLIGHT_MIN_SCORE: "100",
    MARKET_CREATOR_PREFLIGHT_CAP_USDC: "0",
    MARKET_CREATOR_PREFLIGHT_DELAY_MS: "0",
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.config.creatorStakeUsdc, 5.5);
    assert.equal(result.config.maxClaimsPerRun, 1);
    assert.equal(result.config.maxActiveClaims, 50);
    assert.equal(result.config.runIntervalHours, 0.5);
    assert.equal(result.config.runIntervalMs, 1_800_000);
    assert.equal(result.config.maxChallengers, 100);
    assert.equal(result.config.cryptoMinThresholdRatio, 0.8);
    assert.equal(result.config.cryptoMaxThresholdRatio, 0.8);
    assert.equal(result.config.createDelayMs, 0);
    assert.equal(result.config.cancelDelayMs, 0);
    assert.equal(result.config.preflightMinScore, 100);
    assert.equal(result.config.preflightCapUsdc, 0);
    assert.equal(result.config.preflightDelayMs, 0);
  }
});

test("parseMarketCreatorNumericConfig: rejects malformed, fractional, and out-of-range values for every setting", () => {
  const invalidCases: Array<[string, string]> = [
    ["CREATOR_STAKE_USDC", "abc"],
    ["CREATOR_STAKE_USDC", "1.99"],
    ["CREATOR_STAKE_USDC", "Infinity"],
    ["MAX_CLAIMS_PER_RUN", "0"],
    ["MAX_CLAIMS_PER_RUN", "2.5"],
    ["MAX_CLAIMS_PER_RUN", "NaN"],
    ["MAX_ACTIVE_CLAIMS", "0"],
    ["MAX_ACTIVE_CLAIMS", "-5"],
    ["MAX_ACTIVE_CLAIMS", "10.2"],
    ["RUN_INTERVAL_HOURS", "0"],
    ["RUN_INTERVAL_HOURS", "-1"],
    ["RUN_INTERVAL_HOURS", "not-a-number"],
    ["MARKET_CREATOR_MAX_CHALLENGERS", "0"],
    ["MARKET_CREATOR_MAX_CHALLENGERS", "101"],
    ["MARKET_CREATOR_MAX_CHALLENGERS", "4.5"],
    ["CRYPTO_MIN_THRESHOLD_RATIO", "0"],
    ["CRYPTO_MIN_THRESHOLD_RATIO", "-0.5"],
    ["CRYPTO_MIN_THRESHOLD_RATIO", "11"],
    ["CRYPTO_MAX_THRESHOLD_RATIO", "0"],
    ["CRYPTO_MAX_THRESHOLD_RATIO", "Infinity"],
    ["MARKET_CREATE_DELAY_MS", "-1"],
    ["MARKET_CREATE_DELAY_MS", "100.5"],
    ["MARKET_CANCEL_DELAY_MS", "-10"],
    ["MARKET_CANCEL_DELAY_MS", "foo"],
    ["MARKET_CREATOR_PREFLIGHT_MIN_SCORE", "-1"],
    ["MARKET_CREATOR_PREFLIGHT_MIN_SCORE", "101"],
    ["MARKET_CREATOR_PREFLIGHT_MIN_SCORE", "60.5"],
    ["MARKET_CREATOR_PREFLIGHT_CAP_USDC", "-0.001"],
    ["MARKET_CREATOR_PREFLIGHT_CAP_USDC", "NaN"],
    ["MARKET_CREATOR_PREFLIGHT_DELAY_MS", "-1"],
    ["MARKET_CREATOR_PREFLIGHT_DELAY_MS", "1.2"],
  ];

  for (const [key, value] of invalidCases) {
    const res = parseMarketCreatorNumericConfig({ [key]: value });
    assert.equal(res.ok, false, `expected ${key}=${JSON.stringify(value)} to fail`);
    if (!res.ok) {
      assert.ok(res.error.includes(key), `error should name ${key}: ${res.error}`);
    }
  }
});

test("parseMarketCreatorNumericConfig: rejects CRYPTO_MIN_THRESHOLD_RATIO above CRYPTO_MAX_THRESHOLD_RATIO", () => {
  const inverted = parseMarketCreatorNumericConfig({
    CRYPTO_MIN_THRESHOLD_RATIO: "1.5",
    CRYPTO_MAX_THRESHOLD_RATIO: "1.2",
  });
  assert.equal(inverted.ok, false);
  if (!inverted.ok) {
    assert.match(inverted.error, /CRYPTO_MIN_THRESHOLD_RATIO.*<=.*CRYPTO_MAX_THRESHOLD_RATIO/);
  }

  // Also catches min > default max (1.35) when only min is overridden
  const aboveDefaultMax = parseMarketCreatorNumericConfig({
    CRYPTO_MIN_THRESHOLD_RATIO: "2.0",
  });
  assert.equal(aboveDefaultMax.ok, false);
  if (!aboveDefaultMax.ok) {
    assert.match(aboveDefaultMax.error, /CRYPTO_MIN_THRESHOLD_RATIO/);
  }

  // Also catches default min (0.65) > overridden max when only max is lowered
  const belowDefaultMin = parseMarketCreatorNumericConfig({
    CRYPTO_MAX_THRESHOLD_RATIO: "0.5",
  });
  assert.equal(belowDefaultMin.ok, false);
  if (!belowDefaultMin.ok) {
    assert.match(belowDefaultMin.error, /CRYPTO_MAX_THRESHOLD_RATIO/);
  }
});

test("requireMarketCreatorNumericConfig: throws at startup and reports all invalid variables together", () => {
  assert.throws(
    () =>
      requireMarketCreatorNumericConfig({
        CREATOR_STAKE_USDC: "0.5",
        MARKET_CREATE_DELAY_MS: "-100",
        CRYPTO_MIN_THRESHOLD_RATIO: "1.4",
        CRYPTO_MAX_THRESHOLD_RATIO: "1.1",
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /^\[market-creator\]/);
      assert.match(err.message, /CREATOR_STAKE_USDC/);
      assert.match(err.message, /MARKET_CREATE_DELAY_MS/);
      assert.match(err.message, /CRYPTO_MIN_THRESHOLD_RATIO/);
      return true;
    },
  );
});
