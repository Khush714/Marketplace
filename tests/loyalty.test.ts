/**
 * Marketplace-owned rewards: pure money/points rules plus the server-authority
 * invariants that source-level tests can enforce without a database.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  DEFAULT_PROGRAM,
  billWithLoyaltyDiscount,
  calculateEarnedPoints,
  parseLoyaltyPoints,
  parseProgramPatch,
  planRedemption,
} from "../src/lib/loyalty-core";

function source(path: string): string {
  return readFileSync(join(process.cwd(), path), "utf8");
}

test("point selection is a bounded integer, never a paise assertion", () => {
  assert.equal(parseLoyaltyPoints(undefined), 0);
  assert.equal(parseLoyaltyPoints(null), 0);
  assert.equal(parseLoyaltyPoints(""), 0);
  assert.equal(parseLoyaltyPoints(0), 0);
  assert.equal(parseLoyaltyPoints("25"), 25);
  assert.equal(parseLoyaltyPoints(-1), null);
  assert.equal(parseLoyaltyPoints(1.5), null);
  assert.equal(parseLoyaltyPoints("abc"), null);
  assert.equal(parseLoyaltyPoints(100_001), null);
});

test("earn is floor-divided on the post-discount payable value and capped", () => {
  assert.equal(calculateEarnedPoints(DEFAULT_PROGRAM, 9_999), 0);
  assert.equal(calculateEarnedPoints(DEFAULT_PROGRAM, 10_000), 1);
  assert.equal(calculateEarnedPoints(DEFAULT_PROGRAM, 25_000), 2);
  assert.equal(calculateEarnedPoints(DEFAULT_PROGRAM, 10_000_000), 200);
  assert.equal(calculateEarnedPoints({ ...DEFAULT_PROGRAM, enabled: false }, 50_000), 0);
});

test("redemption respects the minimum, balance, percent, absolute and basket caps", () => {
  assert.deepEqual(planRedemption(DEFAULT_PROGRAM, 5, 20, 100_000), { points: 0, discountCents: 0 });
  assert.deepEqual(planRedemption(DEFAULT_PROGRAM, 500, 300, 100_000), { points: 200, discountCents: 20_000 });
  assert.deepEqual(planRedemption(DEFAULT_PROGRAM, 500, 500, 30_000), { points: 150, discountCents: 15_000 });
  assert.deepEqual(planRedemption(DEFAULT_PROGRAM, 500, 500, 500), { points: 0, discountCents: 0 });
  assert.deepEqual(planRedemption(DEFAULT_PROGRAM, 80, 80, 100_000), { points: 80, discountCents: 8_000 });
});

test("loyalty moves only the payable total, leaving the offer discount separate", () => {
  const bill = {
    subtotalCents: 100_000,
    discountCents: 10_000,
    deliveryFeeCents: 3_900,
    platformFeeCents: 600,
    totalCents: 94_500,
  };
  const next = billWithLoyaltyDiscount(bill, 2_000);
  assert.equal(next.discountCents, 10_000, "the merchant offer discount stays intact for receipts");
  assert.equal(next.totalCents, 92_500);
  assert.equal(bill.totalCents, 94_500, "the input bill is never mutated");
});

test("program patches stay integer, bounded and internally consistent", () => {
  const patched = parseProgramPatch({ enabled: false, minRedeemPoints: 5, ignored: "x" });
  assert.equal(patched.ok, true);
  if (patched.ok) {
    assert.equal(patched.patch.enabled, false);
    assert.equal(patched.patch.minRedeemPoints, 5);
    assert.equal(patched.patch.earnCentsPerPoint, DEFAULT_PROGRAM.earnCentsPerPoint);
  }
  assert.equal(parseProgramPatch({ earnCentsPerPoint: 1.5 }).ok, false);
  assert.equal(parseProgramPatch({ redeemCentsPerPoint: 20_000 }).ok, false);
  assert.equal(parseProgramPatch({ dailyEarnCap: 0 }).ok, false);
  assert.equal(parseProgramPatch("enabled").ok, false);
});

test("schema and migration store only hashed wallet keys and idempotent ledger rows", () => {
  const schema = source("src/db/schema.ts");
  assert.match(schema, /export const loyaltyPrograms = pgTable\(\s*"loyalty_programs"/);
  assert.match(schema, /export const loyaltyMembers = pgTable\(\s*"loyalty_members"/);
  assert.match(schema, /inboxHash: text\("inbox_hash"\)/);
  assert.match(schema, /loyalty_ledger_dedupe_unique/);
  assert.match(schema, /loyaltyPointsSpent: integer\("loyalty_points_spent"\)/);
  assert.match(schema, /loyaltyDiscountCents: integer\("loyalty_discount_cents"\)/);
  assert.match(schema, /loyaltyPointsEarned: integer\("loyalty_points_earned"\)/);

  const migration = source("src/db/migrations/20261202_loyalty.sql");
  assert.match(migration, /ADD COLUMN IF NOT EXISTS loyalty_points_spent/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.loyalty_members/);
  assert.match(migration, /PRIMARY KEY \(restaurant_id, inbox_hash\)/);
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS loyalty_ledger_dedupe_unique/);
  assert.match(migration, /GRANT SELECT, INSERT, UPDATE, DELETE/);
  assert.doesNotMatch(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.doesNotMatch(migration, /raw token/i);
});

test("bill preview hashes the browser token and recomputes the selection", () => {
  const route = source("src/app/api/orders/bill/route.ts");
  assert.match(route, /guardWrite\(req, "billPreview"\)/);
  assert.match(route, /hashInboxToken\(String\(body\.inboxToken\)\)/);
  assert.match(route, /parseLoyaltyPoints\(body\?\.loyaltyPoints\)/);
  assert.match(route, /inboxHash,/);
  assert.match(route, /loyalty: result\.loyalty/);
  assert.doesNotMatch(route, /discountCents:\s*body/);
});

test("order creation debits inside the transaction and never trusts a client money field", () => {
  const input = source("src/lib/order-input-core.ts");
  assert.match(input, /loyaltyPoints\?: number/);
  assert.match(input, /parseLoyaltyPoints\(body\.loyaltyPoints\)/);
  assert.match(input, /loyaltyPoints > 0 && !inboxToken/);

  const queries = source("src/db/queries.ts");
  assert.match(queries, /spendLoyaltyPoints\(tx, \{/);
  assert.match(queries, /postOfferCents: preLoyaltyBill\.subtotalCents - preLoyaltyBill\.discountCents/);
  assert.match(queries, /loyaltyDiscountCents: plan\.discountCents/);
  assert.match(queries, /totalCents: Math\.max\(0, preLoyaltyBill\.totalCents \+ parsedTip\.tipCents - plan\.discountCents\)/);
  // Offer first, loyalty second: the base bill already carries the merchant
  // discount when the wallet is debited.
  assert.ok(queries.indexOf("billWithMerchantOffer") < queries.indexOf("spendLoyaltyPoints(tx"));
});

test("completion is the only earn trigger and reversals are idempotent", () => {
  const merchant = source("src/db/merchant-orders.ts");
  assert.match(merchant, /if \(input\.nextStatus === "COMPLETED"\)[\s\S]{0,120}creditLoyaltyCompletion\(tx, current\)/);
  assert.match(merchant, /reverseLoyaltyEarn\(result\.updated\.id\)/);

  const pos = source("src/db/pos-delivery.ts");
  assert.match(pos, /if \(mapped === "COMPLETED"\)[\s\S]{0,120}creditLoyaltyCompletion\(tx, order\)/);
  assert.match(pos, /reverseLoyaltyEarn\(customerOrder\.id\)/);

  const payments = source("src/db/payments.ts");
  assert.match(payments, /outcome\.payment\?\.status === "REFUNDED"/);
  assert.match(payments, /reverseLoyaltyEarn\(outcome\.orderId\)/);

  const service = source("src/db/loyalty.ts");
  assert.match(service, /dedupeKey: `\$\{order\.id\}:earn`/);
  assert.match(service, /dedupeKey: `\$\{orderId\}:redeem`/);
  assert.match(service, /dedupeKey: `\$\{order\.id\}:earn_reversal`/);
  assert.match(service, /\.for\("update"\)/);
});

test("checkout sends only a point selection and shows the server-resolved saving", () => {
  const checkout = source("src/app/checkout/page.tsx");
  assert.match(checkout, /import \{ RewardsCard \} from "@\/components\/rewards-card"/);
  assert.match(checkout, /<RewardsCard[\s\S]*?appliedPoints=\{appliedLoyalty\.points\}/);
  assert.match(checkout, /loyaltyDiscountCents=\{appliedLoyalty\.discountCents\}/);

  const orderRequest = checkout.slice(
    checkout.indexOf('fetch("/api/orders"'),
    checkout.indexOf("const raw = await res.text();"),
  );
  assert.ok(orderRequest.length > 0);
  assert.match(orderRequest, /loyaltyPoints,/);
  assert.match(orderRequest, /inboxToken,/);
  assert.doesNotMatch(orderRequest, /\btotalCents\s*:/);
  assert.doesNotMatch(orderRequest, /\bsubtotalCents\s*:/);
  assert.doesNotMatch(orderRequest, /\bdiscountCents\s*:/);
  assert.doesNotMatch(orderRequest, /\binboxHash\s*:/);
});

test("receipts keep the reward saving separate from the restaurant offer", () => {
  const tracking = source("src/components/tracking-view.tsx");
  assert.match(tracking, /order\.loyaltyDiscountCents > 0/);
  assert.match(tracking, /Reward points/);
  assert.match(tracking, /order\.loyaltyPointsEarned > 0/);
});

test("the customer rewards read route is budgeted and token-scoped", () => {
  const route = source("src/app/api/customer/loyalty/route.ts");
  assert.match(route, /guardRead\(req, "loyaltyRead"\)/);
  assert.match(route, /isInboxToken\(token\)/);
  assert.match(route, /hashInboxToken\(token\)/);
  assert.doesNotMatch(route, /accountId/);
  const budgets = source("src/lib/abuse-core.ts");
  assert.match(budgets, /loyaltyRead: \{ limit: 120/);
});
