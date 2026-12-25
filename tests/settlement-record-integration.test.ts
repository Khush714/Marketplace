/**
 * Isolated tests for the captured-payment -> settlement-record -> Available
 * ledger credit integration. Pure policy is exercised directly; server wiring
 * is checked by source contract so no database, provider or secrets are needed.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  DEFAULT_SETTLEMENT_LOOKBACK_DAYS,
  DEFAULT_SETTLEMENT_RECORD_LIMIT,
  MAX_SETTLEMENT_RECORD_LIMIT,
  MAX_SETTLEMENT_WINDOW_MS,
  assertSettlementEligible,
  decideSettlementAction,
  existingRecordMatchesCalculation,
  hasSignedAgreementEvidence,
  isCreditableNetPayablePaise,
  orderEligibleLedgerKey,
  resolveSettlementRecordLimit,
  resolveSettlementRecordWindow,
  SettlementBlockedError,
  type ExpectedSettlementRecord,
  type SignedAgreementEvidence,
} from "../src/lib/settlement-record-core";

const read = (relative: string) => readFileSync(join(process.cwd(), relative), "utf8").replace(/\r\n/g, "\n");

const CAPTURED_AT = new Date("2026-12-25T10:00:00.000Z");
const SIGNED_EVIDENCE: SignedAgreementEvidence = {
  termsHash: "hash_abc",
  signedAt: new Date("2026-01-01T00:00:00.000Z"),
  signedPdfUrl: "https://example.invalid/agreement.pdf",
  esignReference: null,
  esignProvider: null,
};

const EXPECTED: ExpectedSettlementRecord = {
  externalId: "payment:PAY-123",
  sourceType: "ONLINE_PAYMENT",
  calculationVersion: 1,
  currency: "INR",
  grossPaise: 10_000,
  restaurantFundedDiscountPaise: 0,
  marketplaceFundedDiscountPaise: 0,
  commissionPaise: 1_000,
  commissionGstPaise: 180,
  refundPaise: 0,
  chargebackPaise: 0,
  adjustmentPaise: 0,
  netPayablePaise: 8_820,
  commissionRateBps: 1_000,
  commissionGstRateBps: 180,
  agreementTermsId: "22222222-2222-4222-8222-222222222222",
};

test("scheduled window and row count are bounded and validated", () => {
  const now = new Date("2026-12-25T12:00:00.000Z");
  const window = resolveSettlementRecordWindow({ now });
  assert.equal(window.limit, DEFAULT_SETTLEMENT_RECORD_LIMIT);
  assert.equal(window.to.toISOString(), now.toISOString());
  assert.equal(window.from.toISOString(), new Date(now.getTime() - DEFAULT_SETTLEMENT_LOOKBACK_DAYS * 86_400_000).toISOString());

  const custom = resolveSettlementRecordWindow({ now, lookbackDays: 2, limit: 25 });
  assert.equal(custom.limit, 25);
  assert.equal(custom.to.getTime() - custom.from.getTime(), 2 * 86_400_000);

  assert.equal(resolveSettlementRecordLimit(MAX_SETTLEMENT_RECORD_LIMIT), MAX_SETTLEMENT_RECORD_LIMIT);
  for (const bad of [0, -1, 1.5, Number.NaN, MAX_SETTLEMENT_RECORD_LIMIT + 1]) {
    assert.throws(() => resolveSettlementRecordLimit(bad), SettlementBlockedError);
  }
  for (const bad of [0, 32, 1.5]) {
    assert.throws(() => resolveSettlementRecordWindow({ now, lookbackDays: bad }), SettlementBlockedError);
  }
  assert.throws(() => resolveSettlementRecordWindow({ from: now, to: now }), SettlementBlockedError);
  assert.throws(
    () => resolveSettlementRecordWindow({ from: new Date(now.getTime() - MAX_SETTLEMENT_WINDOW_MS - 1), to: now }),
    SettlementBlockedError,
  );
});

test("order_eligible ledger key is stable per settlement record", () => {
  assert.equal(orderEligibleLedgerKey(42), "ledger:order_eligible:42");
  assert.equal(orderEligibleLedgerKey(42), orderEligibleLedgerKey(42));
  assert.doesNotMatch(orderEligibleLedgerKey(42), /:\d+:\d+$/);
});

test("agreement evidence rule is strict and unchanged", () => {
  assert.equal(hasSignedAgreementEvidence(SIGNED_EVIDENCE), true);
  assert.equal(hasSignedAgreementEvidence(null), false);
  assert.equal(hasSignedAgreementEvidence({ ...SIGNED_EVIDENCE, termsHash: null }), false);
  assert.equal(hasSignedAgreementEvidence({ ...SIGNED_EVIDENCE, signedAt: null }), false);
  assert.equal(
    hasSignedAgreementEvidence({ ...SIGNED_EVIDENCE, signedPdfUrl: null, esignReference: null, esignProvider: null }),
    false,
  );
  assert.equal(
    hasSignedAgreementEvidence({ ...SIGNED_EVIDENCE, signedPdfUrl: null, esignReference: "esign_1", esignProvider: "stub" }),
    false,
  );
  assert.equal(
    hasSignedAgreementEvidence({ ...SIGNED_EVIDENCE, signedPdfUrl: null, esignReference: "esign_1", esignProvider: "digilocker" }),
    true,
  );
});

test("eligibility checks fail closed on missing capture, agreement, discount or refund", () => {
  const base = {
    orderId: 99,
    capturedAt: CAPTURED_AT,
    orderDiscountPaise: 0,
    refundedPaise: 0,
    signedTerms: SIGNED_EVIDENCE,
  };
  assert.doesNotThrow(() => assertSettlementEligible(base));
  assert.throws(() => assertSettlementEligible({ ...base, capturedAt: null }), /capture timestamp is missing/);
  assert.throws(() => assertSettlementEligible({ ...base, signedTerms: null }), /no activated, signed agreement terms/);
  assert.throws(() => assertSettlementEligible({ ...base, orderDiscountPaise: 100 }), /discount funding or refund allocation/);
  assert.throws(() => assertSettlementEligible({ ...base, refundedPaise: 100 }), /discount funding or refund allocation/);
  assert.equal(isCreditableNetPayablePaise(8_820), true);
  assert.equal(isCreditableNetPayablePaise(0), false);
  assert.equal(isCreditableNetPayablePaise(-1), false);
  assert.equal(isCreditableNetPayablePaise(1.5), false);
});

test("pre-existing record credit is blocked unless every immutable amount matches", () => {
  const matching = { ...EXPECTED, eligible: true };
  assert.equal(existingRecordMatchesCalculation(matching, EXPECTED), true);
  assert.equal(existingRecordMatchesCalculation({ ...matching, eligible: false }, EXPECTED), false);
  assert.equal(existingRecordMatchesCalculation({ ...matching, grossPaise: EXPECTED.grossPaise * 100 }, EXPECTED), false);
  assert.equal(existingRecordMatchesCalculation({ ...matching, netPayablePaise: EXPECTED.netPayablePaise * 100 }, EXPECTED), false);
  assert.equal(existingRecordMatchesCalculation({ ...matching, externalId: "payment:PAY-OTHER" }, EXPECTED), false);
  assert.equal(existingRecordMatchesCalculation({ ...matching, sourceType: "COD_CASH_HANDOVER" }, EXPECTED), false);
  assert.equal(existingRecordMatchesCalculation({ ...matching, agreementTermsId: null }, EXPECTED), false);
  assert.equal(existingRecordMatchesCalculation({ ...matching, commissionRateBps: null }, EXPECTED), false);
});

test("decision matrix credits once and never double-credits", () => {
  assert.equal(
    decideSettlementAction({ hasExistingRecord: false, existingRecordMatches: false, hasExistingCredit: false, dryRun: false }),
    "create_record_and_credit",
  );
  assert.equal(
    decideSettlementAction({ hasExistingRecord: false, existingRecordMatches: false, hasExistingCredit: false, dryRun: true }),
    "preview_create",
  );
  assert.equal(
    decideSettlementAction({ hasExistingRecord: true, existingRecordMatches: true, hasExistingCredit: false, dryRun: false }),
    "credit_existing_record",
  );
  assert.equal(
    decideSettlementAction({ hasExistingRecord: true, existingRecordMatches: true, hasExistingCredit: false, dryRun: true }),
    "preview_credit",
  );
  assert.equal(
    decideSettlementAction({ hasExistingRecord: true, existingRecordMatches: true, hasExistingCredit: true, dryRun: false }),
    "skip_already_credited",
  );
  assert.equal(
    decideSettlementAction({ hasExistingRecord: true, existingRecordMatches: false, hasExistingCredit: false, dryRun: false }),
    "blocked_existing_mismatch",
  );
});

test("generator performs atomic, locked, stable-key ledger writes and bounded dry runs", () => {
  const generator = read("src/lib/settlement-record-generator.ts");
  assert.match(generator, /assertSettlementEligible\(/);
  assert.match(generator, /existingRecordMatchesCalculation\(/);
  assert.match(generator, /isCreditableNetPayablePaise\(/);
  assert.match(generator, /decideSettlementAction\(/);
  assert.match(generator, /inArray\(marketplacePayments\.status, \[\.\.\.PAID_STATUSES\]\)/);
  assert.match(generator, /const grossPaise = order\.subtotalCents;/);
  assert.doesNotMatch(generator, /subtotalCents \* 100/);
  assert.match(generator, /orderEligibleLedgerKey\(/);
  assert.doesNotMatch(generator, /ledger:order_eligible:\$\{[^}]+\}:\$\{now\.getTime\(\)\}/);
  assert.match(generator, /\.for\("update"\)/);
  assert.match(generator, /\.onConflictDoNothing\(\{ target: settlementLedgerEntries\.idempotencyKey \}\)/);
  assert.match(generator, /dryRun/);
  assert.match(generator, /\.limit\(Math\.max\(limit, input\.paymentIds\?\.length \?\? 0\) \+ 1\)/);
  assert.match(generator, /inArray\(settlementRecords\.externalId, externalIds\)/);
  assert.doesNotMatch(generator, /console\.log/);
  assert.doesNotMatch(generator, /req\.json\(\)/);
});

test("scheduled drain is fail-closed behind its feature flag", () => {
  const flags = read("src/lib/feature-flags.ts");
  assert.match(flags, /SETTLEMENT_RECORD_GENERATION_ENABLED: false/);
  const drain = read("src/lib/settlement-record-drain.ts");
  const flagIndex = drain.indexOf('isEnabled("SETTLEMENT_RECORD_GENERATION_ENABLED")');
  const pageIndex = drain.indexOf("runSettlementDrainPage(");
  assert.ok(flagIndex > 0 && pageIndex > flagIndex, "flag check must precede any page processing");
  assert.match(drain, /resolveSettlementRecordWindow\(/);
});

test("cron endpoint requires scheduler auth, supports dry run and never parses a body", () => {
  const route = read("src/app/api/cron/settlement-record-generate/route.ts");
  assert.match(route, /requireCronAuth\(req\)/);
  assert.match(route, /drainCapturedPaymentsToSettlements\(/);
  assert.match(route, /dryRun/);
  assert.match(route, /"Cache-Control": "no-store"/);
  assert.doesNotMatch(route, /req\.json\(\)/);
  assert.equal(route.match(/requireCronAuth\(req\)/g)?.length, 2, "GET and POST are both guarded");
});

test("capture paths remain decoupled from settlement generation", () => {
  for (const path of [
    "src/app/api/integrations/payments/webhook/route.ts",
    "src/app/api/orders/[code]/pay/verify/route.ts",
  ]) {
    const source = read(path);
    assert.doesNotMatch(source, /generateSettlementRecords/);
    assert.doesNotMatch(source, /drainCapturedPaymentsToSettlements/);
  }
  assert.match(read("src/db/migrations/20261216_settlement_records.sql"), /CREATE UNIQUE INDEX IF NOT EXISTS settlement_records_restaurant_order_version_idx/);
  assert.match(read("src/db/migrations/20261216_settlement_ledger_entries.sql"), /idempotency_key text NOT NULL UNIQUE/);
});
