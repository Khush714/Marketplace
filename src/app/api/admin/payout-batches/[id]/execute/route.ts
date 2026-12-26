import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { readJsonBody } from "@/lib/abuse";
import { requireOpsToken } from "@/lib/ops-auth";
import { db } from "@/db";
import { merchantPayoutBatches } from "@/db/schema";
import { executeBatch } from "@/lib/batch-approval-service";

export const dynamic = "force-dynamic";

/**
 * Admin: queue execution for an APPROVED batch; provider submission is handled separately.
 * Requires ops token. This is the first point where money is committed to
 * the provider; provider confirmation (not API acceptance) marks PAID.
 */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const { id } = await context.params;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const body = parsed.body as Record<string, unknown>;
  const destinationReference = typeof body.destinationReference === "string" ? body.destinationReference : "";
  const idempotencyKey = typeof body.idempotencyKey === "string" && body.idempotencyKey ? body.idempotencyKey : `exec_${id}`;
  const actor = typeof body.actor === "string" ? body.actor : "ops";

  if (!destinationReference) {
    return NextResponse.json({ ok: false, error: "destinationReference is required." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  // Resolve restaurantId from the batch (admin operates across restaurants).
  const [batch] = await db
    .select({ restaurantId: merchantPayoutBatches.restaurantId })
    .from(merchantPayoutBatches)
    .where(eq(merchantPayoutBatches.id, id))
    .limit(1);
  if (!batch) {
    return NextResponse.json({ ok: false, error: "Batch not found." }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  try {
    const result = await executeBatch({
      batchId: id,
      restaurantId: batch.restaurantId,
      destinationReference,
      idempotencyKey,
      actor,
    });
    return NextResponse.json({ ok: true, execution: result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Execution failed.";
    const status = message.includes("not found") ? 404 : message.includes("transition") ? 409 : 400;
    return NextResponse.json({ ok: false, error: message }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
