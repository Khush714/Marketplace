/**
 * Static contract tests for the RazorpayX reconciliation queue route.
 *
 * Reads the route source with node:fs and asserts the read-only,
 * authenticated, provider-free contract without touching a database,
 * environment variables, or the network.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (relative: string) =>
  readFileSync(join(process.cwd(), relative), "utf8").replace(/\r\n/g, "\n");

const ROUTE_SOURCE = read("src/app/api/ops/razorpayx/reconciliation/route.ts");

test("route exports only GET", () => {
  const functionExports = ROUTE_SOURCE.match(/^export async function (\w+)\(/gm);
  assert.ok(functionExports, "route must export at least one handler");
  const handlerNames = functionExports.map((m) => m.match(/^export async function (\w+)\(/)?.[1]);
  assert.deepEqual(handlerNames, ["GET"], "GET must be the only exported handler");
  assert.equal(
    ROUTE_SOURCE.includes("export async function POST"),
    false,
    "POST must not be exported",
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

test("requireOpsToken runs before the database query and denial is returned unchanged", () => {
  const requireOpsTokenIndex = ROUTE_SOURCE.indexOf("requireOpsToken(req)");
  const firstDbIndex = ROUTE_SOURCE.indexOf(".select({");
  assert.ok(requireOpsTokenIndex !== -1, "requireOpsToken must be called");
  assert.ok(firstDbIndex !== -1, "database query must be present");
  assert.ok(
    requireOpsTokenIndex < firstDbIndex,
    "requireOpsToken must run before the first database query",
  );

  const deniedReturnIndex = ROUTE_SOURCE.indexOf("if (denied) return denied;");
  assert.ok(
    deniedReturnIndex !== -1,
    "denial must be returned unchanged",
  );
  assert.ok(
    deniedReturnIndex < firstDbIndex,
    "denial check must occur before the first database query",
  );
});

test("fund-account reservations filter provider to razorpayx and status to reconciliation_required", () => {
  assert.match(
    ROUTE_SOURCE,
    /eq\(merchantPayoutRazorpayxFundAccountReservations\.provider,\s*"razorpayx"\)/,
    "fund-account provider filter must be razorpayx",
  );
  assert.match(
    ROUTE_SOURCE,
    /eq\(merchantPayoutRazorpayxFundAccountReservations\.status,\s*"reconciliation_required"\)/,
    "fund-account status filter must be reconciliation_required",
  );
  assert.match(
    ROUTE_SOURCE,
    /and\(/,
    "fund-account filters must be combined with and",
  );
});

test("contact reservations filter provider to razorpayx and status to reconciliation_required", () => {
  assert.match(
    ROUTE_SOURCE,
    /eq\(merchantPayoutRazorpayxContactReservations\.provider,\s*"razorpayx"\)/,
    "contact provider filter must be razorpayx",
  );
  assert.match(
    ROUTE_SOURCE,
    /eq\(merchantPayoutRazorpayxContactReservations\.status,\s*"reconciliation_required"\)/,
    "contact status filter must be reconciliation_required",
  );
});

test("results are ordered newest-first and limited to 100", () => {
  assert.match(
    ROUTE_SOURCE,
    /desc\(merchantPayoutRazorpayxFundAccountReservations\.createdAt\)/,
    "fund-account results must be ordered by createdAt descending",
  );
  assert.match(
    ROUTE_SOURCE,
    /desc\(merchantPayoutRazorpayxContactReservations\.createdAt\)/,
    "contact results must be ordered by createdAt descending",
  );
  assert.match(
    ROUTE_SOURCE,
    /desc\(merchantPayoutRazorpayxReconciliationEvidence\.createdAt\)/,
    "evidence results must be ordered by createdAt descending",
  );
  assert.match(
    ROUTE_SOURCE,
    /\.limit\(100\)/g,
    "all three queries must be limited to 100",
  );
});

const FUND_ACCOUNT_FIELDS = [
  "id",
  "restaurantId",
  "payoutAccountId",
  "contactRowId",
  "localRequestId",
  "providerContactId",
  "providerFundAccountId",
  "destinationVersion",
  "accountType",
  "bankPayoutMode",
  "errorCode",
  "createdAt",
  "updatedAt",
  "reconciliationRequiredAt",
];

test("fund-account explicit selected fields include the approved reconciliation metadata", () => {
  for (const field of FUND_ACCOUNT_FIELDS) {
    assert.match(
      ROUTE_SOURCE,
      new RegExp(`${field}: merchantPayoutRazorpayxFundAccountReservations\\.${field}`),
      `fund-account field ${field} must be explicitly selected`,
    );
  }
});

const CONTACT_RESERVATION_FIELDS = [
  "id",
  "restaurantId",
  "payoutAccountId",
  "localRequestId",
  "providerContactId",
  "providerContactReference",
  "errorCode",
  "createdAt",
  "updatedAt",
  "reconciliationRequiredAt",
];

const EVIDENCE_FIELDS = [
  "id",
  "restaurantId",
  "contactReservationId",
  "fundAccountReservationId",
  "eventType",
  "recordedBy",
  "evidenceNote",
  "evidenceReference",
  "createdAt",
];

test("evidence explicit selected fields include the approved reconciliation metadata", () => {
  for (const field of EVIDENCE_FIELDS) {
    assert.match(
      ROUTE_SOURCE,
      new RegExp(`${field}: merchantPayoutRazorpayxReconciliationEvidence\\.${field}`),
      `evidence field ${field} must be explicitly selected`,
    );
  }
});

test("contact-reservation explicit selected fields include the approved reconciliation metadata", () => {
  for (const field of CONTACT_RESERVATION_FIELDS) {
    assert.match(
      ROUTE_SOURCE,
      new RegExp(`${field}: merchantPayoutRazorpayxContactReservations\\.${field}`),
      `contact field ${field} must be explicitly selected`,
    );
  }
});

test("sensitive contact fields are not selected or returned", () => {
  const forbiddenContactFields = [
    "requestBodyHash",
    "contactIdentityHash",
    "contactIdentityHashKeyVersion",
    "errorDetail",
  ];
  for (const field of forbiddenContactFields) {
    assert.ok(
      !ROUTE_SOURCE.includes(field),
      `contact field ${field} must not be selected or returned`,
    );
  }
});

test("encrypted destination, fingerprint, request body hash, and raw destination are not selected", () => {
  const forbiddenFields = [
    "encryptedDestination",
    "destinationFingerprint",
    "destinationFingerprintKeyVersion",
    "destinationEncryptionKeyVersion",
    "requestBodyHash",
  ];
  for (const field of forbiddenFields) {
    assert.ok(
      !ROUTE_SOURCE.includes(field),
      `field ${field} must not be selected or returned`,
    );
  }
});

test("success and failure responses use Cache-Control no-store", () => {
  const noStoreCount = (ROUTE_SOURCE.match(/Cache-Control":\s*"no-store"/g) ?? []).length;
  assert.ok(
    noStoreCount >= 2,
    "success and error responses must set Cache-Control: no-store",
  );
});

test("route contains no provider HTTP calls or database mutations", () => {
  assert.ok(
    !ROUTE_SOURCE.includes("fetch("),
    "route must not call fetch (no provider HTTP calls)",
  );
  assert.ok(
    !ROUTE_SOURCE.includes(".insert("),
    "route must not insert records",
  );
  assert.ok(
    !ROUTE_SOURCE.includes(".update("),
    "route must not update records",
  );
  assert.ok(
    !ROUTE_SOURCE.includes(".delete("),
    "route must not delete records",
  );
  assert.ok(
    !ROUTE_SOURCE.includes("razorpayx-payouts"),
    "route must not import the RazorpayX payouts service",
  );
});
