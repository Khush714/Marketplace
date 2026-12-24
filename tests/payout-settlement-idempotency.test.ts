/**
 * Targeted tests for the Marketplace-owned settlement/payout system.
 *
 * These are source-contract and pure-logic tests (no DB required, since no
 * local Postgres is available in this environment). They assert that the
 * routes and services implement idempotency, fail-closed validation, and the
 * COD custody-to-ledger/settlement chain correctly.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (relative: string) => readFileSync(join(process.cwd(), relative), "utf8");

test("webhook uses a stable idempotency key (no Date.now) so redeliveries dedupe", () => {
  const webhook = read("src/app/api/admin/payouts/webhook/route.ts");
  assert.match(webhook, /idempotencyKey/);
  assert.doesNotMatch(webhook, /Date\.now\(\)/);
  assert.match(webhook, /webhook:/);
});

test("completePayout finalizes paid instructions using durable evidence and a stable ledger key", () => {
  const dispatcher = read("src/lib/payout-dispatcher.ts").replace(/\r\n/g, "\n");
  // Status alone must never short-circuit ledger/batch/reconciliation finalization.
  assert.doesNotMatch(dispatcher, /if \(instruction\.status === "paid"\) return;/);
  // Idempotency relies on durable evidence instead.
  assert.match(dispatcher, /if \(!existingLedger\)/);
  assert.match(dispatcher, /if \(!existingRecon\)/);
  // Stable ledger idempotency key (no timestamp).
  assert.match(dispatcher, /ledger:batch_paid:/);
  assert.doesNotMatch(dispatcher, /ledger:batch_paid:[^"]*:${now\.getTime\(\)}/);
  // Reconciliation is idempotent: skips when matched exists.
  assert.match(dispatcher, /existingRecon/);
  assert.match(dispatcher, /eq\(payoutReconciliation\.status, "matched"\)/);
  // Missing/invalid UTR keeps the exception open rather than falsely matched.
  assert.match(dispatcher, /missing_utr/);
  assert.match(dispatcher, /isBankUtr/);
  // Merchant feed stays in sync: batch becomes PAID with paidAt.
  assert.match(dispatcher, /set\(\{ status: "PAID", paidAt: now, updatedAt: now \}\)/);
});

test("recordPayoutStatus atomically dedupes events before payout mutation", () => {
  const dispatcher = read("src/lib/payout-dispatcher.ts").replace(/\r\n/g, "\n");
  const start = dispatcher.indexOf("export async function recordPayoutStatus");
  const end = dispatcher.indexOf("/**", dispatcher.indexOf("async function completePayout(", start));
  const fnBody = dispatcher.slice(start, end);

  assert.match(fnBody, /db\.transaction/);
  assert.match(fnBody, /\.for\("update"\)/);
  assert.match(fnBody, /\.onConflictDoNothing\(\)/);
  assert.match(fnBody, /\.returning\(\{ id: marketplacePayoutEvents\.id \}\)/);
  assert.match(fnBody, /if \(!event\) return;/);
  assert.match(fnBody, /completePayout\(\s*tx,/);
});

test("completePayout uses the caller transaction for every database operation", () => {
  const dispatcher = read("src/lib/payout-dispatcher.ts").replace(/\r\n/g, "\n");
  const start = dispatcher.indexOf("async function completePayout(");
  const end = dispatcher.indexOf("\n}\n", start);
  const fnBody = dispatcher.slice(start, end);

  assert.match(fnBody, /tx\s*\.\s*select/);
  assert.match(fnBody, /tx\s*\.\s*update/);
  assert.match(fnBody, /tx\s*\.\s*insert/);
  assert.doesNotMatch(fnBody, /\bdb\.(select|update|insert)\(/);
});

test("isBankUtr rejects provider payout ids and accepts bank UTRs", async () => {
  const { isBankUtr } = await import("../src/lib/payout-core");
  assert.equal(isBankUtr(null), false);
  assert.equal(isBankUtr(""), false);
  assert.equal(isBankUtr("pout_abc123"), false);
  assert.equal(isBankUtr("POUT_ABC123"), false);
  assert.equal(isBankUtr("x".repeat(65)), false);
  assert.equal(isBankUtr("UTR12345678901234567890"), true);
});

test("payout event idempotency keys are unique in schema.ts and the migration", () => {
  const indexName = "marketplace_payout_events_idempotency_unique";
  const schema = read("src/db/schema.ts");
  const migration = read("src/db/migrations/20261224_payout_event_idempotency.sql");
  assert.equal(schema.split(indexName).length - 1, 1, "unique index declared once in schema.ts");
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_events_idempotency_unique/);
  assert.match(migration, /WHERE idempotency_key IS NOT NULL/);
});

test("webhook passes bank UTR into recordPayoutStatus instead of a separate update", () => {
  const webhook = read("src/app/api/admin/payouts/webhook/route.ts");
  assert.match(webhook, /bankUtr: utr/);
  assert.match(webhook, /providerReference: providerPayoutId/);
  assert.doesNotMatch(webhook, /set\(\{ bankUtr: utr \}\)/);
});

test("settlement generators do not scale paise by 100", () => {
  for (const path of [
    "src/lib/settlement-record-generator.ts",
    "src/lib/cod-cash-handover-service.ts",
  ]) {
    const source = read(path);
    assert.match(source, /const grossPaise = order\.subtotalCents;/);
    assert.doesNotMatch(source, /subtotalCents \* 100/);
  }
});

test("reversePayout requires paid status and is idempotent-safe", () => {
  const dispatcher = read("src/lib/payout-dispatcher.ts").replace(/\r\n/g, "\n");
  assert.match(dispatcher, /if \(instruction\.status !== "paid"\) throw/);
  assert.match(dispatcher, /status: "reversed"/);
  assert.match(dispatcher, /eventType: "PAYOUT_REVERSED"/);
});

test("admin reversal route exists and is ops-token guarded", () => {
  const reverse = read("src/app/api/admin/payouts/[id]/reverse/route.ts");
  assert.match(reverse, /requireOpsToken\(req\)/);
  assert.match(reverse, /readJsonBody\(req\)/);
  assert.match(reverse, /reversePayout\(/);
  assert.match(reverse, /reversalReference/);
  assert.match(reverse, /Only paid payouts can be reversed/);
  assert.match(reverse, /export async function POST/);
});

test("admin execute route is idempotent and ops-token guarded", () => {
  const execute = read("src/app/api/admin/payout-batches/[id]/execute/route.ts");
  assert.match(execute, /requireOpsToken\(req\)/);
  assert.match(execute, /executeBatch\(/);
  assert.match(execute, /idempotencyKey/);
});

test("admin retry route is idempotent and ops-token guarded", () => {
  const retry = read("src/app/api/admin/payouts/[id]/retry/route.ts");
  const dispatcher = read("src/lib/payout-dispatcher.ts").replace(/\r\n/g, "\n");
  assert.match(retry, /requireOpsToken\(req\)/);
  assert.match(retry, /retryPayout\(/);
  assert.match(dispatcher, /Only failed payouts can be retried/);
});

test("admin reconcile route lists exceptions and runs reconciliation", () => {
  const recon = read("src/app/api/admin/payout-reconciliation/route.ts");
  assert.match(recon, /requireOpsToken\(req\)/);
  assert.match(recon, /listOpenExceptions\(/);
  assert.match(recon, /reconcileAllForRestaurant\(/);
});

test("admin reconcile resolve route requires ops token and resolution note", () => {
  const resolve = read("src/app/api/admin/payout-reconciliation/[id]/resolve/route.ts");
  assert.match(resolve, /requireOpsToken\(req\)/);
  assert.match(resolve, /resolveException\(/);
  assert.match(resolve, /resolutionNote/);
});

test("COD handover confirm route uses capped body parsing (no req.json)", () => {
  const cod = read("src/app/api/admin/cod-handovers/[orderId]/confirm/route.ts");
  assert.match(cod, /readJsonBody\(req\)/);
  assert.doesNotMatch(cod, /await req\.json\(\)/);
  assert.match(cod, /requireOpsToken\(req\)/);
  assert.match(cod, /confirmCodCashHandover\(/);
});

test("COD cash handover service creates settlement record + ledger entry for SAVOUR receipts", () => {
  const service = read("src/lib/cod-cash-handover-service.ts");
  // Settlement record created for SAVOUR recipient.
  assert.match(service, /settlementRecords\)\.values/);
  assert.match(service, /sourceType: "COD_CASH_HANDOVER"/);
  assert.match(service, /eligible: true/);
  // Ledger entry: pending -> available with stable idempotency key.
  assert.match(service, /entryType: "cod_handover_eligible"/);
  assert.match(service, /debitAccount: "pending"/);
  assert.match(service, /creditAccount: "available"/);
  assert.match(service, /ledger:cod_handover:/);
  // Restaurant receipt does NOT create settlement or available-balance credit.
  assert.match(service, /Restaurant receipt ends COD custody reconciliation/);
  assert.match(service, /if \(input\.recipientType === "RESTAURANT"\)/);
});

test("COD handover requires signed agreement terms before settlement", () => {
  const service = read("src/lib/cod-cash-handover-service.ts");
  assert.match(service, /no activated, signed agreement terms with evidence/);
  assert.match(service, /restaurantAgreementTerms/);
  assert.match(service, /restaurantAgreements/);
});

test("batch approval service revalidates authoritative settlement records", () => {
  const service = read("src/lib/batch-approval-service.ts");
  assert.match(service, /settlementRecords\)/);
  assert.match(service, /Authoritative settlement data changed/);
  assert.match(service, /Unsupported settlement source type/);
  assert.match(service, /COD handover settlement must not have a provider capture timestamp/);
  assert.match(service, /Online settlement is missing its provider capture timestamp/);
});

test("payout dispatcher dispatch is idempotent by idempotencyKey", () => {
  const dispatcher = read("src/lib/payout-dispatcher.ts").replace(/\r\n/g, "\n");
  assert.match(dispatcher, /idempotencyKey/);
  assert.match(dispatcher, /if \(existing\) \{/);
  assert.match(dispatcher, /return \{/);
});

test("settlement schedule model is the source of truth (DAILY/T1/T2/WEEKLY)", () => {
  const core = read("src/lib/payout-core.ts");
  assert.match(core, /DAILY/);
  assert.match(core, /T1/);
  assert.match(core, /T2/);
  assert.match(core, /WEEKLY/);
  const schedule = read("src/lib/settlement-schedule.ts");
  assert.match(schedule, /T1/);
  assert.match(schedule, /T2/);
  assert.match(schedule, /WEEKLY/);
  assert.match(schedule, /DAILY/);
});

test("settlement batch generation shadow mode does not write batches", () => {
  const gen = read("src/lib/settlement-batch-generator.ts");
  assert.match(gen, /dryRun/);
  assert.match(gen, /shadow_preview/);
  const batches = read("src/db/settlement-batches.ts");
  assert.match(batches, /dryRun/);
  assert.match(batches, /reference: `pb_dryrun_/);
});

test("legacy merchant-payouts compatibility store has no mutation logic", () => {
  const store = read("src/db/merchant-payouts.ts");
  assert.doesNotMatch(store, /export async function createPayoutBatch/);
  assert.doesNotMatch(store, /export async function approvePayoutBatch/);
  assert.doesNotMatch(store, /export async function getPayoutSettings/);
  assert.doesNotMatch(store, /export async function savePayoutSettings/);
  assert.doesNotMatch(store, /export async function previewMerchantPayout/);
  assert.doesNotMatch(store, /randomBytes/);
  assert.doesNotMatch(store, /merchantPayoutOutbox/);
  assert.doesNotMatch(store, /buildPayoutPreview/);
  assert.doesNotMatch(store, /payoutCycleWindow/);
  assert.match(store, /export async function listMerchantPayoutBatches/);
  assert.match(store, /export async function listMerchantPayoutFeed/);
  assert.match(store, /Compatibility-only boundary/);
});

test("payout-settings GET reflects active settlement schedule, POST returns 409", () => {
  const settings = read("src/app/api/integration/merchant/payout-settings/route.ts");
  assert.match(settings, /getActiveSchedule\(/);
  assert.match(settings, /USE_SETTLEMENT_SCHEDULE_REQUEST/);
  assert.match(settings, /{ status: 409/);
  assert.doesNotMatch(settings, /savePayoutSettings\(/);
  assert.doesNotMatch(settings, /getPayoutSettings\(/);
});
