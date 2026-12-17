import { NextRequest, NextResponse } from "next/server";
import { requireOpsToken } from "@/lib/ops-auth";

import { readJsonBody } from "@/lib/abuse";

type RouteContext = { params: Promise<{ id: string }> };

/** Reject a schedule change request. */
export async function POST(req: NextRequest, context: RouteContext) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body as Record<string, unknown>;

  const { id } = await context.params;
  const requestId = Number(id);
  if (!Number.isFinite(requestId)) {
    return NextResponse.json({ ok: false, error: "Invalid request id." }, { status: 400 });
  }

  const decisionReason = typeof body.decisionReason === "string" && body.decisionReason.trim().length > 0
    ? body.decisionReason
    : "Rejected by administrator.";
  const reviewedBy = typeof body.reviewedBy === "string" ? body.reviewedBy : "admin";

  try {
    const { rejectScheduleRequest } = await import("@/db/settlement-schedules");
    const request = await rejectScheduleRequest(requestId, reviewedBy, decisionReason);
    if (!request) {
      return NextResponse.json({ ok: false, error: "Request not found." }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ ok: true, request }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Unable to reject request." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
