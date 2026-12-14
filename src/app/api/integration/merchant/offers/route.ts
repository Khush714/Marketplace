import { NextRequest, NextResponse } from "next/server";
import {
  archiveMerchantOffer,
  createMerchantOffer,
  findMerchantOffer,
  listMerchantOffers,
  redemptionMetricsForRestaurant,
  updateMerchantOffer,
} from "@/db/merchant-offers";
import { guardBudget, readJsonBody } from "@/lib/abuse";
import { merchantOfferDto, parseMerchantOfferInput } from "@/lib/merchant-offer";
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUniqueViolation(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "23505");
}

async function auth(req: NextRequest, write: boolean, origin: string | null) {
  const blocked = guardBudget(req, write ? "merchantServiceWrite" : "merchantServiceRead");
  if (blocked) return { response: cors(blocked, origin) };
  const merchant = await authenticateMerchantApp(req);
  if (!merchant) return { response: cors(unauthenticatedMerchantApp(), origin) };
  return { merchant };
}

async function jsonBody(req: NextRequest, origin: string | null) {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return { response: cors(parsed.response, origin) };
  if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
    return { response: cors(Response.json({ ok: false, error: "Invalid request" }, { status: 400 }), origin) };
  }
  return { body: parsed.body as Record<string, unknown> };
}

/** Merchant App offer library for the authenticated listing. */
export async function GET(req: NextRequest) {
  const origin = req.headers.get("origin");
  try {
    const result = await auth(req, false, origin);
    if ("response" in result) return result.response;
    const [rows, metrics] = await Promise.all([
      listMerchantOffers(result.merchant.restaurantId),
      redemptionMetricsForRestaurant(result.merchant.restaurantId),
    ]);
    return cors(
      Response.json(
        {
          offers: rows.map((row) => merchantOfferDto(row, result.merchant.businessId, metrics.get(row.code))),
        },
        { headers: { "Cache-Control": "no-store" } },
      ),
      origin,
    );
  } catch (err) {
    console.error("[merchant/offers] unexpected error:", err);
    return cors(Response.json({ ok: false, error: "Internal server error" }, { status: 500 }), origin);
  }
}

export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  try {
    const result = await auth(req, true, origin);
    if ("response" in result) return result.response;
    const body = await jsonBody(req, origin);
    if ("response" in body) return body.response;
    let input;
    try {
      input = parseMerchantOfferInput(body.body);
    } catch (error) {
      return cors(Response.json({ ok: false, error: error instanceof Error ? error.message : "Please check the offer details." }, { status: 400 }), origin);
    }
    try {
      const row = await createMerchantOffer(result.merchant.restaurantId, input);
      const metrics = await redemptionMetricsForRestaurant(result.merchant.restaurantId);
      return cors(
        Response.json({ offer: merchantOfferDto(row, result.merchant.businessId, metrics.get(row.code)) }, { status: 201 }),
        origin,
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        return cors(Response.json({ ok: false, error: "That code is already in use. Choose another one." }, { status: 409 }), origin);
      }
      throw error;
    }
  } catch (err) {
    console.error("[merchant/offers] unexpected error:", err);
    return cors(Response.json({ ok: false, error: "Internal server error" }, { status: 500 }), origin);
  }
}

export async function PATCH(req: NextRequest) {
  const origin = req.headers.get("origin");
  try {
    const result = await auth(req, true, origin);
    if ("response" in result) return result.response;
    const body = await jsonBody(req, origin);
    if ("response" in body) return body.response;
    const id = String(body.body.id ?? "");
    if (!UUID.test(id)) return cors(Response.json({ ok: false, error: "Offer not found." }, { status: 404 }), origin);
    const current = await findMerchantOffer(result.merchant.restaurantId, id);
    if (!current) return cors(Response.json({ ok: false, error: "Offer not found." }, { status: 404 }), origin);

    let changes: Parameters<typeof updateMerchantOffer>[2];
    if (body.body.action === "toggle") {
      changes = { active: !current.active };
    } else if (typeof body.body.action !== "undefined") {
      return cors(Response.json({ ok: false, error: "Invalid offer action." }, { status: 400 }), origin);
    } else {
      let input;
      try {
        input = parseMerchantOfferInput(body.body);
      } catch (error) {
        return cors(Response.json({ ok: false, error: error instanceof Error ? error.message : "Please check the offer details." }, { status: 400 }), origin);
      }
      changes = {
        code: input.code,
        title: input.title,
        description: input.description,
        discountType: input.discountType,
        value: input.value,
        minOrder: input.minOrder,
        maxDiscount: input.maxDiscount,
        startsAt: input.startsAt ? new Date(input.startsAt) : null,
        endsAt: input.endsAt ? new Date(input.endsAt) : null,
        usageLimit: input.usageLimit,
        active: input.active,
      };
    }

    try {
      const row = await updateMerchantOffer(result.merchant.restaurantId, id, changes);
      if (!row) return cors(Response.json({ ok: false, error: "Offer not found." }, { status: 404 }), origin);
      const metrics = await redemptionMetricsForRestaurant(result.merchant.restaurantId);
      return cors(Response.json({ offer: merchantOfferDto(row, result.merchant.businessId, metrics.get(row.code)) }), origin);
    } catch (error) {
      if (isUniqueViolation(error)) {
        return cors(Response.json({ ok: false, error: "That code is already in use. Choose another one." }, { status: 409 }), origin);
      }
      throw error;
    }
  } catch (err) {
    console.error("[merchant/offers] unexpected error:", err);
    return cors(Response.json({ ok: false, error: "Internal server error" }, { status: 500 }), origin);
  }
}

export async function DELETE(req: NextRequest) {
  const origin = req.headers.get("origin");
  try {
    const result = await auth(req, true, origin);
    if ("response" in result) return result.response;
    const body = await jsonBody(req, origin);
    if ("response" in body) return body.response;
    const id = String(body.body.id ?? "");
    if (!UUID.test(id)) return cors(Response.json({ ok: false, error: "Offer not found." }, { status: 404 }), origin);
    const removed = await archiveMerchantOffer(result.merchant.restaurantId, id);
    if (!removed) return cors(Response.json({ ok: false, error: "Offer not found." }, { status: 404 }), origin);
    return cors(Response.json({ ok: true }), origin);
  } catch (err) {
    console.error("[merchant/offers] unexpected error:", err);
    return cors(Response.json({ ok: false, error: "Internal server error" }, { status: 500 }), origin);
  }
}