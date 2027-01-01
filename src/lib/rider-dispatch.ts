import { createHmac } from "node:crypto";
import { and, eq, isNull, lte, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { orders, restaurants, riderDeliveryOutbox } from "@/db/schema";
import { markMerchantOrderRiderManaged } from "@/db/merchant-orders";

const RIDER_PATH = "/api/integration/marketplace/deliveries";
const RIDER_BASE_URL =
  process.env.RIDER_API_BASE_URL ||
  process.env.RIDER_API_URL ||
  "https://savour-rider-app.vercel.app";

type HandoffResult =
  | { status: "dispatched"; taskId: string }
  | { status: "pending"; reason: string }
  | { status: "failed"; reason: string }
  | { status: "skipped"; reason: string };

function validCoordinates(lat: unknown, lng: unknown): boolean {
  return typeof lat === "number" && Number.isFinite(lat) &&
    lat >= -90 && lat <= 90 &&
    typeof lng === "number" && Number.isFinite(lng) &&
    lng >= -180 && lng <= 180;
}

function retryAt(attempt: number): Date {
  return new Date(Date.now() + Math.min(30, 2 ** Math.min(attempt, 5)) * 60_000);
}

async function processJob(id: number): Promise<HandoffResult> {
  const now = new Date();

  // Recover abandoned claims, then claim this due job conditionally.
  await db.update(riderDeliveryOutbox).set({
    status: "PENDING",
    lockedAt: null,
    updatedAt: now,
  }).where(and(
    eq(riderDeliveryOutbox.id, id),
    eq(riderDeliveryOutbox.status, "PROCESSING"),
    lt(riderDeliveryOutbox.lockedAt, new Date(now.getTime() - 120_000)),
  ));

  const [job] = await db.update(riderDeliveryOutbox).set({
    status: "PROCESSING",
    lockedAt: now,
    attempts: sql`${riderDeliveryOutbox.attempts} + 1`,
    updatedAt: now,
  }).where(and(
    eq(riderDeliveryOutbox.id, id),
    eq(riderDeliveryOutbox.status, "PENDING"),
    or(isNull(riderDeliveryOutbox.nextAttemptAt), lte(riderDeliveryOutbox.nextAttemptAt, now)),
  )).returning();

  if (!job) return { status: "skipped", reason: "Job is already claimed, completed, or not due" };

  const fail = async (reason: string, permanent = false): Promise<HandoffResult> => {
    await db.update(riderDeliveryOutbox).set({
      status: permanent ? "FAILED" : "PENDING",
      lockedAt: null,
      lastError: reason.slice(0, 500),
      nextAttemptAt: permanent ? null : retryAt(job.attempts),
      updatedAt: new Date(),
    }).where(and(
      eq(riderDeliveryOutbox.id, id),
      eq(riderDeliveryOutbox.status, "PROCESSING"),
    ));
    return { status: permanent ? "failed" : "pending", reason };
  };

  try {
    const [order] = await db.select().from(orders).where(and(
      eq(orders.id, job.orderId),
      eq(orders.restaurantId, job.restaurantId),
    )).limit(1);

    if (!order || order.merchantFulfilment !== "delivery") {
      return await fail("Delivery order could not be verified", true);
    }
    if (order.riderManaged && order.riderDeliveryTaskId) {
      await db.update(riderDeliveryOutbox).set({
        status: "SUCCEEDED", lockedAt: null, lastError: null, updatedAt: new Date(),
      }).where(eq(riderDeliveryOutbox.id, id));
      return { status: "dispatched", taskId: order.riderDeliveryTaskId };
    }

    const [restaurant] = await db.select().from(restaurants)
      .where(eq(restaurants.id, job.restaurantId)).limit(1);
    if (!restaurant?.marketplaceId) return await fail("Restaurant integration ID is missing", true);

    const savedPickup = job.payload as Record<string, unknown>;
    const pickupAddress = typeof savedPickup.pickupAddress === "string"
      ? savedPickup.pickupAddress.trim() : "";
    const pickupLat = typeof savedPickup.pickupLatitude === "number"
      ? savedPickup.pickupLatitude : restaurant.latitude;
    const pickupLng = typeof savedPickup.pickupLongitude === "number"
      ? savedPickup.pickupLongitude : restaurant.longitude;

    if (pickupAddress.length < 3 || pickupAddress.length > 300 ||
        !validCoordinates(pickupLat, pickupLng)) {
      return await fail("Restaurant pickup address or coordinates are incomplete", true);
    }

    const dropoffAddress = order.addressText.trim();
    const dropoffLat = order.deliveryLatitude;
    const dropoffLng = order.deliveryLongitude;
    if (dropoffAddress.length < 3 || dropoffAddress.length > 400 ||
        !validCoordinates(dropoffLat, dropoffLng)) {
      return await fail("Customer delivery address or coordinates are incomplete", true);
    }

    const isCod = order.paymentMethod.trim().toLowerCase() === "cod";
    if (isCod && (!Number.isSafeInteger(order.totalCents) || order.totalCents <= 0)) {
      return await fail("COD amount is invalid", true);
    }
    if (!isCod && order.paymentStatus !== "PAID") {
      return await fail("Prepaid order is not confirmed as paid", true);
    }

    const items = Array.isArray(order.items) ? order.items : [];
    const itemCount = items.reduce((sum, item) => {
      const quantity = Number((item as { quantity?: unknown }).quantity);
      return sum + (Number.isSafeInteger(quantity) && quantity > 0 ? quantity : 1);
    }, 0);
    if (itemCount < 1 || itemCount > 200) return await fail("Order item count is outside Rider limits", true);

    const prepMinutes = Math.min(180, Math.max(0, order.merchantPrepMinutes ?? 0));
    const readyAt = new Date(
      order.merchantStatusUpdatedAt.getTime() + prepMinutes * 60_000,
    ).toISOString();
    const area = (order.addressLabel || "Delivery").trim().slice(0, 100);

    const body = {
      eventId: job.eventId,
      version: 1,
      marketplaceOrderId: order.code,
      orderRef: order.code,
      restaurant: {
        id: restaurant.marketplaceId,
        name: restaurant.name,
        address: pickupAddress,
        lat: pickupLat,
        lng: pickupLng,
      },
      dropoff: {
        address: dropoffAddress,
        area: area.length >= 2 ? area : "Delivery",
        lat: dropoffLat,
        lng: dropoffLng,
        customerName: order.customerName,
        customerPhone: order.phone,
        instructions: order.instructions.slice(0, 300),
      },
      readyAt,
      preparationMinutes: prepMinutes,
      readyConfirmed: false,
      payment: isCod
        ? { mode: "COD" as const, codAmountPaise: order.totalCents }
        : { mode: "PREPAID" as const },
      customerDeliveryFeePaise: Math.max(0, order.deliveryFeeCents),
      tipPaise: Math.min(500000, Math.max(0, order.tipCents)),
      itemCount,
      priority: 0,
      autoDispatch: true,
    };

    const secret = process.env.MARKETPLACE_WEBHOOK_SECRET;
    if (!secret) return await fail("Rider integration secret is not configured", true);

    const rawBody = JSON.stringify(body);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = createHmac("sha256", secret)
      .update(`${timestamp}.POST.${RIDER_PATH}..${rawBody}`)
      .digest("hex");

    const response = await fetch(new URL(RIDER_PATH, RIDER_BASE_URL), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-savour-timestamp": timestamp,
        "x-savour-signature": signature,
      },
      body: rawBody,
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });

    const responseBody = await response.json().catch(() => null) as {
      data?: { task?: { id?: unknown }; id?: unknown };
    } | null;
    const taskId = responseBody?.data?.task?.id ?? responseBody?.data?.id;

    if (!response.ok || typeof taskId !== "string" || !taskId.trim()) {
      const permanentHttpFailure =
        response.status >= 400 &&
        response.status < 500 &&
        ![408, 425, 429].includes(response.status);
      return await fail(
        `Rider task creation was not confirmed (HTTP ${response.status})`,
        permanentHttpFailure,
      );
    }

    const saved = await markMerchantOrderRiderManaged({
      restaurantId: job.restaurantId,
      orderCode: order.code,
      deliveryTaskId: taskId,
    });
    if (!saved.ok) return await fail("Rider created the task, but Marketplace could not save its ownership link");

    await db.update(riderDeliveryOutbox).set({
      status: "SUCCEEDED",
      lockedAt: null,
      lastError: null,
      nextAttemptAt: null,
      updatedAt: new Date(),
    }).where(eq(riderDeliveryOutbox.id, id));

    return { status: "dispatched", taskId };
  } catch {
    return await fail("Rider handoff failed; the job will be retried");
  }
}

export async function processRiderDeliveryOutboxForOrder(input: {
  restaurantId: number;
  orderCode: string;
}): Promise<HandoffResult> {
  const [order] = await db.select({ id: orders.id }).from(orders).where(and(
    eq(orders.code, input.orderCode),
    eq(orders.restaurantId, input.restaurantId),
  )).limit(1);
  if (!order) return { status: "skipped", reason: "Order not found" };

  const [job] = await db.select({ id: riderDeliveryOutbox.id })
    .from(riderDeliveryOutbox)
    .where(and(
      eq(riderDeliveryOutbox.orderId, order.id),
      eq(riderDeliveryOutbox.restaurantId, input.restaurantId),
    )).limit(1);
  if (!job) return { status: "skipped", reason: "No Rider delivery job exists" };

  return processJob(job.id);
}

export async function processPendingRiderDeliveryOutbox(limit = 50): Promise<number> {
  const now = new Date();
  await db.update(riderDeliveryOutbox).set({
    status: "PENDING",
    lockedAt: null,
    updatedAt: now,
  }).where(and(
    eq(riderDeliveryOutbox.status, "PROCESSING"),
    lt(riderDeliveryOutbox.lockedAt, new Date(now.getTime() - 120_000)),
  ));

  const due = await db.select({ id: riderDeliveryOutbox.id })
    .from(riderDeliveryOutbox)
    .where(and(
      eq(riderDeliveryOutbox.status, "PENDING"),
      or(isNull(riderDeliveryOutbox.nextAttemptAt), lte(riderDeliveryOutbox.nextAttemptAt, now)),
    ))
    .orderBy(riderDeliveryOutbox.id)
    .limit(Math.max(1, Math.min(100, limit)));

  let processed = 0;
  for (const job of due) {
    const result = await processJob(job.id);
    if (result.status !== "skipped") processed += 1;
  }
  return processed;
}
