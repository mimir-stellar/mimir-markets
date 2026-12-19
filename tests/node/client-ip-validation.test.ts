/**
 * Focused automated coverage for structural IPv6/IPv4 validation and
 * canonicalization in `clientIpFrom` / `normalizeIp` (#1217).
 *
 * Covers:
 *   1. Rejection of hex-and-colon strings that previously bypassed the regex
 *      (`:`, `:::`, `:::::`, `::1::2`, >4-digit groups, wrong group counts,
 *      zone IDs, brackets/ports, malformed embedded IPv4, leading-zero IPv4).
 *   2. RFC 5952 canonicalization of compressed, expanded, mixed-case, and
 *      IPv4-mapped IPv6 addresses (`::ffff:192.0.2.1` vs `0:0:0:0:0:ffff:c000:0201`).
 *   3. Header precedence and fallback when higher-precedence headers carry
 *      malformed values.
 *   4. Integration with `lib/api/rate-limit.ts::consume` proving equivalent
 *      IPv6 spellings share a single rate-limit bucket.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { clientIpFrom, normalizeIp } from "../../lib/api/origin";
import { consume, resetRateLimits, type LimitRule } from "../../lib/api/rate-limit";

test("normalizeIp: rejects malformed IPv6 hex-and-colon strings and boundary abuses", () => {
  const malformed = [
    "",
    "   ",
    ":",
    ":::",
    ":::::",
    "::::::::",
    ":1",
    "1:",
    "::1:",
    ":2001:db8::1",
    "2001:db8::1::2",
    "::1::",
    "1:2:3:4:5:6:7",
    "1:2:3:4:5:6:7:8:9",
    "1:2:3:4:5:6:7:8::",
    "1:2:3:4::5:6:7:8",
    "12345::1",
    "2001:0db80::1",
    "2001:db8::gggg",
    "fe80::1%eth0",
    "[2001:db8::1]",
    "[2001:db8::1]:443",
    "::ffff:999.0.0.1",
    "::ffff:192.0.2",
    "::ffff:192.0.2.1.5",
    "::ffff:01.2.3.4",
    "192.0.2.1::1",
    "::ffff:192.0.2.1:1",
    "1:2:3:4:5:6:7:192.0.2.1", // 9 hextets total
    "256.0.0.1",
    "192.168.001.1",
    "01.2.3.4",
    "192.0.2.1:8080",
    "0000:0000:0000:0000:0000:0000:0000:0000:0000:0000", // > 45 chars
  ];

  for (const raw of malformed) {
    assert.equal(normalizeIp(raw), undefined, `expected ${JSON.stringify(raw)} to be rejected`);
  }
});

test("normalizeIp: accepts valid IPv4 addresses and strips whitespace", () => {
  assert.equal(normalizeIp("192.0.2.1"), "192.0.2.1");
  assert.equal(normalizeIp("  0.0.0.0  "), "0.0.0.0");
  assert.equal(normalizeIp("255.255.255.255"), "255.255.255.255");
  assert.equal(normalizeIp("10.0.0.1"), "10.0.0.1");
});

test("normalizeIp: canonicalizes compressed, expanded, and mixed-case IPv6 per RFC 5952", () => {
  const cases: Array<[string, string]> = [
    ["0:0:0:0:0:0:0:0", "::"],
    ["::", "::"],
    ["0000:0000:0000:0000:0000:0000:0000:0001", "::1"],
    ["::1", "::1"],
    ["::0001", "::1"],
    ["2001:0DB8:0000:0000:0000:0000:0000:0001", "2001:db8::1"],
    ["2001:db8::0:1", "2001:db8::1"],
    ["2001:DB8::1", "2001:db8::1"],
    // Single zero group MUST NOT be compressed (RFC 5952 §4.2.2)
    ["2001:db8:0:1:1:1:1:1", "2001:db8:0:1:1:1:1:1"],
    ["2001:db8::1:1:1:1:1", "2001:db8:0:1:1:1:1:1"],
    // Longest zero run wins; tie chooses leftmost (RFC 5952 §4.2.3)
    ["2001:db8:0:0:1:0:0:0", "2001:db8:0:0:1::"],
    ["2001:db8:0:0:1:0:0:1", "2001:db8::1:0:0:1"],
    // Trailing compression
    ["fe80:0000:0000:0000::", "fe80::"],
    ["FE80:0:0:0:0:0:0:0", "fe80::"],
    // Full 8 non-zero groups
    ["2001:0db8:85a3:0001:0002:8a2e:0370:7334", "2001:db8:85a3:1:2:8a2e:370:7334"],
    // Embedded IPv4 in non-mapped prefix (e.g. NAT64 64:ff9b::/96)
    ["64:ff9b::192.0.2.33", "64:ff9b::c000:221"],
  ];

  for (const [input, expected] of cases) {
    assert.equal(normalizeIp(input), expected, `normalizeIp(${JSON.stringify(input)})`);
  }
});

test("normalizeIp: canonicalizes IPv4-mapped IPv6 addresses to one ::ffff:a.b.c.d key", () => {
  const equivalent = [
    "::ffff:192.0.2.128",
    "::FFFF:192.0.2.128",
    "0:0:0:0:0:ffff:192.0.2.128",
    "0000:0000:0000:0000:0000:FFFF:192.0.2.128",
    "::ffff:c000:0280",
    "0:0:0:0:0:ffff:c000:280",
    "0000:0000:0000:0000:0000:ffff:c000:0280",
  ];

  for (const input of equivalent) {
    assert.equal(
      normalizeIp(input),
      "::ffff:192.0.2.128",
      `expected ${input} to canonicalize to ::ffff:192.0.2.128`,
    );
  }
});

test("clientIpFrom: ignores malformed higher-precedence headers and falls through to valid IP", () => {
  const headers = new Headers({
    "x-vercel-forwarded-for": ":::::",
    "cf-connecting-ip": ":",
    "x-real-ip": "2001:0DB8:0000:0000:0000:0000:0000:0001",
    "x-forwarded-for": "198.51.100.7, 10.0.0.1",
  });
  assert.equal(clientIpFrom(headers), "2001:db8::1");

  // All malformed -> undefined
  const allBad = new Headers({
    "x-vercel-forwarded-for": ":::::",
    "cf-connecting-ip": "2001:db8::1::2",
    "x-real-ip": "fe80::1%eth0",
    "x-forwarded-for": "12345::1, 203.0.113.5",
  });
  assert.equal(clientIpFrom(allBad), undefined);

  // Valid first hop of x-forwarded-for with IPv4-mapped IPv6
  const xff = new Headers({
    "x-forwarded-for": "0:0:0:0:0:FFFF:192.0.2.1, 10.0.0.1",
  });
  assert.equal(clientIpFrom(xff), "::ffff:192.0.2.1");
});

test("rate-limit integration: equivalent IPv6 spellings share one ip bucket via clientIpFrom", async () => {
  resetRateLimits();
  const rules: LimitRule[] = [{ dimension: "ip", limit: 2, windowMs: 60_000 }];
  const now = 1_700_000_000_000;

  const h1 = new Headers({ "x-real-ip": "2001:0DB8:0000:0000:0000:0000:0000:0001" });
  const h2 = new Headers({ "x-real-ip": "2001:db8::0001" });
  const h3 = new Headers({ "x-real-ip": "2001:db8::1" });

  assert.equal((await consume({ ip: clientIpFrom(h1) }, rules, now)).allowed, true);
  assert.equal((await consume({ ip: clientIpFrom(h2) }, rules, now)).allowed, true);
  const third = await consume({ ip: clientIpFrom(h3) }, rules, now);
  assert.equal(third.allowed, false);
  assert.equal(third.exceeded, "ip");

  // IPv4-mapped hex vs dotted-quad also share one bucket
  const m1 = new Headers({ "x-real-ip": "::ffff:192.0.2.9" });
  const m2 = new Headers({ "x-real-ip": "0:0:0:0:0:FFFF:c000:0209" });
  const m3 = new Headers({ "x-real-ip": "::FFFF:192.0.2.9" });
  assert.equal((await consume({ ip: clientIpFrom(m1) }, rules, now)).allowed, true);
  assert.equal((await consume({ ip: clientIpFrom(m2) }, rules, now)).allowed, true);
  const mThird = await consume({ ip: clientIpFrom(m3) }, rules, now);
  assert.equal(mThird.allowed, false);
  assert.equal(mThird.exceeded, "ip");
});
