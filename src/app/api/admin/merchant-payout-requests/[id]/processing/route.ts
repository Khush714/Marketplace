import { NextRequest } from "next/server";

import { markMerchantPayoutRequestProcessing } from "@/db/merchant-payout-requests";
import { guardBudget, readJsonBody } from "@/lib/abuse";
import {
  parseOpsTransitionBody,
  parseRequestId,
  payoutRequestErrorResponse,
} from "@/lib/merchant-payout-requests-core";
import {
  authenticateMerchantPayoutOps,
  merchantPayoutOpsActor,
} from "@/lib/ops-auth";

export const dynamic = "force-dynamic";

const NO_STORE = { headers: { "Cache-Control": "no-store" } } as const;

/** Ops marks an approved request as processing when the manual bank transfer starts. */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const throttled = guardBudget(req, "opsMerchantPayoutWrite");
  if (throttled) return throttled;

  const principal = await authenticateMerchantPayoutOps(req);
  if (principal instanceof Response) return principal;

  try {
    const { id } = await context.params;
    const requestId = parseRequestId(id);
    const parsed = await readJsonBody(req);
    if (!parsed.ok) {
      parsed.response.headers.set("Cache-Control", "no-store");
      return parsed.response;
    }
    const fields = parseOpsTransitionBody(parsed.body, "PROCESS");
    const result = await markMerchantPayoutRequestProcessing({ requestId, ...fields, actor: merchantPayoutOpsActor(principal), ...(principal.kind === "owner-key" ? { expectedRestaurantId: principal.restaurantId } : {}) });
    return Response.json(
      { ok: true, request: result.request, replayed: result.replayed },
      NO_STORE,
    );
  } catch (error) {
    return payoutRequestErrorResponse(error);
  }
}
