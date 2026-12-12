import { NextRequest } from "next/server";
import crypto from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { orders } from "@/db/schema";
import { creditLoyaltyCompletion } from "@/db/loyalty";
import { settleReferralForOrder } from "@/db/referral-service";
import { recordOrderNotification } from "@/lib/customer-notifications";

export const dynamic = "force-dynamic";

/**
 * Rider → Marketplace delivery events (transactional outbox receiver).
 *
 * The Savour Rider signs each delivery event with HMAC(RIDER_EVENT_SECRET,
 * `${timestamp}.${rawBody}`) and posts it here the instant a rider acts. We map
 * the rider task status onto the paired merchant order so the Merchant App and
 * the customer tracking page advance on their own — no merchant button press:
 *   PICKED_UP  → OUT_FOR_DELIVERY
 *   DELIVERED  → COMPLETED
 * Updates are compare-and-set (idempotent) and never touch non-merchant orders.
 * Completion runs the same loyalty/referral side effects as a merchant-driven
 * completion, so rider-owned orders are not a second, weaker path.
 */

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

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

  const orderId = typeof body.marketplaceOrderId === "string" ? body.marketplaceOrderId.trim() : "";
  const deliveryStatus = typeof body.deliveryStatus === "string" ? body.deliveryStatus.toUpperCase() : "";
  if (!orderId || (deliveryStatus !== "PICKED_UP" && deliveryStatus !== "DELIVERED")) {
    // Acknowledge unrelated topics so the outbox does not retry them.
    return Response.json({ ok: true, ignored: true });
  }

  const now = new Date();
  let notifyOrderId: number | null = null;
  let notifyStatus = "";

  await db.transaction(async (tx) => {
    const [current] = await tx.select().from(orders)
      .where(and(eq(orders.code, orderId), eq(orders.merchantManaged, true)))
      .limit(1).for("update");
    if (!current) return;

    if (deliveryStatus === "PICKED_UP") {
      if (!["READY", "OUT_FOR_DELIVERY"].includes(current.merchantStatus)) return;
      const [updated] = await tx.update(orders)
        .set({
          merchantStatus: "OUT_FOR_DELIVERY",
          merchantStatusUpdatedAt: now,
          integrationStatus: "OUT_FOR_DELIVERY",
          deliveryPickupConfirmedAt: current.deliveryPickupConfirmedAt ?? now,
          // The rider acted, so this delivery is rider-owned even if the
          // Merchant App's best-effort marker write never arrived.
          riderManaged: true,
          riderManagedAt: current.riderManagedAt ?? now,
        })
        .where(and(eq(orders.id, current.id), eq(orders.merchantManaged, true)))
        .returning({ id: orders.id });
      if (updated && current.merchantStatus !== "OUT_FOR_DELIVERY") {
        notifyOrderId = current.id;
        notifyStatus = "OUT_FOR_DELIVERY";
      }
      return;
    }

    if (!["READY", "OUT_FOR_DELIVERY", "COMPLETED"].includes(current.merchantStatus)) return;
    const alreadyCompleted = current.merchantStatus === "COMPLETED";
    const [updated] = await tx.update(orders)
      .set({
        merchantStatus: "COMPLETED",
        merchantStatusUpdatedAt: alreadyCompleted ? current.merchantStatusUpdatedAt : now,
        integrationStatus: "COMPLETED",
        deliveryDeliveredAt: current.deliveryDeliveredAt ?? now,
        riderManaged: true,
        riderManagedAt: current.riderManagedAt ?? now,
      })
      .where(and(eq(orders.id, current.id), eq(orders.merchantManaged, true)))
      .returning({ id: orders.id });
    if (!updated || alreadyCompleted) return;
    // Only the first completion earns loyalty and settles a referral; a retried
    // event keeps the existing facts without double-crediting.
    await creditLoyaltyCompletion(tx, current);
    try {
      await settleReferralForOrder(tx, current.id, "COMPLETED");
    } catch {
      console.error("[rider-events] referral settlement failed");
    }
    notifyOrderId = current.id;
    notifyStatus = "COMPLETED";
  });

  if (notifyOrderId) {
    await recordOrderNotification({ orderId: notifyOrderId, kind: "order_status", detail: notifyStatus }).catch(() => undefined);
  }

  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
