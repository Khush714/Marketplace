/**
 * Restaurant Partner Agreement — pure, dependency-free core.
 *
 * Owns the visible state machine and the blocker computation. No DB, no
 * server-only, no network. The server wiring lives beside it.
 */

/** Visible agreement execution states. */
export type AgreementStatus = "unsigned" | "reviewed" | "signed" | "activated";

/** Valid transitions. A restaurant may only move forward one step at a time. */
export function agreementTransitions(status: AgreementStatus): AgreementStatus[] {
  switch (status) {
    case "unsigned":
      return ["reviewed"];
    case "reviewed":
      return ["signed"];
    case "signed":
      return ["activated"];
    case "activated":
      return [];
  }
}

/**
 * The visible blocker reported to the restaurant, in stable priority order.
 * Mirrors the checkout blocker pattern: the pure core owns what blocks the
 * restaurant; the page sends only customer selections and lets the server
 * recompute everything money-related.
 */
export type AgreementBlocker =
  | "identity"
  | "commercial"
  | "signature"
  | "activation"
  | null;

export interface AgreementBlockerInput {
  status: AgreementStatus;
  contractingParty: string | null;
  pan: string | null;
  gstin: string | null;
  bankAccountNumber: string | null;
  bankIfsc: string | null;
  signedPdfUrl: string | null;
  esignProvider: string | null;
}

export function agreementBlocker(input: AgreementBlockerInput): AgreementBlocker {
  const {
    status,
    contractingParty,
    pan,
    gstin,
    bankAccountNumber,
    bankIfsc,
    signedPdfUrl,
    esignProvider,
  } = input;

  // Identity details must be complete before an agreement can be generated.
  if (!contractingParty || !contractingParty.trim()) return "identity";
  if (!pan || !pan.trim()) return "identity";
  if (!bankAccountNumber || !bankAccountNumber.trim()) return "identity";
  if (!bankIfsc || !bankIfsc.trim()) return "identity";

  // Commercial terms (GSTIN / FSSAI) must be captured before signing.
  if (status === "unsigned" || status === "reviewed") {
    if (!gstin || !gstin.trim()) return "commercial";
  }

  // Signature step: a signed PDF must exist and be eSigned.
  if (status === "reviewed" || status === "signed") {
    if (!signedPdfUrl || !signedPdfUrl.trim()) return "signature";
    if (!esignProvider || esignProvider === "stub") return "signature";
  }

  // Activation: marketplace side activates after signature is verified.
  if (status === "signed") return "activation";

  return null;
}

/** Human-readable blocker messages for the restaurant UI. */
export function agreementBlockerMessage(blocker: AgreementBlocker): string | null {
  switch (blocker) {
    case "identity":
      return "Please complete your identity and bank details before reviewing the agreement.";
    case "commercial":
      return "Please provide your GSTIN and commercial details before signing.";
    case "signature":
      return "Please review and digitally sign the agreement to continue.";
    case "activation":
      return "Your agreement is signed. We’re activating your merchant account.";
    case null:
      return null;
  }
}

/**
 * Agreement terms text. These are the applicable commercial terms that render
 * into the generated PDF. The contracting party must be a real legal person or
 * business — never present an unregistered operating company as incorporated.
 */
export interface AgreementTerms {
  contractingParty: string;
  pan: string;
  gstin?: string | null;
  fssaiLicense?: string | null;
  bankAccountNumber: string;
  bankIfsc: string;
  locality: string;
  commissionRateBps: number;
  settlementCycle: string;
  effectiveFrom: string;
}

export function agreementTermsText(t: AgreementTerms): string {
  const gstinLine = t.gstin ? `GSTIN: ${t.gstin}` : "GSTIN: Not applicable";
  const fssaiLine = t.fssaiLicense ? `FSSAI License: ${t.fssaiLicense}` : "FSSAI License: Not applicable";

  return `
SAVOUR RESTAURANT PARTNER AGREEMENT
====================================

This Restaurant Partner Agreement (the "Agreement") is entered into between
Savour (the "Marketplace") and ${t.contractingParty} (the "Restaurant Partner",
together the "Parties"), effective ${t.effectiveFrom}.

1. PARTIES
----------
Marketplace: Savour (operating legal entity as identified on execution)
Restaurant Partner: ${t.contractingParty}
PAN: ${t.pan}
${gstinLine}
${fssaiLine}
Bank Account: ${t.bankAccountNumber} (${t.bankIfsc})
Locality: ${t.locality}

2. SCOPE
--------
The Restaurant Partner operates a kitchen listed on the Savour marketplace.
The Marketplace provides order discovery, payment collection and settlement
services. Fulfilment remains with the Restaurant Partner or its connected POS.

3. COMMERCIAL TERMS
-------------------
Commission rate: ${(t.commissionRateBps / 100).toFixed(2)}% of order value.
Settlement cycle: ${t.settlementCycle}.
Payments are settled to the bank account above, net of commission and taxes.

4. DIGITAL EXECUTION
--------------------
This Agreement is executed electronically under the Information Technology Act,
2000 (Section 10A) using a Controller of Certifying Authorities-compliant
electronic signature. Digital execution has the same legal effect as a
wet-ink signature.

5. STAMP DUTY
-------------
Digital execution does not automatically exempt this Agreement from stamp duty.
Applicable stamp duty (including under the Gujarat Stamp Act, which treats
electronic records as instruments) must be assessed and paid as required by
law.

6. TERMINATION
--------------
Either Party may terminate this Agreement with written notice. Upon
termination, the Restaurant Partner's listing is hidden from customers.

7. GOVERNING LAW
----------------
This Agreement is governed by the laws of India.

By signing below, the Restaurant Partner accepts all terms.

Executed digitally on ${t.effectiveFrom}.
`;
}

/** Validate PAN format (basic: 10 chars, 5 alpha + 4 digit + 1 alpha). */
export function validatePan(pan: string): boolean {
  return /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(pan.trim());
}

/** Validate IFSC format (11 chars: 4 alpha + 0 + 6 alphanumeric). */
export function validateIfsc(ifsc: string): boolean {
  return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc.trim());
}

/** Mask mobile to last 4 digits only (privacy). */
export function maskMobile(mobile: string): string {
  const digits = mobile.replace(/\D/g, "");
  if (digits.length < 4) return "****";
  return `****${digits.slice(-4)}`;
}
