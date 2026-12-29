import { NextRequest, NextResponse } from "next/server";
import { authenticateMerchantPayoutOps } from "@/lib/ops-auth";
import { readJsonBody } from "@/lib/abuse";
import { selectRazorpayXFundAccount } from "@/lib/razorpayx-payouts-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Ops: select a RazorpayX fund account as the restaurant's current payout
 * destination.
 *
 * Requires ops authentication. Never accepts actor from the client - it is
 * fixed to "ops". Returns the selection result on success, or a sanitized
 * error on failure.
 */
export async function POST(req: NextRequest) {
  const principal = await authenticateMerchantPayoutOps(req);
  if (principal instanceof Response) return principal;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const body = parsed.body as Record<string, unknown>;
  let restaurantId: number;
  if (principal.kind === "owner-key") {
    restaurantId = principal.restaurantId;
  } else if (principal.kind === "ops-token") {
    const rawRestaurantId = body.restaurantId;
    if (typeof rawRestaurantId !== "number" || !Number.isSafeInteger(rawRestaurantId) || rawRestaurantId <= 0) {
      return NextResponse.json(
        { ok: false, error: "restaurantId must be a positive integer." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    restaurantId = rawRestaurantId;
  } else {
    return NextResponse.json(
      { ok: false, error: "Unauthorized." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const fundAccountRowId = typeof body.fundAccountRowId === "number" && Number.isSafeInteger(body.fundAccountRowId) && body.fundAccountRowId > 0
    ? body.fundAccountRowId
    : null;
  if (!fundAccountRowId) {
    return NextResponse.json(
      { ok: false, error: "fundAccountRowId must be a positive integer." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  const reason = typeof body.reason === "string" ? body.reason.trim() : null;
  if (!reason) {
    return NextResponse.json(
      { ok: false, error: "reason is required." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const result = await selectRazorpayXFundAccount({
      restaurantId,
      fundAccountRowId,
      actor: "ops",
      reason,
    });

    return NextResponse.json({ ok: true, result }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json(
      { ok: false, error: "Fund account selection failed." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
}
