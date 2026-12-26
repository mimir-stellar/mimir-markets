/**
 * Focused coverage for issue #1156:
 * - Atomic check-and-consume per bucket in the Postgres rate-limit store.
 * - Refused requests are not charged and do not extend `expires_at`.
 * - Multi-bucket refusal rolls back earlier consumed buckets.
 * - Loud, redacted error logging and `/api/health` alarm when
 *   `RATE_LIMIT_STORE=postgres` fails to load.
 * - Backwards compatibility with legacy `RateLimitStore` implementations.
 */

import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import type { Pool } from "@neondatabase/serverless";

import {
  consume,
  getRateLimitStoreStatus,
  resetRateLimits,
  setPostgresRateLimitLoader,
  setRateLimitStore,
  type LimitRule,
  type RateLimitStore,
} from "../../lib/api/rate-limit";
import { createPostgresRateLimitStore } from "../../lib/db";
import { evaluateHealth, type HealthSnapshot } from "../../lib/ops/health";

const NOW = 1_800_000_000_000;
const WINDOW_MS = 60_000;
const ALIGNED_START = Math.floor(NOW / WINDOW_MS) * WINDOW_MS;

interface FakeBucketRow {
  dimension: string;
  bucket_key: string;
  window_start: number;
  count: number;
  expires_at: number;
}

/**
 * In-memory fake Postgres `Pool` that models async latency and per-row
 * serialization for the `rate_limit_buckets` conditional upsert.
 */
function createFakeRateLimitPool(options?: { delayMs?: number }) {
  const rows = new Map<string, FakeBucketRow>();
  const queries: Array<{ sql: string; args: unknown[] }> = [];
  const delayMs = options?.delayMs ?? 0;

  // Serialize writes per bucket key, matching Postgres row-level locking on
  // `INSERT ... ON CONFLICT (dimension, bucket_key, window_start) DO UPDATE`.
  const rowLocks = new Map<string, Promise<void>>();
  const withRowLock = async <T>(lockKey: string, fn: () => Promise<T>): Promise<T> => {
    const prev = rowLocks.get(lockKey) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    rowLocks.set(lockKey, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  };

  const pause = async () => {
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    } else {
      await Promise.resolve();
    }
  };

  const keyOf = (dimension: string, bucketKey: string, windowStart: number) =>
    `${dimension}|${bucketKey}|${windowStart}`;

  const pool = {
    async query(sql: string, args: unknown[] = []) {
      queries.push({ sql, args });
      const normalized = sql.replace(/\s+/g, " ").trim();

      if (normalized.startsWith("SELECT count FROM rate_limit_buckets")) {
        await pause();
        const [dimension, bucketKey, windowStart] = args as [string, string, number];
        const row = rows.get(keyOf(dimension, bucketKey, windowStart));
        return { rows: row ? [{ count: row.count }] : [], rowCount: row ? 1 : 0 };
      }

      if (normalized.startsWith("INSERT INTO rate_limit_buckets")) {
        const [dimension, bucketKey, windowStart, expiresAt, limit] = args as [
          string,
          string,
          number,
          number,
          number | undefined,
        ];
        const lockKey = keyOf(dimension, bucketKey, windowStart);
        return withRowLock(lockKey, async () => {
          await pause();
          const existing = rows.get(lockKey);
          const hasLimitGuard = normalized.includes("WHERE rate_limit_buckets.count < $5");

          if (!existing) {
            const inserted: FakeBucketRow = {
              dimension,
              bucket_key: bucketKey,
              window_start: windowStart,
              count: 1,
              expires_at: expiresAt,
            };
            rows.set(lockKey, inserted);
            return { rows: [{ count: inserted.count }], rowCount: 1 };
          }

          if (hasLimitGuard && typeof limit === "number" && existing.count >= limit) {
            // Conditional DO UPDATE skipped: neither count nor expires_at changes.
            return { rows: [], rowCount: 0 };
          }

          existing.count += 1;
          existing.expires_at = Math.max(existing.expires_at, expiresAt);
          return { rows: [{ count: existing.count }], rowCount: 1 };
        });
      }

      if (normalized.startsWith("UPDATE rate_limit_buckets SET count = GREATEST(0, count - 1)")) {
        const [dimension, bucketKey, windowStart] = args as [string, string, number];
        const lockKey = keyOf(dimension, bucketKey, windowStart);
        return withRowLock(lockKey, async () => {
          await pause();
          const existing = rows.get(lockKey);
          if (!existing) return { rows: [], rowCount: 0 };
          existing.count = Math.max(0, existing.count - 1);
          return { rows: [], rowCount: 1 };
        });
      }

      if (normalized.startsWith("DELETE FROM rate_limit_buckets WHERE expires_at <= $1")) {
        const [now] = args as [number];
        let deleted = 0;
        for (const [k, row] of rows) {
          if (row.expires_at <= now) {
            rows.delete(k);
            deleted += 1;
          }
        }
        return { rows: [], rowCount: deleted };
      }

      throw new Error(`Unexpected SQL in fake pool: ${normalized}`);
    },
  } as unknown as Pool;

  return { pool, rows, queries };
}

function baseHealthSnapshot(overrides: Partial<HealthSnapshot> = {}): HealthSnapshot {
  return {
    workers: [],
    indexLastSyncAgeSec: 10,
    oldestQueuedJobAgeSec: 0,
    oldestOverdueSettlementSec: 0,
    oracleBacklog: 0,
    rpc: { attempts: 0, failures: 0 },
    facilitator: { attempts: 0, failures: 0 },
    sources: { attempts: 0, failures: 0 },
    ...overrides,
  };
}

const originalRateLimitStoreEnv = process.env.RATE_LIMIT_STORE;

beforeEach(() => {
  resetRateLimits();
  delete process.env.RATE_LIMIT_STORE;
  setRateLimitStore(undefined);
  setPostgresRateLimitLoader(undefined);
});

afterEach(() => {
  if (originalRateLimitStoreEnv === undefined) {
    delete process.env.RATE_LIMIT_STORE;
  } else {
    process.env.RATE_LIMIT_STORE = originalRateLimitStoreEnv;
  }
  setRateLimitStore(undefined);
  setPostgresRateLimitLoader(undefined);
  resetRateLimits();
});

test("Postgres store enforces exact limit under concurrent consume() calls", async () => {
  const fake = createFakeRateLimitPool({ delayMs: 2 });
  const pgStore = createPostgresRateLimitStore({ getPool: async () => fake.pool });
  setRateLimitStore(pgStore);

  const rules: LimitRule[] = [{ dimension: "agent", limit: 5, windowMs: WINDOW_MS }];
  const decisions = await Promise.all(
    Array.from({ length: 20 }, () => consume({ agentId: "concurrent-agent" }, rules, NOW)),
  );

  const allowed = decisions.filter((d) => d.allowed);
  const refused = decisions.filter((d) => !d.allowed);
  assert.equal(allowed.length, 5, "exactly 5 concurrent requests should be allowed");
  assert.equal(refused.length, 15, "remaining 15 concurrent requests should be refused");

  const rowKey = `agent|agent:concurrent-agent:${WINDOW_MS}|${ALIGNED_START}`;
  const stored = fake.rows.get(rowKey);
  assert.ok(stored, "bucket row should exist");
  assert.equal(stored.count, 5, "refused requests must not increment count");
  assert.equal(stored.expires_at, ALIGNED_START + WINDOW_MS, "refused requests must not extend expires_at");

  // Confirm the conditional WHERE guard was actually emitted in SQL.
  const insertQueries = fake.queries.filter((q) => q.sql.includes("INSERT INTO rate_limit_buckets"));
  assert.equal(insertQueries.length, 20);
  for (const q of insertQueries) {
    assert.match(q.sql, /WHERE\s+rate_limit_buckets\.count\s*<\s*\$5/i);
  }
});

test("Legacy peek-then-increment store over-admits under the same concurrent burst", async () => {
  const fake = createFakeRateLimitPool({ delayMs: 2 });
  const pgStore = createPostgresRateLimitStore({ getPool: async () => fake.pool });
  const legacyStore: RateLimitStore = {
    peek: pgStore.peek,
    increment: pgStore.increment,
    prune: pgStore.prune,
  };
  setRateLimitStore(legacyStore);

  const rules: LimitRule[] = [{ dimension: "agent", limit: 5, windowMs: WINDOW_MS }];
  const decisions = await Promise.all(
    Array.from({ length: 20 }, () => consume({ agentId: "legacy-burst" }, rules, NOW)),
  );

  const allowed = decisions.filter((d) => d.allowed).length;
  assert.ok(allowed > 5, `legacy peek+increment should over-admit under concurrency (got ${allowed})`);
});

test("Postgres store refuses limit <= 0 without issuing a write query", async () => {
  const fake = createFakeRateLimitPool();
  const pgStore = createPostgresRateLimitStore({ getPool: async () => fake.pool });
  setRateLimitStore(pgStore);

  const decision = await consume(
    { agentId: "blocked" },
    [{ dimension: "agent", limit: 0, windowMs: WINDOW_MS }],
    NOW,
  );
  assert.equal(decision.allowed, false);
  assert.equal(decision.exceeded, "agent");
  assert.equal(decision.remaining, 0);
  assert.equal(fake.queries.length, 0, "limit <= 0 must short-circuit without writing");
});

test("Multi-bucket refusal rolls back earlier consumed buckets", async () => {
  const fake = createFakeRateLimitPool();
  const pgStore = createPostgresRateLimitStore({ getPool: async () => fake.pool });
  setRateLimitStore(pgStore);

  const rules: LimitRule[] = [
    { dimension: "ip", limit: 10, windowMs: WINDOW_MS },
    { dimension: "agent", limit: 1, windowMs: WINDOW_MS },
  ];

  const first = await consume({ ip: "1.2.3.4", agentId: "a1" }, rules, NOW);
  assert.equal(first.allowed, true);

  const second = await consume({ ip: "1.2.3.4", agentId: "a1" }, rules, NOW);
  assert.equal(second.allowed, false);
  assert.equal(second.exceeded, "agent");

  const ipRow = fake.rows.get(`ip|ip:1.2.3.4:${WINDOW_MS}|${ALIGNED_START}`);
  const agentRow = fake.rows.get(`agent|agent:a1:${WINDOW_MS}|${ALIGNED_START}`);
  assert.equal(ipRow?.count, 1, "earlier ip bucket must be released when agent bucket refuses");
  assert.equal(agentRow?.count, 1, "refusing agent bucket must remain at limit");
});

test("Postgres store isolates aligned windows and distinct keys", async () => {
  const fake = createFakeRateLimitPool();
  const pgStore = createPostgresRateLimitStore({ getPool: async () => fake.pool });
  setRateLimitStore(pgStore);

  const rules: LimitRule[] = [{ dimension: "agent", limit: 1, windowMs: WINDOW_MS }];
  assert.equal((await consume({ agentId: "a" }, rules, NOW)).allowed, true);
  assert.equal((await consume({ agentId: "a" }, rules, NOW)).allowed, false);
  assert.equal((await consume({ agentId: "b" }, rules, NOW)).allowed, true);
  // Next aligned window resets cleanly.
  assert.equal((await consume({ agentId: "a" }, rules, ALIGNED_START + WINDOW_MS)).allowed, true);
});

test("RATE_LIMIT_STORE=postgres load failure logs redacted error once and surfaces health alarm", async () => {
  process.env.RATE_LIMIT_STORE = "postgres";

  const fakeSecretSeed = "SCZANGBA5YHTNYVVV4C3U252E2B6P6F5T3U6MM63WBSBZATAQI3EBTQ4";
  const fakeDbUrl = "postgres://admin:supersecretpw@db.example.com:5432/mimir?sslmode=require";
  const fakeToken = "tok_live_abc123";
  const logged: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args.map((a) => String(a)).join(" "));
  };

  try {
    setPostgresRateLimitLoader(async () => {
      throw new Error(
        `connect failed for ${fakeDbUrl} DATABASE_URL=${fakeDbUrl} Bearer ${fakeToken} seed=${fakeSecretSeed}`,
      );
    });

    const rules: LimitRule[] = [{ dimension: "agent", limit: 2, windowMs: WINDOW_MS }];
    const d1 = await consume({ agentId: "fallback-user" }, rules, NOW);
    const d2 = await consume({ agentId: "fallback-user" }, rules, NOW);
    assert.equal(d1.allowed, true);
    assert.equal(d2.allowed, true);

    assert.equal(logged.length, 1, "load failure must log once, not on every request");
    assert.match(logged[0]!, /RATE_LIMIT_STORE=postgres failed to load/);
    assert.equal(logged[0]!.includes("supersecretpw"), false);
    assert.equal(logged[0]!.includes(fakeDbUrl), false);
    assert.equal(logged[0]!.includes(fakeToken), false);
    assert.equal(logged[0]!.includes(fakeSecretSeed), false);

    const status = getRateLimitStoreStatus();
    assert.equal(status.configured, "postgres");
    assert.equal(status.active, "memory");
    assert.ok(status.fallbackError);
    assert.equal(status.fallbackError!.includes("supersecretpw"), false);
    assert.equal(status.fallbackError!.includes(fakeToken), false);
    assert.equal(status.fallbackError!.includes(fakeSecretSeed), false);

    const report = evaluateHealth(baseHealthSnapshot({ rateLimitStore: status }), NOW);
    const alarm = report.alarms.find((a) => a.id === "rate_limit.postgres_fallback");
    assert.ok(alarm, "health report must include rate_limit.postgres_fallback alarm");
    assert.equal(alarm!.severity, "warn");
    assert.equal(alarm!.message.includes("supersecretpw"), false);
    assert.equal(alarm!.message.includes(fakeToken), false);
    assert.equal(alarm!.message.includes(fakeSecretSeed), false);
  } finally {
    console.error = originalError;
  }
});

test("In-memory store stays healthy when RATE_LIMIT_STORE is not postgres", () => {
  const status = getRateLimitStoreStatus();
  assert.deepEqual(status, { configured: "memory", active: "memory" });

  const report = evaluateHealth(baseHealthSnapshot({ rateLimitStore: status }), NOW);
  assert.equal(
    report.alarms.some((a) => a.id === "rate_limit.postgres_fallback"),
    false,
  );
});

test("Legacy RateLimitStore without tryConsume remains supported sequentially", async () => {
  const counts = new Map<string, { count: number; windowStartedAt: number }>();
  const legacy: RateLimitStore = {
    async peek(key, windowMs, now) {
      const b = counts.get(key);
      if (!b || now - b.windowStartedAt >= windowMs) return null;
      return { ...b };
    },
    async increment(key, windowMs, now) {
      const b = counts.get(key);
      if (!b || now - b.windowStartedAt >= windowMs) {
        const fresh = { count: 1, windowStartedAt: now };
        counts.set(key, fresh);
        return { ...fresh };
      }
      b.count += 1;
      return { ...b };
    },
    async prune() {
      return 0;
    },
  };
  setRateLimitStore(legacy);

  const rules: LimitRule[] = [{ dimension: "agent", limit: 2, windowMs: WINDOW_MS }];
  assert.equal((await consume({ agentId: "legacy" }, rules, NOW)).allowed, true);
  assert.equal((await consume({ agentId: "legacy" }, rules, NOW)).allowed, true);
  assert.equal((await consume({ agentId: "legacy" }, rules, NOW)).allowed, false);
});
