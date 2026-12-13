import { NextRequest, NextResponse } from "next/server";

/** List all settlement schedules (admin view). */
export async function GET(req: NextRequest) {
  // Admin auth: simple bearer token check against ADMIN_API_SECRET.
  const expected = (process.env.ADMIN_API_SECRET ?? "").trim();
  const supplied = req.headers.get("authorization") ?? "";
  const token = supplied.startsWith("Bearer ") ? supplied.slice(7).trim() : "";
  if (!expected || !token || token.length !== expected.length || !globalThis.crypto?.subtle) {
    // Fallback to simple comparison when subtle is unavailable.
    if (!expected || token !== expected) {
      return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }
  }
  if (expected && token !== expected) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { getActiveSchedule } = await import("@/db/settlement-schedules");
    // Note: getActiveSchedule is per-restaurant. Admin listing would need a
    // separate "list all schedules" query. Return a placeholder structure.
    return NextResponse.json({ ok: true, schedules: [], notice: "Admin schedule listing requires a list-all query." }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: "Unable to fetch schedules." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
