import assert from "node:assert/strict";
import test from "node:test";
import { StrKey } from "@stellar/stellar-sdk";

import {
  getExplorerAccountUrl,
  getExplorerAddressUrl,
  isAccountAddress,
} from "../../lib/stellar";

// ── Fixtures ────────────────────────────────────────────────────────────────

const randomBytes = (len: number): Buffer => {
  const buf = Buffer.alloc(len);
  crypto.getRandomValues(buf);
  return buf;
};

const baseAccount = StrKey.encodeEd25519PublicKey(randomBytes(32));
const muxedId = Buffer.alloc(8);
muxedId.writeBigUInt64BE(1234n, 0);
const muxedAccount = StrKey.encodeMed25519PublicKey(
  Buffer.concat([randomBytes(32), muxedId]),
);

// Derive the base account that the muxed address maps to.
const muxedRaw = StrKey.decodeMed25519PublicKey(muxedAccount);
const muxedBaseAccount = StrKey.encodeEd25519PublicKey(muxedRaw.subarray(0, -8));

// ── account → link ────────────────────────────────────────────────────────

test("getExplorerAccountUrl builds a link for a plain G… address", () => {
  const url = getExplorerAccountUrl(baseAccount);
  assert.equal(url, `https://stellar.expert/explorer/testnet/account/${baseAccount}`);
});

test("getExplorerAccountUrl builds a link for a 69-char muxed M… address", () => {
  assert.equal(muxedAccount.length, 69);
  assert.ok(StrKey.isValidMed25519PublicKey(muxedAccount));
  const url = getExplorerAccountUrl(muxedAccount);
  assert.equal(
    url,
    `https://stellar.expert/explorer/testnet/account/${muxedBaseAccount}`,
  );
  assert.ok(url.includes(`/account/${muxedBaseAccount}`));
});

test("getExplorerAccountUrl normalises a muxed address to its base G… account", () => {
  const byMuxed = getExplorerAccountUrl(muxedAccount);
  const byBase = getExplorerAccountUrl(muxedBaseAccount);
  assert.equal(byMuxed, byBase);
});

// ── malformed → no link ───────────────────────────────────────────────────

test("getExplorerAccountUrl throws on a malformed muxed address", () => {
  const badMuxed = "M".padEnd(69, "A");
  assert.throws(() => getExplorerAccountUrl(badMuxed));
});

test("getExplorerAccountUrl throws on a garbage string", () => {
  assert.throws(() => getExplorerAccountUrl("not a stellar address"));
});

test("getExplorerAccountUrl throws on an empty string", () => {
  assert.throws(() => getExplorerAccountUrl(""));
});

// ── address dispatch keeps existing behaviour ─────────────────────────────

test("getExplorerAddressUrl still dispatches a C… contract to the contract route", () => {
  const contractId = StrKey.encodeContract(randomBytes(32));
  const url = getExplorerAddressUrl(contractId);
  assert.equal(
    url,
    `https://stellar.expert/explorer/testnet/contract/${contractId}`,
  );
});

test("getExplorerAddressUrl normalises a muxed M… address to the account route", () => {
  const url = getExplorerAddressUrl(muxedAccount);
  assert.equal(
    url,
    `https://stellar.expert/explorer/testnet/account/${muxedBaseAccount}`,
  );
});

// ── isAccountAddress keeps G… only, not M… ────────────────────────────────

test("isAccountAddress is true for G… and false for muxed M…", () => {
  assert.equal(isAccountAddress(baseAccount), true);
  assert.equal(isAccountAddress(muxedAccount), false);
});
