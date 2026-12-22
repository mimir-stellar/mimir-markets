/**
 * Council worker numeric settings, parsed and validated once at boot (#740).
 *
 * A malformed value stops the worker with every offending variable named,
 * instead of turning into NaN and silently disabling a loop or a spend cap.
 * Defaults are the values the worker used before this module existed.
 *
 * Peer-read spend caps are money, so they are parsed as exact 7-decimal USDC
 * into atomic `bigint` units (`lib/usdc.ts`) and never pass through a float.
 */

import { USDC_UNIT, formatAtomicUsdc, parseUsdcAtomic } from "../../../lib/usdc";

export interface CouncilConfig {
  pollIntervalMs: number;
  maxClaimsPerCycle: number;
  decisionDelayMs: number;
  peerReadsPerPersona: number;
  peerReadDelayMs: number;
  /** Per-persona cap on paid peer reads per cycle, in atomic USDC (7 decimals). */
  peerReadCapUnits: bigint;
  /**
   * Cap on total paid peer reads across every persona in one cycle, in atomic
   * USDC. `null` when unset: the worker then uses the ceiling the per-persona
   * cap already implied (see {@link resolvePeerReadCycleCapUnits}).
   */
  peerReadCycleCapUnits: bigint | null;
  llmThrottleMs: number;
  /** Per-persona evaluation deadline (peer reads + evaluation), in ms. 0 disables. */
  personaDeadlineMs: number;
}

export type CouncilConfigResult =
  | { ok: true; config: CouncilConfig }
  | { ok: false; errors: string[] };

type NumberKey = {
  [K in keyof CouncilConfig]: CouncilConfig[K] extends number ? K : never;
}[keyof CouncilConfig];

interface Field {
  key: NumberKey;
  env: string;
  fallback: number;
  integer: boolean;
  max: number;
}

const DAY_MS = 86_400_000;

const FIELDS: readonly Field[] = [
  { key: "pollIntervalMs", env: "COUNCIL_POLL_INTERVAL_MS", fallback: 180_000, integer: true, max: DAY_MS },
  { key: "maxClaimsPerCycle", env: "COUNCIL_MAX_CLAIMS", fallback: 1, integer: true, max: 1_000 },
  { key: "decisionDelayMs", env: "COUNCIL_DECISION_DELAY_MS", fallback: 30_000, integer: true, max: DAY_MS },
  { key: "peerReadsPerPersona", env: "COUNCIL_PEER_READS_PER_PERSONA", fallback: 2, integer: true, max: 100 },
  { key: "peerReadDelayMs", env: "COUNCIL_PEER_READ_DELAY_MS", fallback: 15_000, integer: true, max: DAY_MS },
  { key: "llmThrottleMs", env: "COUNCIL_LLM_THROTTLE_MS", fallback: 8_000, integer: true, max: DAY_MS },
  { key: "personaDeadlineMs", env: "COUNCIL_PERSONA_DEADLINE_MS", fallback: 120_000, integer: true, max: DAY_MS },
];

interface UsdcField {
  env: string;
  /** Exact decimal string; `null` means "unset is allowed and stays null". */
  fallback: string | null;
  max: bigint;
}

export const PEER_READ_CAP_FIELD: UsdcField = {
  env: "COUNCIL_PEER_READ_CAP_USDC",
  fallback: "0.003",
  max: 10n * USDC_UNIT,
};

export const PEER_READ_CYCLE_CAP_FIELD: UsdcField = {
  env: "COUNCIL_PEER_READ_CYCLE_CAP_USDC",
  fallback: null,
  max: 1_000n * USDC_UNIT,
};

/**
 * Parse one USDC amount: plain decimal, at most 7 fraction digits, no sign,
 * exponent or separators. Anything else is an error rather than a rounding.
 */
function parseUsdcField(
  field: UsdcField,
  env: Record<string, string | undefined>,
  errors: string[],
): bigint | null {
  const raw = env[field.env]?.trim();
  if (raw === undefined || raw === "") {
    return field.fallback === null ? null : parseUsdcAtomic(field.fallback);
  }
  let units: bigint;
  try {
    units = parseUsdcAtomic(raw);
  } catch {
    errors.push(
      `${field.env} must be a plain USDC amount with at most 7 decimals, e.g. 0.003 (got "${raw}")`,
    );
    return null;
  }
  if (units > field.max) {
    errors.push(`${field.env} must be at most ${formatAtomicUsdc(field.max)} (got ${raw})`);
    return null;
  }
  return units;
}

export function parseCouncilConfig(env: Record<string, string | undefined>): CouncilConfigResult {
  const errors: string[] = [];
  const config = {} as CouncilConfig;
  for (const field of FIELDS) {
    const raw = env[field.env]?.trim();
    if (raw === undefined || raw === "") {
      config[field.key] = field.fallback;
      continue;
    }
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      errors.push(`${field.env} must be a number (got "${raw}")`);
    } else if (value < 0) {
      errors.push(`${field.env} must not be negative (got ${raw})`);
    } else if (field.integer && !Number.isInteger(value)) {
      errors.push(`${field.env} must be an integer (got ${raw})`);
    } else if (value > field.max) {
      errors.push(`${field.env} must be at most ${field.max} (got ${raw})`);
    } else {
      config[field.key] = value;
    }
  }
  config.peerReadCapUnits = parseUsdcField(PEER_READ_CAP_FIELD, env, errors) ?? 0n;
  config.peerReadCycleCapUnits = parseUsdcField(PEER_READ_CYCLE_CAP_FIELD, env, errors);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, config };
}

/**
 * The cycle cap the worker enforces. An explicit `COUNCIL_PEER_READ_CYCLE_CAP_USDC`
 * wins; unset keeps today's behaviour by using the most the per-persona cap
 * could already spend: cap x personas x claims evaluated per cycle.
 */
export function resolvePeerReadCycleCapUnits(
  config: Pick<CouncilConfig, "peerReadCapUnits" | "peerReadCycleCapUnits" | "maxClaimsPerCycle">,
  personaCount: number,
): bigint {
  if (config.peerReadCycleCapUnits !== null) return config.peerReadCycleCapUnits;
  return config.peerReadCapUnits * BigInt(personaCount) * BigInt(config.maxClaimsPerCycle);
}
