import "server-only";

import { db } from "@/db";
import {
  restaurants,
  merchantPayoutRazorpayxContactReservations,
  merchantPayoutRazorpayxContacts,
  merchantPayoutRazorpayxFundAccounts,
  merchantPayoutRazorpayxFundAccountReservations,
  merchantPayoutRazorpayxContactAudit,
  merchantPayoutRazorpayxReconciliationEvidence,
} from "@/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import {
  buildRazorpayXContactRequest,
  buildRazorpayXFundAccountRequest,
  type RazorpayXContactInput,
} from "@/lib/razorpayx-payouts-core";
import { requireRazorpayXConfig } from "@/lib/razorpayx-payouts";
import type { MerchantPayoutInput } from "@/lib/merchant-compliance";
import {
  computeRequestBodyHash,
  resolvePayoutEncryptionKey,
  resolveContactIdentityKey,
  computeContactIdentityHash,
  sealWithKey,
} from "@/lib/razorpayx-payouts-service-pure";

export {
  computeRequestBodyHash,
  resolvePayoutEncryptionKey,
  resolveContactIdentityKey,
};

/**
 * Seal a payout destination using the dedicated payout encryption key.
 *
 * Uses PAYOUT_ENVELOPE_KEY_V1 exclusively. Never falls back to
 * RAZORPAY_WEBHOOK_SECRET or INTEGRATION_ENVELOPE_KEY.
 * Never stores raw destination data.
 */
export function sealPayoutDestinationForFundAccount(
  input: MerchantPayoutInput
): { encrypted: string; keyVersion: number } {
  const key = resolvePayoutEncryptionKey();
  if (key === null) {
    throw new Error(
      "Payout destination encryption key is not configured. Set PAYOUT_ENVELOPE_KEY_V1."
    );
  }
  const sealed = sealWithKey(JSON.stringify(input), key);
  return { encrypted: sealed.ciphertext, keyVersion: 1 };
}

/**
 * Create a contact reservation before any provider HTTP request.
 * Persists the exact intended request identity and body hash.
 * The reservation is the source of truth for what was intended to be sent
 * to the provider, enabling crash recovery and reconciliation.
 */
export async function createContactReservation(input: {
  restaurantId: number;
  payoutAccountId: number;
  localRequestId: string;
  requestBodyHash: string;
  contactIdentityHash?: string;
  contactIdentityHashKeyVersion?: number;
}) {
  const result = await db
    .insert(merchantPayoutRazorpayxContactReservations)
    .values({
      restaurantId: input.restaurantId,
      payoutAccountId: input.payoutAccountId,
      provider: "razorpayx",
      localRequestId: input.localRequestId,
      requestBodyHash: input.requestBodyHash,
      contactIdentityHash: input.contactIdentityHash ?? null,
      contactIdentityHashKeyVersion: input.contactIdentityHashKeyVersion ?? null,
      status: "pending",
    })
    .returning();
  return result[0];
}

/**
 * Create a RazorpayX contact and bind it to a reservation.
 *
 * Flow:
 * 1. Persist the exact request body hash before calling the provider
 * 2. Call RazorpayX POST /v1/contacts
 * 3. On provider success (2xx): create contact row with provider_contact_id,
 *    create audit record, update reservation to 'bound'
 * 4. On provider failure (4xx/5xx): update reservation to 'failed'
 * 5. On timeout/unparseable response: update reservation to 'reconciliation_required'
 *    - Does NOT blindly retry; ambiguous outcomes require manual investigation
 *
 * Returns the bound contact row id and provider contact id on success.
 */
export async function createContactAndBind(input: {
  reservationId: number;
  restaurantId: number;
  payoutAccountId: number;
  contact: RazorpayXContactInput;
}, db_: typeof db = db) {
  const [reservation] = await db_
    .select({
      id: merchantPayoutRazorpayxContactReservations.id,
      status: merchantPayoutRazorpayxContactReservations.status,
      localRequestId: merchantPayoutRazorpayxContactReservations.localRequestId,
      restaurantId: merchantPayoutRazorpayxContactReservations.restaurantId,
      payoutAccountId: merchantPayoutRazorpayxContactReservations.payoutAccountId,
      provider: merchantPayoutRazorpayxContactReservations.provider,
    })
    .from(merchantPayoutRazorpayxContactReservations)
    .where(eq(merchantPayoutRazorpayxContactReservations.id, input.reservationId))
    .limit(1);

  if (!reservation) {
    return { ok: false, status: "not_found", error: "Contact reservation not found." };
  }

  if (reservation.restaurantId !== input.restaurantId) {
    return {
      ok: false,
      status: "conflict",
      error: "Contact reservation ownership mismatch.",
    };
  }
  if (reservation.payoutAccountId !== input.payoutAccountId) {
    return {
      ok: false,
      status: "conflict",
      error: "Contact reservation ownership mismatch.",
    };
  }
  if (reservation.provider !== "razorpayx") {
    return {
      ok: false,
      status: "forbidden",
      error: "Reservation provider is not RazorpayX.",
    };
  }
  if (reservation.status !== "pending") {
    return {
      ok: false,
      status: reservation.status,
      error: "Contact reservation is not pending; provider request was not sent.",
    };
  }

  const config = requireRazorpayXConfig();
  const request = buildRazorpayXContactRequest({
    keyId: config.keyId,
    keySecret: config.keySecret,
    contact: input.contact,
  });
  const requestBodyHash = computeRequestBodyHash(JSON.stringify(request.body));

  const [claimedReservation] = await db_
    .update(merchantPayoutRazorpayxContactReservations)
    .set({ requestBodyHash, updatedAt: new Date() })
    .where(
      and(
        eq(merchantPayoutRazorpayxContactReservations.id, input.reservationId),
        eq(merchantPayoutRazorpayxContactReservations.restaurantId, input.restaurantId),
        eq(merchantPayoutRazorpayxContactReservations.payoutAccountId, input.payoutAccountId),
        eq(merchantPayoutRazorpayxContactReservations.provider, "razorpayx"),
        eq(merchantPayoutRazorpayxContactReservations.status, "pending")
      )
    )
    .returning({ id: merchantPayoutRazorpayxContactReservations.id });

  if (!claimedReservation) {
    return {
      ok: false,
      status: "conflict",
      error: "Contact reservation was already claimed or transitioned.",
    };
  }

  const markReconciliationRequired = async (
    errorCode: string,
    errorDetail: string,
    providerContactId?: string
  ) => {
    const [updated] = await db_
      .update(merchantPayoutRazorpayxContactReservations)
      .set({
        status: "reconciliation_required",
        errorCode,
        errorDetail,
        ...(providerContactId
          ? {
              providerContactId,
              providerContactReference: providerContactId,
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(merchantPayoutRazorpayxContactReservations.id, input.reservationId),
          eq(merchantPayoutRazorpayxContactReservations.restaurantId, input.restaurantId),
          eq(merchantPayoutRazorpayxContactReservations.payoutAccountId, input.payoutAccountId),
          eq(merchantPayoutRazorpayxContactReservations.provider, "razorpayx"),
          eq(merchantPayoutRazorpayxContactReservations.status, "pending")
        )
      )
      .returning({ id: merchantPayoutRazorpayxContactReservations.id });

    return Boolean(updated);
  };

  let providerResponse: Response;
  try {
    providerResponse = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: JSON.stringify(request.body),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    await markReconciliationRequired(
      "provider_timeout",
      "Provider contact creation timed out; outcome unknown. Manual investigation required."
    );
    return {
      ok: false,
      status: "reconciliation_required",
      error: "Provider contact creation timed out; outcome unknown.",
    };
  }

  if (!providerResponse.ok) {
    const [updated] = await db_
      .update(merchantPayoutRazorpayxContactReservations)
      .set({
        status: "failed",
        errorCode: String(providerResponse.status),
        errorDetail: "Provider contact creation failed. See error code.",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(merchantPayoutRazorpayxContactReservations.id, input.reservationId),
          eq(merchantPayoutRazorpayxContactReservations.restaurantId, input.restaurantId),
          eq(merchantPayoutRazorpayxContactReservations.payoutAccountId, input.payoutAccountId),
          eq(merchantPayoutRazorpayxContactReservations.provider, "razorpayx"),
          eq(merchantPayoutRazorpayxContactReservations.status, "pending")
        )
      )
      .returning({ id: merchantPayoutRazorpayxContactReservations.id });

    return updated
      ? {
          ok: false,
          status: "failed",
          error: `Provider contact creation failed with status ${providerResponse.status}`,
        }
      : {
          ok: false,
          status: "reconciliation_required",
          error: "Provider response received but reservation was concurrently transitioned.",
        };
  }

  let responseText: string;
  try {
    responseText = await providerResponse.text();
  } catch {
    await markReconciliationRequired(
      "provider_body_read_failure",
      "Provider response could not be read; outcome unknown. Manual investigation required."
    );
    return {
      ok: false,
      status: "reconciliation_required",
      error: "Provider response could not be read; outcome unknown.",
    };
  }

  let responseBody: unknown;
  try {
    responseBody = JSON.parse(responseText);
  } catch {
    await markReconciliationRequired(
      "provider_unparseable",
      "Provider returned an unparseable response; outcome unknown. Manual investigation required."
    );
    return {
      ok: false,
      status: "reconciliation_required",
      error: "Provider returned an unparseable response; outcome unknown.",
    };
  }

  const contactId = (responseBody as { id?: string } | null)?.id;
  if (typeof contactId !== "string" || contactId.length === 0) {
    await markReconciliationRequired(
      "provider_no_contact_id",
      "Provider confirmed contact creation but returned no contact ID. Manual investigation required."
    );
    return {
      ok: false,
      status: "reconciliation_required",
      error: "Provider confirmed contact creation but returned no contact ID.",
    };
  }

  let contactIdentityHash: string;
  try {
    const contactIdentityKey = resolveContactIdentityKey();
    if (contactIdentityKey === null) {
      throw new Error("Contact identity key unavailable.");
    }
    contactIdentityHash = computeContactIdentityHash(
      {
        name: input.contact.name,
        email: input.contact.email,
        contact: input.contact.contact,
        type: input.contact.type,
      },
      contactIdentityKey
    );
  } catch {
    await markReconciliationRequired(
      "contact_identity_key_unavailable",
      "Provider created the contact but local identity verification could not complete. Manual reconciliation required.",
      contactId
    );
    return {
      ok: false,
      status: "reconciliation_required",
      error: "Provider created the contact but local identity verification could not complete.",
    };
  }

  try {
    const contactRow = await db_.transaction(async (tx) => {
      const [currentReservation] = await tx
        .select({
          id: merchantPayoutRazorpayxContactReservations.id,
          localRequestId: merchantPayoutRazorpayxContactReservations.localRequestId,
          restaurantId: merchantPayoutRazorpayxContactReservations.restaurantId,
          payoutAccountId: merchantPayoutRazorpayxContactReservations.payoutAccountId,
          provider: merchantPayoutRazorpayxContactReservations.provider,
          status: merchantPayoutRazorpayxContactReservations.status,
        })
        .from(merchantPayoutRazorpayxContactReservations)
        .where(
          and(
            eq(merchantPayoutRazorpayxContactReservations.id, input.reservationId),
            eq(merchantPayoutRazorpayxContactReservations.restaurantId, input.restaurantId),
            eq(merchantPayoutRazorpayxContactReservations.payoutAccountId, input.payoutAccountId),
            eq(merchantPayoutRazorpayxContactReservations.provider, "razorpayx"),
            eq(merchantPayoutRazorpayxContactReservations.status, "pending")
          )
        )
        .limit(1);

      if (!currentReservation) {
        throw new Error("Contact reservation is no longer pending or ownership mismatch.");
      }

      const contactReferenceId = `svrxr_${currentReservation.restaurantId.toString(36)}`;
      const [row] = await tx
        .insert(merchantPayoutRazorpayxContacts)
        .values({
          restaurantId: currentReservation.restaurantId,
          payoutAccountId: currentReservation.payoutAccountId,
          provider: currentReservation.provider,
          localRequestId: currentReservation.localRequestId,
          contactReferenceId,
          contactIdentityHash,
          contactIdentityHashKeyVersion: 1,
          contactId,
          status: "current",
        })
        .returning();

      if (!row) {
        throw new Error("Contact row insert returned no row.");
      }

      await tx.insert(merchantPayoutRazorpayxContactAudit).values({
        contactId: row.id,
        restaurantId: currentReservation.restaurantId,
        previousStatus: null,
        newStatus: "current",
        changedBy: "system",
        reason: "Contact created via RazorpayX API",
        previousValues: {},
        newValues: {
          contactId,
          contactIdentityHash,
          contactReferenceId,
        },
      });

      const [updatedReservation] = await tx
        .update(merchantPayoutRazorpayxContactReservations)
        .set({
          status: "bound",
          providerContactId: contactId,
          providerContactReference: contactId,
          boundAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(merchantPayoutRazorpayxContactReservations.id, input.reservationId),
            eq(merchantPayoutRazorpayxContactReservations.restaurantId, input.restaurantId),
            eq(merchantPayoutRazorpayxContactReservations.payoutAccountId, input.payoutAccountId),
            eq(merchantPayoutRazorpayxContactReservations.provider, "razorpayx"),
            eq(merchantPayoutRazorpayxContactReservations.status, "pending")
          )
        )
        .returning({ id: merchantPayoutRazorpayxContactReservations.id });

      if (!updatedReservation) {
        throw new Error("Contact reservation transition to bound failed.");
      }

      return row;
    });

    return {
      ok: true,
      status: "bound",
      reservationId: input.reservationId,
      contactRowId: contactRow.id,
      providerContactId: contactId,
    };
  } catch {
    await markReconciliationRequired(
      "binding_transaction_failed",
      "Provider created the contact but local binding failed. Manual reconciliation required.",
      contactId
    );
    return {
      ok: false,
      status: "reconciliation_required",
      error: "Provider created the contact but local binding failed. Manual reconciliation required.",
    };
  }
}
/**
 * Create a RazorpayX fund account and bind it to a contact.
 *
 * Flow:
 * 1. Verify restaurantId, payoutAccountId, contactRowId all belong together
 * 2. Load provider contact ID from the verified contact row (never trust caller)
 * 3. Encrypt the destination using the dedicated payout encryption key
 * 4. Create a durable reservation before any provider HTTP request
 * 5. Call RazorpayX POST /v1/fund_accounts
 * 6. On provider success: create fund account row with encrypted_destination,
 *    create audit record, update reservation to 'bound'
 * 7. On provider failure (4xx/5xx): update reservation to 'failed'
 * 8. On timeout/unparseable response: update reservation to 'reconciliation_required'
 *    - Does NOT blindly retry; ambiguous outcomes require manual investigation
 *
 * Requires PAYOUT_ENVELOPE_KEY_V1 to be configured for destination encryption.
 * Never stores raw destination data.
 */
export async function createFundAccountAndBind(input: {
  restaurantId: number;
  payoutAccountId: number;
  contactRowId: number;
  payoutAccountReference: string;
  destinationVersion: number;
  destinationFingerprint: string;
  destinationFingerprintKeyVersion: number;
  accountType: string;
  bankPayoutMode?: string;
  localRequestId: string;
  destination: MerchantPayoutInput;
}, db_: typeof db = db) {
  const PROVIDER = "razorpayx";
  const TIMEOUT_MS = 20_000;
  const ERROR_DETAIL = "Provider fund account creation failed. See error code.";
  const TIMEOUT_DETAIL =
    "Provider fund account creation timed out; outcome unknown. Manual investigation required.";
  const UNPARSEABLE_DETAIL =
    "Provider returned unparseable response; outcome unknown. Manual investigation required.";
  const NO_ID_DETAIL =
    "Provider confirmed fund account creation but returned no fund account ID. Manual investigation required.";

  const [contactRow] = await db_
    .select({
      id: merchantPayoutRazorpayxContacts.id,
      restaurantId: merchantPayoutRazorpayxContacts.restaurantId,
      payoutAccountId: merchantPayoutRazorpayxContacts.payoutAccountId,
      providerContactId: merchantPayoutRazorpayxContacts.contactId,
      status: merchantPayoutRazorpayxContacts.status,
    })
    .from(merchantPayoutRazorpayxContacts)
    .where(eq(merchantPayoutRazorpayxContacts.id, input.contactRowId))
    .limit(1);

  if (!contactRow) {
    return { ok: false, status: "not_found", error: "Contact row not found." };
  }
  if (
    contactRow.restaurantId !== input.restaurantId ||
    contactRow.payoutAccountId !== input.payoutAccountId
  ) {
    return {
      ok: false,
      status: "forbidden",
      error: "Contact row does not belong to the specified restaurant and payout account.",
    };
  }
  if (contactRow.status !== "current") {
    return {
      ok: false,
      status: "conflict",
      error: "Only a current verified contact can receive a fund account.",
    };
  }

  const verifiedProviderContactId = contactRow.providerContactId;
  if (!verifiedProviderContactId) {
    return {
      ok: false,
      status: "failed",
      error: "Contact row has no provider contact ID bound.",
    };
  }

  const accountType = input.accountType;
  const bankPayoutMode = input.bankPayoutMode ?? null;
  if (accountType === "bank_account") {
    if (
      bankPayoutMode !== "IMPS" &&
      bankPayoutMode !== "NEFT" &&
      bankPayoutMode !== "RTGS"
    ) {
      return {
        ok: false,
        status: "configuration_error",
        error: "Bank account payouts require an explicit mode: IMPS, NEFT, or RTGS.",
      };
    }
  } else if (accountType === "vpa") {
    if (bankPayoutMode !== null) {
      return {
        ok: false,
        status: "configuration_error",
        error: "VPA payouts must not have a bank payout mode.",
      };
    }
  } else {
    return {
      ok: false,
      status: "configuration_error",
      error: "Unsupported account type.",
    };
  }

  let sealed: { encrypted: string; keyVersion: number };
  try {
    sealed = sealPayoutDestinationForFundAccount(input.destination);
  } catch {
    return {
      ok: false,
      status: "configuration_error",
      error: "Payout destination encryption key is not configured.",
    };
  }

  let config: ReturnType<typeof requireRazorpayXConfig>;
  let request: ReturnType<typeof buildRazorpayXFundAccountRequest>;
  try {
    config = requireRazorpayXConfig();
    request = buildRazorpayXFundAccountRequest({
      keyId: config.keyId,
      keySecret: config.keySecret,
      contactId: verifiedProviderContactId,
      destination: input.destination,
    });
  } catch {
    return {
      ok: false,
      status: "configuration_error",
      error: "RazorpayX configuration is unavailable or invalid.",
    };
  }

  const requestBodyHash = computeRequestBodyHash(JSON.stringify(request.body));

  const [existing] = await db_
    .select()
    .from(merchantPayoutRazorpayxFundAccountReservations)
    .where(
      and(
        eq(merchantPayoutRazorpayxFundAccountReservations.provider, PROVIDER),
        eq(
          merchantPayoutRazorpayxFundAccountReservations.localRequestId,
          input.localRequestId
        )
      )
    )
    .limit(1);

  if (existing) {
    const sameRequest =
      existing.restaurantId === input.restaurantId &&
      existing.payoutAccountId === input.payoutAccountId &&
      existing.contactRowId === input.contactRowId &&
      existing.providerContactId === verifiedProviderContactId &&
      existing.payoutAccountReference === input.payoutAccountReference &&
      existing.destinationVersion === input.destinationVersion &&
      existing.destinationFingerprint === input.destinationFingerprint &&
      existing.destinationFingerprintKeyVersion === input.destinationFingerprintKeyVersion &&
      existing.accountType === accountType &&
      existing.bankPayoutMode === bankPayoutMode &&
      existing.requestBodyHash === requestBodyHash;

    if (!sameRequest) {
      return {
        ok: false,
        status: "conflict",
        error: "This request ID was already used with different payout details.",
      };
    }

    if (existing.status === "bound" && existing.providerFundAccountId) {
      const [fundAccountRow] = await db_
        .select({ id: merchantPayoutRazorpayxFundAccounts.id })
        .from(merchantPayoutRazorpayxFundAccounts)
        .where(
          eq(
            merchantPayoutRazorpayxFundAccounts.localRequestId,
            input.localRequestId
          )
        )
        .limit(1);

      return {
        ok: true,
        status: "bound",
        reservationId: existing.id,
        fundAccountRowId: fundAccountRow?.id,
        providerFundAccountId: existing.providerFundAccountId,
      };
    }

    return {
      ok: false,
      status: existing.status,
      reservationId: existing.id,
      error: "This request has already been processed or requires investigation. It will not be submitted again.",
    };
  }

  const [activeReservation] = await db_
    .select({ id: merchantPayoutRazorpayxFundAccountReservations.id })
    .from(merchantPayoutRazorpayxFundAccountReservations)
    .where(
      and(
        eq(merchantPayoutRazorpayxFundAccountReservations.provider, PROVIDER),
        eq(
          merchantPayoutRazorpayxFundAccountReservations.restaurantId,
          input.restaurantId
        ),
        eq(
          merchantPayoutRazorpayxFundAccountReservations.payoutAccountId,
          input.payoutAccountId
        ),
        inArray(merchantPayoutRazorpayxFundAccountReservations.status, [
          "pending",
          "reconciliation_required",
        ])
      )
    )
    .limit(1);

  if (activeReservation) {
    return {
      ok: false,
      status: "conflict",
      error: "An existing fund-account request is pending or requires reconciliation.",
    };
  }

  let reservation: typeof merchantPayoutRazorpayxFundAccountReservations.$inferSelect;
  try {
    const [created] = await db_
      .insert(merchantPayoutRazorpayxFundAccountReservations)
      .values({
        restaurantId: input.restaurantId,
        payoutAccountId: input.payoutAccountId,
        contactRowId: input.contactRowId,
        provider: PROVIDER,
        localRequestId: input.localRequestId,
        requestBodyHash,
        providerContactId: verifiedProviderContactId,
        payoutAccountReference: input.payoutAccountReference,
        destinationVersion: input.destinationVersion,
        destinationFingerprint: input.destinationFingerprint,
        destinationFingerprintKeyVersion: input.destinationFingerprintKeyVersion,
        accountType,
        bankPayoutMode,
        encryptedDestination: sealed.encrypted,
        destinationEncryptionKeyVersion: sealed.keyVersion,
        status: "pending",
      })
      .returning();

    if (!created) {
      throw new Error("Reservation insert returned no row.");
    }
    reservation = created;
  } catch (error) {
    const databaseError = error as { code?: string };
    if (databaseError.code !== "23505") {
      throw error;
    }

    const [racedReservation] = await db_
      .select()
      .from(merchantPayoutRazorpayxFundAccountReservations)
      .where(
        and(
          eq(merchantPayoutRazorpayxFundAccountReservations.provider, PROVIDER),
          eq(
            merchantPayoutRazorpayxFundAccountReservations.localRequestId,
            input.localRequestId
          )
        )
      )
      .limit(1);

    if (racedReservation) {
      return {
        ok: false,
        status: "conflict",
        reservationId: racedReservation.id,
        error: "A concurrent request already claimed this request ID. No provider retry was made.",
      };
    }

    return {
      ok: false,
      status: "conflict",
      error: "A concurrent fund-account reservation was created. No provider request was made.",
    };
  }

  const markReconciliationRequired = async (
    errorCode: string,
    errorDetail: string,
    providerFundAccountId?: string
  ) => {
    await db_
      .update(merchantPayoutRazorpayxFundAccountReservations)
      .set({
        status: "reconciliation_required",
        errorCode,
        errorDetail,
        ...(providerFundAccountId ? { providerFundAccountId } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(merchantPayoutRazorpayxFundAccountReservations.id, reservation.id),
          eq(merchantPayoutRazorpayxFundAccountReservations.status, "pending")
        )
      );
  };

  let providerResponse: Response;
  try {
    providerResponse = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: JSON.stringify(request.body),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    await markReconciliationRequired("provider_timeout", TIMEOUT_DETAIL);
    return {
      ok: false,
      status: "reconciliation_required",
      reservationId: reservation.id,
      error: "Provider outcome is unknown. Manual investigation is required; do not retry.",
    };
  }

  let responseText: string;
  try {
    responseText = await providerResponse.text();
  } catch {
    await markReconciliationRequired(
      "provider_body_read_failure",
      UNPARSEABLE_DETAIL
    );
    return {
      ok: false,
      status: "reconciliation_required",
      reservationId: reservation.id,
      error: "Provider response could not be read. Manual investigation is required.",
    };
  }

  if (!providerResponse.ok) {
    await db_
      .update(merchantPayoutRazorpayxFundAccountReservations)
      .set({
        status: "failed",
        errorCode: String(providerResponse.status),
        errorDetail: ERROR_DETAIL,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(merchantPayoutRazorpayxFundAccountReservations.id, reservation.id),
          eq(merchantPayoutRazorpayxFundAccountReservations.status, "pending")
        )
      );

    return {
      ok: false,
      status: "failed",
      reservationId: reservation.id,
      error: `Provider fund account creation failed with status ${providerResponse.status}.`,
    };
  }

  let responseBody: { id?: string };
  try {
    responseBody = JSON.parse(responseText) as { id?: string };
  } catch {
    await markReconciliationRequired("provider_unparseable", UNPARSEABLE_DETAIL);
    return {
      ok: false,
      status: "reconciliation_required",
      reservationId: reservation.id,
      error: "Provider response was unparseable. Manual investigation is required.",
    };
  }

  const providerFundAccountId = responseBody?.id;
  if (!providerFundAccountId || typeof providerFundAccountId !== "string") {
    await markReconciliationRequired(
      "provider_no_fund_account_id",
      NO_ID_DETAIL
    );
    return {
      ok: false,
      status: "reconciliation_required",
      reservationId: reservation.id,
      error: "Provider returned no fund-account ID. Manual investigation is required.",
    };
  }

  try {
    const fundAccountRow = await db_.transaction(async (tx) => {
      const [row] = await tx
        .insert(merchantPayoutRazorpayxFundAccounts)
        .values({
          restaurantId: input.restaurantId,
          payoutAccountId: input.payoutAccountId,
          contactRowId: input.contactRowId,
          provider: PROVIDER,
          providerContactId: verifiedProviderContactId,
          payoutAccountReference: input.payoutAccountReference,
          destinationVersion: input.destinationVersion,
          destinationFingerprint: input.destinationFingerprint,
          destinationFingerprintKeyVersion: input.destinationFingerprintKeyVersion,
          accountType,
          bankPayoutMode,
          fundAccountId: providerFundAccountId,
          localRequestId: input.localRequestId,
          encryptedDestination: reservation.encryptedDestination,
          destinationEncryptionKeyVersion:
            reservation.destinationEncryptionKeyVersion,
          selectionStatus: "pending",
          providerBindingStatus: "bound",
        })
        .returning();

      if (!row) {
        throw new Error("Fund-account insert returned no row.");
      }

      const [updatedReservation] = await tx
        .update(merchantPayoutRazorpayxFundAccountReservations)
        .set({
          status: "bound",
          providerContactId: verifiedProviderContactId,
          providerFundAccountId,
          boundAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(merchantPayoutRazorpayxFundAccountReservations.id, reservation.id),
            eq(merchantPayoutRazorpayxFundAccountReservations.status, "pending")
          )
        )
        .returning();

      if (!updatedReservation) {
        throw new Error("Reservation transition to bound affected no row.");
      }

      await tx.insert(merchantPayoutRazorpayxContactAudit).values({
        contactId: input.contactRowId,
        restaurantId: input.restaurantId,
        previousStatus: "current",
        newStatus: "current",
        changedBy: "system",
        reason: "Fund account created via RazorpayX API",
        previousValues: {},
        newValues: {
          fundAccountId: providerFundAccountId,
          payoutAccountReference: input.payoutAccountReference,
          destinationVersion: input.destinationVersion,
          destinationFingerprint: input.destinationFingerprint,
          accountType,
        },
      });

      return row;
    });

    return {
      ok: true,
      status: "bound",
      reservationId: reservation.id,
      fundAccountRowId: fundAccountRow.id,
      providerFundAccountId,
    };
  } catch {
    const [updated] = await db_
      .update(merchantPayoutRazorpayxFundAccountReservations)
      .set({
        status: "reconciliation_required",
        providerFundAccountId,
        errorCode: "binding_transaction_failed",
        errorDetail:
          "Transaction failed after provider confirmed fund account creation. Manual reconciliation required.",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(merchantPayoutRazorpayxFundAccountReservations.id, reservation.id),
          eq(merchantPayoutRazorpayxFundAccountReservations.status, "pending")
        )
      )
      .returning();

    return {
      ok: false,
      status: "reconciliation_required",
      reservationId: reservation.id,
      error: updated
        ? "Provider created the fund account, but local binding failed. Manual reconciliation is required."
        : "Local binding failed and the reservation was already transitioned. Manual reconciliation is required.",
    };
  }
}

/**
 * Select a RazorpayX fund account as the restaurant's current payout destination.
 *
 * All selection changes run inside one transaction. The restaurant row is
 * locked first, then the requested fund-account row and any existing current
 * fund account are updated atomically. The previous current fund account is
 * marked replaced and the requested fund account is promoted to current, with
 * append-only audit entries for each changed row.
 *
 * Does not call RazorpayX or any external provider.
 */
export async function selectRazorpayXFundAccount(input: {
  restaurantId: number;
  fundAccountRowId: number;
  actor: string;
  reason: string;
}, database: typeof db = db): Promise<{
  fundAccountRowId: number;
  providerFundAccountId: string;
}> {
  const { restaurantId, fundAccountRowId, actor, reason } = input;

  if (!Number.isSafeInteger(restaurantId) || restaurantId <= 0) {
    throw new Error("restaurantId must be a positive integer.");
  }
  if (!Number.isSafeInteger(fundAccountRowId) || fundAccountRowId <= 0) {
    throw new Error("fundAccountRowId must be a positive integer.");
  }
  if (typeof actor !== "string" || actor.trim().length === 0) {
    throw new Error("actor is required.");
  }
  if (typeof reason !== "string" || reason.trim().length === 0) {
    throw new Error("reason is required.");
  }

  return database.transaction(async (tx) => {
    const now = new Date();

    // Lock the restaurant row first to serialize selection changes per restaurant.
    const [restaurant] = await tx
      .select({ id: restaurants.id })
      .from(restaurants)
      .where(eq(restaurants.id, restaurantId))
      .limit(1)
      .for("update");

    if (!restaurant) {
      throw new Error(`Restaurant ${restaurantId} not found.`);
    }

    // Load and lock the requested fund-account row.
    const [requested] = await tx
      .select({
        id: merchantPayoutRazorpayxFundAccounts.id,
        contactRowId: merchantPayoutRazorpayxFundAccounts.contactRowId,
        selectionStatus: merchantPayoutRazorpayxFundAccounts.selectionStatus,
        providerBindingStatus: merchantPayoutRazorpayxFundAccounts.providerBindingStatus,
        fundAccountId: merchantPayoutRazorpayxFundAccounts.fundAccountId,
      })
      .from(merchantPayoutRazorpayxFundAccounts)
      .where(
        and(
          eq(merchantPayoutRazorpayxFundAccounts.id, fundAccountRowId),
          eq(merchantPayoutRazorpayxFundAccounts.restaurantId, restaurantId),
          eq(merchantPayoutRazorpayxFundAccounts.provider, "razorpayx")
        )
      )
      .limit(1)
      .for("update");

    if (!requested) {
      throw new Error(
        `Fund account ${fundAccountRowId} not found for restaurant ${restaurantId}.`
      );
    }

    // Validate provider binding before any idempotent return so the fund-account
    // ID is known to be present and non-empty.
    if (
      requested.providerBindingStatus !== "bound" ||
      !requested.fundAccountId
    ) {
      throw new Error(
        `Fund account ${fundAccountRowId} is not bound to a provider fund account (binding=${requested.providerBindingStatus}).`
      );
    }

    // Idempotent: already current -> return without writes or audit rows.
    if (requested.selectionStatus === "current") {
      return {
        fundAccountRowId: requested.id,
        providerFundAccountId: requested.fundAccountId,
      };
    }

    // Only a pending fund account can be selected. Reject failed,
    // reconciliation-required, and replaced rows.
    if (requested.selectionStatus !== "pending") {
      throw new Error(
        `Fund account ${fundAccountRowId} is not selectable (status=${requested.selectionStatus}).`
      );
    }

    // Load the restaurant's existing current RazorpayX fund account.
    const [existingCurrent] = await tx
      .select({
        id: merchantPayoutRazorpayxFundAccounts.id,
        contactRowId: merchantPayoutRazorpayxFundAccounts.contactRowId,
        fundAccountId: merchantPayoutRazorpayxFundAccounts.fundAccountId,
      })
      .from(merchantPayoutRazorpayxFundAccounts)
      .where(
        and(
          eq(merchantPayoutRazorpayxFundAccounts.restaurantId, restaurantId),
          eq(merchantPayoutRazorpayxFundAccounts.provider, "razorpayx"),
          eq(merchantPayoutRazorpayxFundAccounts.selectionStatus, "current")
        )
      )
      .limit(1)
      .for("update");

    const insertAudit = (
      contactId: number,
      previousStatus: string | null,
      newStatus: "superseded" | "current",
      previousValues: Record<string, unknown>,
      newValues: Record<string, unknown>
    ): Promise<unknown> => {
      return tx.insert(merchantPayoutRazorpayxContactAudit).values({
        contactId,
        restaurantId,
        previousStatus,
        newStatus,
        changedBy: actor,
        reason,
        previousValues,
        newValues,
      });
    };

    // Retire the existing current fund account, if any and different from the
    // requested row.
    if (existingCurrent && existingCurrent.id !== requested.id) {
      await tx
        .update(merchantPayoutRazorpayxFundAccounts)
        .set({
          selectionStatus: "replaced",
          replacedAt: now,
          updatedAt: now,
        })
        .where(eq(merchantPayoutRazorpayxFundAccounts.id, existingCurrent.id));

      await insertAudit(
        existingCurrent.contactRowId,
        "current",
        "superseded",
        {
          selectionStatus: "current",
          fundAccountRowId: existingCurrent.id,
          providerFundAccountId: existingCurrent.fundAccountId,
        },
        {
          selectionStatus: "replaced",
          fundAccountRowId: existingCurrent.id,
          providerFundAccountId: existingCurrent.fundAccountId,
          actor,
          reason,
        }
      );
    }

    // Promote the requested fund account to current.
    await tx
      .update(merchantPayoutRazorpayxFundAccounts)
      .set({
        selectionStatus: "current",
        madeCurrentAt: now,
        updatedAt: now,
      })
      .where(eq(merchantPayoutRazorpayxFundAccounts.id, requested.id));

    await insertAudit(
      requested.contactRowId,
      "pending",
      "current",
      {
        selectionStatus: "pending",
        fundAccountRowId: requested.id,
        providerFundAccountId: requested.fundAccountId,
      },
      {
        selectionStatus: "current",
        fundAccountRowId: requested.id,
        providerFundAccountId: requested.fundAccountId,
        actor,
        reason,
      }
    );

    return {
      fundAccountRowId: requested.id,
      providerFundAccountId: requested.fundAccountId!,
    };
  });
}

/**
 * Record reconciliation evidence for a RazorpayX contact or fund-account
 * reservation. Records an append-only evidence row; the reservation remains
 * in reconciliation_required status and is otherwise unmodified.
 *
 * Does not call RazorpayX or any external provider.
 */
export async function recordRazorpayXReconciliationEvidence(input: {
  restaurantId: number;
  contactReservationId?: number | null;
  fundAccountReservationId?: number | null;
  actor: string;
  evidenceNote: string;
  evidenceReference?: string | null;
}, database: typeof db = db): Promise<{
  evidenceRowId: number;
}> {
  const { restaurantId, contactReservationId, fundAccountReservationId, actor, evidenceNote, evidenceReference } = input;

  if (!Number.isSafeInteger(restaurantId) || restaurantId <= 0) {
    throw new Error("restaurantId must be a positive integer.");
  }

  const hasContact = contactReservationId !== undefined && contactReservationId !== null;
  const hasFundAccount = fundAccountReservationId !== undefined && fundAccountReservationId !== null;

  if (!hasContact && !hasFundAccount) {
    throw new Error("contactReservationId or fundAccountReservationId is required.");
  }
  if (hasContact && hasFundAccount) {
    throw new Error("Only one of contactReservationId or fundAccountReservationId may be provided.");
  }

  if (hasContact && (!Number.isSafeInteger(contactReservationId) || contactReservationId <= 0)) {
    throw new Error("contactReservationId must be a positive integer.");
  }
  if (hasFundAccount && (!Number.isSafeInteger(fundAccountReservationId) || fundAccountReservationId <= 0)) {
    throw new Error("fundAccountReservationId must be a positive integer.");
  }

  if (typeof actor !== "string" || actor.trim().length === 0) {
    throw new Error("actor is required.");
  }

  if (typeof evidenceNote !== "string" || evidenceNote.trim().length === 0) {
    throw new Error("evidenceNote is required.");
  }

  if (evidenceReference !== undefined && evidenceReference !== null) {
    if (typeof evidenceReference !== "string") {
      throw new Error("evidenceReference must be a string.");
    }
    const trimmedRef = evidenceReference.trim();
    if (trimmedRef.length === 0) {
      throw new Error("evidenceReference must not be empty.");
    }
    if (trimmedRef.length > 200) {
      throw new Error("evidenceReference must not exceed 200 characters.");
    }
  }

  return database.transaction(async (tx) => {
    const now = new Date();

    // Lock the restaurant row first to serialize evidence recording per restaurant.
    const [restaurant] = await tx
      .select({ id: restaurants.id })
      .from(restaurants)
      .where(eq(restaurants.id, restaurantId))
      .limit(1)
      .for("update");

    if (!restaurant) {
      throw new Error(`Restaurant ${restaurantId} not found.`);
    }

    if (hasContact) {
      const [reservation] = await tx
        .select({
          id: merchantPayoutRazorpayxContactReservations.id,
          restaurantId: merchantPayoutRazorpayxContactReservations.restaurantId,
          provider: merchantPayoutRazorpayxContactReservations.provider,
          status: merchantPayoutRazorpayxContactReservations.status,
        })
        .from(merchantPayoutRazorpayxContactReservations)
        .where(
          and(
            eq(merchantPayoutRazorpayxContactReservations.id, contactReservationId!),
            eq(merchantPayoutRazorpayxContactReservations.restaurantId, restaurantId),
            eq(merchantPayoutRazorpayxContactReservations.provider, "razorpayx")
          )
        )
        .limit(1)
        .for("update");

      if (!reservation) {
        throw new Error(
          `Contact reservation ${contactReservationId} not found for restaurant ${restaurantId}.`
        );
      }

      if (reservation.provider !== "razorpayx") {
        throw new Error(
          `Contact reservation ${contactReservationId} is not a RazorpayX reservation.`
        );
      }

      if (reservation.status !== "reconciliation_required") {
        throw new Error(
          `Contact reservation ${contactReservationId} is not in reconciliation_required status (status=${reservation.status}).`
        );
      }
    } else {
      const [reservation] = await tx
        .select({
          id: merchantPayoutRazorpayxFundAccountReservations.id,
          restaurantId: merchantPayoutRazorpayxFundAccountReservations.restaurantId,
          provider: merchantPayoutRazorpayxFundAccountReservations.provider,
          status: merchantPayoutRazorpayxFundAccountReservations.status,
        })
        .from(merchantPayoutRazorpayxFundAccountReservations)
        .where(
          and(
            eq(merchantPayoutRazorpayxFundAccountReservations.id, fundAccountReservationId!),
            eq(merchantPayoutRazorpayxFundAccountReservations.restaurantId, restaurantId),
            eq(merchantPayoutRazorpayxFundAccountReservations.provider, "razorpayx")
          )
        )
        .limit(1)
        .for("update");

      if (!reservation) {
        throw new Error(
          `Fund account reservation ${fundAccountReservationId} not found for restaurant ${restaurantId}.`
        );
      }

      if (reservation.provider !== "razorpayx") {
        throw new Error(
          `Fund account reservation ${fundAccountReservationId} is not a RazorpayX reservation.`
        );
      }

      if (reservation.status !== "reconciliation_required") {
        throw new Error(
          `Fund account reservation ${fundAccountReservationId} is not in reconciliation_required status (status=${reservation.status}).`
        );
      }
    }

    const [evidenceRow] = await tx
      .insert(merchantPayoutRazorpayxReconciliationEvidence)
      .values({
        restaurantId,
        contactReservationId: contactReservationId ?? null,
        fundAccountReservationId: fundAccountReservationId ?? null,
        eventType: "evidence_added",
        recordedBy: actor.trim(),
        evidenceNote: evidenceNote.trim(),
        evidenceReference: evidenceReference?.trim() ?? null,
        createdAt: now,
      })
      .returning();

    if (!evidenceRow) {
      throw new Error("Evidence row insert returned no row.");
    }

    return {
      evidenceRowId: evidenceRow.id,
    };
  });
}
