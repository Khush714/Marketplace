import { NextRequest, NextResponse } from "next/server";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";
import { confirmCodCashHandover, CodHandoverError } from "@/lib/cod-cash-handover-service";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ orderId: string }> },
) {
  const auth = await authenticateMerchantApp(req).catch(() => null);
  if (!auth) return unauthenticatedMerchantApp();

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
      restaurantId: auth.restaurantId,
      recipientType: "RESTAURANT",
      receivedBy: data.receivedBy,
      receiptReference: typeof data.receiptReference === "string" ? data.receiptReference : null,
      notes: typeof data.notes === "string" ? data.notes : null,
      actor: `merchant:${auth.businessId}`,
    });
    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = error instanceof CodHandoverError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Could not confirm COD handover.";
    return NextResponse.json({ ok: false, error: message }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
