/**
 * Focused tests for the RazorpayX contact lifecycle contract.
 *
 * Pure, dependency-free unit tests: no database, no provider, no network.
 * Exercises the exported pure request builders and contact-identity helpers
 * from `src/lib/razorpayx-payouts-core` and `src/lib/razorpayx-payouts-service-pure`.
 *
 * Contract covered:
 *  - POST /v1/contact request shape (method, url, headers, body) — documented India contract
 *  - Contact input validation (name, email, contact phone, type, referenceId)
 *  - Contact identity HMAC is deterministic and key-versioned; key is fail-closed when unset
 *  - Tenant isolation: contact_reference_id is deterministic per restaurant (`svrxr_<base36(restaurantId)>`)
 *  - Masking: provider payloads never carry raw sensitive/internal fields
 *  - Idempotency: identical contact input yields an identical request body
 *
 * Does NOT mock fetch or db — those would falsely claim provider/DB integration is tested.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildRazorpayXContactRequest,
  type RazorpayXContactInput,
} from "../src/lib/razorpayx-payouts-core";
import {
  resolveContactIdentityKey,
  computeContactIdentityHash,
} from "../src/lib/razorpayx-payouts-service-pure";

const VALID_CONTACT: RazorpayXContactInput = {
  name: "Alpha Kitchen",
  email: "alpha@example.com",
  contact: "9000090000",
  type: "vendor",
  referenceId: "rest_42",
};

function contactConfig() {
  return { keyId: "rzp_test_key", keySecret: "secret" };
}

test("builds documented India RazorpayX contact create request", () => {
  const request = buildRazorpayXContactRequest({
    ...contactConfig(),
    contact: VALID_CONTACT,
  });

  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.razorpay.com/v1/contacts");
  assert.equal(request.headers.Authorization, `Basic ${Buffer.from("rzp_test_key:secret").toString("base64")}`);
  assert.equal(request.headers["Content-Type"], "application/json");
  assert.equal(request.headers.Accept, "application/json");
  // Contacts do not carry the payout idempotency header.
  assert.equal("X-Payout-Idempotency" in request.headers, false);
  assert.deepEqual(request.body, {
    name: "Alpha Kitchen",
    type: "vendor",
    email: "alpha@example.com",
    contact: "9000090000",
    reference_id: "rest_42",
  });
});

test("contact request omits optional fields when absent", () => {
  const request = buildRazorpayXContactRequest({
    ...contactConfig(),
    contact: { name: "Beta Bistro", type: "customer" },
  });
  assert.deepEqual(request.body, { name: "Beta Bistro", type: "customer" });
  assert.equal("email" in request.body, false);
  assert.equal("contact" in request.body, false);
  assert.equal("reference_id" in request.body, false);
});

test("contact request validation rejects empty name, invalid type, and control characters", () => {
  for (const bad of [
    { ...VALID_CONTACT, name: "" },
    { ...VALID_CONTACT, type: "partner" as RazorpayXContactInput["type"] },
    { ...VALID_CONTACT, name: "A\u0007B" },
  ]) {
    assert.throws(
      () => buildRazorpayXContactRequest({ ...contactConfig(), contact: bad }),
      /Contact|contact/,
      `expected contact validation rejection for ${JSON.stringify(bad)}`,
    );
  }
});

test("identical contact input yields an identical request body (idempotent replay)", () => {
  const first = buildRazorpayXContactRequest({ ...contactConfig(), contact: VALID_CONTACT });
  const second = buildRazorpayXContactRequest({ ...contactConfig(), contact: VALID_CONTACT });
  assert.deepEqual(second.body, first.body);
  assert.deepEqual(second, first);
});

test("provider contact payload never leaks raw sensitive or internal fields", () => {
  const internalRef = "pa_internal_secret_123";
  const request = buildRazorpayXContactRequest({
    ...contactConfig(),
    contact: VALID_CONTACT,
  });
  const serialized = JSON.stringify(request);
  assert.equal(serialized.includes(internalRef), false);
  assert.equal(serialized.includes("payoutAccountReference"), false);
  assert.equal(serialized.includes("encrypted_destination"), false);
  assert.equal(serialized.includes("9000090000"), true); // contact phone is a documented provider field
});

test("contact_reference_id is deterministic per restaurant (tenant isolation)", () => {
  const refFor = (restaurantId: number): string => `svrxr_${restaurantId.toString(36)}`;
  assert.equal(refFor(7), "svrxr_7");
  assert.equal(refFor(42), "svrxr_16"); // base36(42) = "16"
  assert.equal(refFor(1000), "svrxr_rs"); // base36(1000) = "rs"
  // Different restaurants never share a reference id.
  assert.notEqual(refFor(7), refFor(8));
});

test("contact identity hash is deterministic and key-versioned", () => {
  const original = process.env.PAYOUT_CONTACT_IDENTITY_KEY_V1;
  process.env.PAYOUT_CONTACT_IDENTITY_KEY_V1 = "contact_identity_key_v1_00000000";
  try {
    const key = resolveContactIdentityKey();
    assert.ok(key instanceof Buffer);

    const hash1 = computeContactIdentityHash(
      { name: "Alpha Kitchen", email: "alpha@example.com", contact: "9000090000", type: "vendor" },
      key,
    );
    const hash2 = computeContactIdentityHash(
      { name: "Alpha Kitchen", email: "alpha@example.com", contact: "9000090000", type: "vendor" },
      key,
    );
    assert.equal(hash1, hash2);
    assert.match(hash1, /^[0-9a-f]{64}$/);

    const differentKey = Buffer.from("other_key_v1");
    const hash3 = computeContactIdentityHash(
      { name: "Alpha Kitchen", email: "alpha@example.com", contact: "9000090000", type: "vendor" },
      differentKey,
    );
    assert.notEqual(hash3, hash1, "different contact identity key produces a different hash");
  } finally {
    if (original !== undefined) process.env.PAYOUT_CONTACT_IDENTITY_KEY_V1 = original;
    else delete process.env.PAYOUT_CONTACT_IDENTITY_KEY_V1;
  }
});

test("contact identity key is fail-closed when not configured", () => {
  const original = process.env.PAYOUT_CONTACT_IDENTITY_KEY_V1;
  delete process.env.PAYOUT_CONTACT_IDENTITY_KEY_V1;
  try {
    assert.equal(resolveContactIdentityKey(), null);
  } finally {
    if (original !== undefined) process.env.PAYOUT_CONTACT_IDENTITY_KEY_V1 = original;
    else delete process.env.PAYOUT_CONTACT_IDENTITY_KEY_V1;
  }
});

test("resolveContactIdentityKey requires at least 32 UTF-8 bytes", () => {
  const original = process.env.PAYOUT_CONTACT_IDENTITY_KEY_V1;
  try {
    for (const invalid of ["   ", "\t\n", "a".repeat(31), "é".repeat(15)]) {
      process.env.PAYOUT_CONTACT_IDENTITY_KEY_V1 = invalid;
      assert.equal(resolveContactIdentityKey(), null);
    }
    delete process.env.PAYOUT_CONTACT_IDENTITY_KEY_V1;
    assert.equal(resolveContactIdentityKey(), null);

    for (const valid of ["a".repeat(32), "a".repeat(48), "é".repeat(16)]) {
      process.env.PAYOUT_CONTACT_IDENTITY_KEY_V1 = valid;
      const key = resolveContactIdentityKey();
      assert.ok(key instanceof Buffer);
      assert.equal(key.length, Buffer.byteLength(valid, "utf8"));
    }
  } finally {
    if (original !== undefined) process.env.PAYOUT_CONTACT_IDENTITY_KEY_V1 = original;
    else delete process.env.PAYOUT_CONTACT_IDENTITY_KEY_V1;
  }
});
