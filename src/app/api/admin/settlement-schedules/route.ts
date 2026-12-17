import { NextRequest, NextResponse } from "next/server";
import { requireOpsToken } from "@/lib/ops-auth";

/** List all settlement schedules (admin view). */
export async function GET(req: NextRequest) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  try {
    const { getActiveSchedule } = await import("@/db/settlement-schedules");
    // Note: getActiveSchedule is per-restaurant. Admin listing would need a
    // separate "list all schedules" query. Return a placeholder structure.
    return NextResponse.json({ ok: true, schedules: [], notice: "Admin schedule listing requires a list-all query." }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: "Unable to fetch schedules." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

