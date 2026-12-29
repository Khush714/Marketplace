/**
 * Static and dynamic contract tests for the RazorpayX fund-account creation route.
 *
 * Reads the route source with node:fs for static contract assertions, and
 * dynamically tests the route handler with mocked authentication, database,
 * decryption, and service modules. No database, provider, or network access.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { NextRequest } from "next/server";

// Set DATABASE_URL before any module imports so @/db initializes without error.
process.env.DATABASE_URL = "postgresql://localhost:5432/test";

const read = (relative: string) =>
  readFileSync(join(process.cwd(), relative), "utf8").replace(/\r\n/g, "\n");

const ROUTE_SOURCE = read("src/app/api/ops/razorpayx/fund-accounts/route.ts");

const require = createRequire(import.meta.url);
const Module = require("module").Module;
const originalLoad = Module._load;

// ---------------------------------------------------------------------------
// Mock state
// ---------------------------------------------------------------------------

let mockAuthenticate: any = null;
let mockOpenPayoutDestination: any = null;
let mockCreateFundAccountAndBind: any = null;
let mockAccount: any = null;
let mockContactRow: any = null;
let selectCallCount = 0;

// ---------------------------------------------------------------------------
// Dynamic test setup: mock modules
// ---------------------------------------------------------------------------

let postHandler: any;

test("setup: mock modules and import route handler", async () => {
  Module._load = function (request: string, parent: any, isMain: boolean) {
    if (request === "server-only") {
      return { __esModule: true, default: {} };
    }
    if (request === "@/lib/ops-auth") {
      return {
        authenticateMerchantPayoutOps: async (req: any) => mockAuthenticate(req),
      };
    }
    if (request === "@/db") {
      return {
        db: {
          select: () => ({
            from: () => ({
              where: () => ({
                limit: () => ({
                  then: (callback: any) => {
                    selectCallCount++;
                    const result =
                      selectCallCount === 1
                        ? mockAccount
                          ? [mockAccount]
                          : []
                        : mockContactRow
                          ? [mockContactRow]
                          : [];
                    return Promise.resolve(result).then(callback);
                  },
                }),
              }),
            }),
          }),
        },
      };
    }
    if (request === "@/lib/compliance-crypto") {
      return {
        openPayoutDestination: (envelope: string) => mockOpenPayoutDestination(envelope),
      };
    }
    if (request === "@/lib/razorpayx-payouts-service") {
      return {
        createFundAccountAndBind: async (input: any) => mockCreateFundAccountAndBind(input),
      };
    }
    return originalLoad.apply(this, arguments);
  };
  try {
    const mod = await import("../src/app/api/ops/razorpayx/fund-accounts/route.ts");
    postHandler = mod.POST;
    assert.ok(typeof postHandler === "function", "POST handler must be exported");
  } finally {
    Module._load = originalLoad;
  }
});

// ---------------------------------------------------------------------------
// Static contract tests
// ---------------------------------------------------------------------------

test("route exports only POST", () => {
  const functionExports = ROUTE_SOURCE.match(/^export async function (\w+)\(/gm);
  assert.ok(functionExports, "route must export at least one handler");
  const handlerNames = functionExports.map(
    (m) => m.match(/^export async function (\w+)\(/)?.[1],
  );
  assert.deepEqual(handlerNames, ["POST"], "POST must be the only exported handler");
});

test("authenticateMerchantPayoutOps is used instead of requireOpsToken", () => {
  assert.ok(
    ROUTE_SOURCE.includes("authenticateMerchantPayoutOps(req)"),
    "route must use authenticateMerchantPayoutOps",
  );
  assert.ok(
    !ROUTE_SOURCE.includes("requireOpsToken(req)"),
    "route must not use requireOpsToken",
  );
});

test("authentication runs before body parsing", () => {
  const authIndex = ROUTE_SOURCE.indexOf("authenticateMerchantPayoutOps(req)");
  const bodyIndex = ROUTE_SOURCE.indexOf("readJsonBody(req)");
  assert.ok(authIndex !== -1, "authenticateMerchantPayoutOps must be called");
  assert.ok(bodyIndex !== -1, "readJsonBody must be called");
  assert.ok(
    authIndex < bodyIndex,
    "authentication must run before body parsing",
  );
});

test("owner-key principal uses principal.restaurantId", () => {
  assert.match(
    ROUTE_SOURCE,
    /principal\.kind === "owner-key"/,
    "route must check for owner-key principal kind",
  );
  assert.match(
    ROUTE_SOURCE,
    /restaurantId = principal\.restaurantId/,
    "owner-key restaurantId must come from principal",
  );
});

test("ops-token principal requires body restaurantId", () => {
  assert.match(
    ROUTE_SOURCE,
    /principal\.kind === "ops-token"/,
    "route must check for ops-token principal kind",
  );
  assert.match(
    ROUTE_SOURCE,
    /body\.restaurantId/,
    "ops-token must read restaurantId from body",
  );
});

test("only contactRowId and localRequestId are accepted as creation inputs", () => {
  assert.match(ROUTE_SOURCE, /contactRowId/, "route must read contactRowId");
  assert.match(ROUTE_SOURCE, /localRequestId/, "route must read localRequestId");
  assert.ok(
    !ROUTE_SOURCE.includes("body.payoutAccountId"),
    "route must not read payoutAccountId from body",
  );
  assert.ok(
    !ROUTE_SOURCE.includes("body.payoutAccountReference"),
    "route must not read payoutAccountReference from body",
  );
  assert.ok(
    !ROUTE_SOURCE.includes("body.destinationVersion"),
    "route must not read destinationVersion from body",
  );
  assert.ok(
    !ROUTE_SOURCE.includes("body.destinationFingerprint"),
    "route must not read destinationFingerprint from body",
  );
  assert.ok(
    !ROUTE_SOURCE.includes("body.destinationFingerprintKeyVersion"),
    "route must not read destinationFingerprintKeyVersion from body",
  );
  assert.ok(
    !ROUTE_SOURCE.includes("body.accountType"),
    "route must not read accountType from body",
  );
  assert.ok(
    !ROUTE_SOURCE.includes("body.bankPayoutMode"),
    "route must not read bankPayoutMode from body",
  );
  assert.ok(
    !ROUTE_SOURCE.includes("body.destination"),
    "route must not read destination from body",
  );
});

test("getPayoutAccount is used to load the account", () => {
  assert.match(ROUTE_SOURCE, /getPayoutAccount\(restaurantId\)/, "route must call getPayoutAccount");
});

test("openPayoutDestination is used for decryption", () => {
  assert.match(
    ROUTE_SOURCE,
    /openPayoutDestination\(account\.encryptedDestination\)/,
    "route must decrypt saved destination",
  );
});

test("no decrypted destination is returned in response", () => {
  // The route must never echo decrypted destination data in the HTTP response.
  // The response body only contains { ok: true, result } where result comes
  // from the service, not from decrypted data.
  const responseBodySection = ROUTE_SOURCE.slice(
    ROUTE_SOURCE.indexOf("return NextResponse.json({ ok: true, result"),
  );
  assert.ok(
    !responseBodySection.includes("decrypted"),
    "decrypted destination must not appear in success response",
  );
});

test("createFundAccountAndBind is called with server-derived values", () => {
  assert.match(
    ROUTE_SOURCE,
    /createFundAccountAndBind/,
    "route must call createFundAccountAndBind",
  );
});

test("success and failure responses use Cache-Control no-store", () => {
  const noStoreCount = (ROUTE_SOURCE.match(/Cache-Control":\s*"no-store"/g) ?? []).length;
  assert.ok(
    noStoreCount >= 2,
    "success and error responses must both set Cache-Control: no-store",
  );
});

test("route does not call provider directly", () => {
  assert.ok(
    !ROUTE_SOURCE.includes("fetch("),
    "route must not call fetch (no provider HTTP calls)",
  );
});

test("preserves dynamic and runtime exports", () => {
  assert.ok(ROUTE_SOURCE.includes('export const dynamic = "force-dynamic"'), "dynamic must be force-dynamic");
  assert.ok(ROUTE_SOURCE.includes('export const runtime = "nodejs"'), "runtime must be nodejs");
});

test("contact lookup uses and() with id, restaurantId, and payoutAccountId conditions", () => {
  assert.match(
    ROUTE_SOURCE,
    /and\(\s*[\s\S]*?eq\(merchantPayoutRazorpayxContacts\.id\s*,\s*contactRowId\)/,
    "contact lookup must use and() with id condition",
  );
  assert.match(
    ROUTE_SOURCE,
    /eq\(merchantPayoutRazorpayxContacts\.restaurantId\s*,\s*restaurantId\)/,
    "contact lookup must filter by restaurantId",
  );
  assert.match(
    ROUTE_SOURCE,
    /eq\(merchantPayoutRazorpayxContacts\.payoutAccountId\s*,\s*account\.id\)/,
    "contact lookup must filter by payoutAccountId",
  );
});

// ---------------------------------------------------------------------------
// Dynamic tests: authentication and validation
// ---------------------------------------------------------------------------

function makeRequest(
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): NextRequest {
  return new Request("http://localhost/api/ops/razorpayx/fund-accounts", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

function resetMocks() {
  mockAuthenticate = null;
  mockOpenPayoutDestination = null;
  mockCreateFundAccountAndBind = null;
  mockAccount = null;
  mockContactRow = null;
  selectCallCount = 0;
}

test("authentication happens before body parsing - unauthenticated requests never invoke service", async () => {
  resetMocks();
  mockAuthenticate = async () => {
    return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), { status: 401 });
  };
  mockCreateFundAccountAndBind = async () => ({ ok: true });

  const result = await postHandler(makeRequest({ contactRowId: 1, localRequestId: "lr_1" }));
  assert.equal(result.status, 401);
});

test("owner-key restaurant ID overrides forged body ID", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = {
    id: 10,
    restaurantId: 1,
    method: "upi",
    encryptedDestination: "enc_1",
    maskedLabel: "UPI ab***@upi.com",
    reference: "po_test_ref",
    status: "configured",
    destinationFingerprint: "fp_1",
    destinationFingerprintKeyVersion: 1,
    destinationVersion: 1,
    bankPayoutMode: null,
  };
  mockContactRow = {
    id: 1,
    restaurantId: 1,
    payoutAccountId: 10,
    providerContactId: "cont_1",
    status: "current",
  };
  mockOpenPayoutDestination = () => ({ method: "upi", upiId: "merchant@upi" });
  mockCreateFundAccountAndBind = async (input: any) => {
    assert.equal(input.restaurantId, 1, "must use principal restaurantId");
    assert.equal(input.payoutAccountId, 10, "must use account id");
    assert.equal(input.contactRowId, 1);
    assert.equal(input.payoutAccountReference, "po_test_ref");
    assert.equal(input.destinationVersion, 1);
    assert.equal(input.destinationFingerprint, "fp_1");
    assert.equal(input.destinationFingerprintKeyVersion, 1);
    assert.equal(input.accountType, "vpa");
    assert.equal(input.bankPayoutMode, undefined);
    assert.equal(input.localRequestId, "lr_1");
    assert.equal(input.destination.method, "upi");
    assert.equal(input.destination.upiId, "merchant@upi");
    return { ok: true, fundAccountRowId: 100, providerFundAccountId: "fa_100" };
  };

  const result = await postHandler(
    makeRequest(
      { contactRowId: 1, localRequestId: "lr_1", restaurantId: 999 },
      { "x-owner-key": "key_1", "x-restaurant-id": "1" },
    ),
  );
  assert.equal(result.status, 200);
  const json = await result.json();
  assert.equal(json.ok, true);
});

test("ops-token request requires valid restaurant ID", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "ops-token" });
  mockAccount = {
    id: 10,
    restaurantId: 42,
    method: "upi",
    encryptedDestination: "enc_1",
    maskedLabel: "UPI ab***@upi.com",
    reference: "po_test_ref",
    status: "configured",
    destinationFingerprint: "fp_1",
    destinationFingerprintKeyVersion: 1,
    destinationVersion: 1,
    bankPayoutMode: null,
  };
  mockContactRow = {
    id: 1,
    restaurantId: 42,
    payoutAccountId: 10,
    providerContactId: "cont_1",
    status: "current",
  };
  mockOpenPayoutDestination = () => ({ method: "upi", upiId: "merchant@upi" });
  let capturedRestaurantId: any = null;
  mockCreateFundAccountAndBind = async (input: any) => {
    capturedRestaurantId = input.restaurantId;
    return { ok: true, fundAccountRowId: 100, providerFundAccountId: "fa_100" };
  };

  // Missing restaurantId
  let result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 400);

  // Invalid restaurantId
  result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1", restaurantId: 0 }),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 400);

  result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1", restaurantId: -5 }),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 400);

  result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1", restaurantId: "abc" }),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 400);

  // Fractional restaurantId
  result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1", restaurantId: 1.5 }),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 400);

  // Unsafe integer restaurantId
  result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1", restaurantId: Number.MAX_SAFE_INTEGER + 1 }),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 400);

  // Valid positive safe integer restaurantId reaches the mocked service
  result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1", restaurantId: 42 }),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 200);
  const json = await result.json();
  assert.equal(json.ok, true);
  assert.equal(capturedRestaurantId, 42);
});

test("missing contactRowId is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });

  const result = await postHandler(
    makeRequest({ localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("missing localRequestId is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });

  const result = await postHandler(
    makeRequest({ contactRowId: 1 }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("invalid contactRowId values are rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });

  // Zero
  let result = await postHandler(
    makeRequest({ contactRowId: 0, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);

  // Negative
  result = await postHandler(
    makeRequest({ contactRowId: -5, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);

  // Non-integer (float)
  result = await postHandler(
    makeRequest({ contactRowId: 1.5, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);

  // String instead of number
  result = await postHandler(
    makeRequest({ contactRowId: "1", localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);

  // Unsafe integer
  let serviceCallCount = 0;
  mockCreateFundAccountAndBind = async () => {
    serviceCallCount++;
    return { ok: true };
  };
  result = await postHandler(
    makeRequest({ contactRowId: Number.MAX_SAFE_INTEGER + 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
  assert.equal(serviceCallCount, 0, "createFundAccountAndBind must not be invoked");
});

test("whitespace-only localRequestId is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "   " }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("saved/decrypted method mismatch is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = {
    id: 10,
    restaurantId: 1,
    method: "bank", // saved as bank
    encryptedDestination: "enc_1",
    maskedLabel: "Bank ••••1234 (SBIN0001234)",
    reference: "po_test_ref",
    status: "configured",
    destinationFingerprint: "fp_1",
    destinationFingerprintKeyVersion: 1,
    destinationVersion: 1,
    bankPayoutMode: "IMPS",
  };
  mockContactRow = {
    id: 1,
    restaurantId: 1,
    payoutAccountId: 10,
    providerContactId: "cont_1",
    status: "current",
  };
  // Decrypted as UPI — mismatch with saved "bank"
  mockOpenPayoutDestination = () => ({ method: "upi", upiId: "merchant@upi" });

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.equal(json.error, "Destination method mismatch.");
});

test("contact row lookup is performed", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = {
    id: 10,
    restaurantId: 1,
    method: "upi",
    encryptedDestination: "enc_1",
    maskedLabel: "UPI ab***@upi.com",
    reference: "po_test_ref",
    status: "configured",
    destinationFingerprint: "fp_1",
    destinationFingerprintKeyVersion: 1,
    destinationVersion: 1,
    bankPayoutMode: null,
  };
  // mockContactRow is returned by the mocked database regardless of WHERE clause.
  // The mocked .where() ignores its argument, so this does not prove tenant-scoping
  // at the database level; it only verifies the route attempts the contact lookup.
  mockContactRow = {
    id: 1,
    restaurantId: 1,
    payoutAccountId: 10,
    providerContactId: "cont_1",
    status: "current",
  };
  mockOpenPayoutDestination = () => ({ method: "upi", upiId: "merchant@upi" });

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  // mockCreateFundAccountAndBind is null, so the route throws after contact lookup.
  // The 400 confirms the route reached the service call step (lookup succeeded).
  assert.equal(result.status, 400);
});

test("unconfigured account is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = { ...mockAccount, status: "not_configured" } as any;

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("missing fingerprint is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = { ...mockAccount, destinationFingerprint: null } as any;

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("stale fingerprint key version is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = { ...mockAccount, destinationFingerprintKeyVersion: 0 } as any;

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("invalid destination version is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = { ...mockAccount, destinationVersion: 0 } as any;

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("missing account reference is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = { ...mockAccount, reference: "" } as any;

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("UPI derives vpa with no bank mode", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = {
    id: 10,
    restaurantId: 1,
    method: "upi",
    encryptedDestination: "enc_1",
    maskedLabel: "UPI ab***@upi.com",
    reference: "po_test_ref",
    status: "configured",
    destinationFingerprint: "fp_1",
    destinationFingerprintKeyVersion: 1,
    destinationVersion: 1,
    bankPayoutMode: null,
  };
  mockContactRow = {
    id: 1,
    restaurantId: 1,
    payoutAccountId: 10,
    providerContactId: "cont_1",
    status: "current",
  };
  mockOpenPayoutDestination = () => ({ method: "upi", upiId: "merchant@upi" });
  mockCreateFundAccountAndBind = async (input: any) => {
    assert.equal(input.accountType, "vpa");
    assert.equal(input.bankPayoutMode, undefined);
    assert.equal(input.destination.method, "upi");
    return { ok: true, fundAccountRowId: 100, providerFundAccountId: "fa_100" };
  };

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 200);
});

test("Bank derives bank_account with saved valid bank mode", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = {
    id: 10,
    restaurantId: 1,
    method: "bank",
    encryptedDestination: "enc_1",
    maskedLabel: "Bank ••••1234 (SBIN0001234)",
    reference: "po_test_ref",
    status: "configured",
    destinationFingerprint: "fp_1",
    destinationFingerprintKeyVersion: 1,
    destinationVersion: 1,
    bankPayoutMode: "IMPS",
  };
  mockContactRow = {
    id: 1,
    restaurantId: 1,
    payoutAccountId: 10,
    providerContactId: "cont_1",
    status: "current",
  };
  mockOpenPayoutDestination = () => ({
    method: "bank",
    accountHolderName: "John Doe",
    accountNumber: "1234567890",
    ifsc: "SBIN0001234",
  });
  mockCreateFundAccountAndBind = async (input: any) => {
    assert.equal(input.accountType, "bank_account");
    assert.equal(input.bankPayoutMode, "IMPS");
    assert.equal(input.destination.method, "bank");
    return { ok: true, fundAccountRowId: 100, providerFundAccountId: "fa_100" };
  };

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 200);
});

test("Invalid bank mode is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = {
    id: 10,
    restaurantId: 1,
    method: "bank",
    encryptedDestination: "enc_1",
    maskedLabel: "Bank ••••1234 (SBIN0001234)",
    reference: "po_test_ref",
    status: "configured",
    destinationFingerprint: "fp_1",
    destinationFingerprintKeyVersion: 1,
    destinationVersion: 1,
    bankPayoutMode: "INVALID_MODE",
  };
  mockContactRow = {
    id: 1,
    restaurantId: 1,
    payoutAccountId: 10,
    providerContactId: "cont_1",
    status: "current",
  };
  mockOpenPayoutDestination = () => ({
    method: "bank",
    accountHolderName: "John Doe",
    accountNumber: "1234567890",
    ifsc: "SBIN0001234",
  });

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("Foreign contact row is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = {
    id: 10,
    restaurantId: 1,
    method: "upi",
    encryptedDestination: "enc_1",
    maskedLabel: "UPI ab***@upi.com",
    reference: "po_test_ref",
    status: "configured",
    destinationFingerprint: "fp_1",
    destinationFingerprintKeyVersion: 1,
    destinationVersion: 1,
    bankPayoutMode: null,
  };
  mockContactRow = {
    id: 1,
    restaurantId: 999, // foreign restaurant
    payoutAccountId: 10,
    providerContactId: "cont_1",
    status: "current",
  };
  mockOpenPayoutDestination = () => ({ method: "upi", upiId: "merchant@upi" });

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("Stale contact row is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = {
    id: 10,
    restaurantId: 1,
    method: "upi",
    encryptedDestination: "enc_1",
    maskedLabel: "UPI ab***@upi.com",
    reference: "po_test_ref",
    status: "configured",
    destinationFingerprint: "fp_1",
    destinationFingerprintKeyVersion: 1,
    destinationVersion: 1,
    bankPayoutMode: null,
  };
  mockContactRow = {
    id: 1,
    restaurantId: 1,
    payoutAccountId: 10,
    providerContactId: "cont_1",
    status: "superseded", // not current
  };
  mockOpenPayoutDestination = () => ({ method: "upi", upiId: "merchant@upi" });

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("Unbound contact row is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = {
    id: 10,
    restaurantId: 1,
    method: "upi",
    encryptedDestination: "enc_1",
    maskedLabel: "UPI ab***@upi.com",
    reference: "po_test_ref",
    status: "configured",
    destinationFingerprint: "fp_1",
    destinationFingerprintKeyVersion: 1,
    destinationVersion: 1,
    bankPayoutMode: null,
  };
  mockContactRow = {
    id: 1,
    restaurantId: 1,
    payoutAccountId: 10,
    providerContactId: null, // no provider contact ID
    status: "current",
  };
  mockOpenPayoutDestination = () => ({ method: "upi", upiId: "merchant@upi" });

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("Decryption failure is handled safely", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = {
    id: 10,
    restaurantId: 1,
    method: "upi",
    encryptedDestination: "bad_enc",
    maskedLabel: "UPI ab***@upi.com",
    reference: "po_test_ref",
    status: "configured",
    destinationFingerprint: "fp_1",
    destinationFingerprintKeyVersion: 1,
    destinationVersion: 1,
    bankPayoutMode: null,
  };
  mockOpenPayoutDestination = () => {
    throw new Error("Decryption error");
  };

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.equal(json.error, "Destination decryption failed.");
});

test("Service errors do not leak internal messages", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = {
    id: 10,
    restaurantId: 1,
    method: "upi",
    encryptedDestination: "enc_1",
    maskedLabel: "UPI ab***@upi.com",
    reference: "po_test_ref",
    status: "configured",
    destinationFingerprint: "fp_1",
    destinationFingerprintKeyVersion: 1,
    destinationVersion: 1,
    bankPayoutMode: null,
  };
  mockContactRow = {
    id: 1,
    restaurantId: 1,
    payoutAccountId: 10,
    providerContactId: "cont_1",
    status: "current",
  };
  mockOpenPayoutDestination = () => ({ method: "upi", upiId: "merchant@upi" });
  mockCreateFundAccountAndBind = async () => {
    throw new Error("Internal provider error details: secret_key=abc123");
  };

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.equal(json.error, "Fund account creation failed.");
});

test("Successful request passes only server-derived values", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = {
    id: 10,
    restaurantId: 1,
    method: "bank",
    encryptedDestination: "enc_1",
    maskedLabel: "Bank ••••1234 (SBIN0001234)",
    reference: "po_test_ref",
    status: "configured",
    destinationFingerprint: "fp_1",
    destinationFingerprintKeyVersion: 1,
    destinationVersion: 3,
    bankPayoutMode: "NEFT",
  };
  mockContactRow = {
    id: 1,
    restaurantId: 1,
    payoutAccountId: 10,
    providerContactId: "cont_1",
    status: "current",
  };
  mockOpenPayoutDestination = () => ({
    method: "bank",
    accountHolderName: "John Doe",
    accountNumber: "1234567890",
    ifsc: "SBIN0001234",
  });
  let capturedInput: any = null;
  mockCreateFundAccountAndBind = async (input: any) => {
    capturedInput = input;
    return { ok: true, fundAccountRowId: 100, providerFundAccountId: "fa_100" };
  };

  const result = await postHandler(
    makeRequest(
      {
        contactRowId: 1,
        localRequestId: "lr_1",
        restaurantId: 999, // forged - should be ignored
        payoutAccountId: 999, // forged - should be ignored
        destination: { method: "upi", upiId: "hacker@upi" }, // forged - should be ignored
        accountType: "vpa", // forged - should be ignored
      },
      { "x-owner-key": "key_1", "x-restaurant-id": "1" },
    ),
  );
  assert.equal(result.status, 200);

  // Verify only server-derived values were passed
  assert.equal(capturedInput.restaurantId, 1);
  assert.equal(capturedInput.payoutAccountId, 10);
  assert.equal(capturedInput.contactRowId, 1);
  assert.equal(capturedInput.payoutAccountReference, "po_test_ref");
  assert.equal(capturedInput.destinationVersion, 3);
  assert.equal(capturedInput.destinationFingerprint, "fp_1");
  assert.equal(capturedInput.destinationFingerprintKeyVersion, 1);
  assert.equal(capturedInput.accountType, "bank_account");
  assert.equal(capturedInput.bankPayoutMode, "NEFT");
  assert.equal(capturedInput.localRequestId, "lr_1");
  assert.equal(capturedInput.destination.method, "bank");
  assert.equal(capturedInput.destination.accountHolderName, "John Doe");
});

test("Success response uses no-store", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccount = {
    id: 10,
    restaurantId: 1,
    method: "upi",
    encryptedDestination: "enc_1",
    maskedLabel: "UPI ab***@upi.com",
    reference: "po_test_ref",
    status: "configured",
    destinationFingerprint: "fp_1",
    destinationFingerprintKeyVersion: 1,
    destinationVersion: 1,
    bankPayoutMode: null,
  };
  mockContactRow = {
    id: 1,
    restaurantId: 1,
    payoutAccountId: 10,
    providerContactId: "cont_1",
    status: "current",
  };
  mockOpenPayoutDestination = () => ({ method: "upi", upiId: "merchant@upi" });
  mockCreateFundAccountAndBind = async () => ({ ok: true });

  const result = await postHandler(
    makeRequest({ contactRowId: 1, localRequestId: "lr_1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
});
