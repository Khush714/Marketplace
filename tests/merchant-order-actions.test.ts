import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  isMerchantOrderAction, legacyNextStatusToAction, merchantAllowedActions,
  merchantDeliveryState, merchantOrderActionDto, resolveMerchantOrderAction,
  validateMerchantOrderAction, type MerchantOrderActionContext,
} from "../src/lib/merchant-order-actions-core";

function readSource(path: string): string {
  return readFileSync(join(process.cwd(), path), "utf8");
}

function context(overrides: Partial<MerchantOrderActionContext> = {}): MerchantOrderActionContext {
  return { status: "READY", fulfilment: "delivery", ...overrides };
}

test("canonical actions map to explicit transitions only", () => {
  assert.deepEqual(resolveMerchantOrderAction({ action: "ACCEPT", status: "PLACED", fulfilment: "pickup" }), { action: "ACCEPT", nextStatus: "PREPARING" });
  assert.deepEqual(resolveMerchantOrderAction({ action: "MARK_READY", status: "PREPARING", fulfilment: "delivery" }), { action: "MARK_READY", nextStatus: "READY" });
  assert.deepEqual(resolveMerchantOrderAction({ action: "MARK_READY", status: "ACCEPTED", fulfilment: "delivery" }), { action: "MARK_READY", nextStatus: "READY" });
  // Recording a booking is a recorded fact, never a kitchen status change.
  assert.deepEqual(resolveMerchantOrderAction({ action: "RECORD_BOOKING", status: "READY", fulfilment: "delivery" }), { action: "RECORD_BOOKING", nextStatus: null });
  assert.deepEqual(resolveMerchantOrderAction({ action: "CONFIRM_PICKUP", status: "READY", fulfilment: "delivery" }), { action: "CONFIRM_PICKUP", nextStatus: "OUT_FOR_DELIVERY" });
  assert.deepEqual(resolveMerchantOrderAction({ action: "CONFIRM_DELIVERY", status: "OUT_FOR_DELIVERY", fulfilment: "delivery" }), { action: "CONFIRM_DELIVERY", nextStatus: "COMPLETED" });
  assert.deepEqual(resolveMerchantOrderAction({ action: "COMPLETE_PICKUP", status: "READY", fulfilment: "pickup" }), { action: "COMPLETE_PICKUP", nextStatus: "COMPLETED" });
  assert.equal(isMerchantOrderAction("ASSIGN_RIDER"), false);
});

test("legacy nextStatus aliases cannot create an unverified pickup or delivery", () => {
  assert.equal(legacyNextStatusToAction("OUT_FOR_DELIVERY", "READY", "delivery"), "CONFIRM_PICKUP");
  assert.equal(legacyNextStatusToAction("OUT_FOR_DELIVERY", "OUT_FOR_DELIVERY", "delivery"), null);
  assert.equal(legacyNextStatusToAction("COMPLETED", "READY", "delivery"), null);
  assert.equal(legacyNextStatusToAction("COMPLETED", "OUT_FOR_DELIVERY", "delivery"), "CONFIRM_DELIVERY");
  assert.equal(legacyNextStatusToAction("COMPLETED", "READY", "pickup"), "COMPLETE_PICKUP");
  assert.equal(legacyNextStatusToAction("PLACED", "READY", "delivery"), null);
  assert.equal(legacyNextStatusToAction("PREPARING", "PLACED", "delivery"), "ACCEPT", "a legacy new-order client still accepts and starts preparing");
  assert.equal(legacyNextStatusToAction("PREPARING", "ACCEPTED", "delivery"), "START_PREPARING", "legacy accepted rows keep a recovery path");
  assert.equal(legacyNextStatusToAction("ACCEPTED", "PLACED", "delivery"), "ACCEPT");
  assert.equal(legacyNextStatusToAction("ACCEPTED", "ACCEPTED", "delivery"), null, "an accepted row cannot be accepted again");
});

test("action validation enforces compare-and-set, channel and explicit facts", () => {
  assert.equal(validateMerchantOrderAction({ context: context({ status: "PLACED" }), expectedStatus: "PLACED", action: "ACCEPT" }), "INVALID_INPUT");
  assert.equal(validateMerchantOrderAction({ context: context({ status: "PLACED" }), expectedStatus: "PLACED", action: "ACCEPT", prepMinutes: 20 }), null);
  assert.equal(validateMerchantOrderAction({ context: context({ status: "ACCEPTED" }), expectedStatus: "ACCEPTED", action: "MARK_READY" }), null);
  assert.equal(validateMerchantOrderAction({ context: context(), expectedStatus: "PREPARING", action: "CONFIRM_PICKUP" }), "CONFLICT");
  assert.equal(validateMerchantOrderAction({ context: context({ fulfilment: "pickup" }), expectedStatus: "READY", action: "CONFIRM_PICKUP" }), "INVALID_TRANSITION");
  assert.equal(validateMerchantOrderAction({ context: context(), expectedStatus: "READY", action: "RECORD_BOOKING", reference: "   " }), "INVALID_INPUT");
  assert.equal(validateMerchantOrderAction({ context: context(), expectedStatus: "READY", action: "RECORD_BOOKING", reference: "RAPIDO-123" }), null);
  assert.equal(validateMerchantOrderAction({ context: context({ status: "OUT_FOR_DELIVERY" }), expectedStatus: "OUT_FOR_DELIVERY", action: "CONFIRM_DELIVERY" }), null);
  assert.equal(validateMerchantOrderAction({ context: context({ status: "OUT_FOR_DELIVERY" }), expectedStatus: "OUT_FOR_DELIVERY", action: "CONFIRM_PICKUP" }), "INVALID_TRANSITION");
});

test("allowedActions and delivery DTO reflect only recorded facts", () => {
  const ready = context();
  const placed = context({ status: "PLACED" });
  assert.deepEqual(merchantAllowedActions(placed), ["ACCEPT", "REJECT", "CANCEL"]);
  assert.ok(!merchantAllowedActions(placed).includes("START_PREPARING"), "new orders go straight from accept to preparing");
  assert.deepEqual(merchantAllowedActions(context({ status: "PREPARING" })), ["MARK_READY"]);
  assert.deepEqual(merchantAllowedActions(context({ status: "ACCEPTED" })), ["MARK_READY", "CANCEL"], "legacy rows go straight to ready");
  assert.deepEqual(merchantAllowedActions(ready), ["RECORD_BOOKING", "CONFIRM_PICKUP", "CANCEL"]);
  assert.equal(merchantDeliveryState(ready), "NOT_STARTED");

  const booked = merchantOrderActionDto(context({ deliveryBookingReference: "RAPIDO-123", deliveryRecordedAt: "2026-11-26T10:00:00.000Z" }));
  assert.equal(booked.deliveryBookingReference, "RAPIDO-123");
  assert.equal(booked.deliveryRecordedAt, "2026-11-26T10:00:00.000Z");
  assert.equal(booked.delivery.state, "BOOKING_RECORDED");
  assert.deepEqual(booked.allowedActions, ["CONFIRM_PICKUP", "CANCEL"]);

  const pickedUp = merchantOrderActionDto(context({
    status: "OUT_FOR_DELIVERY",
    deliveryBookingReference: "RAPIDO-123",
    deliveryRecordedAt: "2026-11-26T10:00:00.000Z",
    deliveryPickupConfirmedAt: "2026-11-26T10:05:00.000Z",
  }));
  assert.equal(pickedUp.delivery.state, "PICKED_UP");
  assert.equal(pickedUp.deliveryDeliveredAt, null);
  assert.deepEqual(pickedUp.allowedActions, ["CONFIRM_DELIVERY", "CANCEL"]);

  const completedWithoutFacts = merchantOrderActionDto(context({ status: "COMPLETED" }));
  assert.equal(completedWithoutFacts.delivery.state, "UNVERIFIED");
  assert.deepEqual(completedWithoutFacts.allowedActions, []);
  assert.equal(merchantDeliveryState(context({ fulfilment: "pickup" })), "NOT_APPLICABLE");
});

test("COD delivery hides manual completion", () => {
  assert.deepEqual(merchantAllowedActions(context({ status: "OUT_FOR_DELIVERY", paymentMethod: "cod" })), ["CANCEL"]);
});

test("paired DTO never publishes a rider assignment or live location claims", () => {
  const dto = merchantOrderActionDto(context({ deliveryPickupConfirmedAt: "2026-11-26T10:05:00.000Z" }));
  assert.equal(dto.riderManaged, false, "a Merchant-managed order is not rider-owned");
  const serialized = JSON.stringify(dto).toLowerCase();
  for (const claim of ["ridername", "riderphone", " eta", "live location", "live_location", "assigned", "on the way"]) {
    assert.equal(serialized.includes(claim), false, `DTO must not claim ${claim}`);
  }
});

test("rider-managed deliveries hide and reject the manual final actions", () => {
  const ready = context({ riderManaged: true });
  assert.deepEqual(merchantAllowedActions(ready), ["CANCEL"], "no manual booking/pickup for a rider-owned delivery");
  assert.equal(merchantOrderActionDto(ready).riderManaged, true);
  assert.equal(validateMerchantOrderAction({ context: ready, expectedStatus: "READY", action: "CONFIRM_PICKUP" }), "INVALID_TRANSITION");
  assert.equal(validateMerchantOrderAction({ context: ready, expectedStatus: "READY", action: "RECORD_BOOKING", reference: "RAPIDO-123" }), "INVALID_TRANSITION");

  const out = context({ status: "OUT_FOR_DELIVERY", riderManaged: true });
  assert.deepEqual(merchantAllowedActions(out), ["CANCEL"], "delivery completion belongs to the rider");
  assert.equal(validateMerchantOrderAction({ context: out, expectedStatus: "OUT_FOR_DELIVERY", action: "CONFIRM_DELIVERY" }), "INVALID_TRANSITION");

  // The merchant still owns accept and mark-ready for rider-managed orders.
  assert.equal(validateMerchantOrderAction({ context: context({ status: "PREPARING", riderManaged: true }), expectedStatus: "PREPARING", action: "MARK_READY" }), null);
  // The flag never applies to pickup orders.
  assert.equal(merchantOrderActionDto(context({ fulfilment: "pickup", riderManaged: true })).riderManaged, false);
});

test("rider-managed marker is stored, exposed and applied by rider events", () => {
  const schema = readSource("src/db/schema.ts");
  for (const column of ["rider_managed", "rider_delivery_task_id", "rider_managed_at"]) {
    assert.ok(schema.includes(column), `orders schema needs ${column}`);
  }
  const migration = readSource("src/db/migrations/20261207_rider_managed_delivery.sql");
  for (const column of ["rider_managed", "rider_delivery_task_id", "rider_managed_at"]) {
    assert.ok(migration.includes(column), `migration needs ${column}`);
  }
  const source = readSource("src/db/merchant-orders.ts");
  assert.match(source, /export async function markMerchantOrderRiderManaged/);
  assert.match(source, /riderManaged: true/);
  const route = readSource("src/app/api/integration/merchant/orders/rider/route.ts");
  assert.match(route, /markMerchantOrderRiderManaged/);
  const events = readSource("src/app/api/integrations/rider/events/route.ts");
  assert.match(events, /riderManaged: true/);
  assert.match(events, /COMPLETED"\]\.includes\(current\.merchantStatus\)/, "late signed pickup events must be accepted without regressing completed orders");
  assert.match(events, /if \(codCollectionReview\) return markReview\(codCollectionReview, current\.id\)/, "unverified COD completion must not complete the order");
  assert.match(events, /creditLoyaltyCompletion\(tx, current\)/, "rider completion keeps loyalty earn");
  assert.match(events, /settleReferralForOrder\(tx, current\.id, "COMPLETED"\)/, "rider completion settles referrals once");
});

test("paired PATCH uses canonical actions and keeps fulfilment writes separate", () => {
  const route = readSource("src/app/api/integration/merchant/orders/route.ts");
  assert.match(route, /applyMerchantOrderAction\(/);
  assert.match(route, /record\.action !== undefined \|\| record\.nextStatus !== undefined \|\| record\.expectedStatus !== undefined/);
  assert.match(route, /record\.fulfilment !== undefined && !hasActionRequest/);
  assert.match(route, /action: record\.action/);
  assert.match(route, /idempotencyKey: record\.idempotencyKey/);
  assert.match(route, /reference: record\.reference/);
  assert.doesNotMatch(route, /transitionMerchantOrder/);
  const core = readSource("src/lib/merchant-order-actions-core.ts");
  assert.match(core, /allowedActions: merchantAllowedActions\(context\)/);
});

test("customer surfaces do not invent a rider assignment", () => {
  const queries = readSource("src/db/queries.ts");
  assert.match(queries, /riderName: ""/);
  assert.doesNotMatch(queries, /Your rider is on the way/);
  const tracking = readSource("src/components/tracking-view.tsx");
  assert.doesNotMatch(tracking, /Your rider/);
  assert.doesNotMatch(tracking, /Your delivery partner · en route/);
  const copy = readSource("src/lib/customer-notification-copy.ts");
  assert.doesNotMatch(copy, /Your order is on its way/);
});

test("persistence stores delivery facts and action ledger metadata", () => {
  const schema = readSource("src/db/schema.ts");
  for (const column of [
    "delivery_booking_reference", "delivery_recorded_at", "delivery_pickup_confirmed_at", "delivery_delivered_at",
  ]) assert.ok(schema.includes(column), `orders schema needs ${column}`);
  for (const column of ["action", "idempotency_key", "reference", "occurred_at"]) {
    assert.ok(schema.includes(`"${column}"`), `event ledger needs ${column}`);
  }
  assert.match(schema, /merchant_order_events_restaurant_idem_idx/);

  const migration = readSource("src/db/migrations/20261201_merchant_order_actions.sql");
  for (const column of [
    "delivery_booking_reference", "delivery_recorded_at", "delivery_pickup_confirmed_at", "delivery_delivered_at",
    "idempotency_key", "occurred_at",
  ]) assert.ok(migration.includes(column), `migration needs ${column}`);
});

test("action application dedupes bookings and does not notify on a fact-only write", () => {
  const source = readSource("src/db/merchant-orders.ts");
  assert.match(source, /export async function applyMerchantOrderAction/);
  assert.match(source, /input\.action === "ACCEPT" && input\.expectedStatus === "PLACED" && input\.nextStatus === "PREPARING"/);
  assert.match(source, /resolved\.action === "RECORD_BOOKING"/);
  assert.match(source, /current\.deliveryBookingReference === reference && current\.deliveryRecordedAt/);
  assert.match(source, /MERCHANT_ORDER_DELIVERY_BOOKING_RECORDED/);
  assert.match(source, /deliveryPickupConfirmedAt: input\.occurredAt \?\? now/);
  assert.match(source, /deliveryDeliveredAt: input\.occurredAt \?\? now/);
  assert.match(source, /\.\.\.merchantOrderActionDto\(merchantOrderContext\(/);
});

test("checkout dropoff pin is stored and exposed for Rider dispatch", () => {
  const schema = readSource("src/db/schema.ts");
  assert.match(schema, /deliveryLatitude: doublePrecision\("delivery_latitude"\)/);
  assert.match(schema, /deliveryLongitude: doublePrecision\("delivery_longitude"\)/);

  const migration = readSource("src/db/migrations/20261205_order_dropoff_coordinates.sql");
  assert.match(migration, /"orders" ADD COLUMN IF NOT EXISTS "delivery_latitude" double precision/);
  assert.match(migration, /"orders" ADD COLUMN IF NOT EXISTS "delivery_longitude" double precision/);

  const queries = readSource("src/db/queries.ts");
  assert.match(queries, /deliveryLatitude: input\.deliveryLocation\.latitude/);
  assert.match(queries, /deliveryLongitude: input\.deliveryLocation\.longitude/);

  const merchantOrders = readSource("src/db/merchant-orders.ts");
  assert.match(merchantOrders, /deliveryLatitude: order\.deliveryLatitude/);
  assert.match(merchantOrders, /totalCents: orders\.totalCents, items: orders\.items/);
  assert.match(merchantOrders, /itemCount: riderItemCount\(/);

  const accountMigration = readSource("src/db/migrations/20261206_customer_address_coordinates.sql");
  assert.match(accountMigration, /"customer_addresses" ADD COLUMN IF NOT EXISTS "latitude" double precision/);
  assert.match(accountMigration, /"customer_addresses" ADD COLUMN IF NOT EXISTS "longitude" double precision/);
  const accounts = readSource("src/db/customer-accounts.ts");
  assert.match(accounts, /const pin = latitude !== null && longitude !== null/);
  assert.match(accounts, /\.\.\.pin/);
  const addressRoute = readSource("src/app/api/customer/addresses/route.ts");
  assert.match(addressRoute, /latitude: a\.latitude, longitude: a\.longitude/);
});
