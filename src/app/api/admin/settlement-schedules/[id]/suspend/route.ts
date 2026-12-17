import { NextRequest, NextResponse } from "next/server";
import { requireOpsToken } from "@/lib/ops-auth";

import { readJsonBody } from "@/lib/abuse";

type RouteContext = { params: Promise<{ id: string }> };

/** Suspend or reinstate a settlement schedule. */
export async function POST(req: NextRequest, context: RouteContext) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body as Record<string, unknown>;

  const { id } = await context.params;
  const scheduleId = Number(id);
  if (!Number.isFinite(scheduleId)) {
    return NextResponse.json({ ok: false, error: "Invalid schedule id." }, { status: 400 });
  }

  const status = body.status === "active" ? "active" : "suspended";
  const actor = typeof body.actor === "string" ? body.actor : "admin";
  const reason = typeof body.reason === "string" ? body.reason : undefined;

  try {
    const { setScheduleStatus } = await import("@/db/settlement-schedules");
    // We need the restaurantId; it's not in the path. The body should include it.
    const restaurantId = typeof body.restaurantId === "number" ? body.restaurantId : null;
    if (!restaurantId) {
      return NextResponse.json({ ok: false, error: "restaurantId is required." }, { status: 400 });
    }

    const schedule = await setScheduleStatus(restaurantId, scheduleId, status, actor, reason);
    if (!schedule) {
      return NextResponse.json({ ok: false, error: "Schedule not found." }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ ok: true, schedule }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Unable to update schedule status." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
