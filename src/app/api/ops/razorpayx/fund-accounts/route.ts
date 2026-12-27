import { NextRequest, NextResponse } from "next/server";
import { requireOpsToken } from "@/lib/ops-auth";
import { readJsonBody } from "@/lib/abuse";
import { createFundAccountAndBind } from "@/lib/razorpayx-payouts-service";
import type { MerchantPayoutInput } from "@/lib/merchant-compliance";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Ops: create a RazorpayX fund account and bind it to a contact.
 *
 * Calls RazorpayX POST /v1/fund_accounts directly (no separate reservation
 * table exists for fund accounts). On provider success, seals the destination
 * using the dedicated payout encryption key, creates a fund account row with
 * the encrypted snapshot, creates an audit record. On ambiguous outcomes,
 * sets the reservation to reconciliation_required without blindly retrying.
 *
 * Requires PAYOUT_ENVELOPE_KEY_V1 to be configured for destination
 * encryption. Never stores raw destination data.
 */
export async function POST(req: NextRequest) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const body = parsed.body as Record<string, unknown>;
  const restaurantId = typeof body.restaurantId === "number" ? body.restaurantId : null;
  const payoutAccountId = typeof body.payoutAccountId === "number" ? body.payoutAccountId : null;
  const contactRowId = typeof body.contactRowId === "number" ? body.contactRowId : null;
  const payoutAccountReference = typeof body.payoutAccountReference === "string" ? body.payoutAccountReference : null;
  const destinationVersion = typeof body.destinationVersion === "number" ? body.destinationVersion : null;
  const destinationFingerprint = typeof body.destinationFingerprint === "string" ? body.destinationFingerprint : null;
  const destinationFingerprintKeyVersion = typeof body.destinationFingerprintKeyVersion === "number" ? body.destinationFingerprintKeyVersion : null;
  const accountType = typeof body.accountType === "string" ? body.accountType : null;
  const bankPayoutMode = typeof body.bankPayoutMode === "string" ? body.bankPayoutMode : null;
  const localRequestId = typeof body.localRequestId === "string" ? body.localRequestId : null;
  const destination = body.destination as Record<string, unknown> | null;

  if (
    !restaurantId ||
    !payoutAccountId ||
    !contactRowId ||
    !payoutAccountReference ||
    !destinationVersion ||
    !destinationFingerprint ||
    !destinationFingerprintKeyVersion ||
    !accountType ||
    !localRequestId ||
    !destination
  ) {
    return NextResponse.json(
      { ok: false, error: "restaurantId, payoutAccountId, contactRowId, payoutAccountReference, destinationVersion, destinationFingerprint, destinationFingerprintKeyVersion, accountType, localRequestId, and destination are required." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const result = await createFundAccountAndBind({
      restaurantId,
      payoutAccountId,
      contactRowId,
      payoutAccountReference,
      destinationVersion,
      destinationFingerprint,
      destinationFingerprintKeyVersion,
      accountType,
      bankPayoutMode: bankPayoutMode ?? undefined,
      localRequestId,
      destination: destination as MerchantPayoutInput,
    });

    return NextResponse.json({ ok: true, result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Fund account creation failed.";
    return NextResponse.json({ ok: false, error: message }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
}