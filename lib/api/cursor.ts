/**
 * Public feed cursors bound to the normalized query (#1057, #1154).
 *
 * A cursor issued for one sort/filter selection cannot be replayed against
 * another. Each bound cursor encodes the active sort key and claim id as a
 * keyset position (`{ key, id }`). Bare positive integers are accepted as
 * legacy cursors for `id_desc` (`newest`) only. The binding is integrity, not
 * authorization: a forged cursor can only name a feed position.
 */
import { apiError, type ApiErrorResult } from "@/lib/api/errors";
import { bindCursor, verifyCursor } from "@/lib/api/schema";
import type { ClaimKeysetCursor } from "@/lib/db";

export interface CursorFilters {
  category?: string;
  states?: string[];
  creator?: string;
  sort?: string;
}

function cursorSecret(): string {
  return process.env.CURSOR_HMAC_SECRET?.trim() || "mimir-public-cursor-v1";
}

function isIdDescSort(sort: string | undefined): boolean {
  return !sort || sort === "newest" || sort === "id_desc";
}

function cursorQuery(filters: CursorFilters) {
  return {
    sort: filters.sort,
    filters: {
      category: filters.category,
      states: filters.states?.join(","),
      creator: filters.creator,
    },
  };
}

export function encodeCursor(position: { key: string | number; id: string | number }, filters: CursorFilters): string {
  return bindCursor({ key: position.key, id: String(position.id) }, cursorQuery(filters), cursorSecret());
}

export type DecodedCursor =
  | { kind: "ok"; cursor?: ClaimKeysetCursor }
  | { kind: "error"; error: ApiErrorResult };

const invalidPosition = (): DecodedCursor => ({
  kind: "error",
  error: apiError("invalid_cursor", "pagination cursor position is invalid"),
});

function parseNonNegativeSafeInt(value: string | number): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function decodeCursor(cursor: string | null | undefined, filters: CursorFilters): DecodedCursor {
  if (!cursor) return { kind: "ok" };
  const idDesc = isIdDescSort(filters.sort);
  if (/^\d+$/.test(cursor)) {
    if (!idDesc) {
      return {
        kind: "error",
        error: apiError("invalid_cursor", "legacy integer cursors are only supported for id_desc (newest) sort"),
      };
    }
    const value = Number(cursor);
    return Number.isSafeInteger(value) && value > 0
      ? { kind: "ok", cursor: { key: value, id: value } }
      : invalidPosition();
  }
  const verdict = verifyCursor(cursor, cursorQuery(filters), cursorSecret());
  if (!verdict.ok) {
    return {
      kind: "error",
      error: apiError("invalid_cursor", "pagination cursor is malformed or bound to a different request"),
    };
  }
  const id = parseNonNegativeSafeInt(verdict.payload.i);
  const key = parseNonNegativeSafeInt(verdict.payload.k);
  if (id === null || id <= 0 || key === null) {
    return invalidPosition();
  }
  if (idDesc && (key <= 0 || key !== id)) {
    return invalidPosition();
  }
  return { kind: "ok", cursor: { key, id } };
}
