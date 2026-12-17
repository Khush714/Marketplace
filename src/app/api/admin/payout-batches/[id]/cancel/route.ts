import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { readJsonBody } from "@/lib/abuse";
import { requireOpsToken } from "@/lib/ops-auth";
import { db } from "@/db";
import { merchantPayoutBatches } from "@/db/schema";
import { cancelBatch } from "@/lib/batch-approval-service";

export const dynamic = "force-dynamic";

/**
 * Admin: cancel a batch (DRAFT/VALIDATED/FROZEN/APPROVED only).
 * Requires ops token.
 */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const { id } = await context.params;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const body = parsed.body as Record<string, unknown>;
  const actor = typeof body.actor === "string" ? body.actor : "ops";
  const reason = typeof body.reason === "string" ? body.reason : undefined;

  // Resolve restaurantId from the batch.
  const [batch] = await db
    .select({ restaurantId: merchantPayoutBatches.restaurantId })
    .from(merchantPayoutBatches)
    .where(eq(merchantPayoutBatches.id, id))
    .limit(1);
  if (!batch) {
    return NextResponse.json({ ok: false, error: "Batch not found." }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  try {
    const result = await cancelBatch({
      batchId: id,
      restaurantId: batch.restaurantId,
      actor,
      reason,
    });
    return NextResponse.json({ ok: true, batch: result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Cancellation failed.";
    const status = message.includes("not found") ? 404 : message.includes("transition") ? 409 : 400;
    return NextResponse.json({ ok: false, error: message }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
