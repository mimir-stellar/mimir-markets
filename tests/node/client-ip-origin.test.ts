import assert from "node:assert/strict";
import test from "node:test";

import { clientIpFrom } from "../../lib/api/origin";

test("clientIpFrom prefers platform header over spoofed x-forwarded-for hop", () => {
  const headers = new Headers({
    "x-forwarded-for": "203.0.113.9, 10.0.0.1",
    "x-vercel-forwarded-for": "198.51.100.7",
  });

  assert.equal(clientIpFrom(headers), "198.51.100.7");
});

test("clientIpFrom falls back to first x-forwarded-for hop when no platform header", () => {
  const headers = new Headers({
    "x-forwarded-for": "203.0.113.9, 10.0.0.1",
    "x-real-ip": "198.51.100.8",
  });

  assert.equal(clientIpFrom(headers), "198.51.100.8");
});
