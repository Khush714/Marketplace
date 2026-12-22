/**
 * Rider admin session policy, as pure functions.
 *
 * The Marketplace owner-key session and the Rider admin session are separate:
 * this one is minted only after the Rider backend verifies an active Rider
 * SUPER_ADMIN. The browser receives opaque cookies; only hashes are stored.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  RIDER_ADMIN_CSRF_COOKIE,
  RIDER_ADMIN_CSRF_HEADER,
  RIDER_ADMIN_SESSION_COOKIE,
} from "@/lib/rider-admin-session-shared";

export {
  RIDER_ADMIN_CSRF_COOKIE,
  RIDER_ADMIN_CSRF_HEADER,
  RIDER_ADMIN_SESSION_COOKIE,
};

export const RIDER_ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export interface RiderAdminSessionRowLike {
  expiresAt: Date;
  revokedAt: Date | null;
  csrfHash: string;
}

export function makeRiderAdminToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashRiderAdminToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function riderAdminSessionIsLive(
  row: RiderAdminSessionRowLike | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!row) return false;
  if (row.revokedAt) return false;
  return row.expiresAt.getTime() > now;
}

export function riderAdminCsrfMatches(storedHash: string, submitted: unknown): boolean {
  const presented = String(submitted ?? "").trim();
  if (!presented) return false;
  const expected = Buffer.from(storedHash);
  const actual = Buffer.from(hashRiderAdminToken(presented));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

interface CookieOptions {
  maxAgeSeconds: number;
  secure: boolean;
}

function cookieAttributes(opts: CookieOptions & { httpOnly: boolean }): string[] {
  const parts = ["Path=/"];
  if (opts.httpOnly) parts.push("HttpOnly");
  parts.push("SameSite=Lax", `Max-Age=${Math.max(0, Math.floor(opts.maxAgeSeconds))}`);
  if (opts.secure) parts.push("Secure");
  return parts;
}

export function buildRiderAdminSessionCookie(token: string, opts: CookieOptions): string {
  return [`${RIDER_ADMIN_SESSION_COOKIE}=${token}`, ...cookieAttributes({ ...opts, httpOnly: true })].join("; ");
}

export function buildRiderAdminCsrfCookie(token: string, opts: CookieOptions): string {
  return [`${RIDER_ADMIN_CSRF_COOKIE}=${token}`, ...cookieAttributes({ ...opts, httpOnly: false })].join("; ");
}

export function clearRiderAdminSessionCookies(opts: { secure: boolean }): string[] {
  const base = { secure: opts.secure, maxAgeSeconds: 0 };
  return [
    [`${RIDER_ADMIN_SESSION_COOKIE}=`, ...cookieAttributes({ ...base, httpOnly: true })].join("; "),
    [`${RIDER_ADMIN_CSRF_COOKIE}=`, ...cookieAttributes({ ...base, httpOnly: false })].join("; "),
  ];
}
