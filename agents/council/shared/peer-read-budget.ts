/**
 * Per-cycle peer-read spend budget for the council worker (#1190).
 *
 * Every figure is atomic USDC (`bigint`, 7 decimals). A persona pass may spend
 * at most `min(perPersonaCap, remaining cycle budget)`; once the cycle budget
 * is used up, no further peer reads are bought until the next cycle creates a
 * fresh budget.
 */

export interface PeerReadCycleBudget {
  /** Most the next persona pass may spend: min(per-persona cap, remaining). */
  allowanceUnits(): bigint;
  /** Record what a pass actually settled. Returns the remaining cycle budget. */
  record(paidUnits: bigint): bigint;
  readonly spentUnits: bigint;
  readonly remainingUnits: bigint;
  readonly cycleCapUnits: bigint;
  /** True once nothing is left for the rest of the cycle. */
  readonly exhausted: boolean;
}

export function createPeerReadCycleBudget(
  perPersonaCapUnits: bigint,
  cycleCapUnits: bigint,
): PeerReadCycleBudget {
  if (perPersonaCapUnits < 0n) throw new RangeError("per-persona cap must not be negative");
  if (cycleCapUnits < 0n) throw new RangeError("cycle cap must not be negative");
  let spent = 0n;
  const remaining = () => (spent >= cycleCapUnits ? 0n : cycleCapUnits - spent);
  return {
    allowanceUnits() {
      const left = remaining();
      return perPersonaCapUnits < left ? perPersonaCapUnits : left;
    },
    record(paidUnits: bigint) {
      if (paidUnits < 0n) throw new RangeError("paid amount must not be negative");
      // Kept exact even if a settlement ever overshoots: remaining floors at 0.
      spent += paidUnits;
      return remaining();
    },
    get spentUnits() {
      return spent;
    },
    get remainingUnits() {
      return remaining();
    },
    get cycleCapUnits() {
      return cycleCapUnits;
    },
    get exhausted() {
      return remaining() === 0n;
    },
  };
}
