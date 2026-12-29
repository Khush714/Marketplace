import { NextRequest, NextResponse } from "next/server";
import { authenticateMerchantPayoutOps } from "@/lib/ops-auth";
import { readJsonBody } from "@/lib/abuse";
import { getPayoutAccount } from "@/db/merchant-compliance";
import { openPayoutDestination } from "@/lib/compliance-crypto";
import { createFundAccountAndBind } from "@/lib/razorpayx-payouts-service";
import { DESTINATION_FINGERPRINT_KEY_VERSION } from "@/lib/razorpayx-payouts-service-pure";
import type { MerchantPayoutInput } from "@/lib/merchant-compliance";
import { db } from "@/db";
import { and, eq } from "drizzle-orm";
import { merchantPayoutRazorpayxContacts } from "@/db/schema";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Ops: create a RazorpayX fund account and bind it to a contact.
 *
 * All account metadata and destination data are derived server-side from the
 * saved payout account record. The browser never supplies destination data or
 * account metadata.
 */
export async function POST(req: NextRequest) {
  const principal = await authenticateMerchantPayoutOps(req);
  if (principal instanceof Response) return principal;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const body = parsed.body as Record<string, unknown>;
  const contactRowId =
    typeof body.contactRowId === "number" && Number.isSafeInteger(body.contactRowId) && body.contactRowId > 0
      ? body.contactRowId
      : null;
  const localRequestId =
    typeof body.localRequestId === "string" && body.localRequestId.trim().length > 0
      ? body.localRequestId
      : null;

  let restaurantId: number | null = null;
  if (principal.kind === "owner-key") {
    restaurantId = principal.restaurantId;
  } else if (principal.kind === "ops-token") {
    restaurantId = typeof body.restaurantId === "number" && Number.isSafeInteger(body.restaurantId) && body.restaurantId > 0
      ? body.restaurantId
      : null;
  }

  if (!restaurantId || !contactRowId || !localRequestId) {
    return NextResponse.json(
      { ok: false, error: "restaurantId, contactRowId, and localRequestId are required." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const account = await getPayoutAccount(restaurantId);
    if (!account) {
      return NextResponse.json(
        { ok: false, error: "Payout account not found." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (account.status !== "configured") {
      return NextResponse.json(
        { ok: false, error: "Payout account is not configured." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (!account.destinationFingerprint || typeof account.destinationFingerprint !== "string") {
      return NextResponse.json(
        { ok: false, error: "Destination fingerprint is missing." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (account.destinationFingerprintKeyVersion !== DESTINATION_FINGERPRINT_KEY_VERSION) {
      return NextResponse.json(
        { ok: false, error: "Destination fingerprint key version is invalid." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (!Number.isInteger(account.destinationVersion) || account.destinationVersion <= 0) {
      return NextResponse.json(
        { ok: false, error: "Destination version is invalid." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (!account.reference || typeof account.reference !== "string") {
      return NextResponse.json(
        { ok: false, error: "Account reference is missing." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    let decrypted: MerchantPayoutInput;
    try {
      const raw = openPayoutDestination(account.encryptedDestination);
      if (raw.method === "upi") {
        decrypted = { method: "upi", upiId: raw.upiId };
      } else if (raw.method === "bank") {
        decrypted = {
          method: "bank",
          accountHolderName: raw.accountHolderName,
          accountNumber: raw.accountNumber,
          ifsc: raw.ifsc,
        };
      } else {
        return NextResponse.json(
          { ok: false, error: "Unsupported payout method." },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }
    } catch {
      return NextResponse.json(
        { ok: false, error: "Destination decryption failed." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (account.method !== decrypted.method) {
      return NextResponse.json(
        { ok: false, error: "Destination method mismatch." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    let accountType: string;
    let bankPayoutMode: string | undefined;
    if (decrypted.method === "upi") {
      accountType = "vpa";
    } else if (decrypted.method === "bank") {
      accountType = "bank_account";
      bankPayoutMode = account.bankPayoutMode ?? undefined;
      if (bankPayoutMode !== "IMPS" && bankPayoutMode !== "NEFT" && bankPayoutMode !== "RTGS") {
        return NextResponse.json(
          { ok: false, error: "Invalid bank payout mode." },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        );
      }
    } else {
      return NextResponse.json(
        { ok: false, error: "Unsupported payout method." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const [contactRow] = await db
      .select({
        id: merchantPayoutRazorpayxContacts.id,
        restaurantId: merchantPayoutRazorpayxContacts.restaurantId,
        payoutAccountId: merchantPayoutRazorpayxContacts.payoutAccountId,
        providerContactId: merchantPayoutRazorpayxContacts.contactId,
        status: merchantPayoutRazorpayxContacts.status,
      })
      .from(merchantPayoutRazorpayxContacts)
      .where(
        and(
          eq(merchantPayoutRazorpayxContacts.id, contactRowId),
          eq(merchantPayoutRazorpayxContacts.restaurantId, restaurantId),
          eq(merchantPayoutRazorpayxContacts.payoutAccountId, account.id),
        ),
      )
      .limit(1);

    if (!contactRow) {
      return NextResponse.json(
        { ok: false, error: "Contact row not found." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (contactRow.status !== "current") {
      return NextResponse.json(
        { ok: false, error: "Contact row is not current." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (!contactRow.providerContactId) {
      return NextResponse.json(
        { ok: false, error: "Contact row has no provider contact ID." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const result = await createFundAccountAndBind({
      restaurantId,
      payoutAccountId: account.id,
      contactRowId,
      payoutAccountReference: account.reference,
      destinationVersion: account.destinationVersion,
      destinationFingerprint: account.destinationFingerprint,
      destinationFingerprintKeyVersion: account.destinationFingerprintKeyVersion,
      accountType,
      bankPayoutMode,
      localRequestId,
      destination: decrypted,
    });

    return NextResponse.json({ ok: true, result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Fund account creation failed." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
}
