import { NextRequest } from "next/server";

import { listMerchantPayoutRequests } from "@/db/merchant-payout-requests";
import { guardBudget } from "@/lib/abuse";
import { authenticateMerchantPayoutOps } from "@/lib/ops-auth";
import {
  parseRestaurantId,
  parseStatusFilter,
  payoutRequestErrorResponse,
} from "@/lib/merchant-payout-requests-core";

export const dynamic = "force-dynamic";

const NO_STORE = { headers: { "Cache-Control": "no-store" } } as const;

/** Ops view of merchant-initiated payout requests across restaurants. */
export async function GET(req: NextRequest) {
  const throttled = guardBudget(req, "opsMerchantPayoutRead");
  if (throttled) return throttled;

  const principal = await authenticateMerchantPayoutOps(req);
  if (principal instanceof Response) return principal;

  try {
    const params = req.nextUrl.searchParams;
    const restaurantParam = params.get("restaurantId");
    const requestedRestaurantId = restaurantParam
      ? parseRestaurantId(Number(restaurantParam))
      : null;

    if (
      principal.kind === "owner-key" &&
      requestedRestaurantId !== null &&
      requestedRestaurantId !== principal.restaurantId
    ) {
      return Response.json(
        { ok: false, error: "Forbidden" },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const restaurantId = principal.kind === "owner-key"
      ? principal.restaurantId
      : requestedRestaurantId;
    const status = parseStatusFilter(params.get("status"));
    const requests = await listMerchantPayoutRequests(restaurantId, params.get("limit") ?? undefined, status);
    return Response.json({ ok: true, requests }, NO_STORE);
  } catch (error) {
    return payoutRequestErrorResponse(error);
  }
}
