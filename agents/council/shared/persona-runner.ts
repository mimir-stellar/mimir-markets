/*
 * Per-persona evaluation + staking pipeline.
 *
 * Given a persona, a claim, and shared cycle context, this:
 *   1. Runs cheap skip checks (already-challenged, self-created, private, full).
 *   2. Branches on archetype:
 *        - rule-based → contrarian / whale-follow evaluators (no LLM)
 *        - llm-biased / specialist / micro → persona-LLM with cached evidence
 *   3. Decides whether to stake and how much (Kelly for LLM personas).
 *   4. Submits challenge_claim through the persona's own Stellar keypair.
 *
 * The decision logic is untouched. What changed underneath it: the skip checks read
 * the roster the claim already carries instead of calling `hasChallenged`, the
 * bankroll comes from Horizon instead of an ERC-20 `balanceOf`, and the stake is
 * one signed invocation instead of an approve-then-call pair.
 */

import { challengeClaim } from "../../../lib/contract";
import { getCouncilWallet, readAgentBalances } from "../../../lib/agent-wallets";
import { kellyFraction } from "../../../lib/kelly";
import { createThrottle } from "../../../lib/agent-bootstrap";
import { unitsToUsdc } from "../../../lib/usdc";
import { parseCouncilConfig } from "./config";
import {
  type PersonaSpec,
  personaSecretEnv,
} from "../personas";
import {
  buyPeerReasoning,
  substantivePeerReads,
  claimStatementDigest,
  peerReasoningCacheKey,
} from "./peer-reasoning";
import { getOrFetchEvidence } from "./evidence-cache";
import { checkEvidenceFreshness } from "./evidence-freshness";
import { evaluateClaimAsPersona, type PersonaVerdict } from "./persona-llm";
import {
  evaluateContrarian,
  evaluateWhaleWatcher,
} from "./persona-rules";
import type {
  ClaimOnChain,
  PersonaDecision,
  PersonaRunnerContext,
  PersonaStakeReceipt,
} from "./types";

const DEFAULT_MIN_CONFIDENCE = 75;
const DEFAULT_STAKE_USDC     = 2;

/**
 * Gemini free tier is 15 req/min. We chain LLM calls serially inside a
 * single process and add a small delay between them so a burst across
 * 8+ personas doesn't trip 429s. Overridable via COUNCIL_LLM_THROTTLE_MS.
 */
const parsedConfig = parseCouncilConfig(process.env);
if (!parsedConfig.ok) {
  throw new Error(
    `Invalid council configuration:\n${parsedConfig.errors.map((e: string) => `  - ${e}`).join("\n")}`,
  );
}
const throttleLlm = createThrottle(parsedConfig.config.llmThrottleMs);

// Conservative Kelly cap: personas play across many markets (oracle uses 0.25).
// Exported so tests can assert the cap without duplicating the constant.
export const KELLY_CAP = 0.15;

export function peerReasoningKey(
  claimId: number,
  personaSlug: string,
  statementDigest: string,
): string {
  return peerReasoningCacheKey(claimId, personaSlug, statementDigest);
}

/**
 * Skip reasons produced by the pure pre-check before any peer-read purchase or
 * LLM evaluation.
 */
export type PersonaPrecheckSkipReason =
  | "private"
  | "self-created"
  | "full"
  | "already-challenged"
  | "insufficient-balance";

export interface PersonaClaimPrecheckInput {
  persona: PersonaSpec;
  claim: ClaimOnChain;
  /** Persona's Stellar public address (`G…`). */
  address: string;
  /**
   * Persona's USDC balance in display units, or `null` if no USDC trustline.
   * When omitted (`undefined`), only the zero-RPC claim/roster checks run.
   */
  usdcBalance?: number | null;
}

export interface PersonaClaimPrecheckResult {
  eligible: boolean;
  skipReason?: PersonaPrecheckSkipReason;
  detail?: string;
}

/**
 * Pure pre-check for whether a persona can still stake on a claim.
 *
 * Runs the cheap skip checks (private, self-created, full, already-challenged,
 * and optionally insufficient bankroll) with no I/O so the council worker can
 * gate paid peer-reasoning reads before spending USDC.
 *
 * Address comparisons are exact (case-sensitive Stellar `G…` strkeys).
 */
export function precheckPersonaForClaim(
  input: PersonaClaimPrecheckInput,
): PersonaClaimPrecheckResult {
  const { persona, claim, address, usdcBalance } = input;

  if (claim.isPrivate) {
    return { eligible: false, skipReason: "private", detail: "claim is private" };
  }
  if (claim.creator === address) {
    return { eligible: false, skipReason: "self-created", detail: "persona created this claim" };
  }
  // `maxChallengers` of 0 means unlimited.
  if (claim.maxChallengers > 0 && claim.challengerCount >= claim.maxChallengers) {
    return {
      eligible: false,
      skipReason: "full",
      detail: `challenger slots full (${claim.challengerCount}/${claim.maxChallengers})`,
    };
  }
  if (claim.challengerAddresses.includes(address)) {
    return {
      eligible: false,
      skipReason: "already-challenged",
      detail: "persona already challenged this claim",
    };
  }

  if (usdcBalance !== undefined) {
    const baseStakeUsdc = persona.stakeUsdc ?? DEFAULT_STAKE_USDC;
    if (usdcBalance === null) {
      return {
        eligible: false,
        skipReason: "insufficient-balance",
        detail: "no USDC trustline",
      };
    }
    if (usdcBalance < baseStakeUsdc * 2) {
      return {
        eligible: false,
        skipReason: "insufficient-balance",
        detail: `insufficient USDC (account ${usdcBalance.toFixed(2)}, need ${(baseStakeUsdc * 2).toFixed(2)})`,
      };
    }
  }

  return { eligible: true };
}

export interface PeerReadCycleConfig {
  enabled: boolean;
  baseUrl: string;
  readsPerPersona: number;
  capUsdc: number;
  delayMs: number;
  dryRun?: boolean;
}

export interface ProcessPersonaClaimDeps {
  getWalletAddress?: (persona: PersonaSpec) => string | null;
  readBalances?: (address: string) => Promise<{ usdc: number | null; xlm?: number | null }>;
  buyPeerReasoning?: typeof buyPeerReasoning;
  runPersona?: (
    persona: PersonaSpec,
    claim: ClaimOnChain,
    ctx: PersonaRunnerContext,
  ) => Promise<PersonaStakeReceipt | null>;
  logger?: Pick<Console, "log" | "warn">;
}

export interface ProcessPersonaClaimResult {
  status: "skipped" | "dry-run" | "evaluated" | "staked";
  skipReason?: PersonaPrecheckSkipReason | "missing-wallet";
  peerReadsBought: number;
  receipt: PersonaStakeReceipt | null;
}

export interface PeerReadPrecheckResult {
  eligible: boolean;
  skipReason?: PersonaPrecheckSkipReason | "missing-wallet";
}

/**
 * Whether a persona can still stake on a claim, checked before any paid peer
 * read: wallet present, the pure claim/roster checks (zero RPC), then the
 * bankroll. The council worker gates its peer-read purchases on this.
 */
export async function precheckPersonaBeforePeerReads(
  persona: PersonaSpec,
  claim: ClaimOnChain,
  deps: Pick<ProcessPersonaClaimDeps, "getWalletAddress" | "readBalances" | "logger"> = {},
): Promise<PeerReadPrecheckResult> {
  const logger = deps.logger ?? console;
  const getWalletAddress =
    deps.getWalletAddress ??
    ((p: PersonaSpec) => {
      if (!process.env[personaSecretEnv(p)]) {
        logger.warn(
          `[council:${p.slug}] missing ${personaSecretEnv(p)} — run "npm run agents:create-wallets" first.`,
        );
        return null;
      }
      return getCouncilWallet(p.slug).address;
    });
  const readBalances = deps.readBalances ?? readAgentBalances;

  const address = getWalletAddress(persona);
  if (!address) return { eligible: false, skipReason: "missing-wallet" };

  // Stage 1: pure claim/roster pre-check (zero RPC, zero peer-read purchases).
  const claimPrecheck = precheckPersonaForClaim({ persona, claim, address });
  if (!claimPrecheck.eligible) return { eligible: false, skipReason: claimPrecheck.skipReason };

  // Stage 2: bankroll pre-check before buying peer reads.
  const balances = await readBalances(address);
  const balancePrecheck = precheckPersonaForClaim({
    persona,
    claim,
    address,
    usdcBalance: balances.usdc,
  });
  if (!balancePrecheck.eligible) {
    if (balances.usdc === null) {
      logger.log(`[council:${persona.slug}] no USDC trustline — run "npm run agents:fund"`);
    } else {
      logger.log(
        `[council:${persona.slug}] insufficient USDC (account ${balances.usdc.toFixed(2)}), skipping`,
      );
    }
    return { eligible: false, skipReason: balancePrecheck.skipReason };
  }
  return { eligible: true };
}

/**
 * Runs the pure eligibility pre-check for a (persona, claim) pair before
 * buying any peer-reasoning reads or invoking `runPersonaForClaim`.
 *
 * Dependency overrides allow deterministic unit testing with stubbed wallet,
 * RPC, and payment transports.
 */
export async function processPersonaClaimWithPeerReads(
  persona: PersonaSpec,
  claim: ClaimOnChain,
  ctx: PersonaRunnerContext,
  activePersonas: PersonaSpec[],
  peerReads: PeerReadCycleConfig,
  deps: ProcessPersonaClaimDeps = {},
): Promise<ProcessPersonaClaimResult> {
  const logger = deps.logger ?? console;
  const buyPeerReasoningFn = deps.buyPeerReasoning ?? buyPeerReasoning;
  const runPersona = deps.runPersona ?? runPersonaForClaim;

  const precheck = await precheckPersonaBeforePeerReads(persona, claim, deps);
  if (!precheck.eligible) {
    return {
      status: "skipped",
      skipReason: precheck.skipReason,
      peerReadsBought: 0,
      receipt: null,
    };
  }

  if (peerReads.dryRun) {
    return {
      status: "dry-run",
      peerReadsBought: 0,
      receipt: null,
    };
  }

  let peerReadsBought = 0;
  if (peerReads.enabled && peerReads.readsPerPersona > 0) {
    const digest = claimStatementDigest(claim);
    const reads = substantivePeerReads(
      await buyPeerReasoningFn({
        buyer: persona,
        activePersonas,
        claimId: claim.id,
        baseUrl: peerReads.baseUrl,
        readsPerPersona: peerReads.readsPerPersona,
        capUsdc: peerReads.capUsdc,
        delayMs: peerReads.delayMs,
        statementDigest: digest,
        claim,
      }),
    );
    peerReadsBought = reads.length;
    if (reads.length > 0) {
      const formattedReads = reads.map(
        (read) => `${read.sellerName}: ${read.reasoning}`,
      );
      ctx.peerReasoning?.set(peerReasoningCacheKey(claim.id, persona.slug, digest), formattedReads);
      const paidUsdc = reads.reduce(
        (sum, read) => sum + unitsToUsdc(BigInt(read.pricePaidUnits ?? "0")),
        0,
      );
      logger.log(
        `[council:${persona.slug}] bought ${reads.length} peer read(s) for claim #${claim.id} ` +
        `(${paidUsdc.toFixed(6)} USDC)`,
      );
    }
  }

  const receipt = await runPersona(persona, claim, ctx);
  return {
    status: receipt ? "staked" : "evaluated",
    peerReadsBought,
    receipt,
  };
}

function categoryMatches(persona: PersonaSpec, claim: ClaimOnChain): boolean {
  if (!persona.categoryFilter || persona.categoryFilter.length === 0) {
    return true;
  }
  const c = (claim.category ?? "").toLowerCase();
  return persona.categoryFilter.some((tag) => c.includes(tag.toLowerCase()));
}

/**
 * Pure decision step — no on-chain writes. Useful for the CouncilVoteWidget
 * which wants to surface a persona's verdict without actually staking.
 */
export async function evaluatePersonaForClaim(
  persona: PersonaSpec,
  claim: ClaimOnChain,
  ctx: PersonaRunnerContext,
): Promise<PersonaDecision & { verdict?: PersonaVerdict }> {
  // Specialists only consider claims in their category.
  if (!categoryMatches(persona, claim)) {
    return {
      shouldStake: false,
      stakeUsdc:   0,
      rationale:   `${persona.displayName} only watches ${persona.categoryFilter?.join(" / ")} markets — this one is out of scope.`,
      skipReason:  "category-filter",
    };
  }

  // Rule-based personas: no LLM call.
  if (persona.archetype === "rule-based") {
    if (persona.ruleEvaluator === "contrarian") {
      return evaluateContrarian(persona, claim);
    }
    if (persona.ruleEvaluator === "whale-follow") {
      return evaluateWhaleWatcher(persona, claim);
    }
    return {
      shouldStake: false,
      stakeUsdc:   0,
      rationale:   `${persona.displayName} has no rule evaluator wired.`,
      skipReason:  "abstain-low-confidence",
    };
  }

  // LLM-based path (llm-biased, specialist, micro).
  const evidence = await getOrFetchEvidence(claim.id, claim.resolutionUrl, ctx.evidenceCache, undefined, {
    category: claim.category,
  });
  if (evidence.fetcher === "none") {
    return {
      shouldStake: false,
      stakeUsdc:   0,
      rationale:   `${persona.displayName}: no usable evidence at the resolution URL — abstaining.`,
      skipReason:  "no-evidence",
    };
  }

  const freshness = checkEvidenceFreshness(evidence, claim.category);
  if (!freshness.fresh) {
    return {
      shouldStake: false,
      stakeUsdc:   0,
      rationale:   `${persona.displayName}: ${freshness.reason} — abstaining until evidence is refreshed.`,
      skipReason:  "stale-evidence",
    };
  }

  let verdict: PersonaVerdict;
  try {
    await throttleLlm();
    const digest = claimStatementDigest(claim);
    const peerReads =
      ctx.peerReasoning?.get(peerReasoningKey(claim.id, persona.slug, digest)) ??
      [];
    verdict = await evaluateClaimAsPersona(
      persona,
      claim,
      evidence.text,
      peerReads,
    );
  } catch (err) {
    return {
      shouldStake: false,
      stakeUsdc:   0,
      rationale:   `${persona.displayName}: LLM call failed (${err instanceof Error ? err.message : "unknown"}).`,
      skipReason:  "llm-failed",
    };
  }

  const minConf = persona.minConfidence ?? DEFAULT_MIN_CONFIDENCE;

  if (verdict.verdict === "CREATOR_WINS") {
    return {
      shouldStake: false,
      stakeUsdc:   0,
      rationale:   `${persona.displayName} agrees with the creator (${verdict.confidence}%): ${verdict.explanation}`,
      confidence:  verdict.confidence,
      skipReason:  "abstain-agrees-with-creator",
      verdict,
    };
  }

  if (verdict.verdict !== "CHALLENGERS_WIN" || verdict.confidence < minConf) {
    return {
      shouldStake: false,
      stakeUsdc:   0,
      rationale:   `${persona.displayName} won't stake: verdict ${verdict.verdict} at ${verdict.confidence}% (threshold ${minConf}%). ${verdict.explanation}`,
      confidence:  verdict.confidence,
      skipReason:  "abstain-low-confidence",
      verdict,
    };
  }

  // Confident enough to stake. Size with Kelly, capped at 10% of bankroll.
  // Note: the bankroll cap is enforced inside runPersonaForClaim where the
  // wallet balance is read. Here we surface the base stake from the spec.
  return {
    shouldStake: true,
    stakeUsdc:   persona.stakeUsdc ?? DEFAULT_STAKE_USDC,
    rationale:   `${persona.displayName} stakes: ${verdict.explanation}`,
    confidence:  verdict.confidence,
    verdict,
  };
}

/**
 * Full pipeline — runs decision + on-chain stake if all guards pass.
 * Returns a receipt when a stake is submitted, null otherwise.
 *
 * `signal` is the persona's evaluation deadline (see `persona-deadline.ts`).
 * It is checked before each slow step and immediately before signing, so a
 * persona whose deadline already fired can never submit a late stake.
 */
export async function runPersonaForClaim(
  persona: PersonaSpec,
  claim: ClaimOnChain,
  ctx: PersonaRunnerContext,
  signal?: AbortSignal,
): Promise<PersonaStakeReceipt | null> {
  if (!process.env[personaSecretEnv(persona)]) {
    console.warn(
      `[council:${persona.slug}] missing ${personaSecretEnv(persona)} — run "npm run agents:create-wallets" first.`,
    );
    return null;
  }
  const wallet = getCouncilWallet(persona.slug);
  const address = wallet.address;

  // Cheap skip checks — same shape the oracle uses, scoped to this persona.
  // EXACT address comparison: a Stellar `G…` strkey is case-sensitive base32, so
  // the EVM `toLowerCase()` pairing would never match and a persona could stake
  // against a market it created itself.
  const claimPrecheck = precheckPersonaForClaim({ persona, claim, address });
  if (!claimPrecheck.eligible) return null;

  // USDC bankroll — keep a 2x stake buffer so we never drain stakes dry. Fees are
  // XLM and separate, so staking cannot strand a persona for fees.
  signal?.throwIfAborted();
  const balances = await readAgentBalances(address);
  const baseStakeUsdc = persona.stakeUsdc ?? DEFAULT_STAKE_USDC;
  const balancePrecheck = precheckPersonaForClaim({
    persona,
    claim,
    address,
    usdcBalance: balances.usdc,
  });
  if (!balancePrecheck.eligible || balances.usdc === null) {
    if (balances.usdc === null) {
      console.log(`[council:${persona.slug}] no USDC trustline — run "npm run agents:fund"`);
    } else {
      console.log(
        `[council:${persona.slug}] insufficient USDC (account ${balances.usdc.toFixed(2)}), skipping`,
      );
    }
    return null;
  }

  // Decide.
  signal?.throwIfAborted();
  const decision = await evaluatePersonaForClaim(persona, claim, ctx);
  if (!decision.shouldStake) {
    return null;
  }

  // For LLM personas, apply Kelly sizing on top of the base stake.
  // Rule personas don't have a confidence score — they use the base stake as-is.
  let stakeUsdc = decision.stakeUsdc;
  if (decision.confidence && decision.confidence >= (persona.minConfidence ?? DEFAULT_MIN_CONFIDENCE)) {
    const kelly = kellyFraction(decision.confidence, KELLY_CAP);
    const bankroll = balances.usdc;
    const kellyStake = Math.max(
      baseStakeUsdc,
      Math.min(bankroll * kelly, bankroll * 0.10),
    );
    stakeUsdc = Math.round(kellyStake * 100) / 100;
  }

  // One signature. No approve leg: the invocation carries auth for exactly this
  // transfer of exactly this amount. Last abort check: past this point the
  // stake is signed and submitted, so a timed-out persona must stop here.
  signal?.throwIfAborted();
  const staked = await challengeClaim(wallet.signer, claim.id, stakeUsdc);
  const txHash = staked.txHash;

  console.log(
    `[council:${persona.slug}] ✓ Staked ${stakeUsdc} USDC, on claim #${claim.id} — ${staked.explorerUrl ?? txHash}`,
  );
  console.log(`[council:${persona.slug}]   ${decision.rationale.slice(0, 160)}`);

  return {
    persona,
    claimId:   claim.id,
    stakeUsdc:  stakeUsdc, // field name kept; value is USDC display units
    txHash,
    rationale: decision.rationale,
  };
}
