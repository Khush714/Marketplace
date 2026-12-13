import { NextRequest, NextResponse } from "next/server";

import { guardBudget } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";
import { getLatestEligibility, getSettlementPolicy } from "@/db/settlement-eligibility";

export const dynamic = "force-dynamic";

/** Eligibility status and policy for a requested cycle. */
export async function GET(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceRead");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();

  const url = new URL(req.url);
  const requestedCycle = url.searchParams.get("cycle") ?? "T1";

  try {
    const policy = await getSettlementPolicy(requestedCycle);
    const latest = await getLatestEligibility(auth.restaurantId, requestedCycle);

    return NextResponse.json(
      {
        ok: true,
        requestedCycle,
        policy: {
          cutoffTime: policy.cutoffTime,
        },
        latestEvaluation: latest
          ? {
              eligibilityStatus: latest.eligibilityStatus,
              reasonCodes: latest.reasonCodes,
              policyVersion: latest.policyVersion,
              evaluatedAt: latest.evaluatedAt,
              nextReviewAt: latest.nextReviewAt,
            }
          : null,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Unable to fetch eligibility." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
