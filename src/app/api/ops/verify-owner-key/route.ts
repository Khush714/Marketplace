import { NextRequest, NextResponse } from "next/server";
import { verifyOwnerKey } from "@/lib/security/restaurant-auth";
import { readJsonBody } from "@/lib/abuse";
import { recordIntegrationAudit } from "@/db/queries";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/ops/verify-owner-key  { restaurant_id, owner_key }
 *
 * Verifies an owner key against the hash stored on a restaurant. On success the
 * ops console is scoped to that restaurant — every subsequent call carries the
 * key as `x-owner-key` and the restaurant id as scope, so the operator only ever
 * sees that restaurant's data.
 */
export async function POST(req: NextRequest) {
  let body: { restaurant_id?: unknown; owner_key?: unknown };
  try {
    body = (await readJsonBody(req)) as { restaurant_id?: unknown; owner_key?: unknown };
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid request", code: "BAD_JSON" },
      { status: 400 },
    );
  }

  const restaurantId = Number(body.restaurant_id);
  const ownerKey = String(body.owner_key ?? "");

  if (!Number.isInteger(restaurantId) || restaurantId <= 0) {
    return NextResponse.json(
      { ok: false, error: "Restaurant ID is required", code: "BAD_RESTAURANT_ID" },
      { status: 400 },
    );
  }
  if (!ownerKey) {
    return NextResponse.json(
      { ok: false, error: "Owner key is required", code: "MISSING_OWNER_KEY" },
      { status: 400 },
    );
  }

  const ok = await verifyOwnerKey(restaurantId, ownerKey);
  if (!ok) {
    return NextResponse.json(
      { ok: false, error: "Invalid owner key", code: "INVALID_OWNER_KEY" },
      { status: 401 },
    );
  }

  const ipAddress = req.headers.get("x-forwarded-for") ?? null;
  await recordIntegrationAudit(restaurantId, "owner_key.verified_by_ops", {
    actor: "ops",
    ipAddress,
  });

  return NextResponse.json({ ok: true, restaurantId });
}
