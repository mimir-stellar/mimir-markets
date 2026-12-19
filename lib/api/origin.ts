import { type NextRequest } from "next/server";

/**
 * Extracts and canonicalizes the client IP address from request headers for
 * rate-limit bucketing.
 *
 * Precedence:
 * 1. Platform header (`x-vercel-forwarded-for` / `cf-connecting-ip`)
 * 2. `x-real-ip`
 * 3. First hop of `x-forwarded-for`
 *
 * IPv4 and IPv6 addresses are validated structurally (rejecting malformed
 * hex/colon strings such as `:` or `:::::`, leading-zero IPv4 octets, and zone
 * identifiers) and canonicalized per RFC 5952 (with `::ffff:a.b.c.d` mixed
 * notation for IPv4-mapped IPv6 addresses) so equivalent spellings always map
 * to one rate-limit bucket. Malformed values are ignored and fall through to
 * the next header; returns `undefined` when no valid IP is found.
 */
export function clientIpFrom(headers: Headers): string | undefined {
  const candidates: Array<string | null | undefined> = [
    headers.get("x-vercel-forwarded-for"),
    headers.get("cf-connecting-ip"),
    headers.get("x-real-ip"),
    headers.get("x-forwarded-for")?.split(",")[0],
  ];

  for (const candidate of candidates) {
    const ip = normalizeIp(candidate);
    if (ip) return ip;
  }

  return undefined;
}

const IPV4_OCTET_RE = /^(?:0|[1-9]\d{0,2})$/;
const IPV6_HEXTET_RE = /^[0-9a-fA-F]{1,4}$/;

function parseIpv4Octets(value: string): [number, number, number, number] | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!IPV4_OCTET_RE.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    octets.push(n);
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}

function parseIpv6Segments(rawSegments: string[], allowTrailingIpv4: boolean): number[] | null {
  const hextets: number[] = [];
  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i];
    if (seg.includes(".")) {
      if (!allowTrailingIpv4 || i !== rawSegments.length - 1) return null;
      const octets = parseIpv4Octets(seg);
      if (!octets) return null;
      hextets.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      continue;
    }
    if (!IPV6_HEXTET_RE.test(seg)) return null;
    hextets.push(Number.parseInt(seg, 16));
  }
  return hextets;
}

function parseIpv6Hextets(value: string): number[] | null {
  if (!value.includes(":")) return null;
  if (value.includes("%") || value.includes("[") || value.includes("]")) return null;

  const halves = value.split("::");
  if (halves.length > 2) return null;

  if (halves.length === 1) {
    const segments = halves[0].split(":");
    const hextets = parseIpv6Segments(segments, true);
    if (!hextets || hextets.length !== 8) return null;
    return hextets;
  }

  const [leftRaw, rightRaw] = halves;
  // Reject triple-colon or leading/trailing single colons around `::`.
  if (leftRaw.startsWith(":") || leftRaw.endsWith(":")) return null;
  if (rightRaw.startsWith(":") || rightRaw.endsWith(":")) return null;

  const leftSegments = leftRaw === "" ? [] : leftRaw.split(":");
  const rightSegments = rightRaw === "" ? [] : rightRaw.split(":");

  // Embedded IPv4 is only valid as the final segment (so never in `left`).
  const left = parseIpv6Segments(leftSegments, false);
  const right = parseIpv6Segments(rightSegments, true);
  if (!left || !right) return null;

  const explicitCount = left.length + right.length;
  // `::` must compress at least one 16-bit zero group.
  if (explicitCount >= 8) return null;

  const zeros = new Array<number>(8 - explicitCount).fill(0);
  return [...left, ...zeros, ...right];
}

function formatCanonicalIpv6(hextets: number[]): string {
  // RFC 5952 §5: IPv4-mapped IPv6 (`::ffff:0:0/96`) uses mixed dotted-quad form
  // so `::ffff:192.0.2.1` and `0:0:0:0:0:ffff:c000:0201` share one bucket key.
  if (
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0xffff
  ) {
    const a = hextets[6] >> 8;
    const b = hextets[6] & 0xff;
    const c = hextets[7] >> 8;
    const d = hextets[7] & 0xff;
    return `::ffff:${a}.${b}.${c}.${d}`;
  }

  // RFC 5952 §4.2: compress the longest run of >= 2 consecutive zero groups
  // (ties broken by the leftmost run). Never compress a single zero group.
  let bestStart = -1;
  let bestLen = 0;
  let runStart = -1;
  for (let i = 0; i <= 8; i++) {
    if (i < 8 && hextets[i] === 0) {
      if (runStart === -1) runStart = i;
    } else if (runStart !== -1) {
      const runLen = i - runStart;
      if (runLen >= 2 && runLen > bestLen) {
        bestStart = runStart;
        bestLen = runLen;
      }
      runStart = -1;
    }
  }

  if (bestStart === -1) {
    return hextets.map((h) => h.toString(16)).join(":");
  }

  const left = hextets
    .slice(0, bestStart)
    .map((h) => h.toString(16))
    .join(":");
  const right = hextets
    .slice(bestStart + bestLen)
    .map((h) => h.toString(16))
    .join(":");
  return `${left}::${right}`;
}

/**
 * Structurally validate and canonicalize a candidate IPv4 or IPv6 address.
 * Returns `undefined` for malformed inputs so garbage never becomes a bucket key.
 */
export function normalizeIp(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 45) return undefined;

  if (!trimmed.includes(":")) {
    const octets = parseIpv4Octets(trimmed);
    return octets ? `${octets[0]}.${octets[1]}.${octets[2]}.${octets[3]}` : undefined;
  }

  const hextets = parseIpv6Hextets(trimmed);
  return hextets ? formatCanonicalIpv6(hextets) : undefined;
}

/**
 * Validates the origin of a browser request to prevent Cross-Site Request Forgery (CSRF).
 * 
 * Mimir's API routes are consumed by both browsers and autonomous agents.
 * Browser requests must be protected from CSRF by ensuring the Origin or Referer
 * exactly matches the host they are targeting.
 * 
 * @returns true if the origin is safe, false if it is a suspected CSRF.
 */
export function verifyBrowserOrigin(req: NextRequest): boolean {
  // Public reads don't mutate state, so CSRF is less of a concern,
  // but if this is called, it assumes the route wants to mutate.
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
    return true;
  }

  const origin = req.headers.get("origin") ?? req.headers.get("referer");
  if (!origin) {
    // Browsers always send Origin on cross-origin POST requests.
    // If it's completely missing, it might be an agent or a very strict privacy extension.
    // But for browser-origin policy on mutating API routes, we require it unless it's a signed action.
    // We handle the "signed action" exemption at the policy layer.
    return false;
  }

  try {
    const originUrl = new URL(origin);
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    
    if (!host) return false;
    
    // Exact match on the hostname
    return originUrl.host === host;
  } catch {
    return false; // Malformed origin
  }
}
