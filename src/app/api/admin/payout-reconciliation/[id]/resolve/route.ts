import { NextRequest, NextResponse } from "next/server";
import { readJsonBody } from "@/lib/abuse";
import { requireOpsToken } from "@/lib/ops-auth";
import { resolveException } from "@/lib/payout-reconciliation-service";

export const dynamic = "force-dynamic";

/**
 * Admin: resolve a reconciliation exception with a resolution note.
 * Does not mutate money — only records the resolution.
 */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const { id } = await context.params;
  const reconciliationId = Number(id);
  if (Number.isNaN(reconciliationId)) {
    return NextResponse.json({ ok: false, error: "Invalid reconciliation id." }, { status: 400 });
  }

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const body = parsed.body as Record<string, unknown>;
  const restaurantIdParam = body.restaurantId;
  const restaurantId = typeof restaurantIdParam === "number" ? restaurantIdParam : null;
  const resolutionNote = typeof body.resolutionNote === "string" ? body.resolutionNote : "";
  const resolvedBy = typeof body.resolvedBy === "string" ? body.resolvedBy : "ops";

  if (!restaurantId || Number.isNaN(restaurantId)) {
    return NextResponse.json({ ok: false, error: "restaurantId is required." }, { status: 400 });
  }
  if (!resolutionNote.trim()) {
    return NextResponse.json({ ok: false, error: "resolutionNote is required." }, { status: 400 });
  }

  try {
    const result = await resolveException({
      reconciliationId,
      restaurantId,
      resolutionNote,
      resolvedBy,
    });
    return NextResponse.json({ ok: true, reconciliation: result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Resolution failed.";
    const status = message.includes("not found") ? 404 : 400;
    return NextResponse.json({ ok: false, error: message }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
