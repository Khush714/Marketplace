import "server-only";
import { and, desc, eq, gte, ilike, inArray, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { merchantOrderEvents, orders, restaurants, riderDeliveryOutbox } from "@/db/schema";
import { recordIntegrationAudit } from "@/db/queries";
import { creditLoyaltyCompletion, reverseLoyaltyEarn } from "@/db/loyalty";
import { settleReferralForOrder } from "@/db/referral-service";
import { feedbackDto } from "@/lib/order-feedback";
import { merchantSyncVersion, type MerchantSyncSnapshot, type MerchantSyncVersion } from "@/lib/merchant-sync";
import {
  isMerchantOrderStatus, merchantOrderActionDto, resolveMerchantOrderAction,
  validateMerchantOrderAction, MERCHANT_FULFILMENTS, MERCHANT_ORDER_STATUSES,
  type MerchantActionValidationReason, type MerchantFulfilment, type MerchantOrderAction,
  type MerchantOrderActionContext, type MerchantOrderStatus,
} from "@/lib/merchant-order-actions-core";
import { handleCancelledOrderPayment } from "@/integrations/payments/refund";
import { recordOrderNotification } from "@/lib/customer-notifications";

export { MERCHANT_FULFILMENTS, MERCHANT_ORDER_STATUSES } from "@/lib/merchant-order-actions-core";
export type { MerchantFulfilment, MerchantOrderStatus } from "@/lib/merchant-order-actions-core";
const ACTIVE: MerchantOrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING", "READY", "OUT_FOR_DELIVERY"];
const TERMINAL = new Set<MerchantOrderStatus>(["COMPLETED", "REJECTED", "CANCELLED"]);
const TRANSITIONS: Record<MerchantOrderStatus, readonly MerchantOrderStatus[]> = {
  // ACCEPT now lands directly in PREPARING; ACCEPTED is kept for legacy rows.
  PLACED: ["ACCEPTED", "PREPARING", "REJECTED", "CANCELLED"],
  // A legacy ACCEPTED row may continue straight to READY; START_PREPARING is
  // kept only as an internal API alias, not as a user-facing kitchen step.
  ACCEPTED: ["PREPARING", "READY", "CANCELLED"],
  PREPARING: ["READY", "CANCELLED"],
  READY: ["OUT_FOR_DELIVERY", "COMPLETED", "CANCELLED"],
  OUT_FOR_DELIVERY: ["COMPLETED", "CANCELLED"],
  COMPLETED: [], REJECTED: [], CANCELLED: [],
};

type MerchantOrderFactRow = Pick<
  typeof orders.$inferSelect,
  "merchantStatus" | "merchantFulfilment" | "paymentMethod" | "deliveryBookingReference" | "deliveryRecordedAt" | "deliveryPickupConfirmedAt" | "deliveryDeliveredAt" | "riderManaged"
>;

function merchantOrderContext(row: MerchantOrderFactRow): MerchantOrderActionContext {
  return {
    status: row.merchantStatus as MerchantOrderStatus,
    fulfilment: row.merchantFulfilment === "pickup" ? "pickup" : "delivery",
    paymentMethod: row.paymentMethod,
    deliveryBookingReference: row.deliveryBookingReference,
    deliveryRecordedAt: row.deliveryRecordedAt,
    deliveryPickupConfirmedAt: row.deliveryPickupConfirmedAt,
    deliveryDeliveredAt: row.deliveryDeliveredAt,
    riderManaged: row.riderManaged,
  };
}

function asMerchantFulfilment(value: string): MerchantFulfilment {
  return value === "pickup" ? "pickup" : "delivery";
}

/** Rider's item contract is 1..200; the snapshot's quantities are already positive. */
function riderItemCount(items: { quantity: number }[]): number {
  const total = items.reduce((sum, item) => sum + (Number.isInteger(item.quantity) ? item.quantity : 0), 0);
  return Math.max(1, Math.min(200, total));
}

export interface MerchantOrderListOptions {
  status: "active" | "all" | "cancelled" | MerchantOrderStatus;
  page: number;
  limit: number;
  search?: string;
  from?: Date;
  toExclusive?: Date;
}

/** Lists canonical Marketplace orders scoped to a server-resolved merchant ID. */
export async function listMerchantOrders(restaurantId: number, options: MerchantOrderListOptions) {
  const [restaurant] = await db.select({ id: restaurants.id }).from(restaurants)
    .where(eq(restaurants.id, restaurantId)).limit(1);
  if (!restaurant) return null;
  const statuses = options.status === "active"
    ? ACTIVE
    : options.status === "all"
      ? [...MERCHANT_ORDER_STATUSES]
      : options.status === "cancelled"
        ? ["CANCELLED", "REJECTED"] as MerchantOrderStatus[]
        : [options.status];
  // Online payment orders stay out of the merchant inbox until the Marketplace
  // payment provider confirms capture. COD orders may appear while unpaid.
  const paymentReady = or(eq(orders.paymentMethod, "cod"), eq(orders.paymentStatus, "PAID"));
  const filters = [eq(orders.restaurantId, restaurantId), eq(orders.merchantManaged, true), inArray(orders.merchantStatus, statuses), paymentReady];
  if (options.search) filters.push(ilike(orders.code, `%${options.search.replace(/[\\%_]/g, "")}%`));
  if (options.from) filters.push(gte(orders.createdAt, options.from));
  if (options.toExclusive) filters.push(lt(orders.createdAt, options.toExclusive));
  const filter = and(...filters);
  const [rows, countRows] = await Promise.all([
    db.select().from(orders).where(filter).orderBy(desc(orders.createdAt))
      .limit(options.limit + 1).offset((options.page - 1) * options.limit),
    db.select({ count: sql<number>`count(*)::int` }).from(orders).where(filter),
  ]);
  const hasMore = rows.length > options.limit;
  return {
    orders: rows.slice(0, options.limit).map((order) => ({
      code: order.code,
      restaurantName: order.restaurantName,
      items: order.items,
      addressLabel: order.addressLabel,
      addressText: order.addressText,
      deliveryLatitude: order.deliveryLatitude,
      deliveryLongitude: order.deliveryLongitude,
      customerName: order.customerName,
      phone: order.phone,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      instructions: order.instructions,
      subtotalCents: order.subtotalCents,
      deliveryFeeCents: order.deliveryFeeCents,
      platformFeeCents: order.platformFeeCents,
      discountCents: order.discountCents,
      tipCents: order.tipCents,
      totalCents: order.totalCents,
      // Kitchen timing starts from the promised slot, not from payment time.
      scheduledFor: order.scheduledFor ? order.scheduledFor.toISOString() : null,
      createdAt: order.createdAt.toISOString(),
      status: order.merchantStatus as MerchantOrderStatus,
      statusUpdatedAt: order.merchantStatusUpdatedAt.toISOString(),
      prepMinutes: order.merchantPrepMinutes,
      rejectionReason: order.merchantRejectionReason,
      fulfilment: asMerchantFulfilment(order.merchantFulfilment),
      // Explicit delivery facts and the actions Marketplace will actually
      // accept. Older Merchant builds can still read the nested delivery object.
      ...merchantOrderActionDto(merchantOrderContext(order)),
      // The Merchant App reads this nested object and exposes the same five
      // fields on its own Order DTO. Timestamps are ISO strings; no internal
      // order id or code is repeated inside the review payload.
      feedback: feedbackDto(order),
    })),
    hasMore,
    page: options.page,
    total: Number(countRows[0]?.count ?? 0),
  };
}

type MerchantOrderMutationDto = {
  code: string;
  status: MerchantOrderStatus;
  statusUpdatedAt: string;
  prepMinutes: number | null;
  rejectionReason: string | null;
  fulfilment: MerchantFulfilment;
  addressText: string;
  /**
   * Delivery data the paired Merchant App needs to register a Savour Rider
   * task at accept time. Exposing it here keeps dispatch on the authoritative
   * order row instead of asking the client to resend location facts.
   */
  customerName: string;
  phone: string;
  instructions: string;
  paymentMethod: string;
  totalCents: number;
  itemCount: number;
  deliveryLatitude: number | null;
  deliveryLongitude: number | null;
} & ReturnType<typeof merchantOrderActionDto>;

export type MerchantTransitionResult =
  | { ok: true; order: MerchantOrderMutationDto }
  | { ok: false; reason: "NOT_FOUND" | "CONFLICT" | "INVALID_TRANSITION" | "INVALID_INPUT" };

/** Performs a tenant-scoped compare-and-set transition and appends an event in the same transaction. */
export async function transitionMerchantOrder(input: {
  restaurantId: number;
  orderCode: string;
  expectedStatus: MerchantOrderStatus;
  nextStatus: MerchantOrderStatus;
  prepMinutes?: number;
  reason?: string;
  /** Canonical action name published by the paired Merchant App, when supplied. */
  action?: MerchantOrderAction;
  idempotencyKey?: string;
  reference?: string;
  occurredAt?: Date;
  /** Pre-fetched order row to avoid a redundant SELECT inside the transaction. */
  currentOrder?: typeof orders.$inferSelect;
  riderPickup?: { address: string; latitude: number | null; longitude: number | null };
}): Promise<MerchantTransitionResult> {
  if (!TRANSITIONS[input.expectedStatus]?.includes(input.nextStatus)) return { ok: false, reason: "INVALID_TRANSITION" };
  // ACCEPT commits the prep time and lands in PREPARING; ACCEPTED is only a
  // legacy destination for old clients that still post the status directly.
  const acceptStartsPreparation = input.action === "ACCEPT" && input.expectedStatus === "PLACED" && input.nextStatus === "PREPARING";
  const requiresPrepMinutes = input.nextStatus === "ACCEPTED" || acceptStartsPreparation;
  if (requiresPrepMinutes && (!Number.isInteger(input.prepMinutes) || (input.prepMinutes ?? 0) < 5 || (input.prepMinutes ?? 0) > 180)) {
    return { ok: false, reason: "INVALID_INPUT" };
  }
  if (input.nextStatus === "REJECTED" && !input.reason?.trim()) return { ok: false, reason: "INVALID_INPUT" };
  if (input.nextStatus === "CANCELLED" && !input.reason?.trim()) return { ok: false, reason: "INVALID_INPUT" };

  const now = new Date();
  const result = await db.transaction(async (tx) => {
    let current = input.currentOrder;
    if (!current) {
      [current] = await tx.select().from(orders)
        .where(and(eq(orders.code, input.orderCode), eq(orders.restaurantId, input.restaurantId), eq(orders.merchantManaged, true))).limit(1);
    }
    if (!current) return { kind: "NOT_FOUND" } as const;
    if (current.merchantStatus !== input.expectedStatus) return { kind: "CONFLICT" } as const;
    if (TERMINAL.has(current.merchantStatus as MerchantOrderStatus)) return { kind: "INVALID_TRANSITION" } as const;
    // Only a delivery order can be dispatched to a rider, and a delivery may
    // only be completed once it has been sent out. Pickup keeps its direct
    // ready → completed handoff.
    if (input.nextStatus === "OUT_FOR_DELIVERY" && current.merchantFulfilment !== "delivery") return { kind: "INVALID_TRANSITION" } as const;
    if (input.nextStatus === "COMPLETED" && current.merchantFulfilment !== "pickup" && current.merchantStatus !== "OUT_FOR_DELIVERY") return { kind: "INVALID_TRANSITION" } as const;

    const [updated] = await tx.update(orders).set({
      merchantStatus: input.nextStatus,
      merchantStatusUpdatedAt: now,
      ...(requiresPrepMinutes ? { merchantPrepMinutes: input.prepMinutes! } : {}),
      ...(input.nextStatus === "REJECTED" ? { merchantRejectionReason: input.reason!.trim().slice(0, 250) } : {}),
      // Mirror to POS/integration status for true bidirectional sync
      ...(input.nextStatus === "ACCEPTED" ? { integrationStatus: "ACCEPTED" } : {}),
      ...(input.nextStatus === "PREPARING" ? { integrationStatus: "PREPARING" } : {}),
      ...(input.nextStatus === "READY" ? { integrationStatus: "READY" } : {}),
      ...(input.nextStatus === "OUT_FOR_DELIVERY"
        ? { integrationStatus: "OUT_FOR_DELIVERY", deliveryPickupConfirmedAt: input.occurredAt ?? now }
        : {}),
      ...(input.nextStatus === "COMPLETED"
        ? {
            integrationStatus: "COMPLETED",
            // Delivery proof is stamped only when a delivery actually reaches
            // COMPLETED; a pickup handoff is a separate, explicit fact.
            ...(current.merchantFulfilment !== "pickup" ? { deliveryDeliveredAt: input.occurredAt ?? now } : {}),
          }
        : {}),
      ...(input.nextStatus === "REJECTED" ? { integrationStatus: "REJECTED" } : {}),
      ...(input.nextStatus === "CANCELLED" ? { integrationStatus: "CANCELLED" } : {}),
      statusUpdatedAt: now,
    }).where(and(eq(orders.id, current.id), eq(orders.restaurantId, input.restaurantId), eq(orders.merchantStatus, input.expectedStatus)))
      .returning({
        id: orders.id, code: orders.code, externalOrderId: orders.externalOrderId,
        merchantStatus: orders.merchantStatus, merchantStatusUpdatedAt: orders.merchantStatusUpdatedAt,
        merchantPrepMinutes: orders.merchantPrepMinutes, merchantRejectionReason: orders.merchantRejectionReason,
        merchantFulfilment: orders.merchantFulfilment, addressText: orders.addressText,
        customerName: orders.customerName, phone: orders.phone, instructions: orders.instructions,
        paymentMethod: orders.paymentMethod, totalCents: orders.totalCents, items: orders.items,
        deliveryLatitude: orders.deliveryLatitude, deliveryLongitude: orders.deliveryLongitude,
        deliveryBookingReference: orders.deliveryBookingReference, deliveryRecordedAt: orders.deliveryRecordedAt,
        deliveryPickupConfirmedAt: orders.deliveryPickupConfirmedAt, deliveryDeliveredAt: orders.deliveryDeliveredAt,
        riderManaged: orders.riderManaged,
      });
    if (!updated) return { kind: "CONFLICT" } as const;

    if (
      input.expectedStatus === "PLACED" &&
      input.nextStatus === "PREPARING" &&
      current.merchantFulfilment === "delivery"
    ) {
      if (!input.riderPickup) {
        throw new Error("Missing validated Rider pickup details for delivery acceptance.");
      }
      await tx.insert(riderDeliveryOutbox).values({
        orderId: current.id,
        restaurantId: input.restaurantId,
        eventId: `savour_order_${current.id}`,
        payload: {
          pickupAddress: input.riderPickup.address,
          pickupLatitude: input.riderPickup.latitude,
          pickupLongitude: input.riderPickup.longitude,
        },
      }).onConflictDoNothing({ target: riderDeliveryOutbox.orderId });
    }

    const eventReason = input.reason?.trim().slice(0, 250)
      || (acceptStartsPreparation ? "Order accepted and preparation started by merchant"
        : input.action === "MARK_READY" ? "Order marked ready by merchant" : "");
    await tx.insert(merchantOrderEvents).values({
      orderId: current.id, restaurantId: input.restaurantId,
      fromStatus: input.expectedStatus, toStatus: input.nextStatus,
      reason: eventReason,
      action: input.action ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      reference: input.reference?.trim().slice(0, 128) || null,
      occurredAt: input.occurredAt ?? now,
    });
    // Completion is the only earn trigger. Doing it inside this transaction,
    // with an order-scoped ledger key, makes a replayed Merchant action or a
    // concurrent POS completion collapse into a single credit.
    if (input.nextStatus === "COMPLETED") {
      await creditLoyaltyCompletion(tx, current);
    }
    // Reward issuance/voiding follows the verified status transition, in the
    // same transaction. A settlement failure never blocks the merchant's action;
    // the pending conversion can be retried by the next terminal transition.
    try {
      await settleReferralForOrder(tx, current.id, input.nextStatus);
    } catch {
      console.error("[merchant-orders] referral settlement failed");
    }
    return { kind: "UPDATED", updated } as const;
  });

  if (result.kind !== "UPDATED") {
    if (result.kind === "NOT_FOUND") return { ok: false, reason: "NOT_FOUND" };
    if (result.kind === "CONFLICT") return { ok: false, reason: "CONFLICT" };
    return { ok: false, reason: "INVALID_TRANSITION" };
  }
  await recordIntegrationAudit(input.restaurantId, "MERCHANT_ORDER_STATUS_UPDATED", { actor: "partner" }, {
    order_code: result.updated.code, from_status: input.expectedStatus, to_status: input.nextStatus,
  }).catch(() => undefined);

  // Customer-facing copy after the transition has committed. A failed write is
  // swallowed by the emitter; the partner's status change is already durable.
  await recordOrderNotification({ orderId: result.updated.id, kind: "order_status", detail: input.nextStatus });
  // Merchant rejection/cancellation must also enter the existing payment
  // settlement path. Captured payments become REFUND_PENDING; uncaptured ones
  // become PAYMENT_CANCELLED. Merchant status itself is never treated as proof
  // that a refund has completed.
  if (input.nextStatus === "REJECTED" || input.nextStatus === "CANCELLED") {
    // A completed order that is later cancelled/refunded must not keep points.
    // The ledger key makes repeated settlements a no-op.
    await reverseLoyaltyEarn(result.updated.id).catch((error) => {
      console.error("[merchant-orders] loyalty reversal failed", error);
    });
  }
  if ((input.nextStatus === "REJECTED" || input.nextStatus === "CANCELLED") && result.updated.externalOrderId) {
    await handleCancelledOrderPayment(
      input.restaurantId,
      result.updated.externalOrderId,
      input.nextStatus === "REJECTED" ? "MERCHANT_REJECTED_ORDER" : "MERCHANT_CANCELLED_ORDER",
    ).catch((error) => {
      console.error("[merchant-orders] cancellation payment settlement failed", error);
    });
  }
  return { ok: true, order: {
    code: result.updated.code,
    status: result.updated.merchantStatus as MerchantOrderStatus,
    statusUpdatedAt: result.updated.merchantStatusUpdatedAt.toISOString(),
    prepMinutes: result.updated.merchantPrepMinutes,
    rejectionReason: result.updated.merchantRejectionReason,
    fulfilment: asMerchantFulfilment(result.updated.merchantFulfilment),
    addressText: result.updated.addressText,
    customerName: result.updated.customerName,
    phone: result.updated.phone,
    instructions: result.updated.instructions,
    paymentMethod: result.updated.paymentMethod,
    totalCents: result.updated.totalCents,
    itemCount: riderItemCount(result.updated.items),
    deliveryLatitude: result.updated.deliveryLatitude,
    deliveryLongitude: result.updated.deliveryLongitude,
    ...merchantOrderActionDto(merchantOrderContext(result.updated)),
  } };
}


export type MerchantFulfilmentResult =
  | { ok: true; order: MerchantOrderMutationDto }
  | { ok: false; reason: "NOT_FOUND" | "CONFLICT" | "INVALID_TRANSITION" | "INVALID_INPUT" | "FULFILMENT_DISABLED" | "ADDRESS_REQUIRED" };

/**
 * Changes how an active merchant-managed order is fulfilled.
 *
 * The merchant may switch between pickup and delivery while the order is still
 * in flight. Terminal orders are read-only, the target option must be enabled
 * for the restaurant, and delivery requires a reachable address. The change is
 * recorded against the order's current status so the audit trail keeps the
 * fulfilment history without inventing a status transition.
 */
export async function updateMerchantOrderFulfilment(input: {
  restaurantId: number;
  orderCode: string;
  fulfilment: MerchantFulfilment;
  addressText?: string;
}): Promise<MerchantFulfilmentResult> {
  if (!(MERCHANT_FULFILMENTS as readonly string[]).includes(input.fulfilment)) return { ok: false, reason: "INVALID_INPUT" };
  const addressText = input.addressText?.trim().slice(0, 500) ?? "";
  const result = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(orders)
      .where(and(eq(orders.code, input.orderCode), eq(orders.restaurantId, input.restaurantId), eq(orders.merchantManaged, true)))
      .limit(1).for("update");
    if (!current) return { kind: "NOT_FOUND" } as const;
    if (TERMINAL.has(current.merchantStatus as MerchantOrderStatus)) return { kind: "INVALID_TRANSITION" } as const;
    // Once a delivery is with the rider it can no longer become a pickup; an
    // address correction is still allowed through the same path.
    if (current.merchantStatus === "OUT_FOR_DELIVERY" && input.fulfilment === "pickup") return { kind: "INVALID_TRANSITION" } as const;

    const [restaurant] = await tx.select({
      pickupEnabled: restaurants.merchantPickupEnabled,
      deliveryEnabled: restaurants.merchantDeliveryEnabled,
    }).from(restaurants).where(eq(restaurants.id, input.restaurantId)).limit(1);
    if (!restaurant) return { kind: "NOT_FOUND" } as const;
    if (input.fulfilment === "pickup" && !restaurant.pickupEnabled) return { kind: "FULFILMENT_DISABLED" } as const;
    if (input.fulfilment === "delivery" && !restaurant.deliveryEnabled) return { kind: "FULFILMENT_DISABLED" } as const;

    const currentFulfilment: MerchantFulfilment = current.merchantFulfilment === "pickup" ? "pickup" : "delivery";
    const nextAddress = addressText || current.addressText;
    if (input.fulfilment === "delivery" && !nextAddress.trim()) return { kind: "ADDRESS_REQUIRED" } as const;

    const fulfilmentChanged = input.fulfilment !== currentFulfilment;
    const addressChanged = Boolean(addressText) && addressText !== current.addressText;
    if (!fulfilmentChanged && !addressChanged) return { kind: "UNCHANGED", order: current } as const;

    const [updated] = await tx.update(orders).set({
      merchantFulfilment: input.fulfilment,
      ...(addressChanged ? { addressText: nextAddress } : {}),
    }).where(and(eq(orders.id, current.id), eq(orders.restaurantId, input.restaurantId))).returning({
      code: orders.code,
      merchantStatus: orders.merchantStatus,
      merchantStatusUpdatedAt: orders.merchantStatusUpdatedAt,
      merchantPrepMinutes: orders.merchantPrepMinutes,
      merchantRejectionReason: orders.merchantRejectionReason,
      merchantFulfilment: orders.merchantFulfilment,
      addressText: orders.addressText,
      customerName: orders.customerName,
      phone: orders.phone,
      instructions: orders.instructions,
      paymentMethod: orders.paymentMethod,
      totalCents: orders.totalCents,
      items: orders.items,
      deliveryLatitude: orders.deliveryLatitude,
      deliveryLongitude: orders.deliveryLongitude,
      deliveryBookingReference: orders.deliveryBookingReference,
      deliveryRecordedAt: orders.deliveryRecordedAt,
      deliveryPickupConfirmedAt: orders.deliveryPickupConfirmedAt,
      deliveryDeliveredAt: orders.deliveryDeliveredAt,
      riderManaged: orders.riderManaged,
    });
    if (!updated) return { kind: "CONFLICT" } as const;

    const reason = fulfilmentChanged
      ? `Fulfilment changed from ${currentFulfilment} to ${input.fulfilment} by merchant`
      : "Delivery address updated by merchant";
    await tx.insert(merchantOrderEvents).values({
      orderId: current.id,
      restaurantId: input.restaurantId,
      fromStatus: current.merchantStatus,
      toStatus: current.merchantStatus,
      reason: reason.slice(0, 250),
    });
    return { kind: "UPDATED", updated, previousFulfilment: currentFulfilment } as const;
  });

  if (result.kind === "NOT_FOUND") return { ok: false, reason: "NOT_FOUND" };
  if (result.kind === "CONFLICT") return { ok: false, reason: "CONFLICT" };
  if (result.kind === "INVALID_TRANSITION") return { ok: false, reason: "INVALID_TRANSITION" };
  if (result.kind === "FULFILMENT_DISABLED") return { ok: false, reason: "FULFILMENT_DISABLED" };
  if (result.kind === "ADDRESS_REQUIRED") return { ok: false, reason: "ADDRESS_REQUIRED" };

  const updated = result.kind === "UPDATED" ? result.updated : result.order;
  if (result.kind === "UPDATED") {
    await recordIntegrationAudit(input.restaurantId, "MERCHANT_ORDER_FULFILMENT_UPDATED", { actor: "partner" }, {
      order_code: updated.code,
      from_fulfilment: result.previousFulfilment,
      to_fulfilment: input.fulfilment,
    }).catch(() => undefined);
  }
  return {
    ok: true,
    order: {
      code: updated.code,
      status: updated.merchantStatus as MerchantOrderStatus,
      statusUpdatedAt: updated.merchantStatusUpdatedAt.toISOString(),
      prepMinutes: updated.merchantPrepMinutes,
      rejectionReason: updated.merchantRejectionReason,
      fulfilment: asMerchantFulfilment(updated.merchantFulfilment),
      addressText: updated.addressText,
      customerName: updated.customerName,
      phone: updated.phone,
      instructions: updated.instructions,
      paymentMethod: updated.paymentMethod,
      totalCents: updated.totalCents,
      itemCount: riderItemCount(updated.items),
      deliveryLatitude: updated.deliveryLatitude,
      deliveryLongitude: updated.deliveryLongitude,
      ...merchantOrderActionDto(merchantOrderContext(updated)),
    },
  };
}

export type MerchantOrderActionResult =
  | { ok: true; duplicate: boolean; order: MerchantOrderMutationDto }
  | { ok: false; reason: MerchantActionValidationReason | "NOT_FOUND" | "INVALID_INPUT" };

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{8,128}$/;

function cleanActionText(value: unknown, max: number): string {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max)
    : "";
}

function cleanOccurredAt(value: unknown): Date | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value;
  if (typeof value !== "string" || !value.trim()) return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function mutationDto(row: MerchantOrderFactRow & {
  code: string;
  merchantStatusUpdatedAt: Date;
  merchantPrepMinutes: number | null;
  merchantRejectionReason: string | null;
  addressText: string;
  customerName: string;
  phone: string;
  instructions: string;
  paymentMethod: string;
  totalCents: number;
  items: { quantity: number }[];
  deliveryLatitude: number | null;
  deliveryLongitude: number | null;
}): MerchantOrderMutationDto {
  return {
    code: row.code,
    status: row.merchantStatus as MerchantOrderStatus,
    statusUpdatedAt: row.merchantStatusUpdatedAt.toISOString(),
    prepMinutes: row.merchantPrepMinutes,
    rejectionReason: row.merchantRejectionReason,
    fulfilment: asMerchantFulfilment(row.merchantFulfilment),
    addressText: row.addressText,
    customerName: row.customerName,
    phone: row.phone,
    instructions: row.instructions,
    paymentMethod: row.paymentMethod,
    totalCents: row.totalCents,
    itemCount: riderItemCount(row.items),
    deliveryLatitude: row.deliveryLatitude,
    deliveryLongitude: row.deliveryLongitude,
    ...merchantOrderActionDto(merchantOrderContext(row)),
  };
}

function isActionIdempotencyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const row = error as { code?: unknown; constraint?: unknown };
  return row.code === "23505" && typeof row.constraint === "string" && row.constraint.includes("merchant_order_events_restaurant_idem");
}

/**
 * Applies one idempotent, tenant-scoped Merchant App action.
 *
 * Canonical actions and legacy `nextStatus` requests both land here. Only the
 * pure core decides what an action means; this function persists the resulting
 * kitchen transition and the delivery fact together so a retry cannot double
 * record a booking, pickup or delivery.
 */
export async function applyMerchantOrderAction(input: {
  restaurantId: number;
  orderCode: string;
  expectedStatus?: unknown;
  action?: unknown;
  nextStatus?: unknown;
  prepMinutes?: unknown;
  reason?: unknown;
  reference?: unknown;
  occurredAt?: unknown;
  idempotencyKey?: unknown;
  riderPickup?: { address: string; latitude: number | null; longitude: number | null };
}): Promise<MerchantOrderActionResult> {
  const orderCode = input.orderCode.trim();
  const idempotencyKey = typeof input.idempotencyKey === "string" && IDEMPOTENCY_KEY.test(input.idempotencyKey)
    ? input.idempotencyKey
    : undefined;
  const reference = cleanActionText(input.reference, 128);
  const reason = cleanActionText(input.reason, 250);
  const occurredAt = cleanOccurredAt(input.occurredAt);
  const prepMinutes = input.prepMinutes === undefined || input.prepMinutes === null || input.prepMinutes === ""
    ? undefined
    : Number(input.prepMinutes);

  const findCurrent = () => db.select().from(orders)
    .where(and(eq(orders.code, orderCode), eq(orders.restaurantId, input.restaurantId), eq(orders.merchantManaged, true)))
    .limit(1);

  const [current] = await findCurrent();
  if (!current) return { ok: false, reason: "NOT_FOUND" };

  if (idempotencyKey) {
    const [prior] = await db.select({ id: merchantOrderEvents.id }).from(merchantOrderEvents)
      .where(and(
        eq(merchantOrderEvents.restaurantId, input.restaurantId),
        eq(merchantOrderEvents.orderId, current.id),
        eq(merchantOrderEvents.idempotencyKey, idempotencyKey),
      )).limit(1);
    if (prior) return { ok: true, duplicate: true, order: mutationDto(current) };
  }

  if (!isMerchantOrderStatus(input.expectedStatus)) return { ok: false, reason: "INVALID_INPUT" };
  const expectedStatus = input.expectedStatus;
  const context = merchantOrderContext(current);
  const resolved = resolveMerchantOrderAction({
    action: input.action, nextStatus: input.nextStatus,
    status: context.status, fulfilment: context.fulfilment,
  });
  if (!resolved) return { ok: false, reason: "INVALID_TRANSITION" };
  if (resolved.action === "CONFIRM_DELIVERY" && current.paymentMethod?.toLowerCase() === "cod") return { ok: false, reason: "INVALID_TRANSITION" };
  const invalid = validateMerchantOrderAction({
    context, expectedStatus, action: input.action, nextStatus: input.nextStatus,
    prepMinutes, reason, reference,
  });
  if (invalid) return { ok: false, reason: invalid };

  const isDeliveryAcceptance =
    expectedStatus === "PLACED" &&
    resolved.nextStatus === "PREPARING" &&
    current.merchantFulfilment === "delivery";

  if (isDeliveryAcceptance) {
    const pickup = input.riderPickup;
    if (
      !pickup ||
      pickup.address.trim().length < 3 ||
      pickup.address.trim().length > 300 ||
      (pickup.latitude !== null && (!Number.isFinite(pickup.latitude) || pickup.latitude < -90 || pickup.latitude > 90)) ||
      (pickup.longitude !== null && (!Number.isFinite(pickup.longitude) || pickup.longitude < -180 || pickup.longitude > 180))
    ) {
      return { ok: false, reason: "INVALID_INPUT" };
    }
  }

  if (resolved.action === "RECORD_BOOKING") {
    // Retrying the same reference is a no-op even if the client generated a
    // fresh idempotency key; no second booking fact is invented.
    if (current.deliveryBookingReference === reference && current.deliveryRecordedAt) {
      return { ok: true, duplicate: true, order: mutationDto(current) };
    }
    const stamp = occurredAt ?? new Date();
    try {
      const result = await db.transaction(async (tx) => {
        const [updated] = await tx.update(orders).set({
          deliveryBookingReference: reference,
          deliveryRecordedAt: stamp,
        }).where(and(
          eq(orders.id, current.id), eq(orders.restaurantId, input.restaurantId),
          eq(orders.merchantManaged, true), eq(orders.merchantStatus, expectedStatus),
        )).returning({
          id: orders.id, code: orders.code, externalOrderId: orders.externalOrderId,
          merchantStatus: orders.merchantStatus, merchantStatusUpdatedAt: orders.merchantStatusUpdatedAt,
          merchantPrepMinutes: orders.merchantPrepMinutes, merchantRejectionReason: orders.merchantRejectionReason,
          merchantFulfilment: orders.merchantFulfilment, addressText: orders.addressText,
          customerName: orders.customerName, phone: orders.phone, instructions: orders.instructions,
          paymentMethod: orders.paymentMethod, totalCents: orders.totalCents, items: orders.items,
          deliveryLatitude: orders.deliveryLatitude, deliveryLongitude: orders.deliveryLongitude,
          deliveryBookingReference: orders.deliveryBookingReference, deliveryRecordedAt: orders.deliveryRecordedAt,
          deliveryPickupConfirmedAt: orders.deliveryPickupConfirmedAt, deliveryDeliveredAt: orders.deliveryDeliveredAt,
          riderManaged: orders.riderManaged,
        });
        if (!updated) return null;
        await tx.insert(merchantOrderEvents).values({
          orderId: current.id, restaurantId: input.restaurantId,
          fromStatus: expectedStatus, toStatus: expectedStatus,
          reason: reason || "Delivery booking recorded by merchant",
          action: resolved.action, idempotencyKey: idempotencyKey ?? null,
          reference, occurredAt: stamp,
        });
        return updated;
      });
      if (!result) return { ok: false, reason: "CONFLICT" };
      await recordIntegrationAudit(input.restaurantId, "MERCHANT_ORDER_DELIVERY_BOOKING_RECORDED", { actor: "partner" }, {
        order_code: result.code, booking_reference: reference,
      }).catch(() => undefined);
      return { ok: true, duplicate: false, order: mutationDto(result) };
    } catch (error) {
      if (isActionIdempotencyError(error)) {
        const [latest] = await findCurrent();
        if (latest) return { ok: true, duplicate: true, order: mutationDto(latest) };
      }
      throw error;
    }
  }

  try {
    const result = await transitionMerchantOrder({
      restaurantId: input.restaurantId,
      orderCode,
      expectedStatus,
      nextStatus: resolved.nextStatus!,
      ...(prepMinutes === undefined ? {} : { prepMinutes }),
      ...(reason ? { reason } : {}),
      action: resolved.action,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(reference ? { reference } : {}),
      ...(occurredAt ? { occurredAt } : {}),
      currentOrder: current,
      ...(input.riderPickup ? { riderPickup: input.riderPickup } : {}),
    });
    if (!result.ok) return { ok: false, reason: result.reason };
    return { ok: true, duplicate: false, order: result.order };
  } catch (error) {
    if (isActionIdempotencyError(error)) {
      const [latest] = await findCurrent();
      if (latest) return { ok: true, duplicate: true, order: mutationDto(latest) };
    }
    throw error;
  }
}

/**
 * Records the current delivery-completion OTP pushed by the paired Merchant App.
 *
 * Sourced from the Savour Rider task, so it is already the authoritative code;
 * Marketplace only stores and surfaces it to the customer on the tracking page.
 * A null/blank value clears a stale code (e.g. after delivery). Best-effort:
 * the OTP is an enhancement, so a failure never fails the order action.
 */
export async function setMerchantOrderDeliveryOtp(input: {
  restaurantId: number;
  orderCode: string;
  deliveryOtp?: unknown;
  deliveryOtpExpiresAt?: unknown;
}): Promise<void> {
  const orderCode = input.orderCode.trim();
  const otp = typeof input.deliveryOtp === "string" ? input.deliveryOtp.replace(/\D/g, "").slice(0, 6) : "";
  let expiresAt: Date | null = null;
  const rawExpiry = input.deliveryOtpExpiresAt;
  if (typeof rawExpiry === "string" && rawExpiry.trim()) {
    const parsed = new Date(rawExpiry);
    if (!Number.isNaN(parsed.getTime())) expiresAt = parsed;
  }
  if (!otp && expiresAt === null) return;
  await db.update(orders)
    .set({ deliveryOtp: otp || null, deliveryOtpExpiresAt: expiresAt })
    .where(and(eq(orders.code, orderCode), eq(orders.restaurantId, input.restaurantId), eq(orders.merchantManaged, true)));
}

/**
 * Records that Savour Rider owns this delivery's pickup and completion.
 *
 * Called by the paired Merchant App only after Rider accepted the task. From
 * here the signed rider events advance the order; the manual
 * CONFIRM_PICKUP/CONFIRM_DELIVERY actions are no longer offered or accepted.
 * Idempotent: retrying the same task id is a no-op, and the kitchen status is
 * never changed by this fact.
 */
export type MerchantRiderManagedResult =
  | { ok: true; duplicate: boolean; order: MerchantOrderMutationDto }
  | { ok: false; reason: "NOT_FOUND" | "INVALID_TRANSITION" };

export async function markMerchantOrderRiderManaged(input: {
  restaurantId: number;
  orderCode: string;
  deliveryTaskId?: unknown;
}): Promise<MerchantRiderManagedResult> {
  const orderCode = input.orderCode.trim();
  const taskId = cleanActionText(input.deliveryTaskId, 128) || null;
  const findCurrent = () => db.select().from(orders)
    .where(and(eq(orders.code, orderCode), eq(orders.restaurantId, input.restaurantId), eq(orders.merchantManaged, true)))
    .limit(1);
  const [current] = await findCurrent();
  if (!current) return { ok: false, reason: "NOT_FOUND" };
  const status = current.merchantStatus as MerchantOrderStatus;
  if (current.merchantFulfilment !== "delivery" || status === "PLACED" || TERMINAL.has(status)) {
    return { ok: false, reason: "INVALID_TRANSITION" };
  }
  if (current.riderManaged && (!taskId || current.riderDeliveryTaskId === taskId)) {
    return { ok: true, duplicate: true, order: mutationDto(current) };
  }

  const now = new Date();
  try {
    await db.transaction(async (tx) => {
      const [updated] = await tx.update(orders).set({
        riderManaged: true,
        ...(taskId ? { riderDeliveryTaskId: taskId } : {}),
        riderManagedAt: current.riderManagedAt ?? now,
      }).where(and(
        eq(orders.id, current.id), eq(orders.restaurantId, input.restaurantId), eq(orders.merchantManaged, true),
      )).returning({ id: orders.id });
      if (!updated) return;
      await tx.insert(merchantOrderEvents).values({
        orderId: current.id,
        restaurantId: input.restaurantId,
        fromStatus: current.merchantStatus,
        toStatus: current.merchantStatus,
        reason: "Delivery dispatched to Savour Rider",
        idempotencyKey: taskId ? `rider-dispatch:${taskId}` : null,
        reference: taskId,
      });
    });
  } catch (error) {
    // A retry of the same dispatch collapses on the event's idempotency key.
    if (!isActionIdempotencyError(error)) throw error;
  }

  const [latest] = await findCurrent();
  if (!latest) return { ok: false, reason: "NOT_FOUND" };
  await recordIntegrationAudit(input.restaurantId, "MERCHANT_ORDER_RIDER_DISPATCHED", { actor: "partner" }, {
    order_code: latest.code,
    ...(taskId ? { delivery_task_id: taskId } : {}),
  }).catch(() => undefined);
  return { ok: true, duplicate: false, order: mutationDto(latest) };
}

/**
 * Cheap authoritative change signal for the paired Merchant App.
 *
 * Two small aggregates, both served by existing restaurant-leading indexes.
 * The event ledger's max id covers edits that leave every order timestamp
 * untouched (fulfilment switches, address corrections, reviews and replies).
 */
export async function getMerchantSyncVersion(restaurantId: number): Promise<MerchantSyncVersion> {
  const visible = and(
    eq(orders.restaurantId, restaurantId),
    eq(orders.merchantManaged, true),
    or(eq(orders.paymentMethod, "cod"), eq(orders.paymentStatus, "PAID")),
  );
  const [[orderRow], [eventRow]] = await Promise.all([
    db.select({
      count: sql<number>`count(*)::int`,
      paidCount: sql<number>`count(*) filter (where ${orders.paymentStatus} = 'PAID')::int`,
      latestCreated: sql<string | null>`max(${orders.createdAt})::text`,
      latestStatus: sql<string | null>`max(${orders.merchantStatusUpdatedAt})::text`,
      latestFeedback: sql<string | null>`max(${orders.feedbackAt})::text`,
      latestReply: sql<string | null>`max(${orders.merchantRespondedAt})::text`,
    }).from(orders).where(visible),
    db.select({ latestEvent: sql<string | null>`max(${merchantOrderEvents.id})::text` })
      .from(merchantOrderEvents).where(eq(merchantOrderEvents.restaurantId, restaurantId)),
  ]);
  const snapshot: MerchantSyncSnapshot = {
    count: Number(orderRow?.count ?? 0),
    paidCount: Number(orderRow?.paidCount ?? 0),
    latestCreated: orderRow?.latestCreated ?? null,
    latestStatus: orderRow?.latestStatus ?? null,
    latestEvent: eventRow?.latestEvent ?? null,
    latestFeedback: orderRow?.latestFeedback ?? null,
    latestReply: orderRow?.latestReply ?? null,
  };
  return merchantSyncVersion(snapshot);
}

/** Server-derived overview metrics for the connected Merchant App. */
export async function getMerchantOrderSummary(restaurantId: number) {
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  const startOfDay = new Date(`${date}T00:00:00+05:30`);
  const scope = and(
    eq(orders.restaurantId, restaurantId),
    eq(orders.merchantManaged, true),
    or(eq(orders.paymentMethod, "cod"), eq(orders.paymentStatus, "PAID")),
  );
  const [groups, [today], [completed], [latestPlaced]] = await Promise.all([
    db.select({ status: orders.merchantStatus, count: sql<number>`count(*)::int` })
      .from(orders).where(scope).groupBy(orders.merchantStatus),
    db.select({ count: sql<number>`count(*)::int` }).from(orders)
      .where(and(scope, gte(orders.createdAt, startOfDay))),
    db.select({ count: sql<number>`count(*)::int`, total: sql<number>`coalesce(sum(${orders.totalCents}), 0)::bigint`.mapWith(Number) })
      .from(orders).where(and(scope, inArray(orders.merchantStatus, ["COMPLETED", "DELIVERED"]), gte(orders.merchantStatusUpdatedAt, startOfDay))),
    db.select({ code: orders.code }).from(orders)
      .where(and(scope, eq(orders.merchantStatus, "PLACED")))
      .orderBy(desc(orders.createdAt)).limit(1),
  ]);
  const counts: Record<string, number> = { new: 0, accepted: 0, preparing: 0, ready: 0, out_for_delivery: 0, completed: 0, rejected: 0, cancelled: 0 };
  const map: Record<string, string> = { PLACED: "new", ACCEPTED: "accepted", PREPARING: "preparing", READY: "ready", OUT_FOR_DELIVERY: "out_for_delivery", COMPLETED: "completed", DELIVERED: "completed", REJECTED: "rejected", CANCELLED: "cancelled" };
  for (const group of groups) {
    const key = map[group.status];
    if (key) counts[key] = Number(group.count);
  }
  return {
    counts,
    todaySales: Number(completed.total ?? 0),
    todayOrders: Number(today.count ?? 0),
    completedToday: Number(completed.count ?? 0),
    latestNewOrderId: latestPlaced?.code ?? null,
    settlements: [],
  };
}

export type CustomerMerchantCancelResult =
  | { kind: "NOT_MERCHANT" }
  | { kind: "NOT_FOUND" }
  | { kind: "CANCELLED"; idempotent: boolean; status: "CANCELLED" }
  | { kind: "CONFLICT"; currentStatus: string };

/** Customer cancellation for Merchant-managed orders; legacy POS orders fall through to their POS authority. */
export async function cancelMerchantOrderByCode(
  code: string,
  reason = "other",
): Promise<CustomerMerchantCancelResult> {
  const upper = code.toUpperCase();
  const now = new Date();
  const eventReason = reason === "other" ? "CUSTOMER_REQUEST" : `CUSTOMER_${reason.toUpperCase()}`;
  const result = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(orders).where(eq(orders.code, upper)).limit(1).for("update");
    if (!current) return { kind: "NOT_FOUND" } as const;
    if (!current.merchantManaged) return { kind: "NOT_MERCHANT" } as const;
    if (current.merchantStatus === "CANCELLED") return { kind: "CANCELLED", idempotent: true, status: "CANCELLED" } as const;
    if (current.merchantStatus !== "PLACED" && current.merchantStatus !== "ACCEPTED") {
      return { kind: "CONFLICT", currentStatus: current.merchantStatus } as const;
    }
    const [updated] = await tx.update(orders).set({ merchantStatus: "CANCELLED", merchantStatusUpdatedAt: now })
      .where(and(eq(orders.id, current.id), eq(orders.merchantManaged, true), eq(orders.merchantStatus, current.merchantStatus)))
      .returning({ id: orders.id, restaurantId: orders.restaurantId, externalOrderId: orders.externalOrderId, code: orders.code, fromStatus: orders.merchantStatus });
    if (!updated) return { kind: "CONFLICT", currentStatus: current.merchantStatus } as const;
    await tx.insert(merchantOrderEvents).values({
      orderId: current.id, restaurantId: current.restaurantId, fromStatus: current.merchantStatus,
      toStatus: "CANCELLED", reason: eventReason,
    });
    try {
      await settleReferralForOrder(tx, current.id, "CANCELLED");
    } catch {
      console.error("[merchant-orders] customer cancellation referral settlement failed");
    }
    return { kind: "CANCELLED", idempotent: false, status: "CANCELLED", id: updated.id, restaurantId: updated.restaurantId, externalOrderId: updated.externalOrderId, orderCode: updated.code } as const;
  });
  if (result.kind === "CANCELLED" && !result.idempotent && "restaurantId" in result && result.externalOrderId) {
    await recordIntegrationAudit(result.restaurantId, "MERCHANT_ORDER_STATUS_UPDATED", { actor: "system" }, {
      order_code: result.orderCode, from_status: "PLACED_OR_ACCEPTED", to_status: "CANCELLED", reason: eventReason,
    }).catch(() => undefined);
    await handleCancelledOrderPayment(result.restaurantId, result.externalOrderId, "CUSTOMER_CANCELLED_ORDER").catch((error) => {
      console.error("[merchant-orders] customer cancellation payment settlement failed", error);
    });
    await recordOrderNotification({ orderId: result.id, kind: "order_status", detail: "CANCELLED" });
  }
  return result.kind === "CANCELLED"
    ? { kind: "CANCELLED", idempotent: result.idempotent, status: "CANCELLED" }
    : result;
}
