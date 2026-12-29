import { NextRequest, NextResponse } from "next/server";
import { requireOpsToken } from "@/lib/ops-auth";
import { readJsonBody } from "@/lib/abuse";
import { recordRazorpayXReconciliationEvidence } from "@/lib/razorpayx-payouts-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Ops: record RazorpayX reconciliation evidence for a contact or fund-account
 * reservation.
 *
 * Requires ops token. Never accepts actor from the client - it is fixed to
 * "ops". Records evidence against exactly one reservation (contact or
 * fund-account) that must be in reconciliation_required status.
 *
 * Returns the evidence row id on success, or a sanitized error on failure.
 */
export async function POST(req: NextRequest) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const body = parsed.body as Record<string, unknown>;
  const restaurantId = body.restaurantId as any;
  const contactReservationId = body.contactReservationId as any;
  const fundAccountReservationId = body.fundAccountReservationId as any;
  const evidenceNote = body.evidenceNote as any;
  const evidenceReference = body.evidenceReference as any;

  if (!Number.isSafeInteger(restaurantId) || restaurantId <= 0) {
    return NextResponse.json(
      { ok: false, error: "restaurantId must be a positive integer." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const hasContact = contactReservationId !== undefined && contactReservationId !== null;
  const hasFundAccount = fundAccountReservationId !== undefined && fundAccountReservationId !== null;

  if (!hasContact && !hasFundAccount) {
    return NextResponse.json(
      { ok: false, error: "contactReservationId or fundAccountReservationId is required." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (hasContact && hasFundAccount) {
    return NextResponse.json(
      { ok: false, error: "Only one of contactReservationId or fundAccountReservationId may be provided." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (hasContact && (!Number.isSafeInteger(contactReservationId) || contactReservationId <= 0)) {
    return NextResponse.json(
      { ok: false, error: "contactReservationId must be a positive integer." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (hasFundAccount && (!Number.isSafeInteger(fundAccountReservationId) || fundAccountReservationId <= 0)) {
    return NextResponse.json(
      { ok: false, error: "fundAccountReservationId must be a positive integer." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (typeof evidenceNote !== "string" || evidenceNote.trim().length === 0) {
    return NextResponse.json(
      { ok: false, error: "evidenceNote is required." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (evidenceReference !== undefined && evidenceReference !== null) {
    if (typeof evidenceReference !== "string") {
      return NextResponse.json(
        { ok: false, error: "evidenceReference must be a string." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    const trimmedRef = evidenceReference.trim();
    if (trimmedRef.length === 0) {
      return NextResponse.json(
        { ok: false, error: "evidenceReference must not be empty." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (trimmedRef.length > 200) {
      return NextResponse.json(
        { ok: false, error: "evidenceReference must not exceed 200 characters." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  try {
    const result = await recordRazorpayXReconciliationEvidence({
      restaurantId,
      contactReservationId: contactReservationId ?? undefined,
      fundAccountReservationId: fundAccountReservationId ?? undefined,
      actor: "ops",
      evidenceNote: evidenceNote.trim(),
      evidenceReference: evidenceReference ? evidenceReference.trim() : undefined,
    });

    return NextResponse.json(
      { ok: true, evidenceRowId: result.evidenceRowId },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const safeValidationErrors = new Set([
      "restaurantId must be a positive integer.",
      "contactReservationId or fundAccountReservationId is required.",
      "Only one of contactReservationId or fundAccountReservationId may be provided.",
      "contactReservationId must be a positive integer.",
      "fundAccountReservationId must be a positive integer.",
      "actor is required.",
      "evidenceNote is required.",
      "evidenceReference must be a string.",
      "evidenceReference must not be empty.",
      "evidenceReference must not exceed 200 characters.",
    ]);
    const safeDomainErrorPatterns = [
      /^Restaurant \d+ not found\.$/,
      /^(Contact|Fund account) reservation \d+ not found for restaurant \d+\.$/,
      /^(Contact|Fund account) reservation \d+ is not a RazorpayX reservation\.$/,
      /^(Contact|Fund account) reservation \d+ is not in reconciliation_required status \(status=[^)]*\)\.$/,
    ];
    const message =
      error instanceof Error &&
      (safeValidationErrors.has(error.message) ||
        safeDomainErrorPatterns.some((pattern) => pattern.test(error.message)))
        ? error.message
        : "Evidence recording failed.";
    return NextResponse.json(
      { ok: false, error: message },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
}
