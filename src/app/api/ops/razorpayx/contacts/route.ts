import { NextRequest, NextResponse } from "next/server";
import { authenticateMerchantPayoutOps } from "@/lib/ops-auth";
import { readJsonBody } from "@/lib/abuse";
import {
  createContactReservation,
  createContactAndBind,
  computeRequestBodyHash,
} from "@/lib/razorpayx-payouts-service";
import { buildRazorpayXContactRequest } from "@/lib/razorpayx-payouts-core";
import { requireRazorpayXConfig } from "@/lib/razorpayx-payouts";
import { db } from "@/db";
import { and, desc, eq } from "drizzle-orm";
import { merchantPayoutAccounts, merchantPayoutRazorpayxContacts } from "@/db/schema";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Ops: list RazorpayX contacts for the authenticated restaurant.
 *
 * Returns contacts ordered newest first, capped at 100 records.
 */
export async function GET(req: NextRequest) {
  const principal = await authenticateMerchantPayoutOps(req);
  if (principal instanceof Response) return principal;

  let restaurantId: number;
  if (principal.kind === "owner-key") {
    restaurantId = principal.restaurantId;
  } else if (principal.kind === "ops-token") {
    const rawRestaurantId = new URL(req.url).searchParams.get("restaurantId");
    const parsed = rawRestaurantId ? Number(rawRestaurantId) : NaN;
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      return NextResponse.json(
        { ok: false, error: "Invalid restaurant ID." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    restaurantId = parsed;
  } else {
    return NextResponse.json(
      { ok: false, error: "Unauthorized." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const rows = await db
    .select({
      id: merchantPayoutRazorpayxContacts.id,
      payoutAccountId: merchantPayoutRazorpayxContacts.payoutAccountId,
      contactReferenceId: merchantPayoutRazorpayxContacts.contactReferenceId,
      contactId: merchantPayoutRazorpayxContacts.contactId,
      status: merchantPayoutRazorpayxContacts.status,
      createdAt: merchantPayoutRazorpayxContacts.createdAt,
      updatedAt: merchantPayoutRazorpayxContacts.updatedAt,
      madeCurrentAt: merchantPayoutRazorpayxContacts.madeCurrentAt,
      supersededAt: merchantPayoutRazorpayxContacts.supersededAt,
    })
    .from(merchantPayoutRazorpayxContacts)
    .where(
      and(
        eq(merchantPayoutRazorpayxContacts.restaurantId, restaurantId),
        eq(merchantPayoutRazorpayxContacts.provider, "razorpayx"),
      ),
    )
    .orderBy(desc(merchantPayoutRazorpayxContacts.createdAt))
    .limit(100);

  return NextResponse.json({ ok: true, contacts: rows }, { headers: { "Cache-Control": "no-store" } });
}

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
  const principal = await authenticateMerchantPayoutOps(req);
  if (principal instanceof Response) return principal;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const body = parsed.body as Record<string, unknown>;
  let restaurantId: number;
  if (principal.kind === "owner-key") {
    restaurantId = principal.restaurantId;
  } else if (principal.kind === "ops-token") {
    const rawRestaurantId = body.restaurantId;
    if (typeof rawRestaurantId !== "number" || !Number.isSafeInteger(rawRestaurantId) || rawRestaurantId <= 0) {
      return NextResponse.json(
        { ok: false, error: "Invalid restaurant ID." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    restaurantId = rawRestaurantId;
  } else {
    return NextResponse.json(
      { ok: false, error: "Unauthorized." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const payoutAccountId = typeof body.payoutAccountId === "number" && Number.isSafeInteger(body.payoutAccountId) && body.payoutAccountId > 0
    ? body.payoutAccountId
    : null;
  if (!payoutAccountId) {
    return NextResponse.json(
      { ok: false, error: "Invalid payout account ID." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const rawLocalRequestId = typeof body.localRequestId === "string" ? body.localRequestId.trim() : "";
  if (!rawLocalRequestId || rawLocalRequestId.length > 128) {
    return NextResponse.json(
      { ok: false, error: "Invalid local request ID." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  // Construct contact object with only allowed fields from browser input.
  const rawContact = body.contact as Record<string, unknown> | null;
  if (!rawContact || typeof rawContact !== "object") {
    return NextResponse.json(
      { ok: false, error: "Contact is required." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const contact: {
    name: string;
    type: string;
    email?: string | null;
    contact?: string | null;
    referenceId?: string | null;
  } = {
    name: typeof rawContact.name === "string" ? rawContact.name.trim() : "",
    type: typeof rawContact.type === "string" ? rawContact.type.trim() : "",
    email: typeof rawContact.email === "string" ? rawContact.email.trim() || null : null,
    contact: typeof rawContact.contact === "string" ? rawContact.contact.trim() || null : null,
    referenceId: typeof rawContact.referenceId === "string" ? rawContact.referenceId.trim() || null : null,
  };

  if (!contact.name) {
    return NextResponse.json(
      { ok: false, error: "Contact name is required." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const validTypes = ["vendor", "customer", "employee", "self"];
  if (!validTypes.includes(contact.type)) {
    return NextResponse.json(
      { ok: false, error: "Contact type is invalid." },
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
        eq(merchantPayoutAccounts.restaurantId, restaurantId),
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
      contact: {
        name: contact.name,
        type: contact.type as "vendor" | "customer" | "employee" | "self",
        email: contact.email,
        contact: contact.contact,
        referenceId: contact.referenceId,
      },
    });
    const requestBodyHash = computeRequestBodyHash(JSON.stringify(request.body));

    // Create the durable reservation before any provider call.
    const reservation = await createContactReservation({
      restaurantId,
      payoutAccountId,
      localRequestId: rawLocalRequestId,
      requestBodyHash,
    });

    // Call the provider and bind the result.
    const result = await createContactAndBind({
      reservationId: reservation.id,
      restaurantId,
      payoutAccountId,
      contact: {
        name: contact.name,
        type: contact.type as "vendor" | "customer" | "employee" | "self",
        email: contact.email,
        contact: contact.contact,
        referenceId: contact.referenceId,
      },
    });

    return NextResponse.json({ ok: true, result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Contact creation failed." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
}
