import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import {
  listMerchantOrders,
  MERCHANT_FULFILMENTS,
  MERCHANT_ORDER_STATUSES,
  applyMerchantOrderAction,
  updateMerchantOrderFulfilment,
  type MerchantFulfilment,
  type MerchantOrderStatus,
} from "@/db/merchant-orders";
import { orders } from "@/db/schema";
import { processRiderDeliveryOutboxForOrder } from "@/lib/rider-dispatch";
import { db } from "@/db";
import { guardBudget, readJsonBody } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";
import { handleMerchantOptions, withMerchantCors } from "@/lib/merchant-cors";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  const preflight = handleMerchantOptions(req.headers.get("origin"));
  if (preflight) return preflight;
  return new NextResponse(null, { status: 403 });
}

function cors(res: Response, origin: string | null): NextResponse {
  const nextRes = res instanceof NextResponse ? res : new NextResponse(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });
  return withMerchantCors(nextRes, origin);
}

const isStatus = (value: unknown): value is MerchantOrderStatus =>
  typeof value === "string" && (MERCHANT_ORDER_STATUSES as readonly string[]).includes(value);

function errorResponse(reason: string, origin: string | null) {
  if (reason === "NOT_FOUND") return cors(Response.json({ ok: false, error: "Order not found" }, { status: 404 }), origin);
  if (reason === "CONFLICT")
    return cors(
      Response.json({ ok: false, error: "This order changed on another device. Refresh and try again.", code: "ORDER_STATUS_CONFLICT" }, { status: 409 }),
      origin,
    );
  if (reason === "INVALID_TRANSITION")
    return cors(Response.json({ ok: false, error: "That order status transition is not allowed.", code: "INVALID_TRANSITION" }, { status: 409 }), origin);
  return cors(Response.json({ ok: false, error: "Check the order status, preparation time, and reason." }, { status: 400 }), origin);
}

function fulfilmentErrorResponse(reason: string, origin: string | null) {
  if (reason === "NOT_FOUND") return cors(Response.json({ ok: false, error: "Order not found" }, { status: 404 }), origin);
  if (reason === "CONFLICT")
    return cors(
      Response.json({ ok: false, error: "This order changed on another device. Refresh and try again.", code: "ORDER_STATUS_CONFLICT" }, { status: 409 }),
      origin,
    );
  if (reason === "INVALID_TRANSITION")
    return cors(
      Response.json({ ok: false, error: "This order is closed and its fulfilment can no longer be changed.", code: "ORDER_CLOSED" }, { status: 409 }),
      origin,
    );
  if (reason === "FULFILMENT_DISABLED")
    return cors(
      Response.json({ ok: false, error: "That fulfilment option is turned off in your business settings.", code: "FULFILMENT_DISABLED" }, { status: 409 }),
      origin,
    );
  if (reason === "ADDRESS_REQUIRED")
    return cors(Response.json({ ok: false, error: "Add a delivery address before switching to delivery.", code: "ADDRESS_REQUIRED" }, { status: 400 }), origin);
  return cors(Response.json({ ok: false, error: "Check the fulfilment option and delivery address." }, { status: 400 }), origin);
}

/** Server-to-server order inbox. Tenant identity is resolved from the business-scoped bearer token. */
export async function GET(req: NextRequest) {
  const origin = req.headers.get("origin");
  try {
    const blocked = guardBudget(req, "merchantServiceRead");
    if (blocked) return cors(blocked, origin);
    const auth = await authenticateMerchantApp(req);
    if (!auth) return cors(unauthenticatedMerchantApp(), origin);
    const params = req.nextUrl.searchParams;
    const rawStatus = params.get("status") ?? "active";
    if (!(rawStatus === "active" || rawStatus === "all" || rawStatus === "cancelled" || isStatus(rawStatus))) {
      return cors(Response.json({ ok: false, error: "Invalid status filter" }, { status: 400 }), origin);
    }
    const page = Math.min(1000, Math.max(1, Number(params.get("page")) || 1));
    const limit = Math.min(50, Math.max(1, Number(params.get("limit")) || 20));
    const search = (params.get("search") ?? "").trim().slice(0, 64);
    const fromText = params.get("from") ?? "",
      toText = params.get("to") ?? "";
    const from = /^\d{4}-\d{2}-\d{2}$/.test(fromText) ? new Date(`${fromText}T00:00:00+05:30`) : undefined;
    const toExclusive = /^\d{4}-\d{2}-\d{2}$/.test(toText) ? new Date(new Date(`${toText}T00:00:00+05:30`).getTime() + 86_400_000) : undefined;
    const result = await listMerchantOrders(auth.restaurantId, { status: rawStatus, page, limit, ...(search ? { search } : {}), ...(from ? { from } : {}), ...(toExclusive ? { toExclusive } : {}) });
    if (!result) return cors(Response.json({ ok: false, error: "Merchant not found" }, { status: 404 }), origin);
    return cors(Response.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } }), origin);
  } catch (err) {
    console.error("[merchant/orders] unexpected error:", err);
    return cors(Response.json({ ok: false, error: "Internal server error" }, { status: 500 }), origin);
  }
}

export async function PATCH(req: NextRequest) {
  const origin = req.headers.get("origin");
  try {
    const blocked = guardBudget(req, "merchantServiceWrite");
    if (blocked) return cors(blocked, origin);
    const auth = await authenticateMerchantApp(req);
    if (!auth) return cors(unauthenticatedMerchantApp(), origin);
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return cors(parsed.response, origin);
    const body = parsed.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) return cors(Response.json({ ok: false, error: "Invalid request" }, { status: 400 }), origin);
    const record = body as Record<string, unknown>;
    const orderCode =
      typeof record.orderCode === "string" ? record.orderCode.trim() :
      typeof record.orderId === "string" ? record.orderId.trim() :
      typeof record.order_id === "string" ? record.order_id.trim() :
      typeof record.code === "string" ? record.code.trim() :
      typeof record.id === "string" ? record.id.trim() :
      "";
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(orderCode)) {
      return cors(Response.json({ ok: false, error: "Invalid order reference" }, { status: 400 }), origin);
    }

    const hasActionRequest = record.action !== undefined || record.nextStatus !== undefined || record.expectedStatus !== undefined;

    // Fulfilment-only update; status actions use the shared action handler.
    if (record.fulfilment !== undefined && !hasActionRequest) {
      if (typeof record.fulfilment !== "string" || !(MERCHANT_FULFILMENTS as readonly string[]).includes(record.fulfilment)) {
        return cors(Response.json({ ok: false, error: "Choose pickup or delivery" }, { status: 400 }), origin);
      }
      const addressText = typeof record.addressText === "string" ? record.addressText.trim().slice(0, 500) : "";
      const result = await updateMerchantOrderFulfilment({
        restaurantId: auth.restaurantId,
        orderCode,
        fulfilment: record.fulfilment as MerchantFulfilment,
        ...(addressText ? { addressText } : {}),
      });
      if (!result.ok) return fulfilmentErrorResponse(result.reason, origin);
      return cors(Response.json({ ok: true, order: result.order }, { headers: { "Cache-Control": "no-store" } }), origin);
    }

    const nextStatus = typeof record.nextStatus === "string" ? record.nextStatus :
      typeof record.status === "string" ? record.status :
      typeof record.newStatus === "string" ? record.newStatus :
      typeof record.targetStatus === "string" ? record.targetStatus :
      undefined;
    if (nextStatus !== undefined && !isStatus(nextStatus)) {
      return cors(Response.json({ ok: false, error: "Invalid order transition request" }, { status: 400 }), origin);
    }

    // Legacy status-based clients get a database-derived expected status.
    // Canonical action clients must provide their own expectedStatus for CAS.
    let expectedStatus = record.expectedStatus;
    if (record.action === undefined && expectedStatus === undefined) {
      const [currentOrder] = await db.select().from(orders)
        .where(and(eq(orders.code, orderCode), eq(orders.restaurantId, auth.restaurantId)))
        .limit(1);
      if (!currentOrder) return cors(Response.json({ ok: false, error: "Order not found" }, { status: 404 }), origin);
      expectedStatus = currentOrder.merchantStatus as MerchantOrderStatus;
    }

    const pickupAddress =
      typeof record.pickupAddress === "string" ? record.pickupAddress.trim() : "";
    const pickupLatitude =
      typeof record.pickupLatitude === "number" && Number.isFinite(record.pickupLatitude)
        ? record.pickupLatitude : null;
    const pickupLongitude =
      typeof record.pickupLongitude === "number" && Number.isFinite(record.pickupLongitude)
        ? record.pickupLongitude : null;

    const result = await applyMerchantOrderAction({
      restaurantId: auth.restaurantId,
      orderCode,
      expectedStatus,
      action: record.action,
      nextStatus,
      prepMinutes: record.prepMinutes,
      reason: record.reason,
      reference: record.reference,
      occurredAt: record.occurredAt,
      idempotencyKey: record.idempotencyKey,
      riderPickup: {
        address: pickupAddress,
        latitude: pickupLatitude,
        longitude: pickupLongitude,
      },
    });
    if (!result.ok) return errorResponse(result.reason, origin);

    const isAccept = record.action === "ACCEPT" || nextStatus === "PREPARING";
    const riderHandoff = isAccept && result.order.fulfilment === "delivery"
      ? await processRiderDeliveryOutboxForOrder({
          restaurantId: auth.restaurantId,
          orderCode,
        })
      : undefined;

    return cors(Response.json({
      ok: true,
      order: result.order,
      ...(result.duplicate ? { duplicate: true } : {}),
      ...(riderHandoff ? { riderHandoff } : {}),
    }, { headers: { "Cache-Control": "no-store" } }), origin);
  } catch (err) {
    console.error("[merchant/orders] unexpected error:", err);
    return cors(Response.json({ ok: false, error: "Internal server error" }, { status: 500 }), origin);
  }
}