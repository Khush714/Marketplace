import { NextRequest, NextResponse } from "next/server";
import { requireOpsToken } from "@/lib/ops-auth";
import { listOpenExceptions, reconcileAllForRestaurant } from "@/lib/payout-reconciliation-service";

export const dynamic = "force-dynamic";

/**
 * Admin: list open reconciliation exceptions, or run reconciliation for a
 * restaurant. Requires ops token.
 */
export async function GET(req: NextRequest) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const restaurantIdParam = req.nextUrl.searchParams.get("restaurantId");
  const restaurantId = restaurantIdParam ? Number(restaurantIdParam) : null;

  if (!restaurantId || Number.isNaN(restaurantId)) {
    return NextResponse.json({ ok: false, error: "restaurantId is required." }, { status: 400 });
  }

  try {
    const exceptions = await listOpenExceptions({ restaurantId });
    return NextResponse.json({ ok: true, exceptions }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Unable to fetch reconciliation exceptions." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

/**
 * Admin: run reconciliation for a restaurant (POST).
 * Matches batches/instructions to provider confirmations.
 */
export async function POST(req: NextRequest) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const restaurantIdParam = req.nextUrl.searchParams.get("restaurantId");
  const restaurantId = restaurantIdParam ? Number(restaurantIdParam) : null;
  const actor = req.nextUrl.searchParams.get("actor") || "ops";

  if (!restaurantId || Number.isNaN(restaurantId)) {
    return NextResponse.json({ ok: false, error: "restaurantId is required." }, { status: 400 });
  }

  try {
    const result = await reconcileAllForRestaurant({ restaurantId, actor });
    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Reconciliation failed." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

