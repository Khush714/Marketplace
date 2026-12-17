import { NextRequest } from "next/server";

import { getLoyaltyProgram, saveLoyaltyProgram } from "@/db/loyalty";
import { recordIntegrationAudit } from "@/db/queries";
import { guardRead, guardWrite, readJsonBody } from "@/lib/abuse";
import { parseProgramPatch } from "@/lib/loyalty-core";
import { requireOpsToken } from "@/lib/ops-auth";

export const dynamic = "force-dynamic";

function parseRestaurantId(raw: unknown): number | null {
  const value = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** GET /api/ops/loyalty?restaurant_id=… — read the effective program (defaults when unset). */
export async function GET(req: NextRequest) {
  const blocked = await guardRead(req, "opsLoyaltyRead");
  if (blocked) return blocked;
  const rejected = await requireOpsToken(req);
  if (rejected) return rejected;

  const restaurantId = parseRestaurantId(new URL(req.url).searchParams.get("restaurant_id"));
  if (!restaurantId) {
    return Response.json({ ok: false, error: "restaurant_id is required" }, { status: 400 });
  }
  return Response.json({ ok: true, program: await getLoyaltyProgram(restaurantId) });
}

/**
 * PATCH /api/ops/loyalty { restaurant_id, ...program fields }
 *
 * Ops-only tuning. Points and paise stay integers with server-side bounds; the
 * browser never supplies a balance or a discount, only this configuration.
 */
export async function PATCH(req: NextRequest) {
  const blocked = await guardWrite(req, "opsLoyaltyWrite");
  if (blocked) return blocked;
  const rejected = await requireOpsToken(req);
  if (rejected) return rejected;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;
  const body = (parsed.body ?? {}) as Record<string, unknown>;
  const restaurantId = parseRestaurantId(body.restaurant_id);
  if (!restaurantId) {
    return Response.json({ ok: false, error: "restaurant_id is required" }, { status: 400 });
  }

  const { restaurant_id: _restaurantId, ...patchInput } = body;
  const current = await getLoyaltyProgram(restaurantId);
  const checked = parseProgramPatch(patchInput, current);
  if (!checked.ok) return Response.json({ ok: false, error: checked.error }, { status: 400 });

  const program = await saveLoyaltyProgram(restaurantId, checked.patch as typeof current);
  await recordIntegrationAudit(restaurantId, "loyalty.program_changed", {
    actor: "ops",
    ipAddress: req.headers.get("x-forwarded-for") ?? null,
  }, { program });
  return Response.json({ ok: true, program });
}

