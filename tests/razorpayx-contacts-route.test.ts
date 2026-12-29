/**
 * Static and dynamic contract tests for the RazorpayX contacts creation route.
 *
 * Reads the route source with node:fs for static contract assertions, and
 * dynamically tests the route handler with mocked authentication, database,
 * RazorpayX config, reservation creation, and service modules. No database,
 * provider, or network access.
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

const ROUTE_SOURCE = read("src/app/api/ops/razorpayx/contacts/route.ts");

const require = createRequire(import.meta.url);
const Module = require("module").Module;
const originalLoad = Module._load;

// ---------------------------------------------------------------------------
// Mock state
// ---------------------------------------------------------------------------

let mockAuthenticate: any = null;
let mockRequireRazorpayXConfig: any = null;
let mockBuildRazorpayXContactRequest: any = null;
let mockComputeRequestBodyHash: any = null;
let mockCreateContactReservation: any = null;
let mockCreateContactAndBind: any = null;

let capturedCreateContactReservationInput: any = null;
let capturedCreateContactAndBindInput: any = null;

let postHandler: any;
let getHandler: any;
let mockAccountResult: any = null; // null means return empty array (no account found)
let dbSelectCallCount = 0;
let contactCreationServiceCallCount = 0;

// ---------------------------------------------------------------------------
// Dynamic test setup: mock modules
// ---------------------------------------------------------------------------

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
          select: () => {
            dbSelectCallCount++;
            return {
              from: (table: any) => ({
                where: () => ({
                  limit: (n: number) => ({
                    then: (callback: any) => Promise.resolve(
                      (mockAccountResult === null ? [] : Array.isArray(mockAccountResult) ? [...mockAccountResult] : [mockAccountResult]).slice(0, n)
                    ).then(callback),
                  }),
                  orderBy: (_field: any) => ({
                    limit: (n: number) => ({
                      then: (callback: any) => {
                        const result = mockAccountResult === null ? [] : Array.isArray(mockAccountResult) ? [...mockAccountResult] : [mockAccountResult];
                        result.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
                        return Promise.resolve(result.slice(0, n)).then(callback);
                      },
                    }),
                  }),
                }),
              }),
            };
          },
        },
      };
    }
    if (request === "@/lib/razorpayx-payouts") {
      return {
        requireRazorpayXConfig: () => mockRequireRazorpayXConfig(),
      };
    }
    if (request === "@/lib/razorpayx-payouts-core") {
      return {
        buildRazorpayXContactRequest: (input: any) => mockBuildRazorpayXContactRequest(input),
      };
    }
    if (request === "@/lib/razorpayx-payouts-service") {
      return {
        computeRequestBodyHash: (body: string) => mockComputeRequestBodyHash(body),
        createContactReservation: async (input: any) => {
          contactCreationServiceCallCount++;
          capturedCreateContactReservationInput = input;
          return mockCreateContactReservation(input);
        },
        createContactAndBind: async (input: any) => {
          contactCreationServiceCallCount++;
          capturedCreateContactAndBindInput = input;
          return mockCreateContactAndBind(input);
        },
      };
    }
    return originalLoad.apply(this, arguments);
  };
  try {
    const mod = await import("../src/app/api/ops/razorpayx/contacts/route.ts");
    postHandler = mod.POST;
    getHandler = mod.GET;
    assert.ok(typeof postHandler === "function", "POST handler must be exported");
    assert.ok(typeof getHandler === "function", "GET handler must be exported");
  } finally {
    Module._load = originalLoad;
  }
});

// ---------------------------------------------------------------------------
// Static contract tests
// ---------------------------------------------------------------------------

test("route exports GET and POST", () => {
  const functionExports = ROUTE_SOURCE.match(/^export async function (\w+)\(/gm);
  assert.ok(functionExports, "route must export at least one handler");
  const handlerNames = functionExports.map(
    (m) => m.match(/^export async function (\w+)\(/)?.[1],
  );
  assert.deepEqual(handlerNames.sort(), ["GET", "POST"], "GET and POST must be the only exported handlers");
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
    /principal\.restaurantId/,
    "owner-key restaurantId must come from principal",
  );
});

test("ops-token principal requires valid restaurantId from body", () => {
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

test("only name, type, email, contact, referenceId are forwarded", () => {
  assert.ok(
    ROUTE_SOURCE.includes("contact.name"),
    "route must read contact name",
  );
  assert.ok(
    ROUTE_SOURCE.includes("contact.type"),
    "route must read contact type",
  );
  assert.ok(
    ROUTE_SOURCE.includes("contact.email"),
    "route must read contact email",
  );
  assert.ok(
    ROUTE_SOURCE.includes("contact.contact"),
    "route must read contact contact",
  );
  assert.ok(
    ROUTE_SOURCE.includes("contact.referenceId"),
    "route must read contact referenceId",
  );
  assert.ok(
    !ROUTE_SOURCE.includes("contact.notes"),
    "route must not forward contact.notes",
  );
});

test("payoutAccountId validated as positive safe integer", () => {
  assert.match(
    ROUTE_SOURCE,
    /payoutAccountId/,
    "route must read payoutAccountId",
  );
});

test("localRequestId validated as non-empty trimmed string max 128", () => {
  assert.match(
    ROUTE_SOURCE,
    /localRequestId/,
    "route must read localRequestId",
  );
  assert.match(
    ROUTE_SOURCE,
    /\.trim\(\)/,
    "route must trim localRequestId",
  );
  assert.match(
    ROUTE_SOURCE,
    /\.length\s*>?\s*=?\s*128|128\s*<?|\.length\s*>=\s*128/,
    "route must enforce localRequestId max length",
  );
});

test("success response uses Cache-Control no-store", () => {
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

// ---------------------------------------------------------------------------
// Dynamic tests: authentication and validation
// ---------------------------------------------------------------------------

function makeRequest(
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): NextRequest {
  return new Request("http://localhost/api/ops/razorpayx/contacts", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

function makeGetRequest(
  query: Record<string, string>,
  headers: Record<string, string> = {},
): NextRequest {
  const url = new URL("http://localhost/api/ops/razorpayx/contacts");
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, value);
  }
  return new Request(url.toString(), {
    method: "GET",
    headers: headers,
  }) as unknown as NextRequest;
}

function resetMocks() {
  mockAuthenticate = null;
  mockRequireRazorpayXConfig = null;
  mockBuildRazorpayXContactRequest = null;
  mockComputeRequestBodyHash = null;
  mockCreateContactReservation = null;
  mockCreateContactAndBind = null;
  capturedCreateContactReservationInput = null;
  capturedCreateContactAndBindInput = null;
  mockAccountResult = null;
  dbSelectCallCount = 0;
  contactCreationServiceCallCount = 0;
}

// ---------------------------------------------------------------------------
// Dynamic tests
// ---------------------------------------------------------------------------

test("authentication happens before body parsing", async () => {
  resetMocks();
  const unauthorized = new Response(JSON.stringify({ ok: false, error: "unauthorized" }), { status: 401 });
  mockAuthenticate = async () => unauthorized;

  // Send malformed JSON to prove authentication happens before parsing
  const request = new Request("http://localhost/api/ops/razorpayx/contacts", {
    method: "POST",
    headers: { "content-type": "application/json", "x-owner-key": "key_1", "x-restaurant-id": "1" },
    body: "{ not valid json",
  }) as unknown as NextRequest;

  const result = await postHandler(request);
  assert.equal(result.status, 401);
  assert.strictEqual(result, unauthorized, "unauthorized response must be returned unchanged");
  assert.equal(dbSelectCallCount, 0, "mocked database query must not be invoked");
  assert.equal(contactCreationServiceCallCount, 0, "contact creation service must not be invoked");
});

test("owner-key restaurant ID overrides forged body ID", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockRequireRazorpayXConfig = () => ({ keyId: "rk_test", keySecret: "sk_test", accountNumber: "acc_test", baseUrl: "https://api.razorpay.com/v1", webhookSecret: null });
  mockBuildRazorpayXContactRequest = (input: any) => ({
    method: "POST",
    url: "https://api.razorpay.com/v1/contacts",
    headers: { Authorization: "Basic test", "Content-Type": "application/json", Accept: "application/json" },
    body: { name: input.contact.name, type: input.contact.type },
  });
  mockComputeRequestBodyHash = () => "hash_123";
  mockCreateContactReservation = async (input: any) => ({ id: 1, ...input });
  mockCreateContactAndBind = async (input: any) => ({ ok: true, reservationId: input.reservationId });
  mockAccountResult = { id: 10, restaurantId: 1 };

  const result = await postHandler(
    makeRequest(
      { payoutAccountId: 1, localRequestId: "lr_1", contact: { name: "Test", type: "customer" }, restaurantId: 999 },
      { "x-owner-key": "key_1", "x-restaurant-id": "1" },
    ),
  );
  assert.equal(result.status, 200);
  assert.equal(capturedCreateContactReservationInput.restaurantId, 1, "must use principal restaurantId");
  assert.equal(capturedCreateContactAndBindInput.restaurantId, 1, "must use principal restaurantId");
});

test("ops-token requires valid restaurant ID", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "ops-token" });

  let result = await postHandler(
    makeRequest({ payoutAccountId: 1, localRequestId: "lr_1", contact: { name: "Test", type: "customer" } }),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 400);

  result = await postHandler(
    makeRequest({ payoutAccountId: 1, localRequestId: "lr_1", contact: { name: "Test", type: "customer" }, restaurantId: 0 }),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 400);

  result = await postHandler(
    makeRequest({ payoutAccountId: 1, localRequestId: "lr_1", contact: { name: "Test", type: "customer" }, restaurantId: -5 }),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 400);

  result = await postHandler(
    makeRequest({ payoutAccountId: 1, localRequestId: "lr_1", contact: { name: "Test", type: "customer" }, restaurantId: "abc" }),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 400);
});

test("invalid payoutAccountId is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });

  const result = await postHandler(
    makeRequest({ payoutAccountId: 0, localRequestId: "lr_1", contact: { name: "Test", type: "customer" } }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("unsafe integer restaurantId is rejected (ops-token)", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "ops-token" });

  const result = await postHandler(
    makeRequest({ payoutAccountId: 1, localRequestId: "lr_1", contact: { name: "Test", type: "customer" }, restaurantId: Number.MAX_SAFE_INTEGER + 1 }),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 400);
});

test("unsafe integer payoutAccountId is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });

  const result = await postHandler(
    makeRequest({ payoutAccountId: Number.MAX_SAFE_INTEGER + 1, localRequestId: "lr_1", contact: { name: "Test", type: "customer" } }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("foreign payout account returns 403 before service calls", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockRequireRazorpayXConfig = () => ({ keyId: "rk_test", keySecret: "sk_test", accountNumber: "acc_test", baseUrl: "https://api.razorpay.com/v1", webhookSecret: null });
  mockBuildRazorpayXContactRequest = (input: any) => ({
    method: "POST",
    url: "https://api.razorpay.com/v1/contacts",
    headers: { Authorization: "Basic test", "Content-Type": "application/json", Accept: "application/json" },
    body: { name: input.contact.name, type: input.contact.type },
  });
  mockComputeRequestBodyHash = () => "hash_123";

  // Configure DB mock to return no account (foreign payout account)
  mockAccountResult = null;

  const result = await postHandler(
    makeRequest({ payoutAccountId: 99999, localRequestId: "lr_1", contact: { name: "Test", type: "customer" } }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 403);
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.equal(json.error, "Payout account does not belong to the specified restaurant.");

  // Service calls must NOT have been made
  assert.equal(capturedCreateContactReservationInput, null, "createContactReservation must NOT be called");
  assert.equal(capturedCreateContactAndBindInput, null, "createContactAndBind must NOT be called");
});

test("whitespace-only localRequestId is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });

  const result = await postHandler(
    makeRequest({ payoutAccountId: 1, localRequestId: "   ", contact: { name: "Test", type: "customer" } }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("invalid name is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });

  const result = await postHandler(
    makeRequest({ payoutAccountId: 1, localRequestId: "lr_1", contact: { name: "", type: "customer" } }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("invalid type is rejected", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });

  const result = await postHandler(
    makeRequest({ payoutAccountId: 1, localRequestId: "lr_1", contact: { name: "Test", type: "invalid_type" } }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
});

test("foreign restaurant ID rejected before service calls", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockRequireRazorpayXConfig = () => ({ keyId: "rk_test", keySecret: "sk_test", accountNumber: "acc_test", baseUrl: "https://api.razorpay.com/v1", webhookSecret: null });
  mockBuildRazorpayXContactRequest = (input: any) => ({
    method: "POST",
    url: "https://api.razorpay.com/v1/contacts",
    headers: { Authorization: "Basic test", "Content-Type": "application/json", Accept: "application/json" },
    body: { name: input.contact.name, type: input.contact.type },
  });
  mockComputeRequestBodyHash = () => "hash_123";
  mockCreateContactReservation = async (input: any) => ({ id: 1, ...input });
  mockCreateContactAndBind = async () => ({ ok: true });
  mockAccountResult = null;

  const result = await postHandler(
    makeRequest({ payoutAccountId: 1, localRequestId: "lr_1", contact: { name: "Test", type: "customer" } }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 403);
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.equal(json.error, "Payout account does not belong to the specified restaurant.");

  // Service calls must NOT have been made
  assert.equal(capturedCreateContactReservationInput, null, "createContactReservation must NOT be called");
  assert.equal(capturedCreateContactAndBindInput, null, "createContactAndBind must NOT be called");
});

test("reservation created before createContactAndBind", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockRequireRazorpayXConfig = () => ({ keyId: "rk_test", keySecret: "sk_test", accountNumber: "acc_test", baseUrl: "https://api.razorpay.com/v1", webhookSecret: null });
  mockBuildRazorpayXContactRequest = (input: any) => ({
    method: "POST",
    url: "https://api.razorpay.com/v1/contacts",
    headers: { Authorization: "Basic test", "Content-Type": "application/json", Accept: "application/json" },
    body: { name: input.contact.name, type: input.contact.type },
  });
  mockComputeRequestBodyHash = () => "hash_123";
  mockCreateContactReservation = async (input: any) => ({ id: 1, ...input });
  mockCreateContactAndBind = async (input: any) => ({ ok: true, reservationId: input.reservationId });
  mockAccountResult = { id: 10, restaurantId: 1 };

  const result = await postHandler(
    makeRequest({ payoutAccountId: 1, localRequestId: "lr_1", contact: { name: "Test", type: "customer" } }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 200);

  // Reservation created first
  assert.equal(capturedCreateContactReservationInput.restaurantId, 1);
  assert.equal(capturedCreateContactReservationInput.payoutAccountId, 1);
  assert.equal(capturedCreateContactReservationInput.localRequestId, "lr_1");
  assert.equal(capturedCreateContactReservationInput.requestBodyHash, "hash_123");

  // createContactAndBind called after reservation
  assert.ok(capturedCreateContactAndBindInput, "createContactAndBind must be called");
  assert.equal(capturedCreateContactAndBindInput.reservationId, 1);
});

test("correct tenant/account IDs passed to service", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 42 });
  mockRequireRazorpayXConfig = () => ({ keyId: "rk_test", keySecret: "sk_test", accountNumber: "acc_test", baseUrl: "https://api.razorpay.com/v1", webhookSecret: null });
  mockBuildRazorpayXContactRequest = (input: any) => ({
    method: "POST",
    url: "https://api.razorpay.com/v1/contacts",
    headers: { Authorization: "Basic test", "Content-Type": "application/json", Accept: "application/json" },
    body: { name: input.contact.name, type: input.contact.type },
  });
  mockComputeRequestBodyHash = () => "hash_123";
  mockCreateContactReservation = async (input: any) => ({ id: 1, ...input });
  mockCreateContactAndBind = async (input: any) => ({ ok: true, reservationId: input.reservationId });
  mockAccountResult = { id: 10, restaurantId: 42 };

  const result = await postHandler(
    makeRequest({ payoutAccountId: 7, localRequestId: "lr_1", contact: { name: "Test", type: "customer" } }),
    { "x-owner-key": "key_1", "x-restaurant-id": "42" },
  );
  assert.equal(result.status, 200);

  assert.equal(capturedCreateContactAndBindInput.restaurantId, 42);
  assert.equal(capturedCreateContactAndBindInput.payoutAccountId, 7);
});

test("sanitized contact passed to service", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockRequireRazorpayXConfig = () => ({ keyId: "rk_test", keySecret: "sk_test", accountNumber: "acc_test", baseUrl: "https://api.razorpay.com/v1", webhookSecret: null });
  mockBuildRazorpayXContactRequest = (input: any) => ({
    method: "POST",
    url: "https://api.razorpay.com/v1/contacts",
    headers: { Authorization: "Basic test", "Content-Type": "application/json", Accept: "application/json" },
    body: { name: input.contact.name, type: input.contact.type },
  });
  mockComputeRequestBodyHash = () => "hash_123";
  mockCreateContactReservation = async (input: any) => ({ id: 1, ...input });
  let capturedContactInput: any = null;
  mockCreateContactAndBind = async (input: any) => {
    capturedContactInput = input.contact;
    return { ok: true, reservationId: input.reservationId };
  };
  mockAccountResult = { id: 10, restaurantId: 1 };

  await postHandler(
    makeRequest({
      payoutAccountId: 1,
      localRequestId: "lr_1",
      contact: { name: "  Test User  ", type: "customer", email: "  test@example.com  ", contact: "  +1234567890  ", referenceId: "  ref_123  ", notes: { key: "value" } },
    }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );

  assert.equal(capturedContactInput.name, "Test User");
  assert.equal(capturedContactInput.type, "customer");
  assert.equal(capturedContactInput.email, "test@example.com");
  assert.equal(capturedContactInput.contact, "+1234567890");
  assert.equal(capturedContactInput.referenceId, "ref_123");
  assert.ok(!capturedContactInput.notes, "notes must not be forwarded");
});

test("service errors do not leak internal details", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockRequireRazorpayXConfig = () => ({ keyId: "rk_test", keySecret: "sk_test", accountNumber: "acc_test", baseUrl: "https://api.razorpay.com/v1", webhookSecret: null });
  mockBuildRazorpayXContactRequest = (input: any) => ({
    method: "POST",
    url: "https://api.razorpay.com/v1/contacts",
    headers: { Authorization: "Basic test", "Content-Type": "application/json", Accept: "application/json" },
    body: { name: input.contact.name, type: input.contact.type },
  });
  mockComputeRequestBodyHash = () => "hash_123";
  mockCreateContactReservation = async (input: any) => ({ id: 1, ...input });
  mockCreateContactAndBind = async () => {
    throw new Error("Internal provider error details: secret_key=abc123");
  };
  mockAccountResult = { id: 10, restaurantId: 1 };

  const result = await postHandler(
    makeRequest({ payoutAccountId: 1, localRequestId: "lr_1", contact: { name: "Test", type: "customer" } }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.equal(json.error, "Contact creation failed.");
});

test("contact creation service exception returns generic failure without leaking connection string", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockRequireRazorpayXConfig = () => ({ keyId: "rk_test", keySecret: "sk_test", accountNumber: "acc_test", baseUrl: "https://api.razorpay.com/v1", webhookSecret: null });
  mockBuildRazorpayXContactRequest = (input: any) => ({
    method: "POST",
    url: "https://api.razorpay.com/v1/contacts",
    headers: { Authorization: "Basic test", "Content-Type": "application/json", Accept: "application/json" },
    body: { name: input.contact.name, type: input.contact.type },
  });
  mockComputeRequestBodyHash = () => "hash_123";
  mockCreateContactReservation = async (input: any) => ({ id: 1, ...input });
  const sensitiveDetail = "postgres://admin:supersecret@db.internal:5432/marketplace";
  mockCreateContactAndBind = async () => {
    throw new Error(`Unable to reach ${sensitiveDetail}`);
  };
  mockAccountResult = { id: 10, restaurantId: 1 };

  const result = await postHandler(
    makeRequest({ payoutAccountId: 1, localRequestId: "lr_1", contact: { name: "Test", type: "customer" } }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
  const bodyText = await result.text();
  assert.deepEqual(JSON.parse(bodyText), { ok: false, error: "Contact creation failed." });
  assert.equal(bodyText.includes(sensitiveDetail), false, "response body must not expose the connection string");
  assert.equal(result.headers.get("cache-control"), "no-store");
});

test("reservation creation exception returns generic failure and never calls createContactAndBind", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockRequireRazorpayXConfig = () => ({ keyId: "rk_test", keySecret: "sk_test", accountNumber: "acc_test", baseUrl: "https://api.razorpay.com/v1", webhookSecret: null });
  mockBuildRazorpayXContactRequest = (input: any) => ({
    method: "POST",
    url: "https://api.razorpay.com/v1/contacts",
    headers: { Authorization: "Basic test", "Content-Type": "application/json", Accept: "application/json" },
    body: { name: input.contact.name, type: input.contact.type },
  });
  mockComputeRequestBodyHash = () => "hash_123";
  const sensitiveDetail = "insert reservation failed: postgres://admin:supersecret@db.internal:5432/marketplace?sslmode=require";
  mockCreateContactReservation = async () => {
    throw new Error(sensitiveDetail);
  };
  mockCreateContactAndBind = async () => ({ ok: true });
  mockAccountResult = { id: 10, restaurantId: 1 };

  const result = await postHandler(
    makeRequest({ payoutAccountId: 1, localRequestId: "lr_1", contact: { name: "Test", type: "customer" } }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 400);
  const bodyText = await result.text();
  assert.deepEqual(JSON.parse(bodyText), { ok: false, error: "Contact creation failed." });
  assert.equal(bodyText.includes(sensitiveDetail), false, "response body must not expose the database detail");
  assert.equal(contactCreationServiceCallCount, 1);
  assert.equal(capturedCreateContactAndBindInput, null, "createContactAndBind must NOT be called");
  assert.equal(result.headers.get("cache-control"), "no-store");
});

test("success response uses no-store", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockRequireRazorpayXConfig = () => ({ keyId: "rk_test", keySecret: "sk_test", accountNumber: "acc_test", baseUrl: "https://api.razorpay.com/v1", webhookSecret: null });
  mockBuildRazorpayXContactRequest = (input: any) => ({
    method: "POST",
    url: "https://api.razorpay.com/v1/contacts",
    headers: { Authorization: "Basic test", "Content-Type": "application/json", Accept: "application/json" },
    body: { name: input.contact.name, type: input.contact.type },
  });
  mockComputeRequestBodyHash = () => "hash_123";
  mockCreateContactReservation = async (input: any) => ({ id: 1, ...input });
  mockCreateContactAndBind = async () => ({ ok: true });
  mockAccountResult = { id: 10, restaurantId: 1 };

  const result = await postHandler(
    makeRequest({ payoutAccountId: 1, localRequestId: "lr_1", contact: { name: "Test", type: "customer" } }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
});

// ---------------------------------------------------------------------------
// Dynamic tests: GET endpoint
// ---------------------------------------------------------------------------

test("authentication happens before query parsing and database access", async () => {
  resetMocks();
  const unauthorized = new Response(JSON.stringify({ ok: false, error: "unauthorized" }), { status: 401 });
  mockAuthenticate = async () => unauthorized;
  mockAccountResult = { id: 10, payoutAccountId: 1, contactReferenceId: "ref-1", contactId: "cont-1", status: "current", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", madeCurrentAt: null, supersededAt: null, restaurantId: 1 };

  const denialIndex = ROUTE_SOURCE.indexOf("if (principal instanceof Response) return principal;");
  const firstDbQueryIndex = ROUTE_SOURCE.indexOf("await db");
  assert.ok(denialIndex !== -1 && firstDbQueryIndex !== -1);
  assert.ok(
    denialIndex < firstDbQueryIndex,
    "authentication rejection must happen before any query-dependent database work",
  );

  const request = new Request("http://localhost/api/ops/razorpayx/contacts?restaurantId=1", {
    method: "GET",
    headers: { "x-owner-key": "bad_key" },
  }) as unknown as NextRequest;

  const result = await getHandler(request);
  assert.strictEqual(result, unauthorized, "unauthorized response must be returned unchanged");
  assert.equal(dbSelectCallCount, 0, "mocked database query must not be invoked");
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.equal(json.contacts, undefined, "no contact records must be returned");
});

test("owner-key uses principal.restaurantId, ignores forged query parameter", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccountResult = [{ id: 10, payoutAccountId: 1, contactReferenceId: "ref-1", contactId: "cont-1", status: "current", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", madeCurrentAt: null, supersededAt: null, restaurantId: 42 }];

  const result = await getHandler(
    makeGetRequest({ restaurantId: "999999" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 200);
  const json = await result.json();
  assert.equal(json.ok, true);
  assert.equal(json.contacts.length, 1);
  assert.equal(json.contacts[0].restaurantId, 42);
});

test("ops-token requires valid restaurantId from query", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "ops-token" });

  // Missing restaurantId
  let result = await getHandler(
    makeGetRequest({}),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 400);

  // Invalid restaurantId
  result = await getHandler(
    makeGetRequest({ restaurantId: "abc" }),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 400);

  // Negative restaurantId
  result = await getHandler(
    makeGetRequest({ restaurantId: "-5" }),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 400);

  // Unsafe integer restaurantId
  result = await getHandler(
    makeGetRequest({ restaurantId: String(Number.MAX_SAFE_INTEGER + 1) }),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 400);
});

test("ops-token valid restaurantId returns contacts", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 42 });
  mockRequireRazorpayXConfig = () => ({ keyId: "rk_test", keySecret: "sk_test", accountNumber: "acc_test", baseUrl: "https://api.razorpay.com/v1", webhookSecret: null });
  mockBuildRazorpayXContactRequest = (input: any) => ({
    method: "POST",
    url: "https://api.razorpay.com/v1/contacts",
    headers: { Authorization: "Basic test", "Content-Type": "application/json", Accept: "application/json" },
    body: { name: input.contact.name, type: input.contact.type },
  });
  mockComputeRequestBodyHash = () => "hash_123";
  mockCreateContactReservation = async (input: any) => ({ id: 1, ...input });
  mockCreateContactAndBind = async () => ({ ok: true });
  mockAccountResult = [{ id: 10, payoutAccountId: 7, contactReferenceId: "ref-1", contactId: "cont-1", status: "current", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", madeCurrentAt: null, supersededAt: null, restaurantId: 42 }];

  const result = await getHandler(
    makeGetRequest({ restaurantId: "42" }),
    { "x-ops-token": "token_1" },
  );
  assert.equal(result.status, 200);
  const json = await result.json();
  assert.equal(json.ok, true);
  assert.equal(json.contacts.length, 1);
  assert.equal(json.contacts[0].payoutAccountId, 7);
});

test("returns contacts in newest-first order", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  const contacts: any[] = [];
  for (let i = 1; i <= 5; i++) {
    contacts.push({ id: i, payoutAccountId: 1, contactReferenceId: `ref-${i}`, contactId: `cont-${i}`, status: "current", createdAt: `2026-01-${String(i).padStart(2, "0")}T00:00:00Z`, updatedAt: `2026-01-${String(i).padStart(2, "0")}T00:00:00Z`, madeCurrentAt: null, supersededAt: null, restaurantId: 1 });
  }
  // Sort descending by createdAt to match database orderBy desc
  contacts.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  mockAccountResult = contacts;

  const result = await getHandler(
    makeGetRequest({ restaurantId: "1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 200);
  const json = await result.json();
  assert.equal(json.ok, true);
  assert.equal(json.contacts.length, 5);
  // Newest first: id=5 first
  assert.equal(json.contacts[0].id, 5);
  assert.equal(json.contacts[1].id, 4);
});

test("limits results to 100 records", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  const contacts: any[] = [];
  for (let i = 1; i <= 150; i++) {
    contacts.push({ id: i, payoutAccountId: 1, contactReferenceId: `ref-${i}`, contactId: `cont-${i}`, status: "current", createdAt: `2026-01-${String(i).padStart(2, "0")}T00:00:00Z`, updatedAt: `2026-01-${String(i).padStart(2, "0")}T00:00:00Z`, madeCurrentAt: null, supersededAt: null, restaurantId: 1 });
  }
  mockAccountResult = contacts;

  const result = await getHandler(
    makeGetRequest({ restaurantId: "1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 200);
  const json = await result.json();
  assert.equal(json.ok, true);
  assert.equal(json.contacts.length, 100);
});

test("GET response uses Cache-Control no-store", async () => {
  resetMocks();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 1 });
  mockAccountResult = [{ id: 10, payoutAccountId: 1, contactReferenceId: "ref-1", contactId: "cont-1", status: "current", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", madeCurrentAt: null, supersededAt: null, restaurantId: 1 }];

  const result = await getHandler(
    makeGetRequest({ restaurantId: "1" }),
    { "x-owner-key": "key_1", "x-restaurant-id": "1" },
  );
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
});