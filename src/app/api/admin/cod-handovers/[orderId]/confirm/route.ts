import { NextRequest, NextResponse } from "next/server";
import { requireOpsToken } from "@/lib/ops-auth";
import { confirmCodCashHandover, CodHandoverError } from "@/lib/cod-cash-handover-service";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ orderId: string }> },
) {
  const denied = requireOpsToken(req);
  if (denied) return denied;

  const { orderId } = await context.params;
  const id = Number(orderId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return NextResponse.json({ ok: false, error: "Invalid order ID." }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ ok: false, error: "Invalid request body." }, { status: 400 });
  }

  const data = body as Record<string, unknown>;
  if (typeof data.receivedBy !== "string") {
    return NextResponse.json({ ok: false, error: "Recipient name is required." }, { status: 400 });
  }

  try {
    const result = await confirmCodCashHandover({
      marketplaceOrderId: id,
      recipientType: "SAVOUR",
      receivedBy: data.receivedBy,
      receiptReference: typeof data.receiptReference === "string" ? data.receiptReference : null,
      notes: typeof data.notes === "string" ? data.notes : null,
      actor: "ops",
    });
    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = error instanceof CodHandoverError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Could not confirm COD handover.";
    return NextResponse.json({ ok: false, error: message }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
