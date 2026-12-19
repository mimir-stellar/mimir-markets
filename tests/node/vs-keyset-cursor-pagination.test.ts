/**
 * Focused automated coverage for keyset cursor pagination across all VS feed
 * sorts (`id_desc`, `updated_desc`, `deadline_asc`, `deadline_desc`) (#1154).
 *
 * Covers:
 *   1. Bound cursor encode/decode carrying `{ key, id }` and rejecting legacy
 *      integer cursors on non-`id_desc` sorts, cross-sort/filter replays, and
 *      malformed positions.
 *   2. `getClaimsByFilter` SQL keyset predicates and parameter bindings for
 *      all four `orderBy` modes, plus rejection of bare numeric cursors on
 *      non-`id_desc` sorts.
 *   3. Walking every sort (`id_desc`, `updated_desc`, `deadline_asc`,
 *      `deadline_desc`) to completion with equal sort keys across page
 *      boundaries — verifying every public market is returned exactly once
 *      and private markets are excluded.
 *   4. End-to-end `GET /api/vs` pagination walk for `newest`, `updated`, and
 *      `expiring`, plus HTTP 400 `invalid_cursor` rejection for legacy integer
 *      cursors on non-`newest` sorts and cross-sort cursor replay.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { decodeCursor, encodeCursor, type CursorFilters } from "../../lib/api/cursor";
import {
  extractClaimCursorPosition,
  getClaimsByFilter,
  type ClaimKeysetCursor,
  type ClaimOrderBy,
  type ClaimRow,
} from "../../lib/db";
import { GET } from "../../app/api/vs/route";

// ---------------------------------------------------------------------------
// Synthetic dataset with intentional ties on both `updated_at` and `deadline`,
// plus private claims that must never leak into the public feed.
// ---------------------------------------------------------------------------

function makeClaimRow(
  id: number,
  overrides: Partial<ClaimRow> = {},
): ClaimRow {
  return {
    id,
    creator: `GBTESTCREATOR${String(id).padStart(43, "A")}`,
    question: `Market question #${id}`,
    creator_position: "Yes",
    counter_position: "No",
    resolution_url: null,
    creator_stake: 100,
    total_challenger_stake: 0,
    reserved_creator_liability: 0,
    deadline: 1_800_000_000 + id * 3600,
    state: "open",
    winner_side: "",
    resolution_summary: null,
    confidence: 0,
    category: "sports",
    parent_id: 0,
    market_type: "binary",
    odds_mode: "pool",
    challenger_payout_bps: 0,
    handicap_line: null,
    settlement_rule: null,
    max_challengers: 0,
    visibility: "public",
    challenger_count: 0,
    total_pot: 100,
    first_challenger: "",
    first_indexed_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000 + id * 1000,
    is_final: 0,
    ...overrides,
  };
}

// 9 public markets + 2 private markets with heavy ties on both updated_at and deadline
const DATASET: ClaimRow[] = [
  // Three public claims sharing updated_at = 5000 and varying deadlines
  makeClaimRow(1, { updated_at: 5000, deadline: 2000, category: "sports" }),
  makeClaimRow(2, { updated_at: 5000, deadline: 1000, category: "sports" }),
  makeClaimRow(3, { updated_at: 5000, deadline: 1000, category: "crypto" }),
  // Three public claims sharing deadline = 1000 (so 4 total with deadline = 1000)
  makeClaimRow(4, { updated_at: 7000, deadline: 1000, category: "sports" }),
  makeClaimRow(5, { updated_at: 7000, deadline: 1000, category: "weather" }),
  // More claims with distinct and tied keys (including updated_at = 0 edge case)
  makeClaimRow(6, { updated_at: 0, deadline: 3000, category: "sports" }),
  makeClaimRow(7, { updated_at: 3000, deadline: 2000, category: "crypto" }),
  makeClaimRow(8, { updated_at: 9000, deadline: 2000, category: "sports" }),
  makeClaimRow(9, { updated_at: 3000, deadline: 500, category: "sports" }),
  // Private claims that must be filtered out
  makeClaimRow(10, { updated_at: 9999, deadline: 100, visibility: "private" }),
  makeClaimRow(11, { updated_at: 5000, deadline: 1000, visibility: "private" }),
];

const PUBLIC_DATASET = DATASET.filter((r) => r.visibility === "public");

// ---------------------------------------------------------------------------
// In-memory Postgres pool evaluating the real SQL emitted by getClaimsByFilter
// ---------------------------------------------------------------------------

interface RecordedQuery {
  sql: string;
  args: unknown[];
}

function installInMemoryClaimsPool(rows: ClaimRow[]) {
  const recorded: RecordedQuery[] = [];
  const freshSyncMs = String(Date.now());

  const runQuery = async (sql: string, args: unknown[] = []) => {
    const trimmed = sql.trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(trimmed)) {
      return { rows: [] as Array<Record<string, unknown>> };
    }
    recorded.push({ sql: trimmed, args: [...args] });

    // sync_meta queries from getVsFeedSnapshot / getProjectionCompleteness
    if (trimmed.includes("FROM sync_meta")) {
      const key = args[0];
      if (key === "last_sync_at") {
        return { rows: [{ value: freshSyncMs }] };
      }
      if (key === "claim_events_cursor_ledger") {
        return { rows: [{ value: "1000" }] };
      }
      return { rows: [] };
    }

    if (trimmed.includes("FROM read_index_gaps")) {
      return { rows: [{ count: 0 }] };
    }

    if (!trimmed.startsWith("SELECT * FROM claims")) {
      return { rows: [] };
    }

    let result = [...rows];

    // Parse WHERE clauses in order using $1, $2, ... parameter indices
    const whereMatch = trimmed.match(/WHERE\s+([\s\S]+?)\s+ORDER BY/);
    if (whereMatch) {
      const whereSql = whereMatch[1];

      const visMatch = whereSql.match(/visibility = \$(\d+)/);
      if (visMatch) {
        const expected = args[Number(visMatch[1]) - 1];
        result = result.filter((r) => r.visibility === expected);
      }

      const catMatch = whereSql.match(/category IN \(([^)]+)\)/);
      if (catMatch) {
        const idxList = [...catMatch[1].matchAll(/\$(\d+)/g)].map((m) => Number(m[1]) - 1);
        const allowed = new Set(idxList.map((i) => args[i]));
        result = result.filter((r) => allowed.has(r.category));
      }

      const stateMatch = whereSql.match(/state IN \(([^)]+)\)/);
      if (stateMatch) {
        const idxList = [...stateMatch[1].matchAll(/\$(\d+)/g)].map((m) => Number(m[1]) - 1);
        const allowed = new Set(idxList.map((i) => args[i]));
        result = result.filter((r) => allowed.has(r.state));
      }

      const creatorMatch = whereSql.match(/creator = \$(\d+)/);
      if (creatorMatch) {
        const expected = args[Number(creatorMatch[1]) - 1];
        result = result.filter((r) => r.creator === expected);
      }

      // Keyset predicates:
      const updatedKeyset = whereSql.match(
        /\(updated_at < \$(\d+) OR \(updated_at = \$(\d+) AND id < \$(\d+)\)\)/,
      );
      if (updatedKeyset) {
        const k1 = Number(args[Number(updatedKeyset[1]) - 1]);
        const k2 = Number(args[Number(updatedKeyset[2]) - 1]);
        const id = Number(args[Number(updatedKeyset[3]) - 1]);
        assert.equal(k1, k2, "keyset key parameters must match");
        result = result.filter((r) => r.updated_at < k1 || (r.updated_at === k2 && r.id < id));
      }

      const deadlineAscKeyset = whereSql.match(
        /\(deadline > \$(\d+) OR \(deadline = \$(\d+) AND id < \$(\d+)\)\)/,
      );
      if (deadlineAscKeyset) {
        const k1 = Number(args[Number(deadlineAscKeyset[1]) - 1]);
        const k2 = Number(args[Number(deadlineAscKeyset[2]) - 1]);
        const id = Number(args[Number(deadlineAscKeyset[3]) - 1]);
        assert.equal(k1, k2, "keyset key parameters must match");
        result = result.filter((r) => r.deadline > k1 || (r.deadline === k2 && r.id < id));
      }

      const deadlineDescKeyset = whereSql.match(
        /\(deadline < \$(\d+) OR \(deadline = \$(\d+) AND id < \$(\d+)\)\)/,
      );
      if (deadlineDescKeyset) {
        const k1 = Number(args[Number(deadlineDescKeyset[1]) - 1]);
        const k2 = Number(args[Number(deadlineDescKeyset[2]) - 1]);
        const id = Number(args[Number(deadlineDescKeyset[3]) - 1]);
        assert.equal(k1, k2, "keyset key parameters must match");
        result = result.filter((r) => r.deadline < k1 || (r.deadline === k2 && r.id < id));
      }

      // Simple id_desc predicate (ensure we don't match the `AND id < $n` inside composite keyset)
      if (!updatedKeyset && !deadlineAscKeyset && !deadlineDescKeyset) {
        const idDescMatch = whereSql.match(/(?:^|AND\s+)id < \$(\d+)/);
        if (idDescMatch) {
          const cursorId = Number(args[Number(idDescMatch[1]) - 1]);
          result = result.filter((r) => r.id < cursorId);
        }
      }
    }

    // Apply ORDER BY
    if (trimmed.includes("ORDER BY updated_at DESC, id DESC")) {
      result.sort((a, b) => (b.updated_at - a.updated_at) || (b.id - a.id));
    } else if (trimmed.includes("ORDER BY deadline ASC, id DESC")) {
      result.sort((a, b) => (a.deadline - b.deadline) || (b.id - a.id));
    } else if (trimmed.includes("ORDER BY deadline DESC, id DESC")) {
      result.sort((a, b) => (b.deadline - a.deadline) || (b.id - a.id));
    } else if (trimmed.includes("ORDER BY id DESC")) {
      result.sort((a, b) => b.id - a.id);
    }

    // Apply LIMIT
    const limitMatch = trimmed.match(/LIMIT \$(\d+)/);
    if (limitMatch) {
      const limit = Number(args[Number(limitMatch[1]) - 1]);
      result = result.slice(0, limit);
    }

    return { rows: result.map((r) => ({ ...r })) };
  };

  const pool = {
    query: (sql: string, args: unknown[] = []) => runQuery(sql, args),
    connect: async () => ({
      query: (sql: string, args: unknown[] = []) => runQuery(sql, args),
      release: () => {},
    }),
  };

  process.env.DATABASE_URL = "postgres://fake/mimir";
  const g = globalThis as unknown as Record<string, unknown>;
  g.__mimirDbPool = pool;
  g.__mimirDbReady = Promise.resolve(pool);

  return { recorded };
}

function expectedOrderFor(rows: ClaimRow[], orderBy: ClaimOrderBy): number[] {
  const copy = [...rows];
  switch (orderBy) {
    case "updated_desc":
      copy.sort((a, b) => (b.updated_at - a.updated_at) || (b.id - a.id));
      break;
    case "deadline_asc":
      copy.sort((a, b) => (a.deadline - b.deadline) || (b.id - a.id));
      break;
    case "deadline_desc":
      copy.sort((a, b) => (b.deadline - a.deadline) || (b.id - a.id));
      break;
    case "id_desc":
    default:
      copy.sort((a, b) => b.id - a.id);
      break;
  }
  return copy.map((r) => r.id);
}

// ---------------------------------------------------------------------------
// 1. Cursor encoding / decoding unit tests
// ---------------------------------------------------------------------------

test("decodeCursor: encodes and decodes keyset { key, id } for every sort", () => {
  const cases: Array<{ filters: CursorFilters; position: ClaimKeysetCursor }> = [
    { filters: { sort: "newest" }, position: { key: 42, id: 42 } },
    { filters: { sort: "id_desc" }, position: { key: 42, id: 42 } },
    { filters: { sort: "updated", category: "sports" }, position: { key: 1_700_000_005_000, id: 12 } },
    { filters: { sort: "updated_desc" }, position: { key: 0, id: 6 } },
    { filters: { sort: "expiring", states: ["open", "active"] }, position: { key: 1_800_000_000, id: 5 } },
    { filters: { sort: "deadline_asc" }, position: { key: 0, id: 1 } },
    { filters: { sort: "deadline_desc" }, position: { key: 1_800_005_000, id: 9 } },
  ];

  for (const { filters, position } of cases) {
    const token = encodeCursor(position, filters);
    const decoded = decodeCursor(token, filters);
    assert.equal(decoded.kind, "ok", `expected ok for sort=${filters.sort}`);
    assert.deepEqual(decoded.cursor, position);
  }
});

test("decodeCursor: legacy bare integer cursor is valid for id_desc/newest only", () => {
  // Valid legacy sorts
  for (const sort of [undefined, "newest", "id_desc"]) {
    const decoded = decodeCursor("42", { sort });
    assert.equal(decoded.kind, "ok", `expected legacy cursor ok for sort=${String(sort)}`);
    assert.deepEqual(decoded.cursor, { key: 42, id: 42 });
  }

  // Rejected on non-id_desc sorts
  for (const sort of ["updated", "updated_desc", "expiring", "deadline_asc", "deadline_desc"]) {
    const decoded = decodeCursor("42", { sort });
    assert.equal(decoded.kind, "error", `expected legacy cursor rejected for sort=${sort}`);
    assert.equal(decoded.error.status, 400);
    assert.equal(decoded.error.body.error.code, "invalid_cursor");
  }
});

test("decodeCursor: rejects cross-sort replay, filter drift, and invalid positions", () => {
  const updatedToken = encodeCursor({ key: 5000, id: 3 }, { sort: "updated", category: "sports" });

  // Different sort
  const wrongSort = decodeCursor(updatedToken, { sort: "expiring", category: "sports" });
  assert.equal(wrongSort.kind, "error");
  assert.equal(wrongSort.error.body.error.code, "invalid_cursor");

  // Different category
  const wrongFilter = decodeCursor(updatedToken, { sort: "updated", category: "crypto" });
  assert.equal(wrongFilter.kind, "error");
  assert.equal(wrongFilter.error.body.error.code, "invalid_cursor");

  // Tampered/inconsistent id_desc token where key !== id
  const mismatchedIdDesc = encodeCursor({ key: 99, id: 42 }, { sort: "newest" });
  const badIdDesc = decodeCursor(mismatchedIdDesc, { sort: "newest" });
  assert.equal(badIdDesc.kind, "error");
  assert.equal(badIdDesc.error.body.error.code, "invalid_cursor");

  // Negative key or zero id
  const negKey = encodeCursor({ key: -1, id: 5 }, { sort: "updated" });
  assert.equal(decodeCursor(negKey, { sort: "updated" }).kind, "error");
  const zeroId = encodeCursor({ key: 5000, id: 0 }, { sort: "updated" });
  assert.equal(decodeCursor(zeroId, { sort: "updated" }).kind, "error");
});

// ---------------------------------------------------------------------------
// 2. getClaimsByFilter keyset SQL & full-walk completeness across all 4 sorts
// ---------------------------------------------------------------------------

test("getClaimsByFilter: rejects bare integer cursor on updated_desc, deadline_asc, deadline_desc", async () => {
  installInMemoryClaimsPool(DATASET);

  for (const orderBy of ["updated_desc", "deadline_asc", "deadline_desc"] as const) {
    await assert.rejects(
      () => getClaimsByFilter({ visibility: "public", orderBy, cursor: 5, limit: 2 }),
      /Legacy integer cursor is only supported for id_desc/,
    );
  }

  // Bare integer cursor still works for id_desc
  const idDescRows = await getClaimsByFilter({
    visibility: "public",
    orderBy: "id_desc",
    cursor: 5,
    limit: 10,
  });
  assert.deepEqual(
    idDescRows.map((r) => r.id),
    [4, 3, 2, 1],
  );
});

test("getClaimsByFilter: emits matching SQL keyset predicates for every orderBy", async () => {
  const { recorded } = installInMemoryClaimsPool(DATASET);

  await getClaimsByFilter({
    visibility: "public",
    orderBy: "updated_desc",
    cursor: { key: 5000, id: 2 },
    limit: 3,
  });
  const updatedQuery = recorded[recorded.length - 1];
  assert.ok(
    updatedQuery.sql.includes("(updated_at < $2 OR (updated_at = $3 AND id < $4))"),
    `unexpected updated_desc SQL: ${updatedQuery.sql}`,
  );
  assert.ok(updatedQuery.sql.includes("ORDER BY updated_at DESC, id DESC"));
  assert.deepEqual(updatedQuery.args, ["public", 5000, 5000, 2, 3]);

  await getClaimsByFilter({
    visibility: "public",
    orderBy: "deadline_asc",
    cursor: { key: 1000, id: 4 },
    limit: 3,
  });
  const deadlineAscQuery = recorded[recorded.length - 1];
  assert.ok(
    deadlineAscQuery.sql.includes("(deadline > $2 OR (deadline = $3 AND id < $4))"),
    `unexpected deadline_asc SQL: ${deadlineAscQuery.sql}`,
  );
  assert.ok(deadlineAscQuery.sql.includes("ORDER BY deadline ASC, id DESC"));
  assert.deepEqual(deadlineAscQuery.args, ["public", 1000, 1000, 4, 3]);

  await getClaimsByFilter({
    visibility: "public",
    orderBy: "deadline_desc",
    cursor: { key: 2000, id: 7 },
    limit: 3,
  });
  const deadlineDescQuery = recorded[recorded.length - 1];
  assert.ok(
    deadlineDescQuery.sql.includes("(deadline < $2 OR (deadline = $3 AND id < $4))"),
    `unexpected deadline_desc SQL: ${deadlineDescQuery.sql}`,
  );
  assert.ok(deadlineDescQuery.sql.includes("ORDER BY deadline DESC, id DESC"));
  assert.deepEqual(deadlineDescQuery.args, ["public", 2000, 2000, 7, 3]);
});

test("getClaimsByFilter: walking every orderBy to completion returns every public market exactly once (including equal sort keys)", async () => {
  installInMemoryClaimsPool(DATASET);

  const sorts: ClaimOrderBy[] = ["id_desc", "updated_desc", "deadline_asc", "deadline_desc"];
  const pageSizes = [1, 2, 3, 4];

  for (const orderBy of sorts) {
    const expectedIds = expectedOrderFor(PUBLIC_DATASET, orderBy);

    for (const limit of pageSizes) {
      const seenIds: number[] = [];
      let cursor: ClaimKeysetCursor | undefined = undefined;
      let pages = 0;

      while (true) {
        pages += 1;
        assert.ok(pages <= PUBLIC_DATASET.length + 2, `pagination loop did not terminate for ${orderBy}`);

        const rows = await getClaimsByFilter({
          visibility: "public",
          orderBy,
          cursor,
          limit: limit + 1,
        });

        const hasMore = rows.length > limit;
        const page = hasMore ? rows.slice(0, limit) : rows;
        seenIds.push(...page.map((r) => r.id));

        if (!hasMore) {
          break;
        }
        cursor = extractClaimCursorPosition(page[page.length - 1], orderBy);
      }

      assert.deepEqual(
        seenIds,
        expectedIds,
        `orderBy=${orderBy} limit=${limit} must return every public market once in exact order`,
      );
      assert.equal(new Set(seenIds).size, PUBLIC_DATASET.length);
    }
  }
});

// ---------------------------------------------------------------------------
// 3. End-to-end GET /api/vs pagination walk and boundary cases
// ---------------------------------------------------------------------------

test("GET /api/vs: walking newest, updated, and expiring returns every public market once with bound keyset cursors", async () => {
  installInMemoryClaimsPool(DATASET);

  const routeSorts: Array<{ sort: "newest" | "updated" | "expiring"; orderBy: ClaimOrderBy }> = [
    { sort: "newest", orderBy: "id_desc" },
    { sort: "updated", orderBy: "updated_desc" },
    { sort: "expiring", orderBy: "deadline_asc" },
  ];

  for (const { sort, orderBy } of routeSorts) {
    const expectedIds = expectedOrderFor(PUBLIC_DATASET, orderBy);
    const seenIds: number[] = [];
    let nextCursor: string | null = null;
    let pages = 0;

    while (true) {
      pages += 1;
      assert.ok(pages <= PUBLIC_DATASET.length + 2, `GET /api/vs loop did not terminate for sort=${sort}`);

      const params = new URLSearchParams({ sort, limit: "2" });
      if (nextCursor) {
        params.set("cursor", nextCursor);
      }
      const response = await GET(new Request(`https://mimir.local/api/vs?${params.toString()}`));
      assert.equal(response.status, 200, `expected 200 for sort=${sort} page=${pages}`);

      const body = (await response.json()) as {
        items: Array<{ id: number }>;
        count: number;
        nextCursor: string | null;
      };
      assert.equal(body.count, body.items.length);
      seenIds.push(...body.items.map((item) => item.id));

      if (body.nextCursor === null) {
        break;
      }
      assert.equal(typeof body.nextCursor, "string");
      assert.notEqual(body.nextCursor, nextCursor, "cursor must advance on each page");
      nextCursor = body.nextCursor;
    }

    assert.deepEqual(
      seenIds,
      expectedIds,
      `GET /api/vs?sort=${sort} must visit every public market exactly once in exact order`,
    );
  }
});

test("GET /api/vs: accepts legacy integer cursor for newest, rejects for updated/expiring and cross-sort replay", async () => {
  installInMemoryClaimsPool(DATASET);

  // Legacy integer cursor works for newest (and default omitted sort)
  const newestLegacy = await GET(new Request("https://mimir.local/api/vs?sort=newest&cursor=5&limit=2"));
  assert.equal(newestLegacy.status, 200);
  const newestBody = (await newestLegacy.json()) as { items: Array<{ id: number }>; nextCursor: string | null };
  assert.deepEqual(newestBody.items.map((i) => i.id), [4, 3]);
  assert.ok(typeof newestBody.nextCursor === "string" && newestBody.nextCursor.length > 0);

  // Legacy integer cursor rejected on updated and expiring
  for (const sort of ["updated", "expiring"]) {
    const res = await GET(new Request(`https://mimir.local/api/vs?sort=${sort}&cursor=5&limit=2`));
    assert.equal(res.status, 400, `expected 400 for legacy integer cursor on sort=${sort}`);
    const errBody = (await res.json()) as { error: { code: string } };
    assert.equal(errBody.error.code, "invalid_cursor");
  }

  // Bound cursor from updated cannot be replayed on expiring
  const page1 = await GET(new Request("https://mimir.local/api/vs?sort=updated&limit=2"));
  assert.equal(page1.status, 200);
  const page1Body = (await page1.json()) as { nextCursor: string };
  assert.ok(page1Body.nextCursor);

  const replay = await GET(
    new Request(`https://mimir.local/api/vs?sort=expiring&limit=2&cursor=${encodeURIComponent(page1Body.nextCursor)}`),
  );
  assert.equal(replay.status, 400);
  const replayBody = (await replay.json()) as { error: { code: string } };
  assert.equal(replayBody.error.code, "invalid_cursor");
});
