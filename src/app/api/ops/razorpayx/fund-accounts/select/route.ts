import { NextRequest, NextResponse } from "next/server";
import { requireOpsToken } from "@/lib/ops-auth";
import { readJsonBody } from "@/lib/abuse";
import { selectRazorpayXFundAccount } from "@/lib/razorpayx-payouts-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Ops: select a RazorpayX fund account as the restaurant's current payout
 * destination.
 *
 * Requires ops token. Never accepts actor from the client - it is fixed to
 * "ops". Returns the selection result on success, or a sanitized error on
 * failure.
 */
export async function POST(req: NextRequest) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const body = parsed.body as Record<string, unknown>;
  const restaurantId = typeof body.restaurantId === "number" ? body.restaurantId : null;
  const fundAccountRowId = typeof body.fundAccountRowId === "number" ? body.fundAccountRowId : null;
  const reason = typeof body.reason === "string" ? body.reason.trim() : null;

  if (!restaurantId || restaurantId <= 0) {
    return NextResponse.json(
      { ok: false, error: "restaurantId must be a positive integer." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (!fundAccountRowId || fundAccountRowId <= 0) {
    return NextResponse.json(
      { ok: false, error: "fundAccountRowId must be a positive integer." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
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
  } catch (error) {
    const message = error instanceof Error ? error.message : "Fund account selection failed.";
    return NextResponse.json({ ok: false, error: message }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
}
