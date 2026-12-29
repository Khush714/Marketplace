import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { requireOwnerKeyForRestaurant } from "@/lib/security/restaurant-auth";
import {
  merchantPayoutRazorpayxContactReservations,
  merchantPayoutRazorpayxFundAccountReservations,
  merchantPayoutRazorpayxReconciliationEvidence,
} from "@/db/schema";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Ops: list RazorpayX fund-account and contact reservations requiring
 * reconciliation, scoped to a single verified restaurant.
 *
 * Read-only. Requires a valid owner key bound to the requested restaurant.
 * Returns reservations with status `reconciliation_required`, newest first,
 * capped at 100 records each. Also returns reconciliation evidence rows,
 * newest first, capped at 100 records. Excludes encrypted destination,
 * fingerprint, request body hash, contact identity hash, and any credentials.
 */
export async function GET(req: NextRequest) {
  const restaurantIdStr = (req.headers.get("x-restaurant-id") ?? "").trim();
  const restaurantId = Number(restaurantIdStr);
  if (!Number.isSafeInteger(restaurantId) || restaurantId <= 0) {
    return NextResponse.json(
      { ok: false, error: "Invalid restaurant ID" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const auth = await requireOwnerKeyForRestaurant(req, restaurantId);
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error },
      { status: auth.status, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const [reservations, contactReservations, evidence] = await Promise.all([
      db
        .select({
          id: merchantPayoutRazorpayxFundAccountReservations.id,
          restaurantId: merchantPayoutRazorpayxFundAccountReservations.restaurantId,
          payoutAccountId: merchantPayoutRazorpayxFundAccountReservations.payoutAccountId,
          contactRowId: merchantPayoutRazorpayxFundAccountReservations.contactRowId,
          localRequestId: merchantPayoutRazorpayxFundAccountReservations.localRequestId,
          providerContactId: merchantPayoutRazorpayxFundAccountReservations.providerContactId,
          providerFundAccountId: merchantPayoutRazorpayxFundAccountReservations.providerFundAccountId,
          destinationVersion: merchantPayoutRazorpayxFundAccountReservations.destinationVersion,
          accountType: merchantPayoutRazorpayxFundAccountReservations.accountType,
          bankPayoutMode: merchantPayoutRazorpayxFundAccountReservations.bankPayoutMode,
          errorCode: merchantPayoutRazorpayxFundAccountReservations.errorCode,
          createdAt: merchantPayoutRazorpayxFundAccountReservations.createdAt,
          updatedAt: merchantPayoutRazorpayxFundAccountReservations.updatedAt,
          reconciliationRequiredAt: merchantPayoutRazorpayxFundAccountReservations.reconciliationRequiredAt,
        })
        .from(merchantPayoutRazorpayxFundAccountReservations)
        .where(
          and(
            eq(merchantPayoutRazorpayxFundAccountReservations.provider, "razorpayx"),
            eq(merchantPayoutRazorpayxFundAccountReservations.status, "reconciliation_required"),
            eq(merchantPayoutRazorpayxFundAccountReservations.restaurantId, auth.restaurantId),
          ),
        )
        .orderBy(desc(merchantPayoutRazorpayxFundAccountReservations.createdAt))
        .limit(100),
      db
        .select({
          id: merchantPayoutRazorpayxContactReservations.id,
          restaurantId: merchantPayoutRazorpayxContactReservations.restaurantId,
          payoutAccountId: merchantPayoutRazorpayxContactReservations.payoutAccountId,
          localRequestId: merchantPayoutRazorpayxContactReservations.localRequestId,
          providerContactId: merchantPayoutRazorpayxContactReservations.providerContactId,
          providerContactReference: merchantPayoutRazorpayxContactReservations.providerContactReference,
          errorCode: merchantPayoutRazorpayxContactReservations.errorCode,
          createdAt: merchantPayoutRazorpayxContactReservations.createdAt,
          updatedAt: merchantPayoutRazorpayxContactReservations.updatedAt,
          reconciliationRequiredAt: merchantPayoutRazorpayxContactReservations.reconciliationRequiredAt,
        })
        .from(merchantPayoutRazorpayxContactReservations)
        .where(
          and(
            eq(merchantPayoutRazorpayxContactReservations.provider, "razorpayx"),
            eq(merchantPayoutRazorpayxContactReservations.status, "reconciliation_required"),
            eq(merchantPayoutRazorpayxContactReservations.restaurantId, auth.restaurantId),
          ),
        )
        .orderBy(desc(merchantPayoutRazorpayxContactReservations.createdAt))
        .limit(100),
      db
        .select({
          id: merchantPayoutRazorpayxReconciliationEvidence.id,
          restaurantId: merchantPayoutRazorpayxReconciliationEvidence.restaurantId,
          contactReservationId: merchantPayoutRazorpayxReconciliationEvidence.contactReservationId,
          fundAccountReservationId: merchantPayoutRazorpayxReconciliationEvidence.fundAccountReservationId,
          eventType: merchantPayoutRazorpayxReconciliationEvidence.eventType,
          recordedBy: merchantPayoutRazorpayxReconciliationEvidence.recordedBy,
          evidenceNote: merchantPayoutRazorpayxReconciliationEvidence.evidenceNote,
          evidenceReference: merchantPayoutRazorpayxReconciliationEvidence.evidenceReference,
          createdAt: merchantPayoutRazorpayxReconciliationEvidence.createdAt,
        })
        .from(merchantPayoutRazorpayxReconciliationEvidence)
        .where(
          and(
            eq(merchantPayoutRazorpayxReconciliationEvidence.restaurantId, auth.restaurantId),
          ),
        )
        .orderBy(desc(merchantPayoutRazorpayxReconciliationEvidence.createdAt))
        .limit(100),
    ]);

    return NextResponse.json(
      { ok: true, reservations, contactReservations, evidence },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: "Unable to fetch reconciliation queue." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
