/**
 * Strict startup validation for market-creator numeric environment settings (#1192).
 *
 * Every numeric knob in `agents/market-creator/index.ts` passes through
 * `lib/config/env-number.ts::readEnvNumber` instead of bare `Number(...)` so
 * typos, `NaN`, `Infinity`, out-of-range caps, negative delays, and inverted
 * crypto threshold ratios (`CRYPTO_MIN_THRESHOLD_RATIO > CRYPTO_MAX_THRESHOLD_RATIO`)
 * fail closed at worker startup rather than silently disabling guards at runtime.
 */

import { readEnvNumber, type EnvNumberEnvironment } from "../config/env-number";
import { MIN_STAKE_USDC } from "../usdc";

/** Upper bound for `max_challengers`, mirroring the contract's `MAX_CHALLENGERS`. */
export const MARKET_CREATOR_CONTRACT_MAX_CHALLENGERS = 100;

export const MARKET_CREATOR_NUMERIC_DEFAULTS = {
  creatorStakeUsdc: MIN_STAKE_USDC,
  maxClaimsPerRun: 5,
  maxActiveClaims: 30,
  runIntervalHours: 6,
  maxChallengers: 10,
  cryptoMinThresholdRatio: 0.65,
  cryptoMaxThresholdRatio: 1.35,
  createDelayMs: 600_000,
  cancelDelayMs: 60_000,
  preflightMinScore: 60,
  preflightCapUsdc: 0.005,
  preflightDelayMs: 30_000,
} as const;

export interface MarketCreatorNumericConfig {
  creatorStakeUsdc: number;
  maxClaimsPerRun: number;
  maxActiveClaims: number;
  runIntervalHours: number;
  runIntervalMs: number;
  maxChallengers: number;
  cryptoMinThresholdRatio: number;
  cryptoMaxThresholdRatio: number;
  createDelayMs: number;
  cancelDelayMs: number;
  preflightMinScore: number;
  preflightCapUsdc: number;
  preflightDelayMs: number;
}

export type MarketCreatorNumericConfigResult =
  | { ok: true; config: MarketCreatorNumericConfig }
  | { ok: false; error: string; errors: string[] };

/**
 * Parse and validate all numeric market-creator settings from `env` without
 * reading `process.env` directly.
 */
export function parseMarketCreatorNumericConfig(
  env: EnvNumberEnvironment,
): MarketCreatorNumericConfigResult {
  const creatorStake = readEnvNumber(env, "CREATOR_STAKE_USDC", {
    default: MARKET_CREATOR_NUMERIC_DEFAULTS.creatorStakeUsdc,
    min: MIN_STAKE_USDC,
  });
  const maxClaimsPerRun = readEnvNumber(env, "MAX_CLAIMS_PER_RUN", {
    default: MARKET_CREATOR_NUMERIC_DEFAULTS.maxClaimsPerRun,
    min: 1,
    integer: true,
  });
  const maxActiveClaims = readEnvNumber(env, "MAX_ACTIVE_CLAIMS", {
    default: MARKET_CREATOR_NUMERIC_DEFAULTS.maxActiveClaims,
    min: 1,
    integer: true,
  });
  const runIntervalHours = readEnvNumber(env, "RUN_INTERVAL_HOURS", {
    default: MARKET_CREATOR_NUMERIC_DEFAULTS.runIntervalHours,
    min: 0.01,
  });
  const maxChallengers = readEnvNumber(env, "MARKET_CREATOR_MAX_CHALLENGERS", {
    default: MARKET_CREATOR_NUMERIC_DEFAULTS.maxChallengers,
    min: 1,
    max: MARKET_CREATOR_CONTRACT_MAX_CHALLENGERS,
    integer: true,
  });
  const cryptoMinThresholdRatio = readEnvNumber(env, "CRYPTO_MIN_THRESHOLD_RATIO", {
    default: MARKET_CREATOR_NUMERIC_DEFAULTS.cryptoMinThresholdRatio,
    min: 0.01,
    max: 10,
  });
  const cryptoMaxThresholdRatio = readEnvNumber(env, "CRYPTO_MAX_THRESHOLD_RATIO", {
    default: MARKET_CREATOR_NUMERIC_DEFAULTS.cryptoMaxThresholdRatio,
    min: 0.01,
    max: 10,
  });
  const createDelayMs = readEnvNumber(env, "MARKET_CREATE_DELAY_MS", {
    default: MARKET_CREATOR_NUMERIC_DEFAULTS.createDelayMs,
    min: 0,
    integer: true,
  });
  const cancelDelayMs = readEnvNumber(env, "MARKET_CANCEL_DELAY_MS", {
    default: MARKET_CREATOR_NUMERIC_DEFAULTS.cancelDelayMs,
    min: 0,
    integer: true,
  });
  const preflightMinScore = readEnvNumber(env, "MARKET_CREATOR_PREFLIGHT_MIN_SCORE", {
    default: MARKET_CREATOR_NUMERIC_DEFAULTS.preflightMinScore,
    min: 0,
    max: 100,
    integer: true,
  });
  const preflightCapUsdc = readEnvNumber(env, "MARKET_CREATOR_PREFLIGHT_CAP_USDC", {
    default: MARKET_CREATOR_NUMERIC_DEFAULTS.preflightCapUsdc,
    min: 0,
  });
  const preflightDelayMs = readEnvNumber(env, "MARKET_CREATOR_PREFLIGHT_DELAY_MS", {
    default: MARKET_CREATOR_NUMERIC_DEFAULTS.preflightDelayMs,
    min: 0,
    integer: true,
  });

  const results = [
    creatorStake,
    maxClaimsPerRun,
    maxActiveClaims,
    runIntervalHours,
    maxChallengers,
    cryptoMinThresholdRatio,
    cryptoMaxThresholdRatio,
    createDelayMs,
    cancelDelayMs,
    preflightMinScore,
    preflightCapUsdc,
    preflightDelayMs,
  ];

  const errors: string[] = [];
  for (const res of results) {
    if (!res.ok) errors.push(res.error);
  }

  if (
    cryptoMinThresholdRatio.ok &&
    cryptoMaxThresholdRatio.ok &&
    cryptoMinThresholdRatio.value > cryptoMaxThresholdRatio.value
  ) {
    errors.push(
      `CRYPTO_MIN_THRESHOLD_RATIO (${cryptoMinThresholdRatio.value}) must be <= CRYPTO_MAX_THRESHOLD_RATIO (${cryptoMaxThresholdRatio.value}).`,
    );
  }

  if (errors.length > 0) {
    return { ok: false, error: errors.join(" "), errors };
  }

  // Narrowed: every result above is ok.
  const stake = (creatorStake as { ok: true; value: number }).value;
  const perRun = (maxClaimsPerRun as { ok: true; value: number }).value;
  const maxActive = (maxActiveClaims as { ok: true; value: number }).value;
  const intervalHours = (runIntervalHours as { ok: true; value: number }).value;
  const challengers = (maxChallengers as { ok: true; value: number }).value;
  const minRatio = (cryptoMinThresholdRatio as { ok: true; value: number }).value;
  const maxRatio = (cryptoMaxThresholdRatio as { ok: true; value: number }).value;
  const createDelay = (createDelayMs as { ok: true; value: number }).value;
  const cancelDelay = (cancelDelayMs as { ok: true; value: number }).value;
  const minScore = (preflightMinScore as { ok: true; value: number }).value;
  const capUsdc = (preflightCapUsdc as { ok: true; value: number }).value;
  const preflightDelay = (preflightDelayMs as { ok: true; value: number }).value;

  return {
    ok: true,
    config: {
      creatorStakeUsdc: stake,
      maxClaimsPerRun: perRun,
      maxActiveClaims: maxActive,
      runIntervalHours: intervalHours,
      runIntervalMs: intervalHours * 3600 * 1000,
      maxChallengers: challengers,
      cryptoMinThresholdRatio: minRatio,
      cryptoMaxThresholdRatio: maxRatio,
      createDelayMs: createDelay,
      cancelDelayMs: cancelDelay,
      preflightMinScore: minScore,
      preflightCapUsdc: capUsdc,
      preflightDelayMs: preflightDelay,
    },
  };
}

/** Startup guard: throws a descriptive error if any numeric setting is invalid. */
export function requireMarketCreatorNumericConfig(
  env: EnvNumberEnvironment,
): MarketCreatorNumericConfig {
  const parsed = parseMarketCreatorNumericConfig(env);
  if (!parsed.ok) {
    throw new Error(`[market-creator] ${parsed.error}`);
  }
  return parsed.config;
}
