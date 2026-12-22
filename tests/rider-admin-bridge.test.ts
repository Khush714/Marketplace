import assert from "node:assert/strict";
import test from "node:test";
import { createHash, createHmac } from "node:crypto";
import {
  RIDER_ADMIN_SKEW_SEC,
  makeRiderAdminNonce,
  riderAdminBodyHash,
  riderAdminSignature,
  riderAdminSignatureMatches,
} from "../src/lib/rider-admin-bridge-core";
import {
  RIDER_ADMIN_CSRF_COOKIE,
  RIDER_ADMIN_CSRF_HEADER,
  RIDER_ADMIN_SESSION_COOKIE,
  buildRiderAdminCsrfCookie,
  buildRiderAdminSessionCookie,
  clearRiderAdminSessionCookies,
  hashRiderAdminToken,
  makeRiderAdminToken,
  riderAdminCsrfMatches,
  riderAdminSessionIsLive,
} from "../src/lib/rider-admin-session-core";
import {
  isRiderDocumentPath,
  riderProxyIdempotencyKey,
  riderProxyNeedsIdempotencyKey,
  riderProxyPathBlocked,
} from "../src/lib/rider-admin-proxy-core";

const SECRET = "rider-admin-integration-secret";

function signatureV2(input: {
  secret: string;
  ts: string;
  method: string;
  path: string;
  adminId: string;
  nonce: string;
  bodyHash: string;
}) {
  return createHmac("sha256", input.secret)
    .update(`${input.ts}.${input.method.toUpperCase()}.${input.path}.${input.adminId}.${input.nonce}.${input.bodyHash}`)
    .digest("hex");
}

test("rider bridge signature binds every request part", () => {
  const base = {
    secret: SECRET,
    ts: "1700000000",
    method: "GET",
    path: "/api/admin-integration/riders",
    adminId: "00000000-0000-0000-0000-000000000001",
    nonce: "abcdefghijklmnopqrstuvwxyz",
    bodyHash: createHash("sha256").update("").digest("hex"),
  };
  assert.equal(riderAdminSignature(base), signatureV2(base));
  assert.equal(
    riderAdminSignature(base),
    riderAdminSignature({ ...base, secret: SECRET, bodyHash: base.bodyHash }),
  );
  assert.notEqual(riderAdminSignature(base), riderAdminSignature({ ...base, method: "POST" }));
  assert.notEqual(riderAdminSignature(base), riderAdminSignature({ ...base, path: "/api/admin-integration/finance/summary" }));
  assert.notEqual(riderAdminSignature(base), riderAdminSignature({ ...base, adminId: "00000000-0000-0000-0000-000000000002" }));
  assert.notEqual(riderAdminSignature(base), riderAdminSignature({ ...base, nonce: "different-nonce-value" }));
  assert.notEqual(riderAdminSignature(base), riderAdminSignature({ ...base, bodyHash: "0".repeat(64) }));
});

test("body hash is exact sha256 and the comparison is constant time", () => {
  const body = JSON.stringify({ action: "approve" });
  assert.equal(riderAdminBodyHash(body), createHash("sha256").update(body).digest("hex"));
  const expected = riderAdminSignature({
    secret: SECRET,
    ts: "1700000000",
    method: "POST",
    path: "/api/admin-integration/finance/payouts/x/approve",
    adminId: "admin",
    nonce: "nonce",
    bodyHash: riderAdminBodyHash(body),
  });
  assert.ok(riderAdminSignatureMatches(expected, expected));
  assert.ok(!riderAdminSignatureMatches(expected, `${expected}00`));
  assert.ok(!riderAdminSignatureMatches(expected, "not-hex"));
});

test("nonces are unique url-safe values and skew is five minutes", () => {
  const nonces = new Set(Array.from({ length: 50 }, () => makeRiderAdminNonce()));
  assert.equal(nonces.size, 50);
  for (const nonce of nonces) assert.match(nonce, /^[A-Za-z0-9_-]{24}$/);
  assert.equal(RIDER_ADMIN_SKEW_SEC, 300);
});

test("rider admin cookies keep the session token HttpOnly and the CSRF token readable", () => {
  const opts = { maxAgeSeconds: 3600, secure: true };
  const session = buildRiderAdminSessionCookie("session-token", opts);
  const csrf = buildRiderAdminCsrfCookie("csrf-token", opts);
  assert.match(session, new RegExp(`^${RIDER_ADMIN_SESSION_COOKIE}=session-token; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600; Secure$`));
  assert.match(csrf, new RegExp(`^${RIDER_ADMIN_CSRF_COOKIE}=csrf-token; Path=/; SameSite=Lax; Max-Age=3600; Secure$`));
  assert.ok(!csrf.includes("HttpOnly"));
  assert.deepEqual(clearRiderAdminSessionCookies({ secure: true }), [
    `${RIDER_ADMIN_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`,
    `${RIDER_ADMIN_CSRF_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0; Secure`,
  ]);
  assert.equal(RIDER_ADMIN_CSRF_HEADER, "x-rider-admin-csrf");
});

test("rider admin session liveness and CSRF comparison fail closed", () => {
  const row = {
    expiresAt: new Date(10_000),
    revokedAt: null,
    csrfHash: hashRiderAdminToken("csrf"),
  };
  assert.ok(riderAdminSessionIsLive(row, 9_000));
  assert.ok(!riderAdminSessionIsLive(row, 10_000));
  assert.ok(!riderAdminSessionIsLive({ ...row, revokedAt: new Date(8_000) }, 9_000));
  assert.ok(!riderAdminSessionIsLive(null, 9_000));
  assert.ok(riderAdminCsrfMatches(row.csrfHash, "csrf"));
  assert.ok(!riderAdminCsrfMatches(row.csrfHash, "wrong"));
  assert.ok(!riderAdminCsrfMatches(row.csrfHash, ""));
  assert.match(makeRiderAdminToken(), /^[A-Za-z0-9_-]{43}$/);
});

test("rider proxy blocks traversal and browser auth endpoints", () => {
  assert.ok(riderProxyPathBlocked(""));
  assert.ok(riderProxyPathBlocked("riders/../../admin"));
  assert.ok(riderProxyPathBlocked("riders/%2e%2e/secrets"));
  assert.ok(riderProxyPathBlocked("auth/login"));
  assert.ok(riderProxyPathBlocked("auth/logout"));
  assert.ok(!riderProxyPathBlocked("auth/me"));
  assert.ok(!riderProxyPathBlocked("riders/00000000-0000-0000-0000-000000000001/documents/00000000-0000-0000-0000-000000000002/file"));
});

test("rider proxy keeps document responses private and mutations keyed", () => {
  const doc = "riders/00000000-0000-0000-0000-000000000001/documents/00000000-0000-0000-0000-000000000002/file";
  assert.ok(isRiderDocumentPath(doc));
  assert.ok(!isRiderDocumentPath("riders/00000000-0000-0000-0000-000000000001/documents"));
  assert.ok(riderProxyNeedsIdempotencyKey("POST"));
  assert.ok(riderProxyNeedsIdempotencyKey("DELETE"));
  assert.ok(!riderProxyNeedsIdempotencyKey("GET"));
  assert.equal(riderProxyIdempotencyKey("  approve_abc123  "), "approve_abc123");
  assert.equal(riderProxyIdempotencyKey("short"), null);
  assert.equal(riderProxyIdempotencyKey(null), null);
});
