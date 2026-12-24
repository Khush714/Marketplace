import { NextRequest } from "next/server";
import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  codCashCollections,
  deliveryNetworkEvents,
  financialAuditEvents,
  marketplacePayments,
  orders,
} from "@/db/schema";
import { creditLoyaltyCompletion } from "@/db/loyalty";
import { settleReferralForOrder } from "@/db/referral-service";
import { recordOrderNotification } from "@/lib/customer-notifications";

export const dynamic = "force-dynamic";

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

type EventResult =
  | { outcome: "duplicate" }
  | { outcome: "replay_conflict" }
  | { outcome: "review"; reason: string }
  | { outcome: "applied" }
  | { outcome: "ignored" };

export async function POST(req: NextRequest) {
  const secret = process.env.RIDER_EVENT_SECRET;
  if (!secret) return Response.json({ ok: false, error: "not_configured" }, { status: 503 });

  const ts = req.headers.get("x-savour-timestamp") ?? "";
  const sig = req.headers.get("x-savour-signature") ?? "";
  if (!/^\d{9,12}$/.test(ts) || !/^[0-9a-f]{64}$/i.test(sig)) {
    return Response.json({ ok: false, error: "bad_signature" }, { status: 401 });
  }
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) {
    return Response.json({ ok: false, error: "stale" }, { status: 401 });
  }

  const raw = await req.text();
  const expected = crypto.createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex");
  if (!safeEqualHex(expected, sig.toLowerCase())) {
    return Response.json({ ok: false, error: "bad_signature" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return Response.json({ ok: false, error: "bad_json" }, { status: 400 });
  }

  const orderCode = typeof body.marketplaceOrderId === "string" ? body.marketplaceOrderId.trim() : "";
  const deliveryStatus = typeof body.deliveryStatus === "string" ? body.deliveryStatus.toUpperCase() : "";
  const eventId = typeof body.eventId === "string" ? body.eventId.trim() : "";
  const topic = typeof body.topic === "string" ? body.topic.trim() : "";
  const taskId = typeof body.deliveryTaskId === "string" ? body.deliveryTaskId.trim() : "";
  const version = body.version;

  if (!eventId || !topic || !taskId) {
    return Response.json({ ok: false, error: "missing_event_identity" }, { status: 400 });
  }
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    return Response.json({ ok: false, error: "invalid_event_version" }, { status: 400 });
  }

  const isPickup = deliveryStatus === "PICKED_UP";
  const isDelivered = deliveryStatus === "DELIVERED";
  if ((isPickup && topic !== "delivery.picked_up") || (isDelivered && topic !== "delivery.completed")) {
    return Response.json({ ok: false, error: "event_topic_status_mismatch" }, { status: 400 });
  }

  const payloadHash = crypto.createHash("sha256").update(raw).digest("hex");
  const now = new Date();
  const data = body.data && typeof body.data === "object" && !Array.isArray(body.data)
    ? body.data as Record<string, unknown>
    : {};

  const occurredAtValue = typeof body.occurredAt === "string" ? new Date(body.occurredAt) : null;
  const occurredAtValid = occurredAtValue !== null && !Number.isNaN(occurredAtValue.getTime());
  const occurredAt = occurredAtValid ? occurredAtValue : now;

  let notifyOrderId: number | null = null;
  let notifyStatus = "";

  const result = await db.transaction(async (tx): Promise<EventResult> => {
    const [inserted] = await tx.insert(deliveryNetworkEvents).values({
      eventId,
      eventType: topic,
      eventVersion: version,
      marketplaceOrderCode: orderCode,
      deliveryTaskId: taskId,
      payloadHash,
      payload: body,
      status: "RECEIVED",
    }).onConflictDoNothing({ target: deliveryNetworkEvents.eventId }).returning({ id: deliveryNetworkEvents.id });

    if (!inserted) {
      const [existing] = await tx.select().from(deliveryNetworkEvents)
        .where(eq(deliveryNetworkEvents.eventId, eventId)).limit(1);
      if (!existing) throw new Error("Delivery event conflict could not be resolved.");
      return { outcome: existing.payloadHash === payloadHash ? "duplicate" : "replay_conflict" };
    }

    const eventRowId = inserted.id;
    const markReview = async (reason: string, orderId?: number): Promise<EventResult> => {
      await tx.update(deliveryNetworkEvents).set({
        status: "REVIEW",
        errorCode: reason,
        marketplaceOrderId: orderId ?? null,
        processedAt: now,
      }).where(eq(deliveryNetworkEvents.id, eventRowId));
      return { outcome: "review", reason };
    };

    if (!orderCode) return markReview("MISSING_MARKETPLACE_ORDER_CODE");

    if (!isPickup && !isDelivered) {
      await tx.update(deliveryNetworkEvents).set({
        status: "IGNORED",
        errorCode: "UNSUPPORTED_DELIVERY_STATUS",
        processedAt: now,
      }).where(eq(deliveryNetworkEvents.id, eventRowId));
      return { outcome: "ignored" };
    }

    const [current] = await tx.select().from(orders)
      .where(and(eq(orders.code, orderCode), eq(orders.merchantManaged, true)))
      .limit(1).for("update");

    if (!current) return markReview("ORDER_NOT_FOUND");
    if (current.riderDeliveryTaskId && current.riderDeliveryTaskId !== taskId) {
      return markReview("DELIVERY_TASK_MISMATCH", current.id);
    }

    if (deliveryStatus === "PICKED_UP") {
      if (!["READY", "OUT_FOR_DELIVERY", "COMPLETED"].includes(current.merchantStatus)) {
        return markReview("INVALID_PICKUP_ORDER_STATUS", current.id);
      }

      const [updated] = await tx.update(orders).set({
        merchantStatus: current.merchantStatus === "COMPLETED" ? "COMPLETED" : "OUT_FOR_DELIVERY",
        merchantStatusUpdatedAt: current.merchantStatus === "COMPLETED" ? current.merchantStatusUpdatedAt : now,
        integrationStatus: current.merchantStatus === "COMPLETED" ? current.integrationStatus : "OUT_FOR_DELIVERY",
        deliveryPickupConfirmedAt: current.deliveryPickupConfirmedAt ?? now,
        riderManaged: true,
        riderManagedAt: current.riderManagedAt ?? now,
        riderDeliveryTaskId: current.riderDeliveryTaskId ?? taskId,
      }).where(and(eq(orders.id, current.id), eq(orders.merchantManaged, true)))
        .returning({ id: orders.id });

      await tx.update(deliveryNetworkEvents).set({
        status: updated ? "APPLIED" : "REVIEW",
        errorCode: updated ? null : "ORDER_UPDATE_FAILED",
        marketplaceOrderId: current.id,
        processedAt: now,
      }).where(eq(deliveryNetworkEvents.id, eventRowId));

      if (updated && current.merchantStatus !== "OUT_FOR_DELIVERY" && current.merchantStatus !== "COMPLETED") {
        notifyOrderId = current.id;
        notifyStatus = "OUT_FOR_DELIVERY";
      }
      return updated ? { outcome: "applied" } : { outcome: "review", reason: "ORDER_UPDATE_FAILED" };
    }

    if (!["READY", "OUT_FOR_DELIVERY", "COMPLETED"].includes(current.merchantStatus)) {
      return markReview("INVALID_DELIVERY_ORDER_STATUS", current.id);
    }

    let codCollectionReview: string | null = null;

    if (current.paymentMethod.toLowerCase() === "cod") {
      const completionMethod = typeof data.completionMethod === "string"
        ? data.completionMethod.toUpperCase()
        : "";
      const collectedPaise = data.codCollectedPaise;

      if (topic !== "delivery.completed" || completionMethod !== "OTP") {
        codCollectionReview = "COD_COMPLETION_NOT_OTP_VERIFIED";
      } else if (!occurredAtValid) {
        codCollectionReview = "COD_COLLECTION_TIMESTAMP_INVALID";
      } else if (typeof collectedPaise !== "number" || !Number.isSafeInteger(collectedPaise) || collectedPaise <= 0) {
        codCollectionReview = "COD_COLLECTION_AMOUNT_MISSING";
      } else if (collectedPaise !== current.totalCents) {
        codCollectionReview = "COD_COLLECTION_AMOUNT_MISMATCH";
      } else {
        const cashPayments = await tx.select().from(marketplacePayments)
          .where(and(
            eq(marketplacePayments.marketplaceOrderId, current.id),
            eq(marketplacePayments.provider, "cash"),
          ));

        if (
          cashPayments.length !== 1 ||
          cashPayments[0].status !== "UNPAID" ||
          cashPayments[0].amountCents !== current.totalCents ||
          cashPayments[0].currency !== "INR"
        ) {
          codCollectionReview = "COD_CASH_PAYMENT_MISSING_OR_MISMATCHED";
        } else {
          const [collection] = await tx.insert(codCashCollections).values({
            marketplaceOrderId: current.id,
            restaurantId: current.restaurantId,
            deliveryNetworkEventId: eventRowId,
            deliveryTaskId: taskId,
            amountPaise: collectedPaise,
            collectedAt: occurredAt,
            verificationMethod: "SIGNED_DELIVERY_EVENT",
          }).onConflictDoNothing().returning({ id: codCashCollections.id });

          if (!collection) {
            const [existingCollection] = await tx.select().from(codCashCollections)
              .where(eq(codCashCollections.marketplaceOrderId, current.id))
              .limit(1);

            if (
              !existingCollection ||
              existingCollection.marketplaceOrderId !== current.id ||
              existingCollection.deliveryTaskId !== taskId ||
              existingCollection.amountPaise !== collectedPaise
            ) {
              codCollectionReview = "COD_COLLECTION_CONFLICT";
            }
          } else {
            await tx.insert(financialAuditEvents).values({
              restaurantId: current.restaurantId,
              eventType: "COD_CASH_COLLECTED",
              entityType: "marketplace_order",
              entityId: String(current.id),
              previousValues: {
                paymentStatus: current.paymentStatus,
                paymentMethod: current.paymentMethod,
              },
              newValues: {
                amountPaise: collectedPaise,
                deliveryTaskId: taskId,
                deliveryNetworkEventId: eventRowId,
                eventId,
                collectedAt: occurredAt.toISOString(),
                verificationMethod: "SIGNED_DELIVERY_EVENT",
              },
              actor: "delivery_network",
              reason: "Verified rider OTP COD collection",
              sourceSystem: "delivery_network",
            });
          }
        }
      }
    }

    if (codCollectionReview) return markReview(codCollectionReview, current.id);

    const alreadyCompleted = current.merchantStatus === "COMPLETED";
    const [updated] = await tx.update(orders).set({
      merchantStatus: "COMPLETED",
      merchantStatusUpdatedAt: alreadyCompleted ? current.merchantStatusUpdatedAt : now,
      integrationStatus: "COMPLETED",
      deliveryDeliveredAt: current.deliveryDeliveredAt ?? occurredAt,
      riderManaged: true,
      riderManagedAt: current.riderManagedAt ?? now,
      riderDeliveryTaskId: current.riderDeliveryTaskId ?? taskId,
    }).where(and(eq(orders.id, current.id), eq(orders.merchantManaged, true)))
      .returning({ id: orders.id });

    if (!updated) return markReview("ORDER_UPDATE_FAILED", current.id);

    if (!alreadyCompleted) {
      await creditLoyaltyCompletion(tx, current);
      try {
        await settleReferralForOrder(tx, current.id, "COMPLETED");
      } catch {
        console.error("[rider-events] referral settlement failed");
      }
      notifyOrderId = current.id;
      notifyStatus = "COMPLETED";
    }

    await tx.update(deliveryNetworkEvents).set({
      status: codCollectionReview ? "REVIEW" : "APPLIED",
      errorCode: codCollectionReview,
      marketplaceOrderId: current.id,
      processedAt: now,
    }).where(eq(deliveryNetworkEvents.id, eventRowId));

    return codCollectionReview
      ? { outcome: "review", reason: codCollectionReview }
      : { outcome: "applied" };
  });

  if (notifyOrderId) {
    await recordOrderNotification({
      orderId: notifyOrderId,
      kind: "order_status",
      detail: notifyStatus,
    }).catch(() => undefined);
  }

  if (result.outcome === "replay_conflict") {
    return Response.json({ ok: false, error: "replay_conflict" }, { status: 409 });
  }
  if (result.outcome === "ignored") {
    return Response.json({ ok: true, ignored: true }, { headers: { "Cache-Control": "no-store" } });
  }
  if (result.outcome === "duplicate") {
    return Response.json({ ok: true, duplicate: true }, { headers: { "Cache-Control": "no-store" } });
  }
  if (result.outcome === "review") {
    return Response.json({ ok: true, review: true, reason: result.reason }, { headers: { "Cache-Control": "no-store" } });
  }

  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
