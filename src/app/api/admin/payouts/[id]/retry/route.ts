import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { readJsonBody } from "@/lib/abuse";
import { requireOpsToken } from "@/lib/ops-auth";
import { db } from "@/db";
import { marketplacePayoutInstructions } from "@/db/schema";
import { retryPayout } from "@/lib/payout-dispatcher";

export const dynamic = "force-dynamic";

/**
 * Admin: retry a FAILED payout transfer. Idempotent: same idempotencyKey
 * returns existing instruction. Only FAILED instructions can be retried.
 */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const { id } = await context.params;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const body = parsed.body as Record<string, unknown>;
  const destinationReference = typeof body.destinationReference === "string" ? body.destinationReference : "";
  const idempotencyKey = typeof body.idempotencyKey === "string" && body.idempotencyKey ? body.idempotencyKey : `retry_${id}`;
  const actor = typeof body.actor === "string" ? body.actor : "ops";

  if (!destinationReference) {
    return NextResponse.json({ ok: false, error: "destinationReference is required." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  // Resolve restaurantId from the instruction.
  const [instruction] = await db
    .select({ restaurantId: marketplacePayoutInstructions.restaurantId, status: marketplacePayoutInstructions.status, amountPaise: marketplacePayoutInstructions.amountPaise, destinationReference: marketplacePayoutInstructions.destinationReference })
    .from(marketplacePayoutInstructions)
    .where(eq(marketplacePayoutInstructions.payoutReference, id))
    .limit(1);
  if (!instruction) {
    return NextResponse.json({ ok: false, error: "Payout instruction not found." }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  try {
    const result = await retryPayout({
      payoutReference: id,
      restaurantId: instruction.restaurantId,
      amountPaise: instruction.amountPaise,
      destinationReference,
      idempotencyKey,
      actor,
    });
    return NextResponse.json({ ok: true, retry: result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Retry failed.";
    const status = message.includes("not found") ? 404 : message.includes("Only failed") ? 409 : 400;
    return NextResponse.json({ ok: false, error: message }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
