import { NextRequest } from "next/server";

import { createMerchantPayoutRequest, listMerchantPayoutRequests } from "@/db/merchant-payout-requests";
import { guardBudget, readJsonBody } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";
import {
  parseIdempotencyKey,
  parseStatusFilter,
  payoutRequestErrorResponse,
} from "@/lib/merchant-payout-requests-core";

export const dynamic = "force-dynamic";

const NO_STORE = { headers: { "Cache-Control": "no-store" } } as const;

/** Merchant's own payout requests; the restaurant is derived from app credentials. */
export async function GET(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceRead");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();

  try {
    const status = parseStatusFilter(req.nextUrl.searchParams.get("status"));
    const requests = await listMerchantPayoutRequests(
      auth.restaurantId,
      req.nextUrl.searchParams.get("limit") ?? undefined,
      status,
    );
    return Response.json({ ok: true, requests }, NO_STORE);
  } catch (error) {
    return payoutRequestErrorResponse(error);
  }
}

/** Reserve an amount from Available in the Marketplace settlement ledger. */
export async function POST(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceWrite");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();

  try {
    // Idempotency is a transport-level contract; a body key must never substitute.
    const idempotencyKey = parseIdempotencyKey(req.headers.get("Idempotency-Key"));
    const parsed = await readJsonBody(req);
    if (!parsed.ok) {
      parsed.response.headers.set("Cache-Control", "no-store");
      return parsed.response;
    }
    if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
      return Response.json({ ok: false, error: "Invalid request body." }, { status: 400, ...NO_STORE });
    }

    const body = parsed.body as Record<string, unknown>;
    const result = await createMerchantPayoutRequest({
      restaurantId: auth.restaurantId,
      amountPaise: body.amountPaise as number,
      idempotencyKey,
      actor: auth.businessId,
      reason: (body.reason as string | undefined) ?? null,
    });
    return Response.json(
      { ok: true, request: result.request, replayed: result.replayed },
      { status: result.replayed ? 200 : 201, ...NO_STORE },
    );
  } catch (error) {
    return payoutRequestErrorResponse(error);
  }
}
