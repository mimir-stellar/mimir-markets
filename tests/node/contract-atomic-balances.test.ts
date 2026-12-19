/**
 * Focused automated coverage for atomic bigint USDC contract balance and
 * payout-preview readers (#1157).
 *
 * Verifies that:
 *   1. `getWithdrawable`, `getAccruedFees`, `getPlatformStats`,
 *      `quoteChallengerPayout`, `quoteChallengerPayoutVersioned`,
 *      `getSquadDeposit`, and `previewSquadClaim` all return exact `bigint`
 *      7-decimal atomic units without passing through IEEE-754 floats.
 *   2. Amounts above `Number.MAX_SAFE_INTEGER` (2^53 = 9_007_199_254_740_992)
 *      and sub-cent remainders (down to 1 atomic unit = 0.0000001 USDC) survive
 *      end-to-end reads, exact `bigint` summation/comparison, `evaluateParkedPayout`,
 *      and edge rendering via `formatAtomicUsdc`.
 *   3. Boundary & unconfigured cases return exact `0n` / `null` cleanly.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import {
  AssembledTransaction,
  Ok,
  type AssembledTransactionOptions,
} from "@stellar/stellar-sdk/contract";

import {
  getAccruedFees,
  getPlatformStats,
  getSquadDeposit,
  getWithdrawable,
  previewSquadClaim,
  quoteChallengerPayout,
  quoteChallengerPayoutVersioned,
} from "../../lib/contract";
import { evaluateParkedPayout } from "../../lib/parked-payout";
import { formatAtomicUsdc } from "../../lib/usdc";

const MARKET_CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 2));
const SQUAD_CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 3));
const WALLET = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 4));

// 2^53 + 1 atomic units (loses its last atomic unit if converted to Number)
const ABOVE_SAFE_INT_ODD = 9_007_199_254_740_993n;
// Even larger i128 value well beyond 2^53 with full 7-decimal remainder
const LARGE_I128_AMOUNT = 90_071_992_547_409_931_234_567n;
// 1 atomic unit = 0.0000001 USDC (invisible under `.toFixed(2)`)
const ONE_STROOP_USDC = 1n;
// Sub-cent remainder: 0.0123456 USDC
const SUB_CENT_AMOUNT = 123_456n;

function configureContracts(t: test.TestContext, configured = true): void {
  const prevMarket = process.env.NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID;
  const prevSquad = process.env.NEXT_PUBLIC_STELLAR_SQUAD_CONTRACT_ID;
  if (configured) {
    process.env.NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID = MARKET_CONTRACT_ID;
    process.env.NEXT_PUBLIC_STELLAR_SQUAD_CONTRACT_ID = SQUAD_CONTRACT_ID;
  } else {
    delete process.env.NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID;
    delete process.env.NEXT_PUBLIC_STELLAR_SQUAD_CONTRACT_ID;
  }
  t.after(() => {
    if (prevMarket === undefined) delete process.env.NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID;
    else process.env.NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID = prevMarket;
    if (prevSquad === undefined) delete process.env.NEXT_PUBLIC_STELLAR_SQUAD_CONTRACT_ID;
    else process.env.NEXT_PUBLIC_STELLAR_SQUAD_CONTRACT_ID = prevSquad;
  });
}

test("getWithdrawable and getAccruedFees return exact bigint above 2^53 and sub-cent remainders", async (t) => {
  configureContracts(t, true);

  t.mock.method(
    AssembledTransaction,
    "build",
    async (options: AssembledTransactionOptions<unknown>) => {
      if (options.method === "get_withdrawable") {
        return { result: ABOVE_SAFE_INT_ODD } as AssembledTransaction<unknown>;
      }
      if (options.method === "get_accrued_fees") {
        return { result: ONE_STROOP_USDC } as AssembledTransaction<unknown>;
      }
      throw new Error(`unexpected method ${options.method}`);
    },
  );

  const withdrawable = await getWithdrawable(WALLET);
  const accrued = await getAccruedFees(WALLET);

  assert.equal(typeof withdrawable, "bigint");
  assert.equal(typeof accrued, "bigint");
  assert.equal(withdrawable, ABOVE_SAFE_INT_ODD);
  assert.equal(accrued, ONE_STROOP_USDC);

  // Exact bigint sum never loses the +1 atomic unit (unlike IEEE-754 float addition)
  const combined = withdrawable + accrued;
  assert.equal(combined, 9_007_199_254_740_994n);
  assert.equal(formatAtomicUsdc(withdrawable), "900719925.4740993");
  assert.equal(formatAtomicUsdc(accrued), "0.0000001");
  assert.equal(formatAtomicUsdc(combined), "900719925.4740994");

  // Parked payout helper evaluates exact bigint without float rounding
  const parked = evaluateParkedPayout({ address: WALLET, withdrawable });
  assert.equal(parked.visible, true);
  assert.equal(parked.amount, ABOVE_SAFE_INT_ODD);
});

test("quoteChallengerPayout and quoteChallengerPayoutVersioned preserve exact atomic gross/fee/net above 2^53", async (t) => {
  configureContracts(t, true);

  const gross = LARGE_I128_AMOUNT;
  const fee = SUB_CENT_AMOUNT;
  const net = gross - fee;

  t.mock.method(
    AssembledTransaction,
    "build",
    async (options: AssembledTransactionOptions<unknown>) => {
      if (options.method === "quote_challenger_payout") {
        return {
          result: new Ok({ gross, fee, net, claimed: false }),
        } as AssembledTransaction<unknown>;
      }
      if (options.method === "quote_payout_versioned") {
        return {
          result: new Ok({
            rounding_policy_version: 1,
            quote: { gross, fee, net, claimed: false },
          }),
        } as AssembledTransaction<unknown>;
      }
      throw new Error(`unexpected method ${options.method}`);
    },
  );

  const quote = await quoteChallengerPayout(42, WALLET);
  assert.ok(quote);
  assert.equal(quote.gross, gross);
  assert.equal(quote.fee, fee);
  assert.equal(quote.net, net);
  assert.equal(quote.gross - quote.fee, quote.net);
  assert.equal(formatAtomicUsdc(quote.gross), "9007199254740993.1234567");
  assert.equal(formatAtomicUsdc(quote.fee), "0.0123456");
  assert.equal(formatAtomicUsdc(quote.net), "9007199254740993.1111111");

  const versioned = await quoteChallengerPayoutVersioned(42, WALLET, 1);
  assert.ok(versioned);
  assert.equal(versioned.roundingPolicyVersion, 1);
  assert.equal(versioned.gross, gross);
  assert.equal(versioned.fee, fee);
  assert.equal(versioned.net, net);
});

test("getPlatformStats returns exact bigint pool and fee totals", async (t) => {
  configureContracts(t, true);

  t.mock.method(
    AssembledTransaction,
    "build",
    async (options: AssembledTransactionOptions<unknown>) => {
      assert.equal(options.method, "get_platform_stats");
      return {
        result: new Ok({
          total_claims: 12n,
          resolved: 5n,
          balance: ABOVE_SAFE_INT_ODD,
          fees_accrued: 200_000_001n,
          fees_claimed: 100_000_000n,
        }),
      } as AssembledTransaction<unknown>;
    },
  );

  const stats = await getPlatformStats();
  assert.equal(stats.total_claims, 12);
  assert.equal(stats.total_resolved, 5);
  assert.equal(stats.total_pool, ABOVE_SAFE_INT_ODD);
  assert.equal(stats.fees_accrued, 200_000_001n);
  assert.equal(stats.fees_claimed, 100_000_000n);
  assert.equal(stats.fees_accrued - stats.fees_claimed, 100_000_001n);
  assert.equal(formatAtomicUsdc(stats.fees_accrued - stats.fees_claimed), "10.0000001");
});

test("getSquadDeposit and previewSquadClaim preserve exact atomic bigint amounts", async (t) => {
  configureContracts(t, true);

  const gross = ABOVE_SAFE_INT_ODD;
  const fee = ONE_STROOP_USDC;
  const net = gross - fee;

  t.mock.method(
    AssembledTransaction,
    "build",
    async (options: AssembledTransactionOptions<unknown>) => {
      if (options.method === "get_deposit") {
        return { result: SUB_CENT_AMOUNT } as AssembledTransaction<unknown>;
      }
      if (options.method === "preview_claim") {
        return {
          result: new Ok({ gross, fee, net }),
        } as AssembledTransaction<unknown>;
      }
      throw new Error(`unexpected method ${options.method}`);
    },
  );

  const deposit = await getSquadDeposit(9, 1, WALLET);
  assert.equal(deposit, SUB_CENT_AMOUNT);
  assert.equal(formatAtomicUsdc(deposit), "0.0123456");

  const preview = await previewSquadClaim(9, 1, WALLET);
  assert.ok(preview);
  assert.equal(preview.gross, gross);
  assert.equal(preview.fee, fee);
  assert.equal(preview.net, net);
  assert.equal(formatAtomicUsdc(preview.net), "900719925.4740992");
});

test("unconfigured contract boundary returns exact 0n / null without float coercion", async (t) => {
  configureContracts(t, false);

  assert.equal(await getWithdrawable(WALLET), 0n);
  assert.equal(await getAccruedFees(WALLET), 0n);
  assert.equal(await quoteChallengerPayout(1, WALLET), null);
  assert.equal(await quoteChallengerPayoutVersioned(1, WALLET, 1), null);
  assert.deepEqual(await getPlatformStats(), {
    total_claims: 0,
    total_resolved: 0,
    total_pool: 0n,
    fees_accrued: 0n,
    fees_claimed: 0n,
  });
});
