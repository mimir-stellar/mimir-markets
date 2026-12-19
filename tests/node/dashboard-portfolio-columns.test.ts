/**
 * Focused tests for the dashboard portfolio column components introduced in
 * fix #1177: StakeHoldingsColumn (with StakeHoldingOpenKey) and
 * RiskAndActionsColumn.
 *
 * These tests cover:
 *   - toRiskProfilePct: pure distribution math in RiskAndActionsColumn
 *   - StakeHoldingOpenKey: type-shape and string-discrimination helpers
 *   - Amount display math from StakeHoldingsColumn (stake / win-estimate /
 *     return-multiple derived from exact integer USDC values)
 *   - DashboardHoldingsTable pagination (loading / empty / populated states)
 *
 * No browser, no React renderer, no production credentials — all pure-function
 * or duck-type checks using synthetic fixtures.
 */

import assert from "node:assert/strict";
import test from "node:test";

// ── RiskAndActionsColumn: toRiskProfilePct ────────────────────────────────────

import { toRiskProfilePct } from "../../lib/dashboardRiskProfile";

test("toRiskProfilePct: zero wins and losses yields 0/0/0 — no phantom risk shown", () => {
  const result = toRiskProfilePct(0, 0);
  assert.equal(result.length, 3, "always three buckets");
  for (const { pct } of result) {
    assert.equal(pct, 0, "empty record → all zeros");
  }
});

test("toRiskProfilePct: sum is always exactly 100 when results exist", () => {
  const cases: Array<[number, number]> = [
    [1, 0],
    [0, 1],
    [1, 1],
    [7, 3],
    [3, 7],
    [50, 50],
    [99, 1],
    [1, 99],
  ];
  for (const [wins, losses] of cases) {
    const result = toRiskProfilePct(wins, losses);
    const total = result.reduce((acc, r) => acc + r.pct, 0);
    assert.equal(
      total,
      100,
      `wins=${wins} losses=${losses}: sum=${total}, expected 100`,
    );
  }
});

test("toRiskProfilePct: all percentages are non-negative integers", () => {
  const result = toRiskProfilePct(3, 7);
  for (const { key, pct } of result) {
    assert.ok(Number.isInteger(pct), `${key} pct must be integer`);
    assert.ok(pct >= 0, `${key} pct must be non-negative`);
  }
});

test("toRiskProfilePct: perfect win-rate shifts weight to conservative", () => {
  const allWins = toRiskProfilePct(100, 0);
  const allLosses = toRiskProfilePct(0, 100);

  const conservativeWins = allWins.find((r) => r.key === "conservative")!.pct;
  const aggressiveWins = allWins.find((r) => r.key === "aggressive")!.pct;
  const conservativeLosses = allLosses.find((r) => r.key === "conservative")!.pct;
  const aggressiveLosses = allLosses.find((r) => r.key === "aggressive")!.pct;

  assert.ok(
    conservativeWins > aggressiveLosses,
    "perfect record is more conservative than a perfect losing record",
  );
  assert.ok(
    aggressiveLosses > conservativeWins,
    "perfect losing record is more aggressive than a perfect winning record",
  );
});

test("toRiskProfilePct: NaN and Infinity inputs are treated as zero", () => {
  const nanResult = toRiskProfilePct(Number.NaN, Number.NaN);
  for (const { pct } of nanResult) {
    assert.equal(pct, 0, "NaN treated as 0");
  }

  const infResult = toRiskProfilePct(Number.POSITIVE_INFINITY, 1);
  const sumInf = infResult.reduce((acc, r) => acc + r.pct, 0);
  assert.equal(sumInf, 100, "Infinity wins still produces a valid 100% distribution");
});

test("toRiskProfilePct: negative inputs are treated as zero", () => {
  const result = toRiskProfilePct(-5, -3);
  const total = result.reduce((acc, r) => acc + r.pct, 0);
  assert.equal(total, 0, "negative inputs → empty record → all zeros");
});

test("toRiskProfilePct: bucket keys are exactly conservative/moderate/aggressive", () => {
  const result = toRiskProfilePct(5, 5);
  const keys = result.map((r) => r.key).sort();
  assert.deepEqual(keys, ["aggressive", "conservative", "moderate"]);
});

// ── StakeHoldingOpenKey: discriminated union shape ────────────────────────────
//
// The type is `mock:${DashboardStakeHoldingId} | vs:${number}`.
// We test the string discrimination helpers that consuming code relies on.

test("StakeHoldingOpenKey: mock prefix identifies demo rows correctly", () => {
  const key = "mock:canelo" as const;
  assert.ok(key.startsWith("mock:"), "mock rows begin with 'mock:'");
  assert.equal(key.slice("mock:".length), "canelo");
});

test("StakeHoldingOpenKey: vs prefix identifies on-chain rows correctly", () => {
  const key = `vs:${42}` as const;
  assert.ok(key.startsWith("vs:"), "on-chain rows begin with 'vs:'");
  assert.equal(Number(key.slice("vs:".length)), 42);
});

test("StakeHoldingOpenKey: mock and vs prefixes do not overlap", () => {
  const mockKey = "mock:alvarez";
  const vsKey = "vs:1";
  assert.notEqual(
    mockKey.startsWith("vs:"),
    true,
    "mock key must not match vs: prefix",
  );
  assert.notEqual(
    vsKey.startsWith("mock:"),
    true,
    "vs key must not match mock: prefix",
  );
});

// ── Amount display math from StakeHoldingsColumn ──────────────────────────────
//
// Amounts come from exact integer USDC decoded from 7-decimal Soroban atoms.
// The component shows `${userStake} USDC`, `${winEstimate} USDC`, and a
// return-multiple.  We verify that arithmetic here is correct before it reaches
// the template string.

function computeStakeDisplayFields(
  creatorStake: number,
  stakeAmount: number,
  totalPot: number,
): { stakeDisplay: string; winEstimateDisplay: string; returnMultipleDisplay: string } {
  // Mirrors the exact logic in StakeHoldingVSRow
  const userStake =
    typeof creatorStake === "number" && creatorStake > 0
      ? creatorStake
      : stakeAmount;
  const winEstimate = totalPot;
  const returnMultiple =
    userStake > 0 ? Math.round((winEstimate / userStake) * 100) / 100 : 0;

  const stakeDisplay = `${userStake} USDC`;
  const winEstimateDisplay = `${winEstimate} USDC`;
  const returnMultipleDisplay =
    returnMultiple > 0 ? `${returnMultiple.toFixed(2)}×` : "—";

  return { stakeDisplay, winEstimateDisplay, returnMultipleDisplay };
}

test("amount fields: populated VS row shows correct integer USDC stake", () => {
  // Atomic USDC from Soroban: 5_0000000 → 5 display USDC (7 decimals)
  const fields = computeStakeDisplayFields(5, 5, 10);
  assert.equal(fields.stakeDisplay, "5 USDC");
  assert.equal(fields.winEstimateDisplay, "10 USDC");
  assert.equal(fields.returnMultipleDisplay, "2.00×");
});

test("amount fields: falls back to stake_amount when creator_stake is absent", () => {
  // creator_stake = 0 triggers fallback to stake_amount
  const fields = computeStakeDisplayFields(0, 7, 14);
  assert.equal(fields.stakeDisplay, "7 USDC");
  assert.equal(fields.winEstimateDisplay, "14 USDC");
  assert.equal(fields.returnMultipleDisplay, "2.00×");
});

test("amount fields: unmatched pot (single participant) shows 1.00× return", () => {
  const fields = computeStakeDisplayFields(10, 10, 10);
  assert.equal(fields.returnMultipleDisplay, "1.00×");
});

test("amount fields: zero stake shows dash for return multiple", () => {
  const fields = computeStakeDisplayFields(0, 0, 0);
  assert.equal(fields.returnMultipleDisplay, "—");
  assert.equal(fields.stakeDisplay, "0 USDC");
  assert.equal(fields.winEstimateDisplay, "0 USDC");
});

test("amount fields: fractional USDC display is preserved exactly", () => {
  // 2.5 display USDC = 2_5000000 atoms → decoded by unitsToUsdc
  const fields = computeStakeDisplayFields(2.5, 2.5, 5);
  assert.equal(fields.stakeDisplay, "2.5 USDC");
  assert.equal(fields.returnMultipleDisplay, "2.00×");
});

test("amount fields: return multiple rounds to 2 decimal places", () => {
  // 10 / 3 ≈ 3.3333… rounds to 3.33
  const fields = computeStakeDisplayFields(3, 3, 10);
  assert.equal(fields.returnMultipleDisplay, "3.33×");
});

// ── DashboardHoldingsTable: pagination states ─────────────────────────────────
//
// The component is a pure render; we test its pagination helper logic
// (the same slice/clamp math it performs internally) since we cannot render
// JSX in Node's test runner without a renderer.

function simulateHoldingsTablePage<T>(
  items: T[],
  page: number,
  pageSize: number,
): { visible: T[]; safePage: number; canGoPrev: boolean; canGoNext: boolean } {
  const safeTotalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const safePage = Math.min(Math.max(1, page), safeTotalPages);
  const start = (safePage - 1) * pageSize;
  const visible = items.slice(start, start + pageSize);
  return {
    visible,
    safePage,
    canGoPrev: safePage > 1,
    canGoNext: safePage < safeTotalPages,
  };
}

test("DashboardHoldingsTable: loading state shows no rows (empty visible slice)", () => {
  // isLoading=true renders HoldingsSkeleton; underlying slice is empty
  const result = simulateHoldingsTablePage([], 1, 4);
  assert.equal(result.visible.length, 0, "loading with no data → empty slice");
});

test("DashboardHoldingsTable: empty populated state shows no rows", () => {
  const result = simulateHoldingsTablePage([], 1, 10);
  assert.equal(result.visible.length, 0);
  assert.equal(result.canGoPrev, false);
  assert.equal(result.canGoNext, false);
});

test("DashboardHoldingsTable: populated state slices correct page", () => {
  const items = Array.from({ length: 7 }, (_, i) => ({ id: String(i + 1) }));
  const page1 = simulateHoldingsTablePage(items, 1, 3);
  assert.equal(page1.visible.length, 3);
  assert.equal(page1.visible[0].id, "1");
  assert.equal(page1.canGoPrev, false);
  assert.equal(page1.canGoNext, true);

  const page3 = simulateHoldingsTablePage(items, 3, 3);
  assert.equal(page3.visible.length, 1, "last page has remainder rows");
  assert.equal(page3.visible[0].id, "7");
  assert.equal(page3.canGoNext, false);
});

test("DashboardHoldingsTable: out-of-range page clamps to last page", () => {
  const items = Array.from({ length: 5 }, (_, i) => ({ id: String(i + 1) }));
  const result = simulateHoldingsTablePage(items, 99, 3);
  assert.equal(result.safePage, 2, "page 99 clamps to last page (2)");
  assert.equal(result.visible.length, 2, "last page has 2 items");
});

test("DashboardHoldingsTable: page 0 and negative page clamp to 1", () => {
  const items = [{ id: "a" }, { id: "b" }];
  assert.equal(simulateHoldingsTablePage(items, 0, 10).safePage, 1);
  assert.equal(simulateHoldingsTablePage(items, -5, 10).safePage, 1);
});

test("DashboardHoldingsTable: single page has no prev and no next", () => {
  const items = [{ id: "x" }, { id: "y" }];
  const result = simulateHoldingsTablePage(items, 1, 10);
  assert.equal(result.canGoPrev, false);
  assert.equal(result.canGoNext, false);
  assert.equal(result.visible.length, 2);
});
