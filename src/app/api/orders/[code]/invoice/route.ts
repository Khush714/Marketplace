import { getOrderByCodeForInvoice } from "@/db/queries";
import { guardRead } from "@/lib/abuse";
import { invoiceDocument, invoiceHtml } from "@/lib/invoice-core";
import { orderAuthorized } from "@/lib/order-authorized";

export const dynamic = "force-dynamic";

/** Downloadable GST tax invoice for an order the caller can already track. */
export async function GET(req: Request, ctx: { params: Promise<{ code: string }> }) {
  const blocked = guardRead(req, "invoiceRead");
  if (blocked) return blocked;

  const { code } = await ctx.params;
  if (!(await orderAuthorized(req, code))) {
    return Response.json({ ok: false, error: "Not found" }, { status: 404 });
  }
  const order = await getOrderByCodeForInvoice(code);
  if (!order) return Response.json({ ok: false, error: "Not found" }, { status: 404 });

  // Fetch restaurant details for GST invoice
  const { restaurants } = await import("@/db/schema");
  const { db } = await import("@/db/index");
  const { eq } = await import("drizzle-orm");
  const [restaurant] = await db.select().from(restaurants).where(eq(restaurants.id, order.restaurantId)).limit(1);

  const invoiceOrder = {
    code: order.code,
    createdAt: order.createdAt.toISOString(),
    restaurantName: order.restaurantName,
    restaurantAddress: restaurant?.locality || order.restaurantSlug,
    restaurantGstin: order.restaurantGstin || restaurant?.gstin || "Not registered",
    restaurantStateCode: order.placeOfSupplyState || restaurant?.gstStateCode || "—",
    hsnSacCode: order.hsnSacCode || "996331",
    customerName: order.customerName,
    customerAddress: order.addressText,
    customerGstin: undefined, // B2C orders typically don't have customer GSTIN
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    items: order.items,
    subtotalCents: order.subtotalCents,
    discountCents: order.discountCents,
    deliveryFeeCents: order.deliveryFeeCents,
    platformFeeCents: order.platformFeeCents,
    tipCents: order.tipCents,
    taxableValueCents: order.taxableValueCents,
    cgstCents: order.cgstCents,
    sgstCents: order.sgstCents,
    igstCents: order.igstCents,
    totalGstCents: order.totalGstCents,
    totalCents: order.totalCents,
    gstRateBps: order.gstRateBps,
    placeOfSupplyState: order.placeOfSupplyState || restaurant?.gstStateCode || "—",
  };
  const doc = invoiceDocument(invoiceOrder);
  return new Response(invoiceHtml(invoiceOrder), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": `attachment; filename="${doc.documentNumber}.html"`,
      "Cache-Control": "private, no-store",
    },
  });
}
