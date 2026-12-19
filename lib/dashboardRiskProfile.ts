/**
 * Pure risk-profile distribution math for the dashboard RiskAndActionsColumn.
 *
 * Extracted into a plain TS module so it can be tested without a JSX
 * transpiler or React renderer.
 */

export type RiskProfileKey = "conservative" | "moderate" | "aggressive";

function clamp01(n: number) {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/**
 * Derives a stable 3-bucket risk-profile distribution (always sums to 100%)
 * from an integer wins / losses count.
 *
 * - Conservative rises as win-rate → 1.
 * - Aggressive rises as win-rate → 0.
 * - Moderate peaks at ~0.5 win-rate.
 *
 * Returns percentages as integers that always sum to exactly 100.
 * When there are no results the distribution is 0 / 0 / 0.
 */
export function toRiskProfilePct(
  wins: number,
  losses: number,
): Array<{ key: RiskProfileKey; pct: number }> {
  const safeWins = Number.isFinite(wins) && wins > 0 ? wins : 0;
  const safeLosses = Number.isFinite(losses) && losses > 0 ? losses : 0;
  const total = safeWins + safeLosses;

  if (total <= 0) {
    return [
      { key: "conservative", pct: 0 },
      { key: "moderate", pct: 0 },
      { key: "aggressive", pct: 0 },
    ];
  }

  const wr = clamp01(safeWins / total); // 0..1

  const conservativeRaw = clamp01((wr - 0.4) / 0.6);
  const aggressiveRaw = clamp01((0.6 - wr) / 0.6);
  const moderateRaw = clamp01(1 - Math.abs(wr - 0.5) * 2);

  const sum = conservativeRaw + moderateRaw + aggressiveRaw;
  const norm = sum > 0 ? 1 / sum : 0;

  const raw = [
    { key: "conservative" as const, v: conservativeRaw * norm },
    { key: "moderate" as const, v: moderateRaw * norm },
    { key: "aggressive" as const, v: aggressiveRaw * norm },
  ];

  // Round to integers and correct drift so the sum is always exactly 100.
  const rounded = raw.map((r) => ({ key: r.key, pct: Math.round(r.v * 100) }));
  const roundedSum = rounded.reduce((acc, r) => acc + r.pct, 0);
  const drift = 100 - roundedSum;

  if (drift !== 0) {
    let bestIdx = 0;
    for (let i = 1; i < raw.length; i += 1) {
      if (raw[i].v > raw[bestIdx].v) bestIdx = i;
    }
    rounded[bestIdx] = {
      ...rounded[bestIdx],
      pct: Math.max(0, Math.min(100, rounded[bestIdx].pct + drift)),
    };
  }

  return rounded;
}
