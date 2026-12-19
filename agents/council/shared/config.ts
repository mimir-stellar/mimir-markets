/**
 * Council worker numeric settings, parsed and validated once at boot (#740, #1190).
 *
 * A malformed value stops the worker with every offending variable named,
 * instead of turning into NaN and silently disabling a loop or a spend cap.
 * USDC spend caps are parsed strictly as exact 7-decimal decimal strings into
 * atomic `bigint` units (`1 USDC = 10_000_000n`) so budget enforcement never
 * passes through IEEE-754 floating-point arithmetic.
 */

import { USDC_DECIMALS, formatAtomicUsdc, parseUsdcAtomic } from "../../../lib/usdc";

/** Default per-persona peer-read cap: 0.003 USDC (30,000 atomic 7-decimal units). */
export const DEFAULT_PEER_READ_CAP_UNITS = 30_000n;
/** Maximum per-persona peer-read cap: 10 USDC. */
export const MAX_PEER_READ_CAP_UNITS = 100_000_000n;

/** Default per-cycle total peer-read cap across all personas: 0.03 USDC (300,000 atomic units). */
export const DEFAULT_PEER_READ_CYCLE_CAP_UNITS = 300_000n;
/** Maximum per-cycle total peer-read cap: 100 USDC. */
export const MAX_PEER_READ_CYCLE_CAP_UNITS = 1_000_000_000n;

export interface CouncilConfig {
  pollIntervalMs: number;
  maxClaimsPerCycle: number;
  decisionDelayMs: number;
  peerReadsPerPersona: number;
  peerReadDelayMs: number;
  /** Per-persona cap on paid peer reads per cycle, in exact atomic 7-decimal USDC units. */
  peerReadCapUnits: bigint;
  /** Total cap on paid peer reads across all personas in one cycle, in exact atomic 7-decimal USDC units. */
  peerReadCycleCapUnits: bigint;
  llmThrottleMs: number;
}

export type CouncilConfigResult =
  | { ok: true; config: CouncilConfig }
  | { ok: false; errors: string[] };

type NumericConfigKey =
  | "pollIntervalMs"
  | "maxClaimsPerCycle"
  | "decisionDelayMs"
  | "peerReadsPerPersona"
  | "peerReadDelayMs"
  | "llmThrottleMs";

type AtomicUsdcConfigKey = "peerReadCapUnits" | "peerReadCycleCapUnits";

interface NumericField {
  key: NumericConfigKey;
  env: string;
  fallback: number;
  integer: boolean;
  max: number;
}

interface AtomicUsdcField {
  key: AtomicUsdcConfigKey;
  env: string;
  fallback: bigint;
  maxUnits: bigint;
}

const DAY_MS = 86_400_000;

const NUMERIC_FIELDS: readonly NumericField[] = [
  { key: "pollIntervalMs", env: "COUNCIL_POLL_INTERVAL_MS", fallback: 180_000, integer: true, max: DAY_MS },
  { key: "maxClaimsPerCycle", env: "COUNCIL_MAX_CLAIMS", fallback: 1, integer: true, max: 1_000 },
  { key: "decisionDelayMs", env: "COUNCIL_DECISION_DELAY_MS", fallback: 30_000, integer: true, max: DAY_MS },
  { key: "peerReadsPerPersona", env: "COUNCIL_PEER_READS_PER_PERSONA", fallback: 2, integer: true, max: 100 },
  { key: "peerReadDelayMs", env: "COUNCIL_PEER_READ_DELAY_MS", fallback: 15_000, integer: true, max: DAY_MS },
  { key: "llmThrottleMs", env: "COUNCIL_LLM_THROTTLE_MS", fallback: 8_000, integer: true, max: DAY_MS },
];

const ATOMIC_USDC_FIELDS: readonly AtomicUsdcField[] = [
  {
    key: "peerReadCapUnits",
    env: "COUNCIL_PEER_READ_CAP_USDC",
    fallback: DEFAULT_PEER_READ_CAP_UNITS,
    maxUnits: MAX_PEER_READ_CAP_UNITS,
  },
  {
    key: "peerReadCycleCapUnits",
    env: "COUNCIL_PEER_READ_CYCLE_CAP_USDC",
    fallback: DEFAULT_PEER_READ_CYCLE_CAP_UNITS,
    maxUnits: MAX_PEER_READ_CYCLE_CAP_UNITS,
  },
];

export function parseCouncilConfig(env: Record<string, string | undefined>): CouncilConfigResult {
  const errors: string[] = [];
  const config = {} as CouncilConfig;

  for (const field of NUMERIC_FIELDS) {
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

  for (const field of ATOMIC_USDC_FIELDS) {
    const raw = env[field.env]?.trim();
    if (raw === undefined || raw === "") {
      config[field.key] = field.fallback;
      continue;
    }
    if (raw.startsWith("-")) {
      errors.push(`${field.env} must not be negative (got ${raw})`);
      continue;
    }
    let units: bigint;
    try {
      units = parseUsdcAtomic(raw);
    } catch {
      errors.push(
        `${field.env} must be a non-negative decimal USDC amount with at most ${USDC_DECIMALS} decimal places (got "${raw}")`,
      );
      continue;
    }
    if (units > field.maxUnits) {
      errors.push(
        `${field.env} must be at most ${formatAtomicUsdc(field.maxUnits)} USDC (got ${raw})`,
      );
    } else {
      config[field.key] = units;
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, config };
}

/**
 * Atomic per-cycle peer-read spend budget tracker shared across all personas
 * evaluated during one council cycle. All comparisons and sums use exact
 * `bigint` atomic 7-decimal USDC units.
 */
export interface PeerReadCycleBudget {
  readonly perPersonaCapUnits: bigint;
  readonly cycleCapUnits: bigint;
  /** Exact atomic USDC units spent so far in this cycle. */
  spentUnits(): bigint;
  /** Remaining atomic USDC units available in this cycle (never negative). */
  remainingCycleUnits(): bigint;
  /** True once the cycle budget has been exhausted (`remainingCycleUnits() === 0n`). */
  isExhausted(): boolean;
  /**
   * Effective atomic cap for the next persona pass:
   * `min(perPersonaCapUnits, remainingCycleUnits())`, or `0n` when exhausted.
   */
  budgetForPersona(): bigint;
  /**
   * Record atomic units paid during a persona pass and return the remaining
   * cycle budget. Rejects negative inputs.
   */
  recordSpend(paidUnits: bigint): bigint;
}

export function createPeerReadCycleBudget(
  perPersonaCapUnits: bigint,
  cycleCapUnits: bigint,
): PeerReadCycleBudget {
  if (perPersonaCapUnits < 0n) {
    throw new Error("perPersonaCapUnits must not be negative");
  }
  if (cycleCapUnits < 0n) {
    throw new Error("cycleCapUnits must not be negative");
  }
  let spent = 0n;

  const remaining = (): bigint => (spent >= cycleCapUnits ? 0n : cycleCapUnits - spent);

  return {
    perPersonaCapUnits,
    cycleCapUnits,
    spentUnits: () => spent,
    remainingCycleUnits: remaining,
    isExhausted: () => remaining() <= 0n,
    budgetForPersona: () => {
      const rem = remaining();
      if (rem <= 0n || perPersonaCapUnits <= 0n) return 0n;
      return perPersonaCapUnits < rem ? perPersonaCapUnits : rem;
    },
    recordSpend: (paidUnits: bigint) => {
      if (paidUnits < 0n) {
        throw new Error("paidUnits must not be negative");
      }
      spent += paidUnits;
      return remaining();
    },
  };
}
