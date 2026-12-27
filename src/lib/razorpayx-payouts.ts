import "server-only";

import type { MerchantPayoutInput } from "@/lib/merchant-compliance";
import {
  RAZORPAYX_API_BASE,
  buildRazorpayXContactRequest,
  buildRazorpayXFundAccountRequest,
  readRazorpayXConfig as readRazorpayXConfigCore,
  type RazorpayXConfig,
  type RazorpayXContactInput,
  type RazorpayXRequest,
} from "@/lib/razorpayx-payouts-core";

export type { RazorpayXConfig } from "@/lib/razorpayx-payouts-core";
export { RazorpayXConfigError } from "@/lib/razorpayx-payouts-core";

export function readRazorpayXConfig(env: NodeJS.ProcessEnv = process.env): RazorpayXConfig | null {
  return readRazorpayXConfigCore(env as Record<string, string | undefined>);
}

export function requireRazorpayXConfig(env: NodeJS.ProcessEnv = process.env): RazorpayXConfig {
  const config = readRazorpayXConfig(env);
  if (!config) {
    throw new Error("RazorpayX is not configured.");
  }
  return config;
}

/** Builds documented India RazorpayX contact create request. No network call. */
export function createRazorpayXContactRequest(input: {
  config: RazorpayXConfig;
  contact: RazorpayXContactInput;
}): RazorpayXRequest<Record<string, unknown>> {
  return buildRazorpayXContactRequest({
    keyId: input.config.keyId,
    keySecret: input.config.keySecret,
    contact: input.contact,
  });
}

/**
 * Builds documented India RazorpayX fund-account create request.
 * Destination must already be resolved server-side; never from browser input.
 * No network call.
 */
export function createRazorpayXFundAccountRequest(input: {
  config: RazorpayXConfig;
  contactId: string;
  destination: MerchantPayoutInput;
}): RazorpayXRequest<Record<string, unknown>> {
  return buildRazorpayXFundAccountRequest({
    keyId: input.config.keyId,
    keySecret: input.config.keySecret,
    contactId: input.contactId,
    destination: input.destination,
  });
}

export { RAZORPAYX_API_BASE };