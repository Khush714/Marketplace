import { NextRequest, NextResponse } from "next/server";
import { requireOpsToken } from "@/lib/ops-auth";
import { readJsonBody } from "@/lib/abuse";
import {
  createContactReservation,
  createContactAndBind,
  computeRequestBodyHash,
} from "@/lib/razorpayx-payouts-service";
import { buildRazorpayXContactRequest } from "@/lib/razorpayx-payouts-core";
import { requireRazorpayXConfig } from "@/lib/razorpayx-payouts";
import { db } from "@/db";
import { eq, and } from "drizzle-orm";
import { merchantPayoutAccounts } from "@/db/schema";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Ops: create a RazorpayX contact and bind it to a reservation.
 *
 * Creates a durable reservation before any provider HTTP request, then calls
 * RazorpayX POST /v1/contacts. On provider success, binds the contact ID to the
 * reservation and creates a contact row. On ambiguous outcomes (timeout,
 * unparseable response), sets the reservation to reconciliation_required
 * without blindly retrying.
 */
export async function POST(req: NextRequest) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const body = parsed.body as Record<string, unknown>;
  const restaurantId = typeof body.restaurantId === "number" ? body.restaurantId : null;
  const payoutAccountId = typeof body.payoutAccountId === "number" ? body.payoutAccountId : null;
  const localRequestId = typeof body.localRequestId === "string" ? body.localRequestId : null;
  const contact = body.contact as Record<string, unknown> | null;

  if (!restaurantId || !payoutAccountId || !localRequestId || !contact) {
    return NextResponse.json(
      { ok: false, error: "restaurantId, payoutAccountId, localRequestId, and contact are required." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  // Verify same-restaurant ownership: restaurantId and payoutAccountId must match
  const [account] = await db
    .select({ id: merchantPayoutAccounts.id })
    .from(merchantPayoutAccounts)
    .where(
      and(
        eq(merchantPayoutAccounts.id, payoutAccountId),
        eq(merchantPayoutAccounts.restaurantId, restaurantId)
      )
    )
    .limit(1);

  if (!account) {
    return NextResponse.json(
      { ok: false, error: "Payout account does not belong to the specified restaurant." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    // Build the contact create request to compute the exact body hash
    // before persisting the reservation.
    const config = requireRazorpayXConfig();
    const request = buildRazorpayXContactRequest({
      keyId: config.keyId,
      keySecret: config.keySecret,
      contact: contact as Parameters<typeof buildRazorpayXContactRequest>[0]["contact"],
    });
    const requestBodyHash = computeRequestBodyHash(JSON.stringify(request.body));

    // Create the durable reservation before any provider call.
    const reservation = await createContactReservation({
      restaurantId,
      payoutAccountId,
      localRequestId,
      requestBodyHash,
    });

    // Call the provider and bind the result.
    const result = await createContactAndBind({
      reservationId: reservation.id,
      restaurantId,
      payoutAccountId,
      contact: contact as Parameters<typeof buildRazorpayXContactRequest>[0]["contact"],
    });

    return NextResponse.json({ ok: true, result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Contact creation failed.";
    return NextResponse.json({ ok: false, error: message }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
}