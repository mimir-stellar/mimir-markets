/**
 * Focused coverage for VS event stream token exchange and verification:
 * - Short-lived HMAC-signed stream tokens (lib/server/vs-stream-token.ts)
 * - POST /api/vs/[id]/events invite-key exchange (header & JSON body)
 * - GET /api/vs/[id]/events public stream compatibility, token verification,
 *   expired tokens, claim-mismatched tokens, tampered tokens, and query-string
 *   invite rejection.
 *
 * Uses synthetic fixtures, stubbed Soroban RPC, and temporary cache directories;
 * no production credentials or network calls.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, beforeEach, type TestContext } from "node:test";
import { NextRequest } from "next/server";
import {
  SorobanDataBuilder,
  StrKey,
  rpc,
  scValToNative,
  type Operation,
  type Transaction,
} from "@stellar/stellar-sdk";

import { GET, POST } from "../../app/api/vs/[id]/events/route";
import { resetRateLimits } from "../../lib/api/rate-limit";
import { inviteKeyHash } from "../../lib/invite-key";
import { WeakSecretError, resetSecretWarnings } from "../../lib/ops/secrets";
import {
  VS_STREAM_TOKEN_TTL_MS,
  issueVsStreamToken,
  verifyVsStreamToken,
} from "../../lib/server/vs-stream-token";
import { MimirMarket } from "../../sdk/contracts";

const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 9));
const CREATOR = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 3));

const PUBLIC_ID = 11;
const PRIVATE_ID = 12;
const OTHER_PRIVATE_ID = 13;
const MISSING_ID = 404;
const INVITE_KEY = "long-lived-private-invite-secret-key";
const OTHER_INVITE_KEY = "another-private-invite-secret-key";
const TEST_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const cacheDir = mkdtempSync(path.join(tmpdir(), "vs-events-token-"));
process.env.NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID = CONTRACT_ID;
process.env.PROVEN_CACHE_DIR = cacheDir;
process.env.DATABASE_URL = "postgres://fake/mimir";
process.env.VS_STREAM_TOKEN_SECRET = TEST_SECRET;

// Fake DB pool that tracks indexed visibility so we can verify private-claim
// gating on GET without a token while keeping public streams unchanged.
const indexedVisibility = new Map<number, "public" | "private">([
  [PUBLIC_ID, "public"],
  [PRIVATE_ID, "private"],
  [OTHER_PRIVATE_ID, "private"],
]);

const fakeQuery = async (sql: string, args?: unknown[]) => {
  if (/SELECT \* FROM claims WHERE id =/i.test(sql)) {
    const id = Number(args?.[0]);
    const visibility = indexedVisibility.get(id);
    if (!visibility) return { rows: [], rowCount: 0 };
    return {
      rows: [
        {
          id,
          creator: CREATOR,
          question: "Test claim?",
          creator_position: "Yes",
          counter_position: "No",
          resolution_url: "https://example.com",
          creator_stake: 50,
          total_challenger_stake: 0,
          reserved_creator_liability: 0,
          deadline: 1_790_000_000,
          state: "open",
          winner_side: "none",
          resolution_summary: "",
          confidence: 0,
          category: "crypto",
          parent_id: 0,
          market_type: "binary",
          odds_mode: "pool",
          challenger_payout_bps: 0,
          handicap_line: "",
          settlement_rule: "",
          max_challengers: 0,
          visibility,
          challenger_count: 0,
          total_pot: 50,
          first_challenger: "",
          first_indexed_at: 1_760_000_000,
          updated_at: 1_760_000_100,
          is_final: 0,
        },
      ],
      rowCount: 1,
    };
  }
  if (/COUNT\(\*\)/i.test(sql)) {
    return { rows: [{ count: 0 }], rowCount: 1 };
  }
  return { rows: [], rowCount: 0 };
};

const fakePool = {
  query: fakeQuery,
  connect: async () => ({ query: fakeQuery, release: () => {} }),
};
Object.assign(globalThis, {
  __mimirDbPool: fakePool,
  __mimirDbReady: Promise.resolve(fakePool),
});

after(() => rmSync(cacheDir, { recursive: true, force: true }));
beforeEach(() => {
  resetRateLimits();
  resetSecretWarnings();
  process.env.VS_STREAM_TOKEN_SECRET = TEST_SECRET;
});

// ── Synthetic Soroban contract reads ──────────────────────────────────────────

const { spec } = new MimirMarket.Client({
  contractId: CONTRACT_ID,
  rpcUrl: "http://127.0.0.1:1",
  allowHttp: true,
  networkPassphrase: "Test SDF Network ; September 2015",
});

function claimStruct(isPrivate: boolean, inviteKey?: string): MimirMarket.Claim {
  return {
    category: "crypto",
    challenger_claims: 0,
    challenger_count: 0,
    confidence: 0,
    context_hash: Buffer.alloc(32),
    counter_position: "No",
    created_at: 1_760_000_000n,
    creator: CREATOR,
    creator_position: "Yes",
    creator_stake: 50_000_000n,
    deadline: 1_790_000_000n,
    evidence_hash: undefined,
    fees: {
      agent_owner_fee_bps: 0,
      agent_owner_recipient: undefined,
      platform_fee_bps: 0,
      platform_recipient: undefined,
    },
    market: {
      challenger_payout_bps: 0,
      handicap_line: "",
      invite_key_hash:
        isPrivate && inviteKey ? Buffer.from(inviteKeyHash(inviteKey)) : undefined,
      is_private: isPrivate,
      market_type: "binary",
      max_challengers: 0,
      odds_mode: "pool",
      settlement_rule: "",
    },
    parent_id: 0n,
    question: "Will the stream token work?",
    remaining_escrow: 50_000_000n,
    reserved_creator_liability: 0n,
    resolution_summary: "",
    resolution_url: "https://example.com",
    revision: 1,
    state: MimirMarket.ClaimState.Open,
    total_challenger_stake: 0n,
    winner_side: MimirMarket.WinnerSide.None,
  };
}

const CLAIMS = new Map<number, MimirMarket.Claim>([
  [PUBLIC_ID, claimStruct(false)],
  [PRIVATE_ID, claimStruct(true, INVITE_KEY)],
  [OTHER_PRIVATE_ID, claimStruct(true, OTHER_INVITE_KEY)],
]);

function stubRpc(t: TestContext) {
  t.mock.method(rpc.Server.prototype, "simulateTransaction", async (tx: Transaction) => {
    const call = (tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract();
    const method = call.functionName().toString();
    const claimId = Number(call.args()[0] ? scValToNative(call.args()[0]) : 0);
    const claim = CLAIMS.get(claimId);
    const answer =
      method === "get_challenger_list"
        ? []
        : method === "get_claim_market_config"
          ? claim?.market
          : claim;
    const base = { _parsed: true as const, id: "1", latestLedger: 5_000, events: [] };
    if (answer === undefined) {
      return { ...base, error: "HostError: Error(Contract, #12)" };
    }
    const output = spec.getFunc(method).outputs()[0];
    const type =
      output.switch().name === "scSpecTypeResult" ? output.result().okType() : output;
    return {
      ...base,
      minResourceFee: "0",
      transactionData: new SorobanDataBuilder(),
      result: { auth: [], retval: spec.nativeToScVal(answer, type) },
    };
  });
}

async function readFirstSseChunk(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  assert.ok(reader, "SSE response must have a readable body");
  try {
    const { value } = await reader.read();
    return new TextDecoder().decode(value ?? new Uint8Array());
  } finally {
    await reader.cancel();
  }
}

// ── Unit tests: token issuance & verification ─────────────────────────────────

test("token: issued token verifies for matching claim and never embeds invite key", () => {
  const now = 1_700_000_000_000;
  const issued = issueVsStreamToken(PRIVATE_ID, { nowMs: now, secret: TEST_SECRET });

  assert.equal(issued.ttlMs, VS_STREAM_TOKEN_TTL_MS);
  assert.equal(issued.expiresAt, now + VS_STREAM_TOKEN_TTL_MS);
  assert.ok(!issued.token.includes(INVITE_KEY));

  const decodedPayload = Buffer.from(issued.token.split(".")[0], "base64url").toString("utf8");
  assert.ok(!decodedPayload.includes(INVITE_KEY));

  const verified = verifyVsStreamToken(issued.token, PRIVATE_ID, {
    nowMs: now + 1_000,
    secret: TEST_SECRET,
  });
  assert.equal(verified.ok, true);
  if (verified.ok) {
    assert.equal(verified.claims.vsId, PRIVATE_ID);
    assert.equal(verified.claims.exp, issued.expiresAt);
  }
});

test("token: expired token is rejected at and after exp boundary", () => {
  const now = 1_700_000_000_000;
  const issued = issueVsStreamToken(PRIVATE_ID, {
    nowMs: now,
    ttlMs: 10_000,
    secret: TEST_SECRET,
  });

  // 1ms before expiry -> valid
  const before = verifyVsStreamToken(issued.token, PRIVATE_ID, {
    nowMs: now + 9_999,
    secret: TEST_SECRET,
  });
  assert.equal(before.ok, true);

  // Exact expiry boundary -> expired
  const atBoundary = verifyVsStreamToken(issued.token, PRIVATE_ID, {
    nowMs: now + 10_000,
    secret: TEST_SECRET,
  });
  assert.deepEqual(atBoundary, { ok: false, reason: "expired" });

  // After expiry -> expired
  const afterExp = verifyVsStreamToken(issued.token, PRIVATE_ID, {
    nowMs: now + 60_000,
    secret: TEST_SECRET,
  });
  assert.deepEqual(afterExp, { ok: false, reason: "expired" });
});

test("token: token bound to another claim fails with claim_mismatch", () => {
  const now = 1_700_000_000_000;
  const issued = issueVsStreamToken(PRIVATE_ID, { nowMs: now, secret: TEST_SECRET });

  const mismatched = verifyVsStreamToken(issued.token, OTHER_PRIVATE_ID, {
    nowMs: now + 1_000,
    secret: TEST_SECRET,
  });
  assert.deepEqual(mismatched, { ok: false, reason: "claim_mismatch" });
});

test("token: tampered payload, tampered signature, or wrong secret fails verification", () => {
  const now = 1_700_000_000_000;
  const issued = issueVsStreamToken(PRIVATE_ID, { nowMs: now, secret: TEST_SECRET });
  const [payloadB64, mac] = issued.token.split(".");

  // Tamper payload (flip claim id to another id)
  const alteredPayload = Buffer.from(
    JSON.stringify({ v: 1, id: OTHER_PRIVATE_ID, iat: now, exp: now + 60_000, jti: "abc" }),
    "utf8"
  ).toString("base64url");
  assert.deepEqual(
    verifyVsStreamToken(`${alteredPayload}.${mac}`, OTHER_PRIVATE_ID, {
      nowMs: now + 1_000,
      secret: TEST_SECRET,
    }),
    { ok: false, reason: "invalid_signature" }
  );

  // Tamper MAC
  const flippedMac = `${mac[0] === "A" ? "B" : "A"}${mac.slice(1)}`;
  assert.deepEqual(
    verifyVsStreamToken(`${payloadB64}.${flippedMac}`, PRIVATE_ID, {
      nowMs: now + 1_000,
      secret: TEST_SECRET,
    }),
    { ok: false, reason: "invalid_signature" }
  );

  // Verify under a different signing secret
  assert.deepEqual(
    verifyVsStreamToken(issued.token, PRIVATE_ID, {
      nowMs: now + 1_000,
      secret: "different-secret-key-for-negative-test-0123456789",
    }),
    { ok: false, reason: "invalid_signature" }
  );

  // Malformed token shape
  assert.deepEqual(
    verifyVsStreamToken("not-a-valid-token", PRIVATE_ID, { secret: TEST_SECRET }),
    { ok: false, reason: "malformed" }
  );
});

test("token: production mode enforces a strong signing secret", () => {
  assert.throws(
    () =>
      issueVsStreamToken(PRIVATE_ID, {
        env: { NODE_ENV: "production" },
      }),
    WeakSecretError
  );

  assert.throws(
    () =>
      issueVsStreamToken(PRIVATE_ID, {
        env: { NODE_ENV: "production", VS_STREAM_TOKEN_SECRET: "test" },
      }),
    WeakSecretError
  );

  // Falls back cleanly to a strong PASS_SECRET with domain separation
  const viaPass = issueVsStreamToken(PRIVATE_ID, {
    env: { NODE_ENV: "production", PASS_SECRET: TEST_SECRET },
  });
  const verified = verifyVsStreamToken(viaPass.token, PRIVATE_ID, {
    env: { NODE_ENV: "production", PASS_SECRET: TEST_SECRET },
  });
  assert.equal(verified.ok, true);
});

// ── Route tests: POST token exchange & GET SSE stream ─────────────────────────

test("route: public GET /api/vs/[id]/events stream remains unchanged", async () => {
  const req = new NextRequest(`http://localhost/api/vs/${PUBLIC_ID}/events`, {
    headers: { "x-forwarded-for": "203.0.113.10" },
  });
  const res = await GET(req, { params: Promise.resolve({ id: String(PUBLIC_ID) }) });

  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/event-stream; charset=utf-8");
  assert.equal(res.headers.get("cache-control"), "no-cache, no-transform");

  const chunk = await readFirstSseChunk(res);
  assert.match(chunk, /retry: 2000/);
});

test("route: GET rejects ?invite= in query string so invite keys never appear in URLs", async () => {
  const req = new NextRequest(
    `http://localhost/api/vs/${PRIVATE_ID}/events?invite=${encodeURIComponent(INVITE_KEY)}`,
    { headers: { "x-forwarded-for": "203.0.113.11" } }
  );
  const res = await GET(req, { params: Promise.resolve({ id: String(PRIVATE_ID) }) });
  const body = (await res.json()) as { error: { code: string; field?: string } };

  assert.equal(res.status, 400);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(body.error.code, "invalid_request");
  assert.equal(body.error.field, "invite");
});

test("route: POST exchanges x-invite-key header for short-lived token and GET opens private stream", async (t) => {
  stubRpc(t);

  const postReq = new NextRequest(`http://localhost/api/vs/${PRIVATE_ID}/events`, {
    method: "POST",
    headers: {
      "x-invite-key": INVITE_KEY,
      "x-forwarded-for": "203.0.113.12",
    },
  });
  const postRes = await POST(postReq, { params: Promise.resolve({ id: String(PRIVATE_ID) }) });
  assert.equal(postRes.status, 200);
  assert.equal(postRes.headers.get("cache-control"), "private, no-store");
  assert.equal(postRes.headers.get("referrer-policy"), "no-referrer");

  const issued = (await postRes.json()) as { token: string; expiresAt: number; ttlMs: number };
  assert.ok(typeof issued.token === "string" && issued.token.includes("."));
  assert.ok(!issued.token.includes(INVITE_KEY));
  assert.equal(issued.ttlMs, VS_STREAM_TOKEN_TTL_MS);

  const getReq = new NextRequest(
    `http://localhost/api/vs/${PRIVATE_ID}/events?token=${encodeURIComponent(issued.token)}`,
    { headers: { "x-forwarded-for": "203.0.113.12" } }
  );
  const getRes = await GET(getReq, { params: Promise.resolve({ id: String(PRIVATE_ID) }) });
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get("content-type"), "text/event-stream; charset=utf-8");
  assert.equal(getRes.headers.get("cache-control"), "private, no-cache, no-transform, no-store");
  assert.equal(getRes.headers.get("referrer-policy"), "no-referrer");

  const chunk = await readFirstSseChunk(getRes);
  assert.match(chunk, /retry: 2000/);
});

test("route: POST also accepts JSON { inviteKey } body and rejects query-string or conflicting keys", async (t) => {
  stubRpc(t);

  // JSON body exchange succeeds
  const okReq = new NextRequest(`http://localhost/api/vs/${PRIVATE_ID}/events`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": "203.0.113.13",
    },
    body: JSON.stringify({ inviteKey: INVITE_KEY }),
  });
  const okRes = await POST(okReq, { params: Promise.resolve({ id: String(PRIVATE_ID) }) });
  assert.equal(okRes.status, 200);

  // Query-string invite on POST is rejected
  const qsReq = new NextRequest(
    `http://localhost/api/vs/${PRIVATE_ID}/events?invite=${encodeURIComponent(INVITE_KEY)}`,
    { method: "POST", headers: { "x-forwarded-for": "203.0.113.13" } }
  );
  const qsRes = await POST(qsReq, { params: Promise.resolve({ id: String(PRIVATE_ID) }) });
  assert.equal(qsRes.status, 400);

  // Conflicting header and body keys are rejected
  const conflictReq = new NextRequest(`http://localhost/api/vs/${PRIVATE_ID}/events`, {
    method: "POST",
    headers: {
      "x-invite-key": INVITE_KEY,
      "content-type": "application/json",
      "x-forwarded-for": "203.0.113.13",
    },
    body: JSON.stringify({ inviteKey: OTHER_INVITE_KEY }),
  });
  const conflictRes = await POST(conflictReq, {
    params: Promise.resolve({ id: String(PRIVATE_ID) }),
  });
  assert.equal(conflictRes.status, 400);

  // Wrong invite key returns 404 not_found (indistinguishable from missing claim)
  const wrongReq = new NextRequest(`http://localhost/api/vs/${PRIVATE_ID}/events`, {
    method: "POST",
    headers: {
      "x-invite-key": "wrong-invite-key",
      "x-forwarded-for": "203.0.113.13",
    },
  });
  const wrongRes = await POST(wrongReq, { params: Promise.resolve({ id: String(PRIVATE_ID) }) });
  assert.equal(wrongRes.status, 404);

  const missingReq = new NextRequest(`http://localhost/api/vs/${MISSING_ID}/events`, {
    method: "POST",
    headers: {
      "x-invite-key": INVITE_KEY,
      "x-forwarded-for": "203.0.113.13",
    },
  });
  const missingRes = await POST(missingReq, {
    params: Promise.resolve({ id: String(MISSING_ID) }),
  });
  assert.equal(missingRes.status, 404);
});

test("route: GET rejects private claim without token, expired token, mismatched token, and tampered token", async () => {
  // 1. Unauthenticated GET on a private claim -> 404 not_found
  const noTokenReq = new NextRequest(`http://localhost/api/vs/${PRIVATE_ID}/events`, {
    headers: { "x-forwarded-for": "203.0.113.14" },
  });
  const noTokenRes = await GET(noTokenReq, {
    params: Promise.resolve({ id: String(PRIVATE_ID) }),
  });
  assert.equal(noTokenRes.status, 404);

  // 2. Expired token -> 401 request_expired (retryable)
  const expired = issueVsStreamToken(PRIVATE_ID, {
    nowMs: Date.now() - 120_000,
    ttlMs: 30_000,
  });
  const expiredReq = new NextRequest(
    `http://localhost/api/vs/${PRIVATE_ID}/events?token=${encodeURIComponent(expired.token)}`,
    { headers: { "x-forwarded-for": "203.0.113.14" } }
  );
  const expiredRes = await GET(expiredReq, {
    params: Promise.resolve({ id: String(PRIVATE_ID) }),
  });
  const expiredBody = (await expiredRes.json()) as {
    error: { code: string; retryable: boolean; recoveryAction?: string };
  };
  assert.equal(expiredRes.status, 401);
  assert.equal(expiredBody.error.code, "request_expired");
  assert.equal(expiredBody.error.retryable, true);
  assert.equal(expiredBody.error.recoveryAction, "refresh_request");

  // 3. Mismatched claim token (issued for PRIVATE_ID, presented to PUBLIC_ID) -> 403 forbidden
  const validForPrivate = issueVsStreamToken(PRIVATE_ID);
  const mismatchReq = new NextRequest(
    `http://localhost/api/vs/${PUBLIC_ID}/events?token=${encodeURIComponent(validForPrivate.token)}`,
    { headers: { "x-forwarded-for": "203.0.113.14" } }
  );
  const mismatchRes = await GET(mismatchReq, {
    params: Promise.resolve({ id: String(PUBLIC_ID) }),
  });
  const mismatchBody = (await mismatchRes.json()) as { error: { code: string; retryable: boolean } };
  assert.equal(mismatchRes.status, 403);
  assert.equal(mismatchBody.error.code, "forbidden");
  assert.equal(mismatchBody.error.retryable, false);

  // 4. Tampered signature -> 401 unauthenticated
  const [payloadB64, mac] = validForPrivate.token.split(".");
  const badMac = `${mac[0] === "A" ? "B" : "A"}${mac.slice(1)}`;
  const tamperedReq = new NextRequest(
    `http://localhost/api/vs/${PRIVATE_ID}/events?token=${encodeURIComponent(`${payloadB64}.${badMac}`)}`,
    { headers: { "x-forwarded-for": "203.0.113.14" } }
  );
  const tamperedRes = await GET(tamperedReq, {
    params: Promise.resolve({ id: String(PRIVATE_ID) }),
  });
  const tamperedBody = (await tamperedRes.json()) as { error: { code: string } };
  assert.equal(tamperedRes.status, 401);
  assert.equal(tamperedBody.error.code, "unauthenticated");

  // 5. Malformed token -> 400 invalid_request
  const malformedReq = new NextRequest(
    `http://localhost/api/vs/${PRIVATE_ID}/events?token=not-a-valid-token`,
    { headers: { "x-forwarded-for": "203.0.113.14" } }
  );
  const malformedRes = await GET(malformedReq, {
    params: Promise.resolve({ id: String(PRIVATE_ID) }),
  });
  const malformedBody = (await malformedRes.json()) as {
    error: { code: string; field?: string };
  };
  assert.equal(malformedRes.status, 400);
  assert.equal(malformedBody.error.code, "invalid_request");
  assert.equal(malformedBody.error.field, "token");
});
