/**
 * XMTP signer error mapping (`lib/xmtp/signer.ts`).
 *
 * These tests drive the mapping with fixed inputs only: no wallet prompt, no
 * network, no SDK client. They pin the contract the provider relies on — a
 * declined signature and an unsupported wallet stay distinct, an unknown shape
 * degrades to `unknown` without throwing, and missing-account signer creation
 * fails cleanly before it ever asks the wallet to sign.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { IdentifierKind } from "@xmtp/browser-sdk";

import {
  clearXmtpIdentityCache,
  deriveXmtpIdentityFromSignature,
} from "@/lib/xmtp/identity";
import {
  createXmtpSignerForStellarAccount,
  createXmtpSignerFromIdentity,
  toXmtpSignerError,
  XmtpSignerError,
  type XmtpSignerErrorCode,
} from "@/lib/xmtp/signer";

const ACCOUNT_A = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ";

/** A plausible base64 SEP-43 signature; the value only has to be constant. */
const SIGNATURE_A =
  "cnFmMOtmzHrfL7pM8QqPqYaLXvYTMBmM1MP5eAKKQnFRc6dRVX0k3vJcaNaSAcbtnFHOoZ4qUPTe0nqvz5nUAg==";

/* ── toXmtpSignerError: rejection ──────────────────────────────────────────── */

test("toXmtpSignerError maps a declined signature to rejected and keeps the cause", () => {
  const cause = new Error("User rejected the request.");
  const mapped = toXmtpSignerError(cause);

  assert.ok(mapped instanceof XmtpSignerError);
  assert.equal(mapped.name, "XmtpSignerError");
  assert.equal(mapped.code, "rejected");
  assert.equal(
    mapped.message,
    "Signature declined. Chat needs one signature to create your messaging key.",
  );
  assert.equal(mapped.cause, cause);
});

test("toXmtpSignerError recognises every decline wording, including a plain string", () => {
  const declined: unknown[] = [
    new Error("Request denied by the user"),
    new Error("User canceled the signature"),
    new Error("Signature declined"),
    new Error("The wallet closed the modal"),
    "rejected by wallet",
  ];

  for (const cause of declined) {
    const mapped = toXmtpSignerError(cause);
    assert.equal(mapped.code, "rejected", `unexpected code for ${String(cause)}`);
  }
});

test("toXmtpSignerError returns an existing XmtpSignerError unchanged", () => {
  const original = new XmtpSignerError("Derived messaging identity is malformed.", "invalid_address");
  assert.equal(toXmtpSignerError(original), original);
});

/* ── toXmtpSignerError: unsupported wallet ─────────────────────────────────── */

test("toXmtpSignerError maps an unsupported wallet to unsupported_wallet", () => {
  const cause = new Error("This wallet does not support signMessage");
  const mapped = toXmtpSignerError(cause);

  assert.ok(mapped instanceof XmtpSignerError);
  assert.equal(mapped.code, "unsupported_wallet");
  assert.equal(
    mapped.message,
    "This wallet cannot sign messages, which chat needs to create your messaging key.",
  );
  assert.equal(mapped.cause, cause);
});

test("toXmtpSignerError recognises each unsupported wording", () => {
  for (const message of [
    "method not supported",
    "Wallet is unsupported",
    "does not support off-chain signing",
  ]) {
    assert.equal(toXmtpSignerError(new Error(message)).code, "unsupported_wallet");
  }
});

test("a rejection wins over unsupported wording in the same message", () => {
  // The user decision is the actionable cause; the unsupported match must not
  // hide a dialog the user just declined.
  const mapped = toXmtpSignerError(
    new Error("User rejected: request not supported in this dialog"),
  );
  assert.equal(mapped.code, "rejected");
});

/* ── toXmtpSignerError: unknown shapes ─────────────────────────────────────── */

test("toXmtpSignerError degrades empty and missing causes to unknown with safe copy", () => {
  const shapes: unknown[] = [null, undefined, "", new Error("")];

  for (const cause of shapes) {
    const mapped = toXmtpSignerError(cause);
    assert.ok(mapped instanceof XmtpSignerError);
    assert.equal(mapped.code, "unknown", `unexpected code for ${String(cause)}`);
    assert.equal(mapped.message, "Could not create your messaging key.");
    assert.equal(mapped.cause, cause);
  }
});

test("toXmtpSignerError keeps the original message for unknown errors", () => {
  const cause = new Error("Unexpected signing failure");
  const mapped = toXmtpSignerError(cause);

  assert.equal(mapped.code, "unknown");
  assert.equal(mapped.message, "Unexpected signing failure");
  assert.equal(mapped.cause, cause);

  const plain = toXmtpSignerError("some other failure");
  assert.equal(plain.code, "unknown");
  assert.equal(plain.message, "some other failure");
});

test("toXmtpSignerError handles non-Error shapes without throwing", () => {
  const shapes: unknown[] = [42, { weird: true }, true];

  for (const cause of shapes) {
    const mapped = toXmtpSignerError(cause);
    assert.ok(mapped instanceof XmtpSignerError);
    assert.equal(mapped.code, "unknown", `unexpected code for ${String(cause)}`);
    assert.equal(mapped.cause, cause);
    assert.ok(mapped.message.length > 0, "the user still gets a message");
  }
});

/* ── createXmtpSignerForStellarAccount: failure paths ──────────────────────── */

test("signer creation fails cleanly without a connected account and never prompts the wallet", async () => {
  clearXmtpIdentityCache();
  let prompts = 0;
  const signMessage = async () => {
    prompts += 1;
    return SIGNATURE_A;
  };

  for (const account of ["", "   "]) {
    await assert.rejects(
      () => createXmtpSignerForStellarAccount(account, signMessage),
      (error: unknown) => {
        assert.ok(error instanceof XmtpSignerError);
        assert.equal(error.code, "unknown");
        assert.equal(
          error.message,
          "Cannot derive a messaging identity without an account.",
        );
        return true;
      },
    );
  }

  assert.equal(prompts, 0, "no connected account means no wallet signature request");
  clearXmtpIdentityCache();
});

test("signer creation maps wallet failures through toXmtpSignerError", async () => {
  clearXmtpIdentityCache();

  await assert.rejects(
    () =>
      createXmtpSignerForStellarAccount(ACCOUNT_A, async () => {
        throw new Error("User rejected the request.");
      }),
    (error: unknown) => {
      assert.ok(error instanceof XmtpSignerError);
      assert.equal(error.code, "rejected");
      return true;
    },
  );

  clearXmtpIdentityCache();

  await assert.rejects(
    () =>
      createXmtpSignerForStellarAccount(ACCOUNT_A, async () => {
        throw new Error("Wallet does not support signMessage");
      }),
    (error: unknown) => {
      assert.ok(error instanceof XmtpSignerError);
      assert.equal(error.code, "unsupported_wallet");
      return true;
    },
  );

  clearXmtpIdentityCache();
});

/* ── Signer creation: supported path and boundary ──────────────────────────── */

test("signer creation for a valid account returns a working local signer", async () => {
  clearXmtpIdentityCache();
  const { signer, identity } = await createXmtpSignerForStellarAccount(
    ACCOUNT_A,
    async () => SIGNATURE_A,
  );

  assert.equal(signer.type, "EOA");
  assert.deepEqual(signer.getIdentifier(), {
    identifier: identity.address,
    identifierKind: IdentifierKind.Ethereum,
  });
  assert.equal(
    identity.address,
    deriveXmtpIdentityFromSignature(ACCOUNT_A, SIGNATURE_A).address,
  );

  const signature = await signer.signMessage("hello");
  assert.equal(signature.length, 65);
  clearXmtpIdentityCache();
});

test("createXmtpSignerFromIdentity rejects a malformed address", () => {
  const malformed = [
    "0x1234",
    "0x" + "A".repeat(40),
    "not-an-address",
  ];

  for (const address of malformed) {
    assert.throws(
      () =>
        createXmtpSignerFromIdentity({
          address: address as `0x${string}`,
          privateKey: new Uint8Array(32),
          signMessage: async () => new Uint8Array(),
        }),
      (error: unknown) => {
        assert.ok(error instanceof XmtpSignerError);
        assert.equal(error.code, "invalid_address" satisfies XmtpSignerErrorCode);
        return true;
      },
    );
  }
});
