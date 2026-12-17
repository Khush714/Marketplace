import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { readJsonBody } from "@/lib/abuse";
import { requireOpsToken } from "@/lib/ops-auth";
import { db } from "@/db";
import { merchantPayoutBatches } from "@/db/schema";
import { approveBatch } from "@/lib/batch-approval-service";

export const dynamic = "force-dynamic";

/**
 * Admin: approve a DRAFT batch. Revalidates checksum before approving.
 * Requires ops token. Approval never moves money.
 */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const { id } = await context.params;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const body = parsed.body as Record<string, unknown>;
  const expectedChecksum = typeof body.checksum === "string" ? body.checksum : "";
  const actor = typeof body.actor === "string" ? body.actor : "ops";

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
    const result = await approveBatch({
      batchId: id,
      restaurantId: batch.restaurantId,
      expectedChecksum,
      actor,
    });
    return NextResponse.json({ ok: true, batch: result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Approval failed.";
    const status = message.includes("not found") ? 404 : message.includes("checksum") ? 409 : 400;
    return NextResponse.json({ ok: false, error: message }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
