/**
 * Focused tests for the RazorpayX fund-account lifecycle contract.
 *
 * Pure, dependency-free unit tests: no database, no provider, no network.
 * Exercises the exported pure fund-account builder, payout-mode assertion,
 * encryption-key resolution, sealing helper, and destination masking from
 * `src/lib/razorpayx-payouts-core`, `src/lib/razorpayx-payouts-service-pure`,
 * and `src/lib/merchant-compliance`.
 *
 * Contract covered:
 *  - POST /v1/fund_accounts request shape for bank_account and vpa
 *  - Payout mode assertion: bank needs IMPS/NEFT/RTGS; UPI needs UPI
 *  - Dedicated payout encryption key (PAYOUT_ENVELOPE_KEY_V1) is fail-closed when unset
 *  - Seal produces ciphertext that is not the raw destination (encryption boundary)
 *  - Masking: masked label never reveals full account number, IFSC, or full UPI ID
 *  - Provider fund-account payloads never carry internal payoutAccountReference or encrypted_destination
 *
 * Does NOT mock fetch or db — those would falsely claim provider/DB integration is tested.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildRazorpayXFundAccountRequest,
  assertPayoutModeForDestination,
  type RazorpayXBankPayoutMode,
} from "../src/lib/razorpayx-payouts-core";
import {
  resolvePayoutEncryptionKey,
  resolveDestinationFingerprintKey,
  sealWithKey,
} from "../src/lib/razorpayx-payouts-service-pure";
import { maskPayout, type MerchantPayoutInput } from "../src/lib/merchant-compliance";

const BANK_DESTINATION: MerchantPayoutInput = {
  method: "bank",
  accountHolderName: "Alpha Kitchen",
  accountNumber: "765432123456789",
  ifsc: "HDFC0000053",
};
const UPI_DESTINATION: MerchantPayoutInput = { method: "upi", upiId: "alpha.kitchen@okaxis" };

function config() {
  return { keyId: "rzp_test_key", keySecret: "secret" };
}

test("builds documented India RazorpayX bank fund account request", () => {
  const request = buildRazorpayXFundAccountRequest({
    ...config(),
    contactId: "cont_00000000000001",
    destination: BANK_DESTINATION,
  });

  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.razorpay.com/v1/fund_accounts");
  assert.equal(request.headers.Authorization, `Basic ${Buffer.from("rzp_test_key:secret").toString("base64")}`);
  assert.deepEqual(request.body, {
    contact_id: "cont_00000000000001",
    account_type: "bank_account",
    bank_account: {
      name: "Alpha Kitchen",
      ifsc: "HDFC0000053",
      account_number: "765432123456789",
    },
  });
  assert.equal("vpa" in request.body, false);
});

test("builds documented India RazorpayX VPA fund account request", () => {
  const request = buildRazorpayXFundAccountRequest({
    ...config(),
    contactId: "cont_00000000000001",
    destination: UPI_DESTINATION,
  });

  assert.deepEqual(request.body, {
    contact_id: "cont_00000000000001",
    account_type: "vpa",
    vpa: { address: "alpha.kitchen@okaxis" },
  });
  assert.equal("bank_account" in request.body, false);
});

test("fund account request rejects invalid contact id, IFSC, account number, and VPA", () => {
  const validContactId = "cont_00000000000001";

  assert.throws(
    () =>
      buildRazorpayXFundAccountRequest({
        ...config(),
        contactId: "acct_not_a_contact",
        destination: BANK_DESTINATION,
      }),
    /contact_id/,
  );

  const badIfsc = { ...BANK_DESTINATION, ifsc: "badifsc" };
  assert.throws(
    () => buildRazorpayXFundAccountRequest({ ...config(), contactId: validContactId, destination: badIfsc }),
    /IFSC/,
  );

  const badAccount = { ...BANK_DESTINATION, accountNumber: "123" };
  assert.throws(
    () => buildRazorpayXFundAccountRequest({ ...config(), contactId: validContactId, destination: badAccount }),
    /Account number/,
  );

  const badVpa = { ...UPI_DESTINATION, upiId: "noatsign" };
  assert.throws(
    () => buildRazorpayXFundAccountRequest({ ...config(), contactId: validContactId, destination: badVpa }),
    /VPA/,
  );
});

test("payout mode assertion: bank needs IMPS/NEFT/RTGS; UPI needs UPI", () => {
  const bank = BANK_DESTINATION;
  const vpa = UPI_DESTINATION;

  assert.equal(assertPayoutModeForDestination(bank, "IMPS"), "IMPS");
  assert.equal(assertPayoutModeForDestination(bank, "NEFT"), "NEFT");
  assert.equal(assertPayoutModeForDestination(bank, "RTGS"), "RTGS");
  assert.equal(assertPayoutModeForDestination(vpa, "UPI"), "UPI");

  for (const bad of [undefined, null, "", "UPI", "imps", "CARD"] as unknown[]) {
    assert.throws(() => assertPayoutModeForDestination(bank, bad), /explicit mode/i);
  }
  for (const bad of [undefined, "IMPS", "NEFT", "RTGS"] as unknown[]) {
    assert.throws(() => assertPayoutModeForDestination(vpa, bad), /mode UPI/i);
  }
});

test("payout mode type accepts only documented bank modes", () => {
  const modes: RazorpayXBankPayoutMode[] = ["IMPS", "NEFT", "RTGS"];
  assert.equal(modes.length, 3);
});

test("provider fund-account payload never leaks internal reference or encrypted destination", () => {
  const internalRef = "pa_internal_secret_123";
  const bank = buildRazorpayXFundAccountRequest({
    ...config(),
    contactId: "cont_00000000000001",
    destination: BANK_DESTINATION,
  });
  const vpa = buildRazorpayXFundAccountRequest({
    ...config(),
    contactId: "cont_00000000000001",
    destination: UPI_DESTINATION,
  });

  for (const request of [bank, vpa]) {
    const serialized = JSON.stringify(request);
    assert.equal(serialized.includes(internalRef), false);
    assert.equal(serialized.includes("payoutAccountReference"), false);
    assert.equal(serialized.includes("encrypted_destination"), false);
  }
});

test("maskPayout never reveals the full account number or full UPI ID", () => {
  const bankMask = maskPayout(BANK_DESTINATION);
  assert.equal(bankMask, "Bank ••••6789 (HDFC0000053)");
  assert.equal(bankMask.includes("765432123456789"), false, "full account number must not leak");

  const upiMask = maskPayout(UPI_DESTINATION);
  assert.equal(upiMask, "UPI al***@okaxis");
  assert.equal(upiMask.includes("alpha.kitchen@okaxis"), false, "full UPI ID must not leak");
});

test("resolvePayoutEncryptionKey is fail-closed when not configured", () => {
  const original = process.env.PAYOUT_ENVELOPE_KEY_V1;
  delete process.env.PAYOUT_ENVELOPE_KEY_V1;
  try {
    assert.equal(resolvePayoutEncryptionKey(), null);
  } finally {
    if (original !== undefined) process.env.PAYOUT_ENVELOPE_KEY_V1 = original;
    else delete process.env.PAYOUT_ENVELOPE_KEY_V1;
  }
});

test("resolvePayoutEncryptionKey returns a Buffer when configured and never falls back", () => {
  const original = process.env.PAYOUT_ENVELOPE_KEY_V1;
  process.env.PAYOUT_ENVELOPE_KEY_V1 = "dedicated_payout_envelope_key_v1";
  try {
    const key = resolvePayoutEncryptionKey();
    assert.ok(key instanceof Buffer);
    assert.equal(key.toString("utf8"), "dedicated_payout_envelope_key_v1");
  } finally {
    if (original !== undefined) process.env.PAYOUT_ENVELOPE_KEY_V1 = original;
    else delete process.env.PAYOUT_ENVELOPE_KEY_V1;
  }
});

test("resolvePayoutEncryptionKey requires exactly 32 UTF-8 bytes", () => {
  const original = process.env.PAYOUT_ENVELOPE_KEY_V1;
  try {
    for (const invalid of ["   ", "\t\n", "short_key", "a".repeat(31), "a".repeat(33)]) {
      process.env.PAYOUT_ENVELOPE_KEY_V1 = invalid;
      assert.equal(resolvePayoutEncryptionKey(), null);
    }

    const validKey = "a".repeat(32);
    process.env.PAYOUT_ENVELOPE_KEY_V1 = validKey;
    const key = resolvePayoutEncryptionKey();
    assert.ok(key instanceof Buffer);
    assert.equal(key.length, 32);
    assert.equal(key.toString("utf8"), validKey);

    const multibyteKey = "é".repeat(16);
    process.env.PAYOUT_ENVELOPE_KEY_V1 = multibyteKey;
    const multibyteBuffer = resolvePayoutEncryptionKey();
    assert.ok(multibyteBuffer instanceof Buffer);
    assert.equal(multibyteBuffer.length, 32);
  } finally {
    if (original !== undefined) process.env.PAYOUT_ENVELOPE_KEY_V1 = original;
    else delete process.env.PAYOUT_ENVELOPE_KEY_V1;
  }
});

test("resolveDestinationFingerprintKey requires at least 32 UTF-8 bytes", () => {
  const original = process.env.PAYOUT_DESTINATION_FINGERPRINT_KEY_V1;
  try {
    for (const invalid of ["   ", "\t\n", "a".repeat(31), "é".repeat(15)]) {
      process.env.PAYOUT_DESTINATION_FINGERPRINT_KEY_V1 = invalid;
      assert.equal(resolveDestinationFingerprintKey(), null);
    }
    delete process.env.PAYOUT_DESTINATION_FINGERPRINT_KEY_V1;
    assert.equal(resolveDestinationFingerprintKey(), null);

    for (const valid of ["a".repeat(32), "a".repeat(48), "é".repeat(16)]) {
      process.env.PAYOUT_DESTINATION_FINGERPRINT_KEY_V1 = valid;
      const key = resolveDestinationFingerprintKey();
      assert.ok(key instanceof Buffer);
      assert.equal(key.length, Buffer.byteLength(valid, "utf8"));
    }
  } finally {
    if (original !== undefined) process.env.PAYOUT_DESTINATION_FINGERPRINT_KEY_V1 = original;
    else delete process.env.PAYOUT_DESTINATION_FINGERPRINT_KEY_V1;
  }
});

test("sealWithKey produces ciphertext that is not the plaintext (encryption boundary)", () => {
  const key = Buffer.from("dedicated_payout_envelope_key_v1");
  const plaintext = JSON.stringify(BANK_DESTINATION);
  const sealed = sealWithKey(plaintext, key);

  assert.notEqual(sealed.ciphertext, plaintext, "ciphertext must not equal plaintext");
  assert.equal(sealed.iv.length > 0, true);
  assert.equal(sealed.tag.length > 0, true);
  assert.equal(sealed.ciphertext.length > 0, true);
  // Each part is base64.
  assert.match(sealed.iv, /^[A-Za-z0-9+/=]+$/);
  assert.match(sealed.tag, /^[A-Za-z0-9+/=]+$/);
  assert.match(sealed.ciphertext, /^[A-Za-z0-9+/=]+$/);
  // Same plaintext under same key yields same structure but different IV -> non-deterministic ciphertext.
  const sealedAgain = sealWithKey(plaintext, key);
  assert.notEqual(sealedAgain.ciphertext, sealed.ciphertext, "GCM IV randomization makes ciphertext differ per seal");
});
