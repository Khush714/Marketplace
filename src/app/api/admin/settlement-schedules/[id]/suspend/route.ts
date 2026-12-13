import { NextRequest, NextResponse } from "next/server";

import { readJsonBody } from "@/lib/abuse";

type RouteContext = { params: Promise<{ id: string }> };

function adminAuthorized(req: NextRequest): boolean {
  const expected = (process.env.ADMIN_API_SECRET ?? "").trim();
  const supplied = req.headers.get("authorization") ?? "";
  const token = supplied.startsWith("Bearer ") ? supplied.slice(7).trim() : "";
  return Boolean(expected) && token.length === expected.length && token === expected;
}

/** Suspend or reinstate a settlement schedule. */
export async function POST(req: NextRequest, context: RouteContext) {
  if (!adminAuthorized(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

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
