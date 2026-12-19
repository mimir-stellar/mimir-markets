import assert from "node:assert/strict";
import test from "node:test";

import {
  evaluateParkedPayout,
  parkedPayoutFixture,
} from "../../lib/parked-payout";
import { formatAtomicUsdc } from "../../lib/usdc";

test("positive: a connected wallet with a non-zero parked balance shows the section", () => {
  const result = evaluateParkedPayout(parkedPayoutFixture({ withdrawable: 100_000_000n }));

  assert.equal(result.visible, true);
  assert.equal(result.amount, 100_000_000n);
  assert.equal(formatAtomicUsdc(result.amount), "10");
});

test("negative: nothing parked hides the section", () => {
  const result = evaluateParkedPayout(parkedPayoutFixture({ withdrawable: 0n }));

  assert.equal(result.visible, false);
  assert.equal(result.amount, 0n);
});

test("negative: a disconnected wallet never shows parked funds, however large", () => {
  const result = evaluateParkedPayout(
    parkedPayoutFixture({ address: null, withdrawable: 425_000_000n }),
  );

  // The amount is still reported (it is a real on-chain balance); only the
  // section is suppressed, since there is no wallet here to withdraw into.
  assert.equal(result.visible, false);
  assert.equal(result.amount, 425_000_000n);
});

test("negative: a negative or non-bigint read is treated as 0n, not a balance", () => {
  for (const withdrawable of [
    -1n,
    -10_000_000n,
    Number.NaN as unknown as bigint,
    Number.POSITIVE_INFINITY as unknown as bigint,
    undefined as unknown as bigint,
  ]) {
    const result = evaluateParkedPayout(parkedPayoutFixture({ withdrawable }));
    assert.equal(result.visible, false, `withdrawable=${String(withdrawable)}`);
    assert.equal(result.amount, 0n, `withdrawable=${String(withdrawable)}`);
  }
});

test("boundary: any strictly positive amount is visible, including sub-cent dust (1 atomic unit)", () => {
  const result = evaluateParkedPayout(parkedPayoutFixture({ withdrawable: 1n }));

  assert.equal(result.visible, true);
  assert.equal(result.amount, 1n);
  assert.equal(formatAtomicUsdc(result.amount), "0.0000001");
});

test("boundary: amounts above 2^53 atomic units preserve exact precision without float rounding", () => {
  const aboveSafeInt = 9_007_199_254_740_993n; // 2^53 + 1 atomic units
  const result = evaluateParkedPayout(parkedPayoutFixture({ withdrawable: aboveSafeInt }));

  assert.equal(result.visible, true);
  assert.equal(result.amount, aboveSafeInt);
  assert.equal(formatAtomicUsdc(result.amount), "900719925.4740993");
});

test("fixture: defaults describe a connected wallet with nothing parked", () => {
  const fixture = parkedPayoutFixture();

  assert.equal(typeof fixture.address, "string");
  assert.equal(fixture.withdrawable, 0n);
  assert.equal(evaluateParkedPayout(fixture).visible, false);
});
