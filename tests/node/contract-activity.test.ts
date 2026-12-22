/**
 * tests/node/contract-activity.test.ts
 *
 * Covers readContractActivity event mapping with a stubbed Soroban RPC server.
 * Each contract event kind (claim_created, claim_challenged, claim_resolved)
 * is verified against the expected ActivityRow shape with exact atomic amounts.
 * Also covers RPC failure and empty-window responses.
 */

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import test, { after, before } from "node:test";

import { Address, Keypair, nativeToScVal, StrKey, xdr } from "@stellar/stellar-sdk";

// ── Fixtures ──────────────────────────────────────────────────────────────────

const CONTRACT_BYTES = Buffer.alloc(32, 0xaa);
const CONTRACT_ID = StrKey.encodeContract(CONTRACT_BYTES);
const ACTOR_A = Keypair.random().publicKey();
const ACTOR_B = Keypair.random().publicKey();

// Set env vars BEFORE any lib module is loaded (dynamic import below).
process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE =
  "Test SDF Network ; September 2015";
process.env.NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID = CONTRACT_ID;

// ── Fake Soroban RPC ──────────────────────────────────────────────────────────

type RpcResult =
  | { result: unknown }
  | { error: { code: number; message: string } };

let rpcResponder: (method: string, params: unknown) => RpcResult = () => ({
  result: null,
});

function healthResult(
  overrides: Partial<{ oldestLedger: number; latestLedger: number }> = {},
): RpcResult {
  return {
    result: {
      status: "healthy",
      oldestLedger: overrides.oldestLedger ?? 1000,
      latestLedger: overrides.latestLedger ?? 2000,
      ledgerRetentionWindow: 120_960,
    },
  };
}

function eventsResult(
  events: unknown[],
  opts: { latestLedger?: number; cursor?: string } = {},
): RpcResult {
  return {
    result: {
      events,
      latestLedger: opts.latestLedger ?? 2000,
      ...(opts.cursor ? { cursor: opts.cursor } : {}),
    },
  };
}

function handleRpc(req: IncomingMessage, res: ServerResponse): void {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const answer = rpcResponder(body.method, body.params);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...answer }));
  });
}

let server: ReturnType<typeof createServer>;
let serverUrl: string;

before(async () => {
  server = createServer(handleRpc);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("server did not bind");
  serverUrl = `http://127.0.0.1:${addr.port}`;
  process.env.NEXT_PUBLIC_STELLAR_RPC_URL = serverUrl;
});

after(() => {
  server?.close();
});

// ── XDR helpers ───────────────────────────────────────────────────────────────

function scSymbol(s: string): xdr.ScVal {
  return nativeToScVal(s, { type: "symbol" });
}

function scU64(n: number | bigint): xdr.ScVal {
  return nativeToScVal(BigInt(n), { type: "u64" });
}

function scI128(n: bigint): xdr.ScVal {
  return nativeToScVal(n, { type: "i128" });
}

function scU32(n: number): xdr.ScVal {
  return nativeToScVal(n, { type: "u32" });
}

function scString(s: string): xdr.ScVal {
  return nativeToScVal(s, { type: "string" });
}

function scAddress(pubkey: string): xdr.ScVal {
  return new Address(pubkey).toScVal();
}

function scMap(entries: Record<string, xdr.ScVal>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    Object.entries(entries).map(
      ([k, v]) =>
        new xdr.ScMapEntry({ key: scSymbol(k), val: v }),
    ),
  );
}

function xdrBase64(val: xdr.ScVal): string {
  return val.toXDR("base64");
}

/** Build a JSON wire-format event for the fake RPC response. */
function wireEvent(opts: {
  topics: xdr.ScVal[];
  value: xdr.ScVal;
  ledger?: number;
  ledgerClosedAt?: string;
  txHash?: string;
}): unknown {
  const ledger = opts.ledger ?? 1500;
  return {
    type: "contract",
    ledger,
    ledgerClosedAt: opts.ledgerClosedAt ?? "2024-06-15T12:00:00Z",
    contractId: CONTRACT_ID,
    id: `${ledger}-0000000001`,
    pagingToken: `${ledger}-0000000001`,
    topic: opts.topics.map(xdrBase64),
    value: xdrBase64(opts.value),
    txHash: opts.txHash ?? "aabbccdd00112233445566778899",
    inSuccessfulContractCall: true,
  };
}

// ── Lazy module import ────────────────────────────────────────────────────────

type Mod = typeof import("../../lib/server/contract-activity");
let readContractActivity: Mod["readContractActivity"];

before(async () => {
  const mod = await import("../../lib/server/contract-activity");
  readContractActivity = mod.readContractActivity;
});

// ── Tests: not configured / failure / empty ───────────────────────────────────

test("returns empty scan when market is not configured", async () => {
  const saved = process.env.NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID;
  delete process.env.NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID;
  try {
    const result = await readContractActivity();
    assert.deepStrictEqual(result, {
      rows: [],
      oldestLedger: 0,
      latestLedger: 0,
      truncated: false,
    });
  } finally {
    process.env.NEXT_PUBLIC_STELLAR_MARKET_CONTRACT_ID = saved;
  }
});

test("returns empty scan on RPC failure", async () => {
  rpcResponder = () => ({
    error: { code: -32000, message: "server overloaded" },
  });
  try {
    const result = await readContractActivity();
    assert.deepStrictEqual(result, {
      rows: [],
      oldestLedger: 0,
      latestLedger: 0,
      truncated: false,
    });
  } finally {
    rpcResponder = () => ({ result: null });
  }
});

test("returns empty rows for an empty event window", async () => {
  rpcResponder = (method) => {
    if (method === "getHealth") return healthResult({ oldestLedger: 500, latestLedger: 600 });
    if (method === "getEvents") return eventsResult([], { latestLedger: 600 });
    return { result: null };
  };
  const result = await readContractActivity();
  assert.deepStrictEqual(result.rows, []);
  assert.equal(result.oldestLedger, 500);
  assert.equal(result.latestLedger, 600);
  assert.equal(result.truncated, false);
});

// ── Tests: event kind mapping ─────────────────────────────────────────────────

test("claim_created event maps to an activity row with category", async () => {
  const event = wireEvent({
    topics: [scSymbol("claim_created"), scU64(7), scAddress(ACTOR_A)],
    value: scMap({ category: scString("crypto") }),
    ledger: 1200,
    ledgerClosedAt: "2024-06-15T10:00:00Z",
    txHash: "tx_created_001",
  });

  rpcResponder = (method) => {
    if (method === "getHealth") return healthResult();
    if (method === "getEvents") return eventsResult([event]);
    return { result: null };
  };

  const result = await readContractActivity();
  assert.equal(result.rows.length, 1);
  const row = result.rows[0];
  assert.equal(row.kind, "created");
  assert.equal(row.claimId, 7);
  assert.equal(row.actor, ACTOR_A);
  assert.equal(row.stakeUsdc, 0);
  assert.equal(row.category, "crypto");
  assert.equal(row.txHash, "tx_created_001");
  assert.equal(row.ledger, 1200);
  assert.equal(row.at, Math.floor(new Date("2024-06-15T10:00:00Z").getTime() / 1000));
  assert.equal(row.winnerSide, undefined);
  assert.equal(row.confidence, undefined);
  assert.equal(row.summary, undefined);
});

test("claim_challenged event maps with exact atomic-to-display USDC stake", async () => {
  // 5 USDC at 7 decimals = 50_000_000 atomic units
  const stakeAtomic = 50_000_000n;
  const expectedUsdc = 5;

  const event = wireEvent({
    topics: [scSymbol("claim_challenged"), scU64(42), scAddress(ACTOR_B)],
    value: scMap({ stake: scI128(stakeAtomic) }),
    ledger: 1300,
    ledgerClosedAt: "2024-06-15T11:00:00Z",
    txHash: "tx_challenged_002",
  });

  rpcResponder = (method) => {
    if (method === "getHealth") return healthResult();
    if (method === "getEvents") return eventsResult([event]);
    return { result: null };
  };

  const result = await readContractActivity();
  assert.equal(result.rows.length, 1);
  const row = result.rows[0];
  assert.equal(row.kind, "challenged");
  assert.equal(row.claimId, 42);
  assert.equal(row.actor, ACTOR_B);
  assert.equal(row.stakeUsdc, expectedUsdc);
  assert.equal(row.txHash, "tx_challenged_002");
  assert.equal(row.ledger, 1300);
  assert.equal(row.at, Math.floor(new Date("2024-06-15T11:00:00Z").getTime() / 1000));
  assert.equal(row.category, undefined);
  assert.equal(row.winnerSide, undefined);
});

test("claim_challenged maps fractional USDC exactly (2.5 USDC = 25_000_000 atomic)", async () => {
  const stakeAtomic = 25_000_000n;
  const expectedUsdc = 2.5;

  const event = wireEvent({
    topics: [scSymbol("claim_challenged"), scU64(99), scAddress(ACTOR_A)],
    value: scMap({ stake: scI128(stakeAtomic) }),
    ledger: 1350,
  });

  rpcResponder = (method) => {
    if (method === "getHealth") return healthResult();
    if (method === "getEvents") return eventsResult([event]);
    return { result: null };
  };

  const result = await readContractActivity();
  assert.equal(result.rows[0].stakeUsdc, expectedUsdc);
});

test("claim_resolved event maps with winnerSide, confidence and truncated summary", async () => {
  const longSummary = "A".repeat(300);
  const event = wireEvent({
    topics: [scSymbol("claim_resolved"), scU64(10)],
    value: scMap({
      winner_side: scU32(2),
      confidence: scU32(85),
      summary: scString(longSummary),
      evidence_hash: scString("deadbeef"),
    }),
    ledger: 1400,
    ledgerClosedAt: "2024-06-15T12:30:00Z",
    txHash: "tx_resolved_003",
  });

  rpcResponder = (method) => {
    if (method === "getHealth") return healthResult();
    if (method === "getEvents") return eventsResult([event]);
    return { result: null };
  };

  const result = await readContractActivity();
  assert.equal(result.rows.length, 1);
  const row = result.rows[0];
  assert.equal(row.kind, "resolved");
  assert.equal(row.claimId, 10);
  assert.equal(row.actor, "");
  assert.equal(row.stakeUsdc, 0);
  assert.equal(row.winnerSide, 2);
  assert.equal(row.confidence, 85);
  assert.equal(row.summary?.length, 180, "summary truncated to 180 chars");
  assert.equal(row.summary, longSummary.slice(0, 180));
  assert.equal(row.txHash, "tx_resolved_003");
  assert.equal(row.ledger, 1400);
});

// ── Tests: sorting and filtering ──────────────────────────────────────────────

test("mixed events are sorted newest-first by ledger", async () => {
  const events = [
    wireEvent({
      topics: [scSymbol("claim_created"), scU64(1), scAddress(ACTOR_A)],
      value: scMap({ category: scString("sports") }),
      ledger: 1100,
    }),
    wireEvent({
      topics: [scSymbol("claim_resolved"), scU64(2)],
      value: scMap({ winner_side: scU32(1), confidence: scU32(90), summary: scString("ok") }),
      ledger: 1400,
    }),
    wireEvent({
      topics: [scSymbol("claim_challenged"), scU64(1), scAddress(ACTOR_B)],
      value: scMap({ stake: scI128(20_000_000n) }),
      ledger: 1250,
    }),
  ];

  rpcResponder = (method) => {
    if (method === "getHealth") return healthResult();
    if (method === "getEvents") return eventsResult(events);
    return { result: null };
  };

  const result = await readContractActivity();
  assert.equal(result.rows.length, 3);
  assert.deepStrictEqual(
    result.rows.map((r) => r.ledger),
    [1400, 1250, 1100],
  );
  assert.equal(result.rows[0].kind, "resolved");
  assert.equal(result.rows[1].kind, "challenged");
  assert.equal(result.rows[2].kind, "created");
});

test("events with fewer than 2 topics are skipped", async () => {
  const events = [
    wireEvent({
      topics: [scSymbol("claim_created")],
      value: scMap({}),
      ledger: 1100,
    }),
    wireEvent({
      topics: [scSymbol("claim_created"), scU64(5), scAddress(ACTOR_A)],
      value: scMap({ category: scString("news") }),
      ledger: 1200,
    }),
  ];

  rpcResponder = (method) => {
    if (method === "getHealth") return healthResult();
    if (method === "getEvents") return eventsResult(events);
    return { result: null };
  };

  const result = await readContractActivity();
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].claimId, 5);
});

test("unrecognised event names are silently skipped", async () => {
  const events = [
    wireEvent({
      topics: [scSymbol("fee_changed"), scU64(1)],
      value: scMap({}),
      ledger: 1100,
    }),
    wireEvent({
      topics: [scSymbol("claim_created"), scU64(3), scAddress(ACTOR_A)],
      value: scMap({ category: scString("politics") }),
      ledger: 1200,
    }),
  ];

  rpcResponder = (method) => {
    if (method === "getHealth") return healthResult();
    if (method === "getEvents") return eventsResult(events);
    return { result: null };
  };

  const result = await readContractActivity();
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].kind, "created");
});

test("claim_challenged with missing stake field defaults stakeUsdc to 0", async () => {
  const event = wireEvent({
    topics: [scSymbol("claim_challenged"), scU64(50), scAddress(ACTOR_A)],
    value: scMap({}),
    ledger: 1150,
  });

  rpcResponder = (method) => {
    if (method === "getHealth") return healthResult();
    if (method === "getEvents") return eventsResult([event]);
    return { result: null };
  };

  const result = await readContractActivity();
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].stakeUsdc, 0);
});

test("oldestLedger and latestLedger propagate from the RPC health response", async () => {
  rpcResponder = (method) => {
    if (method === "getHealth") return healthResult({ oldestLedger: 800, latestLedger: 3000 });
    if (method === "getEvents") return eventsResult([], { latestLedger: 3000 });
    return { result: null };
  };

  const result = await readContractActivity();
  assert.equal(result.oldestLedger, 800);
  assert.equal(result.latestLedger, 3000);
});
