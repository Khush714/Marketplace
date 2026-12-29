/**
 * Static and dynamic contract tests for the RazorpayX reconciliation evidence route.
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

const ROUTE_SOURCE = read("src/app/api/ops/razorpayx/reconciliation/evidence/route.ts");

const require = createRequire(import.meta.url);
const Module = require("module").Module;
const originalLoad = Module._load;

// Shared mutable mock state
let mockServiceBehavior: "success" | "error" | "non-error" = "success";
let mockServiceErrorMessage: string = "Service error";
let mockServiceNonErrorValue: any = null;
let capturedInput: any = null;

// ---------------------------------------------------------------------------
// Dynamic test setup: mock the service module
// ---------------------------------------------------------------------------

let postHandler: any;

test("setup: mock service module and capture arguments", async () => {
  Module._load = function (request: string, parent: any, isMain: boolean) {
    if (request === "server-only") {
      return { __esModule: true, default: {} };
    }
    if (request === "@/lib/razorpayx-payouts-service") {
      return {
        recordRazorpayXReconciliationEvidence: async (input: any) => {
          capturedInput = input;
          if (mockServiceBehavior === "error") {
            throw new Error(mockServiceErrorMessage);
          }
          if (mockServiceBehavior === "non-error") {
            throw mockServiceNonErrorValue;
          }
          return { evidenceRowId: 1 };
        },
      };
    }
    return originalLoad.apply(this, arguments);
  };
  try {
    const mod = await import("../src/app/api/ops/razorpayx/reconciliation/evidence/route.ts");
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

test("requireOpsToken runs before body parsing and service invocation", () => {
  const requireOpsTokenIndex = ROUTE_SOURCE.indexOf("requireOpsToken(req)");
  const readJsonBodyIndex = ROUTE_SOURCE.indexOf("readJsonBody(req)");
  const recordCallIndex = ROUTE_SOURCE.indexOf("recordRazorpayXReconciliationEvidence(");

  assert.ok(requireOpsTokenIndex !== -1, "requireOpsToken must be called");
  assert.ok(readJsonBodyIndex !== -1, "readJsonBody must be called");
  assert.ok(recordCallIndex !== -1, "recordRazorpayXReconciliationEvidence call must be present");
  assert.ok(
    requireOpsTokenIndex < readJsonBodyIndex,
    "authentication must run before body parsing",
  );
  assert.ok(
    readJsonBodyIndex < recordCallIndex,
    "body parsing must run before service invocation",
  );
});

test("unauthorized response is returned unchanged", () => {
  const deniedReturnIndex = ROUTE_SOURCE.indexOf("if (denied) return denied;");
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

test("correct arguments reach the service", () => {
  const callStart = ROUTE_SOURCE.indexOf("recordRazorpayXReconciliationEvidence(");
  const callEnd = ROUTE_SOURCE.indexOf("});", callStart);
  const callBody = ROUTE_SOURCE.slice(callStart, callEnd);

  assert.ok(callStart !== -1, "service call must be present");
  assert.ok(callBody.includes("restaurantId"), "restaurantId must be passed");
  assert.ok(callBody.includes("contactReservationId"), "contactReservationId must be passed");
  assert.ok(callBody.includes("fundAccountReservationId"), "fundAccountReservationId must be passed");
  assert.ok(callBody.includes('actor: "ops"'), "actor must be hardcoded to ops");
  assert.ok(callBody.includes("evidenceNote"), "evidenceNote must be passed");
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
  return new Request("http://localhost/api/ops/razorpayx/reconciliation/evidence", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

function resetMock() {
  mockServiceBehavior = "success";
  mockServiceErrorMessage = "Service error";
  mockServiceNonErrorValue = null;
  capturedInput = null;
}

test("invalid restaurantId is rejected", async () => {
  for (const restaurantId of [-1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    resetMock();
    const result = await postHandler(
      makeRequest({ restaurantId, contactReservationId: 10, evidenceNote: "test note" }),
    );
    assert.equal(result.status, 400);
    const json = await result.json();
    assert.equal(json.ok, false);
    assert.ok(/restaurantId/.test(json.error));
    assert.equal(capturedInput, null, "service must not be invoked");
  }
});

test("invalid contactReservationId is rejected", async () => {
  for (const contactReservationId of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    resetMock();
    const result = await postHandler(
      makeRequest({ restaurantId: 1, contactReservationId, evidenceNote: "test note" }),
    );
    assert.equal(result.status, 400);
    const json = await result.json();
    assert.equal(json.ok, false);
    assert.ok(/contactReservationId/.test(json.error));
    assert.equal(capturedInput, null, "service must not be invoked");
  }
});

test("invalid fundAccountReservationId is rejected", async () => {
  for (const fundAccountReservationId of [-3, 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    resetMock();
    const result = await postHandler(
      makeRequest({ restaurantId: 1, fundAccountReservationId, evidenceNote: "test note" }),
    );
    assert.equal(result.status, 400);
    const json = await result.json();
    assert.equal(json.ok, false);
    assert.ok(/fundAccountReservationId/.test(json.error));
    assert.equal(capturedInput, null, "service must not be invoked");
  }
});

test("neither selector supplied → rejected", async () => {
  resetMock();
  const result = await postHandler(
    makeRequest({ restaurantId: 1, evidenceNote: "test note" }),
  );
  assert.equal(result.status, 400);
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.ok(/contactReservationId or fundAccountReservationId/.test(json.error));
});

test("both selectors supplied → rejected", async () => {
  resetMock();
  const result = await postHandler(
    makeRequest({
      restaurantId: 1,
      contactReservationId: 10,
      fundAccountReservationId: 20,
      evidenceNote: "test note",
    }),
  );
  assert.equal(result.status, 400);
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.ok(/Only one of/.test(json.error));
});

test("empty evidenceNote is rejected", async () => {
  resetMock();
  const result = await postHandler(
    makeRequest({ restaurantId: 1, contactReservationId: 10, evidenceNote: "   " }),
  );
  assert.equal(result.status, 400);
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.ok(/evidenceNote/.test(json.error));
});

test("invalid evidenceReference is rejected", async () => {
  resetMock();
  const result = await postHandler(
    makeRequest({
      restaurantId: 1,
      contactReservationId: 10,
      evidenceNote: "test note",
      evidenceReference: "   ",
    }),
  );
  assert.equal(result.status, 400);
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.ok(/evidenceReference/.test(json.error));
});

test("oversized evidenceReference is rejected", async () => {
  resetMock();
  const result = await postHandler(
    makeRequest({
      restaurantId: 1,
      contactReservationId: 10,
      evidenceNote: "test note",
      evidenceReference: "x".repeat(201),
    }),
  );
  assert.equal(result.status, 400);
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.ok(/evidenceReference/.test(json.error));
});

test("client-supplied actor is ignored and 'ops' is used instead", async () => {
  resetMock();
  const result = await postHandler(
    makeRequest({
      restaurantId: 1,
      contactReservationId: 10,
      evidenceNote: "test note",
      actor: "hacker",
    }),
  );
  assert.equal(result.status, 200);
  const json = await result.json();
  assert.equal(json.ok, true);
  assert.equal(capturedInput.actor, "ops");
});

test("correct arguments reach the selection service", async () => {
  resetMock();
  const result = await postHandler(
    makeRequest({
      restaurantId: 42,
      fundAccountReservationId: 7,
      evidenceNote: "evidence details",
    }),
  );
  assert.equal(result.status, 200);
  assert.equal(capturedInput.restaurantId, 42);
  assert.equal(capturedInput.fundAccountReservationId, 7);
  assert.equal(capturedInput.actor, "ops");
  assert.equal(capturedInput.evidenceNote, "evidence details");
});

test("service errors are handled safely", async () => {
  resetMock();
  mockServiceBehavior = "error";
  mockServiceErrorMessage = "Contact reservation 10 not found for restaurant 1.";
  const result = await postHandler(
    makeRequest({ restaurantId: 1, contactReservationId: 10, evidenceNote: "test note" }),
  );
  assert.equal(result.status, 400);
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.equal(json.error, "Contact reservation 10 not found for restaurant 1.");
});

test("success response uses no-store", async () => {
  resetMock();
  const result = await postHandler(
    makeRequest({ restaurantId: 1, contactReservationId: 10, evidenceNote: "test note" }),
  );
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
});

test("error response uses no-store", async () => {
  resetMock();
  mockServiceBehavior = "error";
  mockServiceErrorMessage = "Restaurant 1 not found.";
  const result = await postHandler(
    makeRequest({ restaurantId: 1, contactReservationId: 10, evidenceNote: "test note" }),
  );
  assert.equal(result.status, 400);
  assert.equal(result.headers.get("cache-control"), "no-store");
  const json = await result.json();
  assert.equal(json.ok, false);
  assert.ok(/Restaurant 1 not found/.test(json.error));
});

test("evidence row insert failure returns generic failure", async () => {
  resetMock();
  mockServiceBehavior = "error";
  mockServiceErrorMessage = "Evidence row insert returned no row.";
  const result = await postHandler(
    makeRequest({ restaurantId: 1, contactReservationId: 10, evidenceNote: "test note" }),
  );
  assert.equal(result.status, 400);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.deepEqual(await result.json(), { ok: false, error: "Evidence recording failed." });
});

test("recognized domain error from the service is preserved", async () => {
  resetMock();
  mockServiceBehavior = "error";
  mockServiceErrorMessage = "Contact reservation 10 not found for restaurant 1.";
  const result = await postHandler(
    makeRequest({ restaurantId: 1, contactReservationId: 10, evidenceNote: "test note" }),
  );
  assert.equal(result.status, 400);
  assert.deepEqual(await result.json(), {
    ok: false,
    error: "Contact reservation 10 not found for restaurant 1.",
  });
});

test("unrecognized service error returns generic failure without leaking connection string", async () => {
  resetMock();
  const sensitiveDetail = "Database connection failed: postgresql://user:secret@internal-host/private";
  mockServiceBehavior = "error";
  mockServiceErrorMessage = sensitiveDetail;
  const result = await postHandler(
    makeRequest({ restaurantId: 1, contactReservationId: 10, evidenceNote: "test note" }),
  );
  assert.equal(result.status, 400);
  assert.equal(result.headers.get("cache-control"), "no-store");
  const bodyText = await result.text();
  assert.deepEqual(JSON.parse(bodyText), { ok: false, error: "Evidence recording failed." });
  assert.equal(bodyText.includes("secret"), false, "response body must not expose the password");
  assert.equal(bodyText.includes("internal-host"), false, "response body must not expose the host");
  assert.equal(bodyText.includes("postgresql://"), false, "response body must not expose the connection string");
});

test("non-Error thrown value returns generic failure", async () => {
  resetMock();
  const sensitiveDetail = "postgresql://user:secret@internal-host/private";
  mockServiceBehavior = "non-error";
  mockServiceNonErrorValue = { detail: sensitiveDetail };
  const result = await postHandler(
    makeRequest({ restaurantId: 1, contactReservationId: 10, evidenceNote: "test note" }),
  );
  assert.equal(result.status, 400);
  assert.equal(result.headers.get("cache-control"), "no-store");
  const bodyText = await result.text();
  assert.deepEqual(JSON.parse(bodyText), { ok: false, error: "Evidence recording failed." });
  assert.equal(bodyText.includes(sensitiveDetail), false, "response body must not expose the thrown value");
});
