/**
 * Parse and validate the query params that pre-fill a
 * challenge ticket from the pending-mirror list (#1181).
 *
 * The PendingMirrors table links each row to the VS detail page
 * with `side` and `amount` query params. Those params are user
 * controlled (anyone can edit the URL), so the ticket must treat them
 * as untrusted input: a bad side is dropped, amounts are parsed strictly
 * as exact 7-decimal USDC atomic units (rejecting exponent notation and
 * more than seven fraction digits), and clamped in atomic `bigint` units
 * to the subscription's per-market cap so a link cannot pre-fill a
 * stake larger than the user agreed to when they followed the basket.
 *
 * ADR-0008 requires every stake to be user-signed, so this only pre-fills
 * the form — it never submits or signs anything.
 */

import { formatAtomicUsdc, parseUsdcAtomic, USDC_UNIT } from "./usdc";

export type ChallengeSide = "yes" | "no";

export interface MirrorPrefill {
  /** The side to pre-select, if valid. */
  side?: ChallengeSide;
  /** The amount to pre-fill in display USDC, derived from `amountAtomic`. */
  amount?: number;
  /** Exact clamped amount in 7-decimal atomic USDC units. */
  amountAtomic?: bigint;
  /** Exact 7-decimal display string (no float rounding). */
  amountFormatted?: string;
}

export interface MirrorPrefillInput {
  side?: string | null;
  amount?: string | number | bigint | null;
}

/**
 * The maximum amount a mirror link may pre-fill.
 *
 * This is the subscriber's per-market cap for the basket. When it is
 * unknown or non-positive we fall back to the queue's default (2 USDC),
 * matching `pendingMirrorsFor`.
 */
export const DEFAULT_PER_MARKET_USDC = 2;

/** Default per-market cap in exact 7-decimal atomic USDC units (2 USDC). */
export const DEFAULT_PER_MARKET_ATOMIC = BigInt(DEFAULT_PER_MARKET_USDC) * USDC_UNIT;

/** Minimum pre-fillable amount in atomic 7-decimal USDC units (0.01 USDC). */
export const MIN_MIRROR_PREFILL_ATOMIC = 100_000n;

const STRICT_USDC_DECIMAL_RE = /^\d+(?:\.\d{1,7})?$/;

function normalizeSide(raw: unknown): ChallengeSide | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim().toLowerCase();
  if (value === "yes" || value === "true" || value === "1") return "yes";
  if (value === "no" || value === "false" || value === "0") return "no";
  return undefined;
}

/**
 * Strictly parse a mirror USDC amount into 7-decimal atomic units.
 *
 * - Rejects exponent notation (`1e5`, `1E-2`), hex/octal literals, signs,
 *   trailing/leading dots, non-finite numbers, and more than 7 fractional digits.
 * - Accepts `bigint` values directly as atomic units (non-negative).
 */
export function parseMirrorAmountAtomic(raw: unknown): bigint | undefined {
  if (typeof raw === "bigint") {
    return raw >= 0n ? raw : undefined;
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return undefined;
    const text = String(raw);
    if (!STRICT_USDC_DECIMAL_RE.test(text)) return undefined;
    return parseUsdcAtomic(text);
  }
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!STRICT_USDC_DECIMAL_RE.test(trimmed)) return undefined;
  try {
    return parseUsdcAtomic(trimmed);
  } catch {
    return undefined;
  }
}

/**
 * Resolve the effective per-market cap in exact 7-decimal atomic USDC units.
 * Falls back to {@link DEFAULT_PER_MARKET_ATOMIC} on invalid or non-positive input.
 */
export function resolvePerMarketCapAtomic(raw: unknown): bigint {
  const parsed = parseMirrorAmountAtomic(raw);
  if (parsed === undefined || parsed <= 0n) return DEFAULT_PER_MARKET_ATOMIC;
  return parsed;
}

/**
 * Resolve the effective per-market cap from a subscription value (display USDC).
 */
export function resolvePerMarketCap(raw: unknown): number {
  return Number(formatAtomicUsdc(resolvePerMarketCapAtomic(raw)));
}

/**
 * Build the VS challenge prefill URL for a pending mirror item without
 * truncating its 7-decimal atomic amount.
 */
export function buildMirrorPrefillHref(item: {
  claimId: number;
  side?: string;
  mirrorAmountAtomic: string | bigint;
}): string {
  const side = normalizeSide(item.side) ?? "yes";
  const amount = formatAtomicUsdc(item.mirrorAmountAtomic);
  return `/vs/${item.claimId}?side=${encodeURIComponent(side)}&amount=${encodeURIComponent(amount)}`;
}

/**
 * Parse the `side` and `amount` query params into a safe prefill.
 *
 * - Invalid side values are dropped.
 * - Invalid, exponent-form, >7-decimal, or non-positive amounts are dropped.
 * - Amounts are clamped in exact atomic `bigint` units to the per-market cap.
 * - Amounts below the minimum stake (0.01 USDC) are dropped.
 */
export function parseMirrorPrefill(
  input: MirrorPrefillInput,
  perMarketCap: unknown = DEFAULT_PER_MARKET_USDC,
): MirrorPrefill {
  const result: MirrorPrefill = {};

  const side = normalizeSide(input.side);
  if (side) result.side = side;

  const capAtomic = resolvePerMarketCapAtomic(perMarketCap);
  const amountAtomic = parseMirrorAmountAtomic(input.amount);
  if (amountAtomic !== undefined && amountAtomic > 0n) {
    const clampedAtomic = amountAtomic < capAtomic ? amountAtomic : capAtomic;
    if (clampedAtomic >= MIN_MIRROR_PREFILL_ATOMIC) {
      const formatted = formatAtomicUsdc(clampedAtomic);
      result.amountAtomic = clampedAtomic;
      result.amountFormatted = formatted;
      result.amount = Number(formatted);
    }
  }

  return result;
}
