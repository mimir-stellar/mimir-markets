import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { COUNCIL_PERSONAS, type PersonaSpec } from "../../agents/council/personas";
import {
  precheckPersonaBeforePeerReads,
  precheckPersonaForClaim,
  processPersonaClaimWithPeerReads,
  peerReasoningKey,
} from "../../agents/council/shared/persona-runner";
import { claimStatementDigest } from "../../agents/council/shared/peer-reasoning";
import type { ClaimOnChain, PersonaRunnerContext } from "../../agents/council/shared/types";

const PERSONA_ADDRESS = "GPERSONA111111111111111111111111111111111111111111111111";
const OTHER_ADDRESS = "GOTHER22222222222222222222222222222222222222222222222222";

const TEST_PERSONA: PersonaSpec = {
  ...COUNCIL_PERSONAS[0]!,
  stakeUsdc: 2,
};

function makeClaim(overrides: Partial<ClaimOnChain> = {}): ClaimOnChain {
  return {
    id: 42,
    creator: OTHER_ADDRESS,
    question: "Will ETH close above $4,000 on Dec 31?",
    creatorPosition: "YES",
    counterPosition: "NO",
    resolutionUrl: "https://example.com/eth",
    creatorStake: 10,
    totalChallengerStake: 4,
    deadline: Math.floor(Date.now() / 1000) + 3600,
    state: "open",
    category: "crypto",
    marketType: "binary",
    challengerCount: 1,
    maxChallengers: 5,
    isPrivate: false,
    settlementRule: "Close price on Binance",
    challengerAddresses: ["GCHALLENGER333333333333333333333333333333333333333333333"],
    challengerStakes: [4],
    ...overrides,
  };
}

function makeCtx(): PersonaRunnerContext {
  return {
    contractId: "CTESTCONTRACT1111111111111111111111111111111111111111111",
    evidenceCache: new Map(),
    peerReasoning: new Map(),
  };
}

const SILENT_LOGGER = {
  log: () => {},
  warn: () => {},
};

describe("precheckPersonaForClaim", () => {
  it("skips private claims", () => {
    const result = precheckPersonaForClaim({
      persona: TEST_PERSONA,
      claim: makeClaim({ isPrivate: true }),
      address: PERSONA_ADDRESS,
    });
    assert.equal(result.eligible, false);
    assert.equal(result.skipReason, "private");
  });

  it("skips self-created claims using exact address match", () => {
    const result = precheckPersonaForClaim({
      persona: TEST_PERSONA,
      claim: makeClaim({ creator: PERSONA_ADDRESS }),
      address: PERSONA_ADDRESS,
    });
    assert.equal(result.eligible, false);
    assert.equal(result.skipReason, "self-created");
  });

  it("skips full claims when maxChallengers > 0 and challengerCount >= maxChallengers", () => {
    const result = precheckPersonaForClaim({
      persona: TEST_PERSONA,
      claim: makeClaim({ maxChallengers: 3, challengerCount: 3 }),
      address: PERSONA_ADDRESS,
    });
    assert.equal(result.eligible, false);
    assert.equal(result.skipReason, "full");
  });

  it("allows unlimited claims when maxChallengers is 0", () => {
    const result = precheckPersonaForClaim({
      persona: TEST_PERSONA,
      claim: makeClaim({ maxChallengers: 0, challengerCount: 25 }),
      address: PERSONA_ADDRESS,
      usdcBalance: 10,
    });
    assert.equal(result.eligible, true);
  });

  it("skips claims the persona already challenged", () => {
    const result = precheckPersonaForClaim({
      persona: TEST_PERSONA,
      claim: makeClaim({ challengerAddresses: [PERSONA_ADDRESS] }),
      address: PERSONA_ADDRESS,
    });
    assert.equal(result.eligible, false);
    assert.equal(result.skipReason, "already-challenged");
  });

  it("skips when USDC trustline is missing (null) or balance is below 2x base stake", () => {
    const noTrustline = precheckPersonaForClaim({
      persona: TEST_PERSONA,
      claim: makeClaim(),
      address: PERSONA_ADDRESS,
      usdcBalance: null,
    });
    assert.equal(noTrustline.eligible, false);
    assert.equal(noTrustline.skipReason, "insufficient-balance");

    const belowBuffer = precheckPersonaForClaim({
      persona: TEST_PERSONA,
      claim: makeClaim(),
      address: PERSONA_ADDRESS,
      usdcBalance: 3.99, // baseStakeUsdc = 2 -> need 4.00
    });
    assert.equal(belowBuffer.eligible, false);
    assert.equal(belowBuffer.skipReason, "insufficient-balance");

    const exactBuffer = precheckPersonaForClaim({
      persona: TEST_PERSONA,
      claim: makeClaim(),
      address: PERSONA_ADDRESS,
      usdcBalance: 4.0,
    });
    assert.equal(exactBuffer.eligible, true);
  });
});

describe("processPersonaClaimWithPeerReads", () => {
  const peerReadConfig = {
    enabled: true,
    baseUrl: "http://council.local",
    readsPerPersona: 2,
    capUsdc: 0.005,
    delayMs: 0,
  };

  for (const [label, overrides, expectedReason] of [
    ["private", { isPrivate: true }, "private"],
    ["self-created", { creator: PERSONA_ADDRESS }, "self-created"],
    ["full", { maxChallengers: 2, challengerCount: 2 }, "full"],
    ["already-challenged", { challengerAddresses: [PERSONA_ADDRESS] }, "already-challenged"],
  ] as const) {
    it(`triggers no balance read, peer purchase, or runner call for ${label} claims`, async () => {
      let balanceReads = 0;
      let peerPurchases = 0;
      let runnerCalls = 0;

      const result = await processPersonaClaimWithPeerReads(
        TEST_PERSONA,
        makeClaim(overrides),
        makeCtx(),
        COUNCIL_PERSONAS.slice(0, 3),
        peerReadConfig,
        {
          getWalletAddress: () => PERSONA_ADDRESS,
          readBalances: async () => {
            balanceReads += 1;
            return { usdc: 100 };
          },
          buyPeerReasoning: async () => {
            peerPurchases += 1;
            return [];
          },
          runPersona: async () => {
            runnerCalls += 1;
            return null;
          },
          logger: SILENT_LOGGER,
        },
      );

      assert.equal(result.status, "skipped");
      assert.equal(result.skipReason, expectedReason);
      assert.equal(result.peerReadsBought, 0);
      assert.equal(balanceReads, 0);
      assert.equal(peerPurchases, 0);
      assert.equal(runnerCalls, 0);
    });
  }

  it("triggers no peer purchase when persona has insufficient USDC bankroll", async () => {
    let balanceReads = 0;
    let peerPurchases = 0;
    let runnerCalls = 0;

    const result = await processPersonaClaimWithPeerReads(
      TEST_PERSONA,
      makeClaim(),
      makeCtx(),
      COUNCIL_PERSONAS.slice(0, 3),
      peerReadConfig,
      {
        getWalletAddress: () => PERSONA_ADDRESS,
        readBalances: async () => {
          balanceReads += 1;
          return { usdc: 1.5 };
        },
        buyPeerReasoning: async () => {
          peerPurchases += 1;
          return [];
        },
        runPersona: async () => {
          runnerCalls += 1;
          return null;
        },
        logger: SILENT_LOGGER,
      },
    );

    assert.equal(result.status, "skipped");
    assert.equal(result.skipReason, "insufficient-balance");
    assert.equal(balanceReads, 1);
    assert.equal(peerPurchases, 0);
    assert.equal(runnerCalls, 0);
  });

  it("respects dry-run mode by skipping peer purchases and staking on eligible claims", async () => {
    let peerPurchases = 0;
    let runnerCalls = 0;

    const result = await processPersonaClaimWithPeerReads(
      TEST_PERSONA,
      makeClaim(),
      makeCtx(),
      COUNCIL_PERSONAS.slice(0, 3),
      { ...peerReadConfig, dryRun: true },
      {
        getWalletAddress: () => PERSONA_ADDRESS,
        readBalances: async () => ({ usdc: 20 }),
        buyPeerReasoning: async () => {
          peerPurchases += 1;
          return [];
        },
        runPersona: async () => {
          runnerCalls += 1;
          return null;
        },
        logger: SILENT_LOGGER,
      },
    );

    assert.equal(result.status, "dry-run");
    assert.equal(result.peerReadsBought, 0);
    assert.equal(peerPurchases, 0);
    assert.equal(runnerCalls, 0);
  });

  it("buys peer reads with configured caps and forwards them to runPersona for eligible claims", async () => {
    const claim = makeClaim();
    const ctx = makeCtx();
    let capturedReadsPerPersona: number | undefined;
    let capturedCapUsdc: number | undefined;
    let runnerCalls = 0;

    const result = await processPersonaClaimWithPeerReads(
      TEST_PERSONA,
      claim,
      ctx,
      COUNCIL_PERSONAS.slice(0, 3),
      peerReadConfig,
      {
        getWalletAddress: () => PERSONA_ADDRESS,
        readBalances: async () => ({ usdc: 25 }),
        buyPeerReasoning: async (opts) => {
          capturedReadsPerPersona = opts.readsPerPersona;
          capturedCapUsdc = opts.capUsdc;
          return [
            {
              sellerSlug: "pessimist",
              sellerName: "Pessimist",
              reasoning: "On-chain volume is declining.",
              pricePaidUnits: "10000",
            },
          ];
        },
        runPersona: async () => {
          runnerCalls += 1;
          return {
            persona: TEST_PERSONA,
            claimId: claim.id,
            stakeUsdc: 2,
            txHash: "tx-hash-1",
            rationale: "Staked after peer read",
          };
        },
        logger: SILENT_LOGGER,
      },
    );

    assert.equal(result.status, "staked");
    assert.equal(result.peerReadsBought, 1);
    assert.equal(capturedReadsPerPersona, 2);
    assert.equal(capturedCapUsdc, 0.005);
    assert.equal(runnerCalls, 1);
    const digest = claimStatementDigest(claim);
    assert.deepEqual(
      ctx.peerReasoning?.get(peerReasoningKey(claim.id, TEST_PERSONA.slug, digest)),
      ["Pessimist: On-chain volume is declining."],
    );
  });
});

describe("precheckPersonaBeforePeerReads (council worker gate)", () => {
  it("is eligible only after the claim and bankroll checks pass", async () => {
    let balanceReads = 0;
    const deps = {
      getWalletAddress: () => PERSONA_ADDRESS,
      readBalances: async () => {
        balanceReads += 1;
        return { usdc: 100 };
      },
      logger: SILENT_LOGGER,
    };
    assert.deepEqual(await precheckPersonaBeforePeerReads(TEST_PERSONA, makeClaim(), deps), { eligible: true });
    assert.equal(balanceReads, 1);
  });

  it("skips a self-created claim without any balance RPC", async () => {
    let balanceReads = 0;
    const result = await precheckPersonaBeforePeerReads(
      TEST_PERSONA,
      makeClaim({ creator: PERSONA_ADDRESS }),
      {
        getWalletAddress: () => PERSONA_ADDRESS,
        readBalances: async () => {
          balanceReads += 1;
          return { usdc: 100 };
        },
        logger: SILENT_LOGGER,
      },
    );
    assert.deepEqual(result, { eligible: false, skipReason: "self-created" });
    assert.equal(balanceReads, 0);
  });

  it("skips a persona without a wallet", async () => {
    const result = await precheckPersonaBeforePeerReads(TEST_PERSONA, makeClaim(), {
      getWalletAddress: () => null,
      logger: SILENT_LOGGER,
    });
    assert.deepEqual(result, { eligible: false, skipReason: "missing-wallet" });
  });
});
