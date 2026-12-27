import { test } from "node:test";
import assert from "node:assert/strict";

import {
  RAZORPAYX_API_BASE,
  assertPayoutModeForDestination,
  buildRazorpayXContactRequest,
  buildRazorpayXFundAccountRequest,
  readRazorpayXConfig,
  RazorpayXConfigError,
} from "../src/lib/razorpayx-payouts-core";

const VALID_CONFIG = {
  RAZORPAYX_KEY_ID: "rzp_test_key",
  RAZORPAYX_KEY_SECRET: "secret",
  RAZORPAYX_ACCOUNT_NUMBER: "2323230099999999",
  RAZORPAYX_WEBHOOK_SECRET: "whsec",
} as const;

test("razorpayx config is absent when no razorpayx env is set", () => {
  assert.equal(readRazorpayXConfig({}), null);
});

test("razorpayx config fails closed when credentials are missing or partial (no payment-gateway fallback)", () => {
  assert.throws(
    () => readRazorpayXConfig({ RAZORPAYX_KEY_ID: "rzp_test_key" }),
    (error: unknown) => error instanceof RazorpayXConfigError && /partially configured/i.test(error.message),
  );
  assert.throws(
    () =>
      readRazorpayXConfig({
        RAZORPAY_KEY_ID: "rzp_live_key",
        RAZORPAY_KEY_SECRET: "live_secret",
        RAZORPAY_WEBHOOK_SECRET: "live_whsec",
        RAZORPAYX_ACCOUNT_NUMBER: "2323230099999999",
      }),
    (error: unknown) => error instanceof RazorpayXConfigError && /partially configured/i.test(error.message),
  );
});

test("razorpayx config reads explicit razorpayx credentials and source account number", () => {
  const config = readRazorpayXConfig({ ...VALID_CONFIG });
  assert.deepEqual(config, {
    keyId: "rzp_test_key",
    keySecret: "secret",
    accountNumber: "2323230099999999",
    webhookSecret: "whsec",
    baseUrl: RAZORPAYX_API_BASE,
  });
});

test("razorpayx config rejects invalid API base URL", () => {
  for (const bad of [
    "http://api.razorpay.com/v1",
    "https://evil.example.com/v1",
    "https://api.razorpay.com/v2",
    "https://api.razorpay.com/",
    "https://api.razorpay.com/v1/",
    "https://api.razorpay.com/v1?x=1",
    "https://api.razorpay.com/v1#frag",
    "https://user@api.razorpay.com/v1",
    "https://user:pass@api.razorpay.com/v1",
    "https://api.razorpay.com:443/v1",
    "not-a-url",
  ]) {
    assert.throws(
      () => readRazorpayXConfig({ ...VALID_CONFIG, RAZORPAYX_API_BASE: bad }),
      (error: unknown) => error instanceof RazorpayXConfigError && /invalid|official https:\/\/api\.razorpay\.com\/v1/i.test(error.message),
      bad,
    );
  }
  // The official endpoint is accepted when explicitly set (including trimmed exact value).
  assert.equal(readRazorpayXConfig({ ...VALID_CONFIG, RAZORPAYX_API_BASE: RAZORPAYX_API_BASE })?.baseUrl, RAZORPAYX_API_BASE);
  assert.equal(readRazorpayXConfig({ ...VALID_CONFIG, RAZORPAYX_API_BASE: `  ${RAZORPAYX_API_BASE}  ` })?.baseUrl, RAZORPAYX_API_BASE);
});

test("builds documented India contact create request", () => {
  const request = buildRazorpayXContactRequest({
    keyId: "rzp_test_key",
    keySecret: "secret",
    contact: {
      name: "Savour Merchant",
      email: "merchant@example.com",
      contact: "9000090000",
      type: "vendor",
      referenceId: "rest_42",
      notes: { restaurantId: "42" },
    },
  });

  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.razorpay.com/v1/contacts");
  assert.equal(request.headers.Authorization.startsWith("Basic "), true);
  assert.equal("X-Payout-Idempotency" in request.headers, false);
  assert.deepEqual(request.body, {
    name: "Savour Merchant",
    type: "vendor",
    email: "merchant@example.com",
    contact: "9000090000",
    reference_id: "rest_42",
    notes: { restaurantId: "42" },
  });
});

test("builds documented India bank fund account request", () => {
  const request = buildRazorpayXFundAccountRequest({
    keyId: "rzp_test_key",
    keySecret: "secret",
    contactId: "cont_00000000000001",
    destination: {
      method: "bank",
      accountHolderName: "Gaurav Kumar",
      accountNumber: "765432123456789",
      ifsc: "HDFC0000053",
    },
  });

  assert.equal(request.url, "https://api.razorpay.com/v1/fund_accounts");
  assert.deepEqual(request.body, {
    contact_id: "cont_00000000000001",
    account_type: "bank_account",
    bank_account: {
      name: "Gaurav Kumar",
      ifsc: "HDFC0000053",
      account_number: "765432123456789",
    },
  });
});

test("builds documented India VPA fund account request", () => {
  const request = buildRazorpayXFundAccountRequest({
    keyId: "rzp_test_key",
    keySecret: "secret",
    contactId: "cont_00000000000001",
    destination: {
      method: "upi",
      upiId: "gaurav.kumar@exampleupi",
    },
  });

  assert.deepEqual(request.body, {
    contact_id: "cont_00000000000001",
    account_type: "vpa",
    vpa: { address: "gaurav.kumar@exampleupi" },
  });
});



test("bank payouts require an explicit supported mode; UPI requires UPI", () => {
  const bank = {
    method: "bank" as const,
    accountHolderName: "Merchant",
    accountNumber: "1234567890",
    ifsc: "HDFC0000053",
  };
  const vpa = { method: "upi" as const, upiId: "merchant@upi" };

  assert.equal(assertPayoutModeForDestination(bank, "IMPS"), "IMPS");
  assert.equal(assertPayoutModeForDestination(bank, "NEFT"), "NEFT");
  assert.equal(assertPayoutModeForDestination(bank, "RTGS"), "RTGS");
  assert.equal(assertPayoutModeForDestination(vpa, "UPI"), "UPI");

  for (const bad of [undefined, null, "", "UPI", "imps", "CARD"]) {
    assert.throws(() => assertPayoutModeForDestination(bank, bad), /explicit mode/i);
  }
  for (const bad of [undefined, "IMPS", "NEFT", "RTGS"]) {
    assert.throws(() => assertPayoutModeForDestination(vpa, bad), /mode UPI/i);
  }
});



test("contact and fund-account provider payloads never contain internal Savour payout references", () => {
  const internalRef = "pa_internal_secret_123";

  const contact = buildRazorpayXContactRequest({
    keyId: "rzp_test_key",
    keySecret: "secret",
    contact: { name: "Merchant", type: "vendor", referenceId: "rest_42" },
  });
  const fund = buildRazorpayXFundAccountRequest({
    keyId: "rzp_test_key",
    keySecret: "secret",
    contactId: "cont_00000000000001",
    destination: { method: "bank", accountHolderName: "Merchant", accountNumber: "1234567890", ifsc: "HDFC0000053" },
  });

  for (const request of [contact, fund]) {
    const serialized = JSON.stringify(request);
    assert.equal(serialized.includes(internalRef), false);
    assert.equal(serialized.includes("payoutAccountReference"), false);
    assert.equal(serialized.includes("encrypted_destination"), false);
  }
});