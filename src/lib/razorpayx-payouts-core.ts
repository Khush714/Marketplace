/**
 * Pure RazorpayX (India) payout request builders.
 *
 * No server-only imports, no network, no DB. This module only describes the
 * documented Indian RazorpayX API contract for:
 *   - POST /v1/contacts
 *   - POST /v1/fund_accounts (bank_account or vpa)
 *
 * It intentionally does NOT model Malaysia-specific composite payout fields.
 * Real destination data must be supplied by a server-only caller that resolved
 * and decrypted it; this module never reads env, storage, or the network.
 */

import type { MerchantPayoutInput } from "./merchant-compliance";

export const RAZORPAYX_API_BASE = "https://api.razorpay.com/v1";
const RAZORPAYX_API_ORIGIN = "https://api.razorpay.com";

export type RazorpayXContactInput = {
  name: string;
  email?: string | null;
  contact?: string | null;
  type: "vendor" | "customer" | "employee" | "self";
  referenceId?: string | null;
  notes?: Record<string, string>;
};

export type RazorpayXRequest<TBody extends Record<string, unknown>> = {
  method: "POST";
  url: string;
  headers: Record<string, string>;
  body: TBody;
};

export type RazorpayXContactCreateBody = {
  name: string;
  email?: string;
  contact?: string;
  type: RazorpayXContactInput["type"];
  reference_id?: string;
  notes?: Record<string, string>;
};

export type RazorpayXBankFundAccountBody = {
  contact_id: string;
  account_type: "bank_account";
  bank_account: {
    name: string;
    ifsc: string;
    account_number: string;
  };
};

export type RazorpayXVpaFundAccountBody = {
  contact_id: string;
  account_type: "vpa";
  vpa: { address: string };
};

export type RazorpayXConfig = {
  keyId: string;
  keySecret: string;
  accountNumber: string;
  webhookSecret: string | null;
  baseUrl: string;
};

export class RazorpayXContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RazorpayXContractError";
  }
}

export class RazorpayXConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RazorpayXConfigError";
  }
}

function cleanString(value: unknown, label: string, max: number): string {
  if (typeof value !== "string") throw new RazorpayXContractError(`${label} is required.`);
  const trimmed = value.trim();
  if (!trimmed) throw new RazorpayXContractError(`${label} is required.`);
  if (trimmed.length > max) throw new RazorpayXContractError(`${label} is too long.`);
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    throw new RazorpayXContractError(`${label} contains control characters.`);
  }
  return trimmed;
}

function optionalString(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new RazorpayXContractError("Invalid optional string value.");
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > max) throw new RazorpayXContractError("Optional string value is too long.");
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    throw new RazorpayXContractError("Optional string value contains control characters.");
  }
  return trimmed;
}

function assertSafeReference(value: string, label: string, min = 1, max = 64): string {
  if (value.length < min || value.length > max || !/^[A-Za-z0-9 _-]+$/.test(value)) {
    throw new RazorpayXContractError(
      `${label} must be ${min}-${max} characters and contain only letters, digits, spaces, hyphens, or underscores.`,
    );
  }
  return value;
}

function readEnv(env: Record<string, string | undefined>, name: string): string {
  return (env[name] ?? "").trim();
}

function assertRazorpayXBaseUrl(value: string): string {
  const trimmed = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new RazorpayXConfigError("RazorpayX API base URL is invalid.");
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.hostname !== "api.razorpay.com" ||
    parsed.port ||
    parsed.pathname !== "/v1" ||
    parsed.search ||
    parsed.hash ||
    trimmed !== RAZORPAYX_API_BASE
  ) {
    throw new RazorpayXConfigError("RazorpayX API base URL must be the official https://api.razorpay.com/v1 endpoint.");
  }
  return RAZORPAYX_API_BASE;
}

export function readRazorpayXConfig(env: Record<string, string | undefined>): RazorpayXConfig | null {
  const keyId = readEnv(env, "RAZORPAYX_KEY_ID");
  const keySecret = readEnv(env, "RAZORPAYX_KEY_SECRET");
  const accountNumber = readEnv(env, "RAZORPAYX_ACCOUNT_NUMBER");
  const webhookSecret = readEnv(env, "RAZORPAYX_WEBHOOK_SECRET") || null;
  const configuredBaseUrl = readEnv(env, "RAZORPAYX_API_BASE");
  const baseUrl = configuredBaseUrl ? assertRazorpayXBaseUrl(configuredBaseUrl) : RAZORPAYX_API_BASE;

  if (!keyId && !keySecret && !accountNumber && !webhookSecret && !configuredBaseUrl) return null;
  if (!keyId || !keySecret || !accountNumber) {
    throw new RazorpayXConfigError(
      "RazorpayX is partially configured. RAZORPAYX_KEY_ID, RAZORPAYX_KEY_SECRET, and RAZORPAYX_ACCOUNT_NUMBER are required.",
    );
  }

  return {
    keyId,
    keySecret,
    accountNumber,
    webhookSecret,
    baseUrl,
  };
}

export function buildRazorpayXAuthHeader(keyId: string, keySecret: string): string {
  const id = cleanString(keyId, "RazorpayX key id", 200);
  const secret = cleanString(keySecret, "RazorpayX key secret", 200);
  return `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
}

export type RazorpayXBankPayoutMode = "IMPS" | "NEFT" | "RTGS";

export function assertPayoutModeForDestination(
  destination: MerchantPayoutInput,
  mode: unknown,
): RazorpayXBankPayoutMode | "UPI" {
  if (destination.method === "bank") {
    if (mode !== "IMPS" && mode !== "NEFT" && mode !== "RTGS") {
      throw new RazorpayXContractError("Bank payout requires an explicit mode: IMPS, NEFT, or RTGS.");
    }
    return mode;
  }

  if (mode !== "UPI") {
    throw new RazorpayXContractError("UPI destination requires payout mode UPI.");
  }
  return "UPI";
}
export function buildRazorpayXContactRequest(input: {
  keyId: string;
  keySecret: string;
  contact: RazorpayXContactInput;
}): RazorpayXRequest<RazorpayXContactCreateBody> {
  const name = cleanString(input.contact.name, "Contact name", 50);
  const type = input.contact.type;
  if (!["vendor", "customer", "employee", "self"].includes(type)) {
    throw new RazorpayXContractError("Contact type is invalid.");
  }
  const body: RazorpayXContactCreateBody = { name, type };
  const email = optionalString(input.contact.email, 255);
  const contact = optionalString(input.contact.contact, 20);
  const reference_id = optionalString(input.contact.referenceId, 40);
  if (email) body.email = email;
  if (contact) body.contact = contact;
  if (reference_id) body.reference_id = reference_id;
  if (input.contact.notes && Object.keys(input.contact.notes).length > 0) {
    body.notes = Object.fromEntries(
      Object.entries(input.contact.notes).slice(0, 15).map(([k, v]) => [
        cleanString(k, "Note key", 64),
        cleanString(v, "Note value", 256),
      ]),
    );
  }

  return {
    method: "POST",
    url: `${RAZORPAYX_API_BASE}/contacts`,
    headers: {
      Authorization: buildRazorpayXAuthHeader(input.keyId, input.keySecret),
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body,
  };
}

export function buildRazorpayXFundAccountRequest(input: {
  keyId: string;
  keySecret: string;
  contactId: string;
  destination: MerchantPayoutInput;
}): RazorpayXRequest<RazorpayXBankFundAccountBody | RazorpayXVpaFundAccountBody> {
  const contactId = cleanString(input.contactId, "contact_id", 64);
  if (!contactId.startsWith("cont_")) {
    throw new RazorpayXContractError("contact_id must be a RazorpayX contact id.");
  }

  if (input.destination.method === "bank") {
    const body: RazorpayXBankFundAccountBody = {
      contact_id: contactId,
      account_type: "bank_account",
      bank_account: {
        name: cleanString(input.destination.accountHolderName, "Account holder name", 120),
        ifsc: cleanString(input.destination.ifsc, "IFSC", 11).toUpperCase(),
        account_number: cleanString(input.destination.accountNumber, "Account number", 35),
      },
    };
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(body.bank_account.ifsc)) {
      throw new RazorpayXContractError("IFSC is invalid.");
    }
    if (!/^[A-Za-z0-9]{5,35}$/.test(body.bank_account.account_number)) {
      throw new RazorpayXContractError("Account number is invalid.");
    }
    return {
      method: "POST",
      url: `${RAZORPAYX_API_BASE}/fund_accounts`,
      headers: {
        Authorization: buildRazorpayXAuthHeader(input.keyId, input.keySecret),
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body,
    };
  }

  const address = cleanString(input.destination.upiId, "VPA address", 100);
  if (!/^[A-Za-z0-9.\-_]{2,}@[A-Za-z]{2,}$/.test(address)) {
    throw new RazorpayXContractError("VPA address is invalid.");
  }
  const body: RazorpayXVpaFundAccountBody = {
    contact_id: contactId,
    account_type: "vpa",
    vpa: { address },
  };
  return {
    method: "POST",
    url: `${RAZORPAYX_API_BASE}/fund_accounts`,
    headers: {
      Authorization: buildRazorpayXAuthHeader(input.keyId, input.keySecret),
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body,
  };
}
