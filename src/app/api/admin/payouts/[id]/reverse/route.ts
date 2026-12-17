import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { readJsonBody } from "@/lib/abuse";
import { requireOpsToken } from "@/lib/ops-auth";
import { db } from "@/db";
import { marketplacePayoutInstructions } from "@/db/schema";
import { reversePayout } from "@/lib/payout-dispatcher";

export const dynamic = "force-dynamic";

/**
 * Admin: reverse a previously paid payout.
 * Requires ops token. Only paid payouts can be reversed.
 */
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const { id } = await context.params;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const body = parsed.body as Record<string, unknown>;
  const reversalReference = typeof body.reversalReference === "string" && body.reversalReference ? body.reversalReference : "";
  const reason = typeof body.reason === "string" && body.reason ? body.reason : "";
  const actor = typeof body.actor === "string" ? body.actor : "ops";

  if (!reversalReference) {
    return NextResponse.json(
      { ok: false, error: "reversalReference is required." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (!reason) {
    return NextResponse.json(
      { ok: false, error: "reason is required." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  // Confirm the instruction exists and is paid before attempting reversal.
  const [instruction] = await db
    .select({ payoutReference: marketplacePayoutInstructions.payoutReference, status: marketplacePayoutInstructions.status })
    .from(marketplacePayoutInstructions)
    .where(eq(marketplacePayoutInstructions.payoutReference, id))
    .limit(1);
  if (!instruction) {
    return NextResponse.json({ ok: false, error: "Payout instruction not found." }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  if (instruction.status !== "paid") {
    return NextResponse.json(
      { ok: false, error: `Only paid payouts can be reversed (current: ${instruction.status}).` },
      { status: 409, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    await reversePayout({
      payoutReference: id,
      reversalReference,
      actor,
      reason,
    });
    return NextResponse.json(
      { ok: true, payoutReference: id, reversalReference, status: "reversed" },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Reversal failed.";
    const status = message.includes("not found") ? 404 : message.includes("Only paid") ? 409 : 400;
    return NextResponse.json({ ok: false, error: message }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
