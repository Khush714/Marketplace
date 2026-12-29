/**
 * Static and dynamic contract tests for the RazorpayX fund-account selection route.
 *
 * Reads the route source with node:fs for static contract assertions, and
 * dynamically tests the route handler with a mocked service to verify
 * argument passing and actor isolation. No database, provider, or network
 * access.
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

const ROUTE_SOURCE = read("src/app/api/ops/razorpayx/fund-accounts/select/route.ts");

const require = createRequire(import.meta.url);
const Module = require("module").Module;
const originalLoad = Module._load;

// Shared mutable mock state
let mockServiceBehavior: "success" | "error" = "success";
let mockServiceErrorMessage: string = "Service error";
let capturedInput: any = null;
let mockAuthenticate: any = async () => ({ kind: "ops-token" });
let bodyParseCount = 0;
let serviceCallCount = 0;

// ---------------------------------------------------------------------------
// Dynamic test setup: mock authentication, body parsing counter, and service
// ---------------------------------------------------------------------------

let postHandler: any;

test("setup: mock service module and capture arguments", async () => {
  Module._load = function (request: string, parent: any, isMain: boolean) {
    if (request === "server-only") {
      return { __esModule: true, default: {} };
    }
    if (request === "@/lib/ops-auth") {
      return {
        authenticateMerchantPayoutOps: async (req: any) => mockAuthenticate(req),
      };
    }
    if (request === "@/lib/abuse") {
      const realAbuse = originalLoad.apply(this, arguments);
      return {
        ...realAbuse,
        readJsonBody: async (req: any) => {
          bodyParseCount++;
          return realAbuse.readJsonBody(req);
        },
      };
    }
    if (request === "@/lib/razorpayx-payouts-service") {
      return {
        selectRazorpayXFundAccount: async (input: any) => {
          serviceCallCount++;
          capturedInput = input;
          if (mockServiceBehavior === "error") {
            throw new Error(mockServiceErrorMessage);
          }
          return { fundAccountRowId: input.fundAccountRowId, providerFundAccountId: "fa_selected_1" };
        },
      };
    }
    return originalLoad.apply(this, arguments);
  };
  try {
    const mod = await import("../src/app/api/ops/razorpayx/fund-accounts/select/route.ts");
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
  const handlerNames = functionExports.map((m) => m.match(/^export async function (\w+)\(/)?.[1]);
  assert.deepEqual(handlerNames, ["POST"], "POST must be the only exported handler");
  assert.equal(
    ROUTE_SOURCE.includes("export async function GET"),
    false,
    "GET must not be exported",
  );
  assert.equal(
    ROUTE_SOURCE.includes("export async function PUT"),
    false,
    "PUT must not be exported",
  );
  assert.equal(
    ROUTE_SOURCE.includes("export async function PATCH"),
    false,
    "PATCH must not be exported",
  );
  assert.equal(
    ROUTE_SOURCE.includes("export async function DELETE"),
    false,
    "DELETE must not be exported",
  );
});

test("authenticateMerchantPayoutOps runs before body parsing and service invocation", () => {
  const authIndex = ROUTE_SOURCE.indexOf("authenticateMerchantPayoutOps(req)");
  const readJsonBodyIndex = ROUTE_SOURCE.indexOf("readJsonBody(req)");
  const selectCallIndex = ROUTE_SOURCE.indexOf("await selectRazorpayXFundAccount");

  assert.ok(authIndex !== -1, "authenticateMerchantPayoutOps must be called");
  assert.ok(readJsonBodyIndex !== -1, "readJsonBody must be called");
  assert.ok(selectCallIndex !== -1, "selectRazorpayXFundAccount call must be present");
  assert.ok(
    authIndex < readJsonBodyIndex,
    "authentication must run before body parsing",
  );
  assert.ok(
    authIndex < selectCallIndex,
    "authentication must run before service invocation",
  );
  assert.ok(
    readJsonBodyIndex < selectCallIndex,
    "body parsing must run before service invocation",
  );
});

test("unauthorized response is returned unchanged", () => {
  const deniedReturnIndex = ROUTE_SOURCE.indexOf("if (principal instanceof Response) return principal;");
  assert.ok(
    deniedReturnIndex !== -1,
    "denial must be returned unchanged",
  );
  assert.ok(
    deniedReturnIndex < ROUTE_SOURCE.indexOf("readJsonBody(req)"),
    "denial check must occur before body parsing",
  );
});

test("client-supplied actor is ignored", () => {
  assert.match(
    ROUTE_SOURCE,
    /actor:\s*"ops"/,
    "actor must be hardcoded to 'ops', not taken from client input",
  );
  assert.ok(
    !ROUTE_SOURCE.includes("body.actor"),
    "client-supplied actor must not be read from the request body",
  );
});

test("correct arguments reach the selection service", () => {
  assert.match(
    ROUTE_SOURCE,
    /restaurantId,\s*\n\s*fundAccountRowId,\s*\n\s*actor:\s*"ops",\s*\n\s*reason/,
    "service must be called with restaurantId, fundAccountRowId, actor, and reason",
  );
  assert.match(
    ROUTE_SOURCE,
    /restaurantId/,
    "restaurantId must be passed to the service",
  );
  assert.match(
    ROUTE_SOURCE,
    /fundAccountRowId/,
    "fundAccountRowId must be passed to the service",
  );
  assert.match(
    ROUTE_SOURCE,
    /reason/,
    "reason must be passed to the service",
  );
});

test("success and failure responses use Cache-Control no-store", () => {
  const noStoreCount = (ROUTE_SOURCE.match(/Cache-Control":\s*"no-store"/g) ?? []).length;
  assert.ok(
    noStoreCount >= 2,
    "success and error responses must both set Cache-Control: no-store",
  );
});

test("route does not call provider or mutate database directly", () => {
  assert.ok(
    !ROUTE_SOURCE.includes("fetch("),
    "route must not call fetch (no provider HTTP calls)",
  );
  assert.ok(
    !ROUTE_SOURCE.includes("await db"),
    "route must not access the database directly",
  );
});

// ---------------------------------------------------------------------------
// Dynamic tests: validation and argument passing
// ---------------------------------------------------------------------------

function makeRequest(body: Record<string, unknown>): NextRequest {
  return new Request("http://localhost/api/ops/razorpayx/fund-accounts/select", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

function resetMock() {
  mockServiceBehavior = "success";
  mockServiceErrorMessage = "Service error";
  capturedInput = null;
  mockAuthenticate = async () => ({ kind: "ops-token" });
  bodyParseCount = 0;
  serviceCallCount = 0;
}

test("invalid restaurantId is rejected", async () => {
  resetMock();
  const result = await postHandler(makeRequest({ restaurantId: -1, fundAccountRowId: 5, reason: "test" }));
  assert.equal(result.status, 400);
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.ok(/restaurantId/.test(json.error));
});

test("invalid fundAccountRowId is rejected", async () => {
  resetMock();
  const result = await postHandler(makeRequest({ restaurantId: 1, fundAccountRowId: 0, reason: "test" }));
  assert.equal(result.status, 400);
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.ok(/fundAccountRowId/.test(json.error));
});

test("empty reason is rejected", async () => {
  resetMock();
  const result = await postHandler(makeRequest({ restaurantId: 1, fundAccountRowId: 5, reason: "   " }));
  assert.equal(result.status, 400);
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.ok(/reason/.test(json.error));
});

test("client-supplied actor is ignored and 'ops' is used instead", async () => {
  resetMock();
  const result = await postHandler(makeRequest({ restaurantId: 1, fundAccountRowId: 5, reason: "test", actor: "hacker" }));
  assert.equal(result.status, 200);
  const json = await result.json();
  assert.equal(json.ok, true);
  assert.equal(capturedInput.actor, "ops");
});

test("correct arguments reach the selection service", async () => {
  resetMock();
  const result = await postHandler(makeRequest({ restaurantId: 42, fundAccountRowId: 7, reason: "selection reason" }));
  assert.equal(result.status, 200);
  assert.equal(capturedInput.restaurantId, 42);
  assert.equal(capturedInput.fundAccountRowId, 7);
  assert.equal(capturedInput.actor, "ops");
  assert.equal(capturedInput.reason, "selection reason");
});

test("success response uses no-store", async () => {
  resetMock();
  const result = await postHandler(makeRequest({ restaurantId: 1, fundAccountRowId: 5, reason: "test" }));
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
});

test("error response uses no-store", async () => {
  const sensitiveDetail = "Database connection failed: postgresql://user:secret@internal-host/private";
  mockServiceBehavior = "error";
  mockServiceErrorMessage = sensitiveDetail;
  try {
    const result = await postHandler(makeRequest({ restaurantId: 1, fundAccountRowId: 5, reason: "test" }));
    assert.equal(result.status, 400);
    assert.equal(result.headers.get("cache-control"), "no-store");
    const bodyText = await result.text();
    assert.deepEqual(JSON.parse(bodyText), { ok: false, error: "Fund account selection failed." });
    assert.equal(bodyText.includes("secret"), false, "response body must not expose the password");
    assert.equal(bodyText.includes("internal-host"), false, "response body must not expose the host");
    assert.equal(bodyText.includes("postgresql://"), false, "response body must not expose the connection string");
  } finally {
    resetMock();
  }
});

// ---------------------------------------------------------------------------
// Dynamic tests: authentication principals
// ---------------------------------------------------------------------------

test("unauthenticated request returns the auth response unchanged without parsing body or calling service", async () => {
  resetMock();
  const unauthorized = Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  mockAuthenticate = async () => unauthorized;

  const req = makeRequest({ restaurantId: 1, fundAccountRowId: 5, reason: "test" });
  const result = await postHandler(req);

  assert.strictEqual(result, unauthorized);
  assert.equal(bodyParseCount, 0);
  assert.equal(serviceCallCount, 0);
  assert.equal(req.bodyUsed, false);
});

test("owner-key principal uses authenticated restaurantId instead of forged body restaurantId", async () => {
  resetMock();
  mockAuthenticate = async () => ({ kind: "owner-key", restaurantId: 99 });

  const result = await postHandler(makeRequest({ restaurantId: 1, fundAccountRowId: 5, reason: "test" }));

  assert.equal(result.status, 200);
  assert.equal(capturedInput.restaurantId, 99);
  assert.equal(capturedInput.fundAccountRowId, 5);
  assert.equal(capturedInput.actor, "ops");
  assert.equal(capturedInput.reason, "test");
});

test("ops-token principal accepts a valid positive safe-integer restaurantId from the body", async () => {
  resetMock();
  mockAuthenticate = async () => ({ kind: "ops-token" });

  const result = await postHandler(makeRequest({ restaurantId: 42, fundAccountRowId: 7, reason: "test" }));

  assert.equal(result.status, 200);
  assert.equal(capturedInput.restaurantId, 42);
});

test("ops-token principal rejects missing, invalid, and unsafe-integer restaurantId without calling service", async () => {
  const invalidBodies: Record<string, unknown>[] = [
    { fundAccountRowId: 5, reason: "test" },
    { restaurantId: null, fundAccountRowId: 5, reason: "test" },
    { restaurantId: "42", fundAccountRowId: 5, reason: "test" },
    { restaurantId: 0, fundAccountRowId: 5, reason: "test" },
    { restaurantId: -1, fundAccountRowId: 5, reason: "test" },
    { restaurantId: 1.5, fundAccountRowId: 5, reason: "test" },
    { restaurantId: Number.MAX_SAFE_INTEGER + 1, fundAccountRowId: 5, reason: "test" },
    { restaurantId: Number.MIN_SAFE_INTEGER - 1, fundAccountRowId: 5, reason: "test" },
  ];

  for (const body of invalidBodies) {
    resetMock();
    mockAuthenticate = async () => ({ kind: "ops-token" });

    const result = await postHandler(makeRequest(body));

    assert.equal(result.status, 400);
    const json = await result.json();
    assert.equal(json.ok, false);
    assert.match(json.error, /restaurantId/);
    assert.equal(serviceCallCount, 0);
  }
});
