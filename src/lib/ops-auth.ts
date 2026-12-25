import "server-only";
import { timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { emitSecurityEvent } from "@/lib/security/security-events";
import { verifyOwnerKey } from "@/lib/security/restaurant-auth";

/**
 * Shared guard for the privileged operations surface: partner onboarding codes,
 * the POS delivery drain and the payment reconciliation trigger.
 *
 * One place, because it used to be five copy-pasted inline comparisons that
 * disagreed about failure. Three properties matter:
 *
 *   - Constant-time. A plain `!==` on a bearer secret leaks its prefix through
 *     response timing, so this compares digests like order-token.ts does.
 *   - Fail-closed in production. An unset `POS_DELIVERY_OPS_TOKEN` means the
 *     ops endpoints are open, which is convenient for `npm run dev` and
 *     catastrophic on a deployed host: anyone could mint onboarding codes or
 *     trigger drains. In production a missing token denies everything instead.
 *   - Header-only. Credentials ride headers, never a query string, which would
 *     leak into logs, proxies and browser history.
 *
 * Two credentials are accepted:
 *   1. `x-ops-token` — the legacy `POS_DELIVERY_OPS_TOKEN` bearer token.
 *   2. `x-owner-key` + `x-restaurant-id` — an owner key verified against the
 *     restaurant's stored key hash, scoping the call to that restaurant.
 */

export const OPS_TOKEN_HEADER = "x-ops-token";
export const OWNER_KEY_HEADER = "x-owner-key";
export const RESTAURANT_ID_HEADER = "x-restaurant-id";

/** The configured ops token, or "" when unset. */
export function configuredOpsToken(): string {
  return (process.env.POS_DELIVERY_OPS_TOKEN ?? "").trim();
}

/** True when the ops surface is open (no token configured and not production). */
export function opsTokenOptional(): boolean {
  return configuredOpsToken() === "" && process.env.NODE_ENV !== "production";
}

function constantTimeEquals(a: string, b: string): boolean {
  const expected = Buffer.from(a);
  const actual = Buffer.from(b);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * Returns a 401 `Response` when the caller is not authorized, or `null` when
 * the request may proceed. Accepts either the ops token or a valid owner key
 * for the given restaurant. Production without a configured token always denies.
 */
export async function requireOpsToken(req: NextRequest): Promise<Response | null> {
  const expected = configuredOpsToken();

  // Try ops token first
  if (expected) {
    const provided = (req.headers.get(OPS_TOKEN_HEADER) ?? "").trim();
    if (provided && constantTimeEquals(provided, expected)) {
      emitSecurityEvent("admin_login", { outcome: "success" });
      return null;
    }
  } else if (opsTokenOptional()) {
    // Development's open surface: authorized, but only because nothing is
    // configured.
    emitSecurityEvent("admin_login", { outcome: "success", reason: "open_surface" });
    return null;
  }

  // Try owner key + restaurant ID
  const ownerKey = (req.headers.get(OWNER_KEY_HEADER) ?? "").trim();
  const restaurantIdStr = (req.headers.get(RESTAURANT_ID_HEADER) ?? "").trim();
  if (ownerKey && restaurantIdStr) {
    const restaurantId = Number(restaurantIdStr);
    if (Number.isInteger(restaurantId) && restaurantId > 0) {
      const ok = await verifyOwnerKey(restaurantId, ownerKey);
      if (ok) {
        emitSecurityEvent("admin_login", { outcome: "success", reason: "owner_key" });
        return null;
      }
    }
  }

  // Failure handling
  if (expected) {
    emitSecurityEvent("admin_login", { outcome: "failure", reason: "token_mismatch" });
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  emitSecurityEvent("admin_login", { outcome: "failure", reason: "not_configured" });
  return Response.json(
    {
      ok: false,
      error: "Ops access is not configured on this deployment",
      code: "OPS_TOKEN_UNAVAILABLE",
    },
    { status: 503 },
  );
}


export type MerchantPayoutOpsPrincipal =
  | { kind: "ops-token" }
  | { kind: "owner-key"; restaurantId: number };

export function merchantPayoutOpsActor(principal: MerchantPayoutOpsPrincipal): string {
  return principal.kind === "owner-key"
    ? `owner-key:${principal.restaurantId}`
    : "ops-token";
}

/**
 * Payout-specific Ops authentication that preserves the identity and scope
 * of owner-key callers. Existing Ops routes continue using requireOpsToken.
 */
export async function authenticateMerchantPayoutOps(
  req: NextRequest,
): Promise<MerchantPayoutOpsPrincipal | Response> {
  const expected = configuredOpsToken();

  if (expected) {
    const provided = (req.headers.get(OPS_TOKEN_HEADER) ?? "").trim();
    if (provided && constantTimeEquals(provided, expected)) {
      emitSecurityEvent("admin_login", { outcome: "success" });
      return { kind: "ops-token" };
    }
  } else if (opsTokenOptional()) {
    emitSecurityEvent("admin_login", { outcome: "success", reason: "open_surface" });
    return { kind: "ops-token" };
  }

  const ownerKey = (req.headers.get(OWNER_KEY_HEADER) ?? "").trim();
  const restaurantIdStr = (req.headers.get(RESTAURANT_ID_HEADER) ?? "").trim();
  if (ownerKey && restaurantIdStr) {
    const restaurantId = Number(restaurantIdStr);
    if (Number.isInteger(restaurantId) && restaurantId > 0) {
      const ok = await verifyOwnerKey(restaurantId, ownerKey);
      if (ok) {
        emitSecurityEvent("admin_login", { outcome: "success", reason: "owner_key" });
        return { kind: "owner-key", restaurantId };
      }
    }
  }

  if (expected) {
    emitSecurityEvent("admin_login", { outcome: "failure", reason: "token_mismatch" });
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  emitSecurityEvent("admin_login", { outcome: "failure", reason: "not_configured" });
  return Response.json(
    {
      ok: false,
      error: "Ops access is not configured on this deployment",
      code: "OPS_TOKEN_UNAVAILABLE",
    },
    { status: 503 },
  );
}