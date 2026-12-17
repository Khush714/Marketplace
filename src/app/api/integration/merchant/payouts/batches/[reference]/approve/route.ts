import { NextRequest } from "next/server";

import { guardBudget, readJsonBody } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";

export const dynamic = "force-dynamic";

const NO_STORE = { headers: { "Cache-Control": "no-store" } } as const;

/**
 * Legacy merchant-side batch approval is retired.
 * Approval is an admin finance operation on settlement batches and must not be
 * performable via the merchant integration token.
 */
export async function POST(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceWrite");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  return Response.json(
    {
      ok: false,
      error: "Merchant-side payout approval is retired. Settlement batch approval is an admin finance action.",
      code: "ADMIN_APPROVAL_REQUIRED",
    },
    { status: 410, ...NO_STORE },
  );
}
