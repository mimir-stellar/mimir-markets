import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { COUNCIL_PERSONAS } from "../../agents/council/personas";
import { createPeerReadCycleBudget } from "../../agents/council/shared/peer-read-budget";
import { buyPeerReasoningDetailed } from "../../agents/council/shared/peer-reasoning";
import type { PayingWallet, fetchWithBudget } from "../../lib/x402/buyer";

const FAKE_PAYER = {
  address: "GBUYER111111111111111111111111111111111111111111111111111",
} as unknown as PayingWallet;

const PRICE = 10_000n; // 0.001 USDC per peer read

function fakeResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

/**
 * Fake x402 transport: like the real `fetchWithBudget`, it refuses a quote
 * above the cap it was handed, and otherwise settles `PRICE`.
 */
function fakeTransport(options: { rejectBody?: boolean } = {}) {
  const calls: bigint[] = [];
  const fn: typeof fetchWithBudget = async (url, _wallet, capUnits) => {
    calls.push(capUnits);
    if (PRICE > capUnits) throw new Error(`quote ${PRICE} exceeds budget ${capUnits}`);
    const slug = new URL(url).searchParams.get("persona")!;
    const body = options.rejectBody
      ? { reasoning: "take", persona: { slug: "someone-else" } }
      : { reasoning: `take from ${slug}`, persona: { slug } };
    return { response: fakeResponse(200, body), payment: { priceUnits: PRICE, txHash: "a".repeat(64) } };
  };
  return { fn, calls };
}

describe("createPeerReadCycleBudget", () => {
  it("gives each persona min(per-persona cap, remaining cycle budget)", () => {
    const budget = createPeerReadCycleBudget(30_000n, 50_000n);
    assert.equal(budget.allowanceUnits(), 30_000n);
    assert.equal(budget.record(30_000n), 20_000n);
    assert.equal(budget.allowanceUnits(), 20_000n);
    assert.equal(budget.record(20_000n), 0n);
    assert.equal(budget.exhausted, true);
    assert.equal(budget.allowanceUnits(), 0n);
    assert.equal(budget.spentUnits, 50_000n);
  });

  it("stops at exactly the cap and stays open one unit below it", () => {
    const below = createPeerReadCycleBudget(100n, 100n);
    below.record(99n);
    assert.equal(below.exhausted, false);
    assert.equal(below.allowanceUnits(), 1n);
    below.record(1n);
    assert.equal(below.exhausted, true);
  });

  it("keeps spend exact and remaining at zero if a settlement overshoots", () => {
    const budget = createPeerReadCycleBudget(100n, 100n);
    assert.equal(budget.record(150n), 0n);
    assert.equal(budget.spentUnits, 150n);
    assert.equal(budget.allowanceUnits(), 0n);
  });

  it("rejects negative caps and payments", () => {
    assert.throws(() => createPeerReadCycleBudget(-1n, 0n), RangeError);
    assert.throws(() => createPeerReadCycleBudget(0n, -1n), RangeError);
    assert.throws(() => createPeerReadCycleBudget(1n, 1n).record(-1n), RangeError);
  });

  it("a zero cycle cap allows nothing", () => {
    assert.equal(createPeerReadCycleBudget(30_000n, 0n).allowanceUnits(), 0n);
  });
});

describe("council cycle spend across several personas (fake x402 transport)", () => {
  const personas = COUNCIL_PERSONAS.slice(0, 5);

  /** Mirrors the worker loop in agents/council/index.ts for one cycle. */
  async function runCycle(perPersona: bigint, cycleCap: bigint, rejectBody = false) {
    const budget = createPeerReadCycleBudget(perPersona, cycleCap);
    const transport = fakeTransport({ rejectBody });
    const skipped: string[] = [];
    for (const buyer of personas) {
      const allowance = budget.allowanceUnits();
      if (allowance <= 0n) {
        skipped.push(buyer.slug);
        continue;
      }
      const outcome = await buyPeerReasoningDetailed({
        buyer,
        activePersonas: personas,
        claimId: 7,
        baseUrl: "http://council.local",
        readsPerPersona: 3,
        capUnits: allowance,
        delayMs: 0,
        payer: FAKE_PAYER,
        fetchWithBudgetFn: transport.fn,
        skipCache: true,
      });
      budget.record(outcome.totalPaidUnits);
    }
    return { budget, transport, skipped };
  }

  it("never spends past the cycle cap and stops buying once it is reached", async () => {
    // 5 personas x 0.003 cap would be 0.015; the cycle cap is 0.005.
    const { budget, transport, skipped } = await runCycle(30_000n, 50_000n);
    assert.equal(budget.spentUnits, 50_000n);
    assert.equal(budget.remainingUnits, 0n);
    assert.ok(skipped.length >= 3, `expected later personas skipped, got ${skipped.join(",")}`);
    for (const cap of transport.calls) assert.ok(cap <= 30_000n, `cap ${cap} above per-persona cap`);
  });

  it("is unchanged when the cycle cap is at least the old ceiling", async () => {
    const { budget, skipped } = await runCycle(30_000n, 30_000n * BigInt(personas.length));
    assert.equal(budget.spentUnits, 150_000n); // 3 reads x 0.001 x 5 personas
    assert.deepEqual(skipped, []);
  });

  it("counts a settled payment even when the read is then rejected", async () => {
    // Every response claims the wrong seller, so no read is accepted, but each
    // payment has already settled and must still count against both caps.
    const { budget } = await runCycle(30_000n, 40_000n, true);
    assert.equal(budget.spentUnits, 40_000n);
    assert.equal(budget.exhausted, true);
  });

  it("buys nothing with a zero per-persona allowance", async () => {
    const transport = fakeTransport();
    const outcome = await buyPeerReasoningDetailed({
      buyer: personas[0]!,
      activePersonas: personas,
      claimId: 7,
      baseUrl: "http://council.local",
      readsPerPersona: 3,
      capUnits: 0n,
      delayMs: 0,
      payer: FAKE_PAYER,
      fetchWithBudgetFn: transport.fn,
      skipCache: true,
    });
    assert.equal(outcome.totalPaidUnits, 0n);
    assert.equal(transport.calls.length, 0);
  });
});
