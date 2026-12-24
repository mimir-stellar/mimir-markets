/**
 * Short-lived HMAC-signed stream tokens for private VS event streams.
 *
 * Browser `EventSource` cannot send custom HTTP headers, so private claims
 * exchange their long-lived invite key via `POST /api/vs/[id]/events` (header
 * or JSON body) for a short-lived token passed to `GET /api/vs/[id]/events?token=...`.
 *
 * Security properties:
 * - The raw invite key is never embedded in the token, URL, logs, or referrers.
 * - Tokens are strictly bound to a single `vsId` (claim_mismatch -> 403).
 * - Tokens expire quickly (`VS_STREAM_TOKEN_TTL_MS`, default 60s; expired -> 401).
 * - Signatures are verified with `timingSafeEqual` over HMAC-SHA256.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { assertStrongSecret } from "@/lib/ops/secrets";

/**
 * Default stream token lifetime in milliseconds.
 * Comfortably covers `SSE_MAX_DURATION_MS` (45s) plus initial handshake while
 * keeping URL-borne tokens short-lived.
 */
export const VS_STREAM_TOKEN_TTL_MS = 60_000;

export const VS_STREAM_TOKEN_VERSION = 1;

const BASE64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;
const HMAC_SHA256_B64URL_LEN = 43;

export interface VsStreamTokenClaims {
  vsId: number;
  iat: number;
  exp: number;
  jti: string;
}

export interface IssuedVsStreamToken {
  token: string;
  expiresAt: number;
  ttlMs: number;
}

export type VsStreamTokenFailureReason =
  | "malformed"
  | "invalid_signature"
  | "expired"
  | "claim_mismatch";

export type VsStreamTokenVerification =
  | { ok: true; claims: VsStreamTokenClaims }
  | { ok: false; reason: VsStreamTokenFailureReason };

export interface VsStreamTokenOptions {
  /** Override current timestamp (ms epoch) for deterministic tests. */
  nowMs?: number;
  /** Override signing secret for deterministic tests. */
  secret?: string | Buffer;
  /** Override environment map (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
}

export interface IssueVsStreamTokenOptions extends VsStreamTokenOptions {
  /** Override token lifetime in ms (defaults to `VS_STREAM_TOKEN_TTL_MS`). */
  ttlMs?: number;
}

let ephemeralDevSecret: Buffer | null = null;

function resolveSigningKey(options: VsStreamTokenOptions = {}): Buffer {
  if (options.secret !== undefined) {
    return Buffer.isBuffer(options.secret)
      ? options.secret
      : Buffer.from(options.secret, "utf8");
  }

  const env = options.env ?? process.env;
  const dedicated = env.VS_STREAM_TOKEN_SECRET?.trim();
  if (dedicated) {
    assertStrongSecret("VS_STREAM_TOKEN_SECRET", dedicated, { env });
    return Buffer.from(dedicated, "utf8");
  }

  const passSecret = env.PASS_SECRET?.trim();
  if (passSecret) {
    assertStrongSecret("PASS_SECRET", passSecret, { env });
    // Domain-separate from council passes so the two token classes cannot collide.
    return createHmac("sha256", passSecret)
      .update("mimir:vs-stream-token:v1")
      .digest();
  }

  if (env.NODE_ENV === "production") {
    assertStrongSecret("VS_STREAM_TOKEN_SECRET", undefined, { env });
  }

  if (!ephemeralDevSecret) {
    ephemeralDevSecret = randomBytes(32);
  }
  return ephemeralDevSecret;
}

function signPayload(payloadB64: string, key: Buffer): string {
  return createHmac("sha256", key).update(payloadB64).digest("base64url");
}

/**
 * Issue a short-lived stream token bound to a single VS claim id.
 * The invite key itself is never stored in the token.
 */
export function issueVsStreamToken(
  vsId: number,
  options: IssueVsStreamTokenOptions = {},
): IssuedVsStreamToken {
  if (!Number.isSafeInteger(vsId) || vsId <= 0) {
    throw new RangeError("vsId must be a positive safe integer");
  }

  const ttlMs = options.ttlMs ?? VS_STREAM_TOKEN_TTL_MS;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new RangeError("ttlMs must be a positive finite number");
  }

  const nowMs = options.nowMs ?? Date.now();
  const expiresAt = Math.floor(nowMs + ttlMs);
  const key = resolveSigningKey(options);

  const payload = {
    v: VS_STREAM_TOKEN_VERSION,
    id: vsId,
    iat: Math.floor(nowMs),
    exp: expiresAt,
    jti: randomBytes(12).toString("base64url"),
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const mac = signPayload(payloadB64, key);

  return {
    token: `${payloadB64}.${mac}`,
    expiresAt,
    ttlMs,
  };
}

/**
 * Verify a stream token against the requested VS claim id and current clock.
 */
export function verifyVsStreamToken(
  token: string | null | undefined,
  expectedVsId: number,
  options: VsStreamTokenOptions = {},
): VsStreamTokenVerification {
  if (!token || typeof token !== "string") {
    return { ok: false, reason: "malformed" };
  }

  const firstDot = token.indexOf(".");
  const lastDot = token.lastIndexOf(".");
  if (firstDot <= 0 || firstDot !== lastDot) {
    return { ok: false, reason: "malformed" };
  }

  const payloadB64 = token.slice(0, firstDot);
  const mac = token.slice(firstDot + 1);
  if (
    !BASE64URL_SEGMENT_RE.test(payloadB64) ||
    !BASE64URL_SEGMENT_RE.test(mac) ||
    mac.length !== HMAC_SHA256_B64URL_LEN
  ) {
    return { ok: false, reason: "malformed" };
  }

  const key = resolveSigningKey(options);
  const expectedMac = signPayload(payloadB64, key);
  const macBuf = Buffer.from(mac, "utf8");
  const expectedBuf = Buffer.from(expectedMac, "utf8");
  if (macBuf.length !== expectedBuf.length || !timingSafeEqual(macBuf, expectedBuf)) {
    return { ok: false, reason: "invalid_signature" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: "malformed" };
  }

  const record = parsed as Record<string, unknown>;
  const { v, id, iat, exp, jti } = record;
  if (
    v !== VS_STREAM_TOKEN_VERSION ||
    typeof id !== "number" ||
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    typeof iat !== "number" ||
    !Number.isFinite(iat) ||
    typeof exp !== "number" ||
    !Number.isFinite(exp) ||
    typeof jti !== "string" ||
    jti.length === 0
  ) {
    return { ok: false, reason: "malformed" };
  }

  if (id !== expectedVsId) {
    return { ok: false, reason: "claim_mismatch" };
  }

  const nowMs = options.nowMs ?? Date.now();
  if (nowMs >= exp) {
    return { ok: false, reason: "expired" };
  }

  return {
    ok: true,
    claims: {
      vsId: id,
      iat,
      exp,
      jti,
    },
  };
}
