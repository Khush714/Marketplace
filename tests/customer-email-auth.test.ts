/**
 * Marketplace email OTP is an account identity path, not a guest-checkout path.
 * These checks pin the separation, the fail-closed provider wiring, the hashed
 * challenge model and the no-raw-secret logging guarantee.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { normalizeCustomerEmail } from "../src/lib/customer-account-core";

function source(path: string): string {
  return readFileSync(join(process.cwd(), path), "utf8");
}

test("email normalization is bounded, lowercase and conservative", () => {
  assert.equal(normalizeCustomerEmail("  User@Example.COM "), "user@example.com");
  assert.equal(normalizeCustomerEmail(""), null);
  assert.equal(normalizeCustomerEmail("user@example"), null);
  assert.equal(normalizeCustomerEmail("a".repeat(250) + "@x.com"), null);
  assert.equal(normalizeCustomerEmail(42), null);
});

test("email OTP challenges store only a namespaced verifier hash", () => {
  const core = source("src/lib/customer-account-core.ts");
  const otp = source("src/lib/customer-auth-otp.ts");
  const accounts = source("src/db/customer-accounts.ts");
  const schema = source("src/db/schema.ts");

  assert.match(core, /export function normalizeCustomerEmail/);
  assert.match(otp, /otpVerifier\(code, `email:\$\{email\}`, purpose, secret\)/);
  assert.match(otp, /prepareEmailOtp/);
  assert.match(otp, /deliverCustomerEmailOtp/);
  assert.match(accounts, /createCustomerEmailAuthChallenge/);
  assert.match(accounts, /getLatestCustomerEmailChallenge/);
  assert.match(accounts, /channel: "email"/);
  assert.match(schema, /channel: text\("channel"\)/);
  assert.match(schema, /email: text\("email"\)/);
  assert.doesNotMatch(otp, /console\.log/);
  assert.doesNotMatch(otp, /console\.error/);
});

test("email sign-in reuses account sessions but stays separate from guest checkout", () => {
  const start = source("src/app/api/customer/auth/email/start/route.ts");
  const verify = source("src/app/api/customer/auth/email/verify/route.ts");
  const dialog = source("src/components/customer-auth-dialog.tsx");
  const provider = source("src/lib/customer-account.tsx");

  for (const route of [start, verify]) {
    assert.match(route, /guardWrite\(req, "customerAuth/);
    assert.match(route, /normalizeCustomerEmail/);
    assert.match(route, /isCustomerEmailAuthAvailable/);
  }
  assert.match(verify, /createCustomerAccountSession/);
  assert.match(verify, /setAccountSessionCookies/);
  assert.match(verify, /buildClearedCustomerSessionCookie/);
  assert.match(verify, /emitSecurityEvent\("customer_auth_verified"/);
  assert.match(dialog, /channel === "email"/);
  assert.match(dialog, /startEmailAuth/);
  assert.match(provider, /startEmailAuth/);
  assert.match(provider, /verifyEmailAuth/);
});

test("email signup collects a mobile but sends the OTP only to email", () => {
  const start = source("src/app/api/customer/auth/email/start/route.ts");
  const verify = source("src/app/api/customer/auth/email/verify/route.ts");
  const accounts = source("src/db/customer-accounts.ts");

  // The start endpoint only prepares/delivers an email challenge.
  assert.doesNotMatch(start, /normalizePhoneE164/);
  assert.doesNotMatch(start, /createCustomerAuthChallenge/);
  assert.match(start, /prepareEmailOtp/);
  assert.match(start, /deliverCustomerEmailOtp/);

  // Verification requires a normalized mobile for signup and rejects collisions.
  assert.match(verify, /normalizePhoneE164\(body\.phone\)/);
  assert.match(verify, /intent === "signup" && !phoneE164/);
  assert.match(verify, /getAccountByPhone\(phoneE164\)/);
  assert.match(verify, /PHONE_ALREADY_REGISTERED/);
  assert.match(verify, /getOrCreateVerifiedEmailAccount\(\{ email, name, phoneE164: phoneE164 \?\? undefined \}\)/);
  assert.doesNotMatch(verify, /phoneVerifiedAt/);

  // Storage saves the number unverified; it never becomes phone identity.
  assert.match(accounts, /attachUnverifiedPhone/);
  assert.match(accounts, /phoneE164: phone/);
  assert.match(accounts, /phoneVerifiedAt: null/);
  assert.match(accounts, /isNull\(customerAccounts\.phoneE164\)/);
});

test("the email signup dialog asks for mobile without promising a mobile OTP", () => {
  const dialog = source("src/components/customer-auth-dialog.tsx");
  const provider = source("src/lib/customer-account.tsx");

  assert.match(dialog, /Mobile number\{" "\}/);
  assert.match(dialog, /No OTP is sent to mobile — your code goes to your email\./);
  assert.match(dialog, /const nameField = intent === "signup"/);
  assert.match(dialog, /intent === "signup" && \(!name\.trim\(\) \|\| !signupMobile\.trim\(\)\)/);
  assert.match(dialog, /phone: intent === "signup" \? signupMobile : undefined/);
  assert.match(dialog, /will be saved to your account\. No OTP is sent to it\./);
  assert.match(provider, /input\.phone\?\.trim\(\)/);

  const codeStep = dialog.slice(dialog.indexOf('key="code"'), dialog.indexOf("{devCode &&"));
  assert.doesNotMatch(codeStep, /nameField/);
});

test("verified email opt-in is account-only and never trusts a client address", () => {
  const start = source("src/app/api/customer/email/start/route.ts");
  const verify = source("src/app/api/customer/email/verify/route.ts");
  const accounts = source("src/db/customer-accounts.ts");
  const ordersRoute = source("src/app/api/orders/route.ts");

  assert.match(start, /requireAccountSession\(req, \{ mutating: true \}\)/);
  assert.match(verify, /requireAccountSession\(req, \{ mutating: true \}\)/);
  assert.match(verify, /verifyEmailForAccount/);
  assert.match(accounts, /emailVerifiedAt: now/);
  assert.match(accounts, /isNotNull\(customerAccounts\.emailVerifiedAt\)/);
  assert.match(ordersRoute, /accountSession\.account\.emailVerifiedAt/);
  assert.match(ordersRoute, /accountSession\.account\.emailUpdatesOptIn/);
  assert.doesNotMatch(ordersRoute, /body\.customerEmail/);
  assert.doesNotMatch(ordersRoute, /validated\.request\.customerEmail/);
});

test("Resend transport has no logging path and fails closed without config", () => {
  const email = source("src/lib/email.ts");
  assert.match(email, /api\.resend\.com\/emails/);
  assert.match(email, /RESEND_API_KEY/);
  assert.match(email, /EMAIL_FROM/);
  assert.match(email, /not_configured/);
  assert.doesNotMatch(email, /console\.log/);
  assert.doesNotMatch(email, /console\.error/);
  assert.doesNotMatch(email, /payload\?\.message/);
});

test("the public production on-screen OTP escape hatch is gone", () => {
  const otp = source("src/lib/customer-auth-otp.ts");
  assert.match(otp, /export function isOtpPreviewEnvironment/);
  assert.match(otp, /if \(env\("VERCEL_ENV"\) === "production"\) return false;/);
  assert.match(otp, /if \(!isOtpPreviewEnvironment\(\)\) return false;/);
  assert.match(otp, /return isCustomerSmsConfigured\(\) \|\| onScreenOtpAllowed\(\);/);
  assert.doesNotMatch(otp, /onScreenOtpAllowed\(\) && !isCustomerSmsConfigured/);
});
