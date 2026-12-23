import assert from "node:assert/strict";
import test from "node:test";

import {
  gatherCouncilPreflight,
  parsePreflightOpinion,
  type CouncilPreflightOpinion,
} from "../../agents/market-creator/council-preflight";
import type { PayingWallet, fetchWithBudget } from "../../lib/x402/buyer";

const FAKE_PAYER = { address: "GFAKE" } as unknown as PayingWallet;

function fakeResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

test("parsePreflightOpinion: valid reply", () => {
  const op = parsePreflightOpinion("optimist", "Optimist", {
    decision: "open",
    score: 82,
    confidence: 90,
    reasoning: "looks good",
    dimensions: { resolutionClarity: 85, sourceIndependence: 80 },
    suggestedMode: "pool",
  }, 1000n);
  assert.ok(op);
  assert.equal(op.decision, "open");
  assert.equal(op.score, 82);
  assert.equal(op.confidence, 90);
  assert.equal(op.dimensionScores.resolutionClarity, 85);
  assert.equal(op.suggestedMode, "pool");
  assert.equal(op.pricePaidUnits, "1000");
});

test("parsePreflightOpinion: partial reply defaults confidence", () => {
  const op = parsePreflightOpinion("p", "P", { score: 50 }, null);
  assert.ok(op);
  assert.equal(op.confidence, 50);
  assert.equal(op.decision, "revise");
  assert.deepEqual(op.dimensionScores, {});
  assert.equal(op.pricePaidUnits, null);
});

test("parsePreflightOpinion: non-numeric score returns null", () => {
  assert.equal(parsePreflightOpinion("p", "P", { score: "high" } as any, null), null);
  assert.equal(parsePreflightOpinion("p", "P", { score: NaN } as any, null), null);
});

test("parsePreflightOpinion: oversized reasoning sliced", () => {
  const long = "x".repeat(500);
  const op = parsePreflightOpinion("p", "P", { score: 10, reasoning: long }, null);
  assert.ok(op);
  assert.equal(op.reasoning.length, 400);
});

test("gatherCouncilPreflight: spend cap path aborts over-budget", async () => {
  const PRICE = 10_000n;
  const fetch: typeof fetchWithBudget = async (_url, _wallet, capUnits) => {
    if (PRICE > capUnits) throw new Error(`quote ${PRICE} exceeds budget ${capUnits}`);
    return { response: fakeResponse(200, { score: 70, decision: "open", confidence: 80 }), payment: { priceUnits: PRICE, txHash: "test-tx" } };
  };
  // cap below price -> transport throws -> persona abstains
  const result = await gatherCouncilPreflight({
    candidate: { question: "q", creatorPosition: "a", counterPosition: "b", resolutionUrl: "u", category: "c", marketType: "m", settlementRule: "r", deadlineHours: 1, qualityScore: 1, sourceType: "s" },
    baseUrl: "http://x",
    payer: FAKE_PAYER,
    personaCsv: "optimist",
    capUsdc: 0.0001,
    fetchWithBudgetFn: fetch,
  });
  assert.equal(result.opinions.length, 0);
  assert.equal(result.totalPaidUnits, 0n);
});
