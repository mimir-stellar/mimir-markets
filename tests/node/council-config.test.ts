import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseCouncilConfig, resolvePeerReadCycleCapUnits } from "../../agents/council/shared/config";

describe("parseCouncilConfig", () => {
  it("returns today's defaults when every variable is unset", () => {
    const result = parseCouncilConfig({});
    assert.equal(result.ok, true);
    if (!result.ok) throw new Error("unreachable");
    assert.deepEqual(result.config, {
      pollIntervalMs: 180_000,
      maxClaimsPerCycle: 1,
      decisionDelayMs: 30_000,
      peerReadsPerPersona: 2,
      peerReadDelayMs: 15_000,
      peerReadCapUnits: 30_000n,
      peerReadCycleCapUnits: null,
      llmThrottleMs: 8_000,
      personaDeadlineMs: 120_000,
    });
  });

  it("parses valid overrides", () => {
    const result = parseCouncilConfig({
      COUNCIL_POLL_INTERVAL_MS: "15000",
      COUNCIL_MAX_CLAIMS: "25",
      COUNCIL_DECISION_DELAY_MS: "2000",
      COUNCIL_PEER_READS_PER_PERSONA: "5",
      COUNCIL_PEER_READ_DELAY_MS: "750",
      COUNCIL_PEER_READ_CAP_USDC: "2.5",
      COUNCIL_PEER_READ_CYCLE_CAP_USDC: "0.05",
      COUNCIL_LLM_THROTTLE_MS: "1000",
      COUNCIL_PERSONA_DEADLINE_MS: "45000",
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
      peerReadCycleCapUnits: 500_000n,
      llmThrottleMs: 1_000,
      personaDeadlineMs: 45_000,
    });
  });

  for (const [name, env, variable] of [
    ["a non-numeric value", { COUNCIL_POLL_INTERVAL_MS: "abc" }, "COUNCIL_POLL_INTERVAL_MS"],
    ["a negative value", { COUNCIL_MAX_CLAIMS: "-1" }, "COUNCIL_MAX_CLAIMS"],
    ["a non-integer where an integer is required", { COUNCIL_MAX_CLAIMS: "2.5" }, "COUNCIL_MAX_CLAIMS"],
    ["a value above the maximum", { COUNCIL_PEER_READ_CAP_USDC: "99999999" }, "COUNCIL_PEER_READ_CAP_USDC"],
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
      COUNCIL_PEER_READ_CYCLE_CAP_USDC: "1e-2",
      COUNCIL_LLM_THROTTLE_MS: "-1",
      COUNCIL_PERSONA_DEADLINE_MS: "-500",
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
      "COUNCIL_PERSONA_DEADLINE_MS",
    ]) {
      assert.ok(message.includes(name), name);
    }
  });
});

describe("peer-read caps in atomic USDC (#1190)", () => {
  const caps = (env: Record<string, string>) => {
    const result = parseCouncilConfig(env);
    if (!result.ok) throw new Error(result.errors.join("\n"));
    return [result.config.peerReadCapUnits, result.config.peerReadCycleCapUnits];
  };

  it("parses exact 7-decimal amounts without float rounding", () => {
    assert.deepEqual(caps({ COUNCIL_PEER_READ_CAP_USDC: "0.0000001" }), [1n, null]);
    // 0.1 + 0.2 style values stay exact: 0.3 USDC is 3_000_000 units, not 2_999_999.
    assert.deepEqual(caps({ COUNCIL_PEER_READ_CYCLE_CAP_USDC: "0.3" }), [30_000n, 3_000_000n]);
    assert.deepEqual(caps({ COUNCIL_PEER_READ_CAP_USDC: " 0.003 " }), [30_000n, null]);
    assert.deepEqual(caps({ COUNCIL_PEER_READ_CAP_USDC: "0", COUNCIL_PEER_READ_CYCLE_CAP_USDC: "0" }), [0n, 0n]);
  });

  it("accepts each cap exactly at its maximum", () => {
    assert.deepEqual(
      caps({ COUNCIL_PEER_READ_CAP_USDC: "10", COUNCIL_PEER_READ_CYCLE_CAP_USDC: "1000.0000000" }),
      [100_000_000n, 10_000_000_000n],
    );
  });

  for (const variable of ["COUNCIL_PEER_READ_CAP_USDC", "COUNCIL_PEER_READ_CYCLE_CAP_USDC"]) {
    for (const [name, raw] of [
      ["an 8th decimal", "0.00000001"],
      ["scientific notation", "1e-3"],
      ["a negative amount", "-0.003"],
      ["a non-numeric value", "abc"],
      ["a leading plus sign", "+1"],
      ["a bare decimal point", "0."],
      ["Infinity", "Infinity"],
    ] as const) {
      it(`rejects ${name} in ${variable}`, () => {
        const result = parseCouncilConfig({ [variable]: raw });
        assert.equal(result.ok, false);
        if (result.ok) throw new Error("unreachable");
        assert.match(result.errors.join("\n"), new RegExp(variable));
      });
    }
  }

  it("rejects one atomic unit over each maximum", () => {
    for (const [variable, raw] of [
      ["COUNCIL_PEER_READ_CAP_USDC", "10.0000001"],
      ["COUNCIL_PEER_READ_CYCLE_CAP_USDC", "1000.0000001"],
    ] as const) {
      const result = parseCouncilConfig({ [variable]: raw });
      assert.equal(result.ok, false, variable);
      if (result.ok) throw new Error("unreachable");
      assert.match(result.errors.join("\n"), new RegExp(`${variable} must be at most`));
    }
  });

  it("derives the old implicit ceiling when the cycle cap is unset", () => {
    const result = parseCouncilConfig({ COUNCIL_MAX_CLAIMS: "3" });
    if (!result.ok) throw new Error("unreachable");
    // 0.003 USDC x 20 personas x 3 claims = 0.18 USDC
    assert.equal(resolvePeerReadCycleCapUnits(result.config, 20), 1_800_000n);
  });

  it("uses an explicit cycle cap as given, even below the per-persona cap", () => {
    const result = parseCouncilConfig({ COUNCIL_PEER_READ_CYCLE_CAP_USDC: "0.001" });
    if (!result.ok) throw new Error("unreachable");
    assert.equal(resolvePeerReadCycleCapUnits(result.config, 20), 10_000n);
  });
});
