import { NextRequest, NextResponse } from "next/server";
import { readJsonBody } from "@/lib/abuse";
import { requireOpsToken } from "@/lib/ops-auth";
import { confirmCodCashHandover, CodHandoverError } from "@/lib/cod-cash-handover-service";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ orderId: string }> },
) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const { orderId } = await context.params;
  const id = Number(orderId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return NextResponse.json({ ok: false, error: "Invalid order ID." }, { status: 400 });
  }

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const body = parsed.body as Record<string, unknown>;
  if (typeof body.receivedBy !== "string") {
    return NextResponse.json({ ok: false, error: "Recipient name is required." }, { status: 400 });
  }

  try {
    const result = await confirmCodCashHandover({
      marketplaceOrderId: id,
      recipientType: "SAVOUR",
      receivedBy: body.receivedBy,
      receiptReference: typeof body.receiptReference === "string" ? body.receiptReference : null,
      notes: typeof body.notes === "string" ? body.notes : null,
      actor: "ops",
    });
    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = error instanceof CodHandoverError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Could not confirm COD handover.";
    return NextResponse.json({ ok: false, error: message }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
