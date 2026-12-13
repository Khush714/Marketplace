import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { restaurants } from "@/db/schema";
import { getRestaurantManageById, setRestaurantActiveById, updateRestaurantGstById } from "@/db/queries";
import { guardBudget, readJsonBody } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";
import { cleanClosureReason, parseClosureUntil, parseScheduledLeaves } from "@/lib/restaurant-closure";
import { handleMerchantOptions, withMerchantCors } from "@/lib/merchant-cors";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  const preflight = handleMerchantOptions(req.headers.get("origin"));
  if (preflight) return preflight;
  return new NextResponse(null, { status: 403 });
}

async function cors(res: Response, origin: string | null): Promise<NextResponse> {
  const nextRes = res instanceof NextResponse
    ? res
    : new NextResponse(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });
  return withMerchantCors(nextRes, origin);
}

export async function GET(req: NextRequest) {
  const origin = req.headers.get("origin");
  try {
    const blocked = guardBudget(req, "merchantServiceRead");
    if (blocked) return await cors(blocked, origin);
    const auth = await authenticateMerchantApp(req);
    if (!auth) return await cors(unauthenticatedMerchantApp(), origin);
    const restaurant = await getRestaurantManageById(auth.restaurantId);
    if (!restaurant) return await cors(Response.json({ ok: false, error: "Marketplace listing not found" }, { status: 404 }), origin);
    return await cors(Response.json({ ok: true, restaurant }, { headers: { "Cache-Control": "no-store" } }), origin);
  } catch (err) {
    console.error("[merchant/business] unexpected error:", err);
    return await cors(Response.json({ ok: false, error: "Internal server error" }, { status: 500 }), origin);
  }
}

export async function PATCH(req: NextRequest) {
  const origin = req.headers.get("origin");
  try {
    const blocked = await guardWriteSafe(req);
    if (blocked) return await cors(blocked, origin);
    const auth = await authenticateMerchantApp(req);
    if (!auth) return await cors(unauthenticatedMerchantApp(), origin);
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return await cors(parsed.response, origin);
    if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
      return await cors(Response.json({ ok: false, error: "Invalid request" }, { status: 400 }), origin);
    }
    const body = parsed.body as Record<string, unknown>;
    if (typeof body.isActive === "boolean") {
      if (body.isActive) {
        const result = await setRestaurantActiveById(auth.restaurantId, true);
        if (!result.ok) return await cors(Response.json({ ok: false, error: result.error }, { status: 404 }), origin);
      } else {
        const result = await setRestaurantActiveById(auth.restaurantId, false);
        if (!result.ok) return await cors(Response.json({ ok: false, error: result.error }, { status: 404 }), origin);
      }
    }
    const changes: Record<string, unknown> = {};
    if (body.name !== undefined) {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name || name.length > 120) return await cors(Response.json({ ok: false, error: "Business name must be 1–120 characters." }, { status: 400 }), origin);
      changes.name = name;
    }
    if (body.merchantHoursEnabled !== undefined) {
      if (typeof body.merchantHoursEnabled !== "boolean") return await cors(Response.json({ ok: false, error: "Invalid hours setting." }, { status: 400 }), origin);
      changes.merchantHoursEnabled = body.merchantHoursEnabled;
    }
    for (const field of ["merchantPickupEnabled", "merchantDeliveryEnabled"] as const) {
      if (body[field] !== undefined) {
        if (typeof body[field] !== "boolean") return await cors(Response.json({ ok: false, error: "Invalid fulfilment setting." }, { status: 400 }), origin);
        changes[field] = body[field];
      }
    }
    for (const field of ["merchantOpensAt", "merchantClosesAt"] as const) {
      if (body[field] !== undefined) {
        if (typeof body[field] !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(body[field] as string)) {
          return await cors(Response.json({ ok: false, error: "Enter a valid opening and closing time." }, { status: 400 }), origin);
        }
        changes[field] = body[field];
      }
    }
    if (body.closureReason !== undefined) {
      try { changes.closureReason = cleanClosureReason(body.closureReason); }
      catch (error) { return await cors(closureError(error), origin); }
    }
    if (body.closureUntil !== undefined) {
      try {
        const until = parseClosureUntil(body.closureUntil);
        changes.closureUntil = until ? new Date(until) : null;
      } catch (error) { return await cors(closureError(error), origin); }
    }
    if (body.scheduledLeaves !== undefined) {
      try { changes.scheduledLeaves = parseScheduledLeaves(body.scheduledLeaves); }
      catch (error) { return await cors(closureError(error), origin); }
    }
    if (body.merchantPickupEnabled === false && body.merchantDeliveryEnabled === false) {
      return await cors(Response.json({ ok: false, error: "At least one fulfilment option must remain enabled." }, { status: 400 }), origin);
    }
    if (Object.keys(changes).length) {
      await db.update(restaurants).set(changes).where(eq(restaurants.id, auth.restaurantId));
    }

    // GST configuration — only applied when gstRegistered is true
    if (body.gstRegistered !== undefined || body.gstin !== undefined || body.gstRateBps !== undefined || body.gstInclusive !== undefined || body.hsnSacCode !== undefined) {
      const gstResult = await updateRestaurantGstById(auth.restaurantId, {
        gstRegistered: body.gstRegistered as boolean | undefined,
        gstin: body.gstin as string | undefined,
        gstRateBps: body.gstRateBps as number | undefined,
        gstInclusive: body.gstInclusive as boolean | undefined,
        hsnSacCode: body.hsnSacCode as string | undefined,
      });
      if (!gstResult.ok) {
        return await cors(Response.json({ ok: false, error: gstResult.error }, { status: 400 }), origin);
      }
    }

    const restaurant = await getRestaurantManageById(auth.restaurantId);
    if (!restaurant) return await cors(Response.json({ ok: false, error: "Marketplace listing not found" }, { status: 404 }), origin);
    return await cors(Response.json({ ok: true, restaurant }, { headers: { "Cache-Control": "no-store" } }), origin);
  } catch (err) {
    console.error("[merchant/business] unexpected error:", err);
    return await cors(Response.json({ ok: false, error: "Internal server error" }, { status: 500 }), origin);
  }
}

function closureError(error: unknown): Response {
  return Response.json(
    { ok: false, error: error instanceof Error ? error.message : "Invalid closure details." },
    { status: 400 },
  );
}

async function guardWriteSafe(req: NextRequest): Promise<Response | null> {
  const { guardWrite } = await import("@/lib/abuse");
  return guardWrite(req, "merchantServiceWrite");
}