import { NextRequest } from "next/server";

import { getActiveSchedule } from "@/db/settlement-schedules";
import { guardBudget, readJsonBody } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";

export const dynamic = "force-dynamic";

const NO_STORE = { headers: { "Cache-Control": "no-store" } } as const;

function invalid(message: string): Response {
  return Response.json({ ok: false, error: message }, { status: 400 });
}

/** Read-only view of the active settlement schedule for this restaurant. */
export async function GET(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceRead");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();
  const schedule = await getActiveSchedule(auth.restaurantId);
  return Response.json(
    {
      ok: true,
      settings: schedule
        ? {
            cycle: schedule.cycle,
            enabled: schedule.status === "active",
            updatedAt: schedule.updatedAt,
            weeklyDay: schedule.weeklyDay ?? null,
            effectiveFrom: schedule.effectiveFrom,
          }
        : { cycle: "T1", enabled: false, updatedAt: null, weeklyDay: null, effectiveFrom: null },
      source: "settlement_schedule",
    },
    NO_STORE,
  );
}

/** Legacy payout settings mutation is retired. Schedule changes go through the
 * settlement schedule change request flow (admin-controlled). */
export async function POST(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceWrite");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();
  // Read and discard the body so clients cannot claim a malformed request was
  // silently ignored, but never persist legacy payout settings.
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;
  return Response.json(
    {
      ok: false,
      error: "Payout settings mutation is retired. Use the settlement schedule change request flow.",
      code: "USE_SETTLEMENT_SCHEDULE_REQUEST",
    },
    { status: 409, ...NO_STORE },
  );
}
