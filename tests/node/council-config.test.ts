import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEFAULT_PEER_READ_CAP_UNITS,
  DEFAULT_PEER_READ_CYCLE_CAP_UNITS,
  createPeerReadCycleBudget,
  parseCouncilConfig,
} from "../../agents/council/shared/config";
import { listCouncilPersonas } from "../../agents/council/personas";
import { buyPeerReasoningDetailed } from "../../agents/council/shared/peer-reasoning";
import type { PayingWallet } from "../../lib/x402/buyer";
import { formatAtomicUsdc } from "../../lib/usdc";

describe("parseCouncilConfig", () => {
  it("returns exact atomic bigint defaults when every variable is unset", () => {
    const result = parseCouncilConfig({});
    assert.equal(result.ok, true);
    if (!result.ok) throw new Error("unreachable");
    assert.deepEqual(result.config, {
      pollIntervalMs: 180_000,
      maxClaimsPerCycle: 1,
      decisionDelayMs: 30_000,
      peerReadsPerPersona: 2,
      peerReadDelayMs: 15_000,
      peerReadCapUnits: DEFAULT_PEER_READ_CAP_UNITS,
      peerReadCycleCapUnits: DEFAULT_PEER_READ_CYCLE_CAP_UNITS,
      llmThrottleMs: 8_000,
    });
    assert.equal(result.config.peerReadCapUnits, 30_000n);
    assert.equal(result.config.peerReadCycleCapUnits, 300_000n);
  });

  it("parses valid overrides including exact 7-decimal atomic USDC caps", () => {
    const result = parseCouncilConfig({
      COUNCIL_POLL_INTERVAL_MS: "15000",
      COUNCIL_MAX_CLAIMS: "25",
      COUNCIL_DECISION_DELAY_MS: "2000",
      COUNCIL_PEER_READS_PER_PERSONA: "5",
      COUNCIL_PEER_READ_DELAY_MS: "750",
      COUNCIL_PEER_READ_CAP_USDC: "2.5",
      COUNCIL_PEER_READ_CYCLE_CAP_USDC: "12.0000001",
      COUNCIL_LLM_THROTTLE_MS: "1000",
    });
    assert.equal(result.ok, true);
    if (!result.ok) throw new Error("unreachable");
    assert.deepEqual(result.config, {
      pollIntervalMs: 15_000,
      maxClaimsPerCycle: 25,
      decisionDelayMs: 2_000,
      peerReadsPerPersona: 5,
      peerReadDelayMs: 750,
      peerReadCapUnits: 25_000_000n,
      peerReadCycleCapUnits: 120_000_001n,
      llmThrottleMs: 1_000,
    });
  });

  it("supports zero caps (disabling spend) and single-stroop 0.0000001 precision", () => {
    const result = parseCouncilConfig({
      COUNCIL_PEER_READ_CAP_USDC: "0.0000001",
      COUNCIL_PEER_READ_CYCLE_CAP_USDC: "0",
    });
    assert.equal(result.ok, true);
    if (!result.ok) throw new Error("unreachable");
    assert.equal(result.config.peerReadCapUnits, 1n);
    assert.equal(result.config.peerReadCycleCapUnits, 0n);
  });

  for (const [name, env, variable] of [
    ["a non-numeric value", { COUNCIL_POLL_INTERVAL_MS: "abc" }, "COUNCIL_POLL_INTERVAL_MS"],
    ["a negative value", { COUNCIL_MAX_CLAIMS: "-1" }, "COUNCIL_MAX_CLAIMS"],
    ["a non-integer where an integer is required", { COUNCIL_MAX_CLAIMS: "2.5" }, "COUNCIL_MAX_CLAIMS"],
    ["a per-persona cap above the maximum", { COUNCIL_PEER_READ_CAP_USDC: "99999999" }, "COUNCIL_PEER_READ_CAP_USDC"],
    ["a cycle cap above the maximum", { COUNCIL_PEER_READ_CYCLE_CAP_USDC: "100.0000001" }, "COUNCIL_PEER_READ_CYCLE_CAP_USDC"],
    ["a negative per-persona cap", { COUNCIL_PEER_READ_CAP_USDC: "-0.001" }, "COUNCIL_PEER_READ_CAP_USDC"],
    ["a negative cycle cap", { COUNCIL_PEER_READ_CYCLE_CAP_USDC: "-0.01" }, "COUNCIL_PEER_READ_CYCLE_CAP_USDC"],
    ["an eighth decimal place in per-persona cap", { COUNCIL_PEER_READ_CAP_USDC: "0.00000001" }, "COUNCIL_PEER_READ_CAP_USDC"],
    ["an eighth decimal place in cycle cap", { COUNCIL_PEER_READ_CYCLE_CAP_USDC: "0.00000001" }, "COUNCIL_PEER_READ_CYCLE_CAP_USDC"],
    ["scientific notation in per-persona cap", { COUNCIL_PEER_READ_CAP_USDC: "3e-3" }, "COUNCIL_PEER_READ_CAP_USDC"],
    ["scientific notation in cycle cap", { COUNCIL_PEER_READ_CYCLE_CAP_USDC: "1e-2" }, "COUNCIL_PEER_READ_CYCLE_CAP_USDC"],
  ] as const) {
    it(`reports ${name}`, () => {
      const result = parseCouncilConfig(env);
      assert.equal(result.ok, false);
      if (result.ok) throw new Error("unreachable");
      assert.match(result.errors.join("\n"), new RegExp(variable));
    });
  }

  it("reports multiple errors together", () => {
    const result = parseCouncilConfig({
      COUNCIL_POLL_INTERVAL_MS: "abc",
      COUNCIL_MAX_CLAIMS: "-1",
      COUNCIL_DECISION_DELAY_MS: "2.5",
      COUNCIL_PEER_READS_PER_PERSONA: "x",
      COUNCIL_PEER_READ_DELAY_MS: "-5",
      COUNCIL_PEER_READ_CAP_USDC: "99999999",
      COUNCIL_PEER_READ_CYCLE_CAP_USDC: "0.00000001",
      COUNCIL_LLM_THROTTLE_MS: "-1",
    });
    assert.equal(result.ok, false);
    if (result.ok) throw new Error("unreachable");
    const message = result.errors.join("\n");
    for (const name of [
      "COUNCIL_POLL_INTERVAL_MS",
      "COUNCIL_MAX_CLAIMS",
      "COUNCIL_DECISION_DELAY_MS",
      "COUNCIL_PEER_READS_PER_PERSONA",
      "COUNCIL_PEER_READ_DELAY_MS",
      "COUNCIL_PEER_READ_CAP_USDC",
      "COUNCIL_PEER_READ_CYCLE_CAP_USDC",
      "COUNCIL_LLM_THROTTLE_MS",
    ]) {
      assert.ok(message.includes(name), name);
    }
  });
});

describe("createPeerReadCycleBudget & atomic peer-read cap enforcement", () => {
  it("tracks exact atomic spend without float drift and stops purchases once cycle cap is reached", () => {
    // 0.001 + 0.002 = 0.003 exactly in atomic units (no 0.0030000000000000005 drift).
    const budget = createPeerReadCycleBudget(20_000n, 30_000n);
    assert.equal(budget.budgetForPersona(), 20_000n);
    assert.equal(budget.isExhausted(), false);

    assert.equal(budget.recordSpend(10_000n), 20_000n);
    assert.equal(budget.budgetForPersona(), 20_000n);

    // Remaining cycle budget (15,000n) is smaller than per-persona cap (20,000n).
    assert.equal(budget.recordSpend(5_000n), 15_000n);
    assert.equal(budget.budgetForPersona(), 15_000n);

    // Spending the remaining 15,000n exhausts the cycle budget.
    assert.equal(budget.recordSpend(15_000n), 0n);
    assert.equal(budget.spentUnits(), 30_000n);
    assert.equal(budget.remainingCycleUnits(), 0n);
    assert.equal(budget.isExhausted(), true);
    assert.equal(budget.budgetForPersona(), 0n);
    assert.equal(formatAtomicUsdc(budget.spentUnits()), "0.003");
  });

  it("rejects negative caps or negative spend values", () => {
    assert.throws(() => createPeerReadCycleBudget(-1n, 10_000n), /negative/i);
    assert.throws(() => createPeerReadCycleBudget(10_000n, -1n), /negative/i);
    const budget = createPeerReadCycleBudget(10_000n, 10_000n);
    assert.throws(() => budget.recordSpend(-1n), /negative/i);
  });

  it("enforces both per-persona and per-cycle atomic caps across multiple personas using buyPeerReasoningDetailed", async () => {
    const personas = listCouncilPersonas().slice(0, 4);
    const fakePayer: PayingWallet = {
      address: "GBMGZBFKUNOS7JWPRPF5IMZR27DCR6BEP6SQVFV2I354UPY35FZTIR2Y",
      newClient: () => ({} as never),
    };

    // Per-persona cap: 20,000n (0.002 USDC); cycle cap: 30,000n (0.003 USDC).
    // Each seller charges 10,000n (0.001 USDC).
    const cycleBudget = createPeerReadCycleBudget(20_000n, 30_000n);
    let fetchCalls = 0;
    const paidPerPersona: bigint[] = [];
    const remainingSnapshots: bigint[] = [];

    for (const buyer of personas) {
      const capUnits = cycleBudget.budgetForPersona();
      if (capUnits <= 0n) {
        paidPerPersona.push(0n);
        remainingSnapshots.push(cycleBudget.remainingCycleUnits());
        continue;
      }

      const outcome = await buyPeerReasoningDetailed({
        buyer,
        activePersonas: personas,
        claimId: 42,
        baseUrl: "http://localhost:3000",
        readsPerPersona: 2,
        capUnits,
        delayMs: 0,
        payer: fakePayer,
        skipCache: true,
        fetchWithBudgetImpl: async (url, _payer, maxUnits) => {
          fetchCalls += 1;
          const priceUnits = 10_000n;
          assert.ok(
            maxUnits >= priceUnits,
            `maxUnits (${maxUnits}) must cover price (${priceUnits})`,
          );
          const sellerSlug = new URL(url).searchParams.get("persona") ?? "peer";
          return {
            response: new Response(
              JSON.stringify({
                persona: sellerSlug,
                reasoning: `Evidence-backed take from ${sellerSlug}`,
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
            payment: { priceUnits, txHash: `tx_${fetchCalls}` },
          };
        },
      });

      paidPerPersona.push(outcome.totalPaidUnits);
      remainingSnapshots.push(cycleBudget.recordSpend(outcome.totalPaidUnits));
    }

    // Persona 0 buys 2 reads (20,000n), leaving 10,000n in cycle budget.
    // Persona 1 is capped by remaining cycle budget (10,000n) -> buys only 1 read, exhausting cycle cap.
    // Personas 2 & 3 make 0 purchases because cycle budget is exhausted.
    assert.deepEqual(paidPerPersona, [20_000n, 10_000n, 0n, 0n]);
    assert.deepEqual(remainingSnapshots, [10_000n, 0n, 0n, 0n]);
    assert.equal(fetchCalls, 3);
    assert.equal(cycleBudget.spentUnits(), 30_000n);
    assert.equal(cycleBudget.isExhausted(), true);
  });
});
