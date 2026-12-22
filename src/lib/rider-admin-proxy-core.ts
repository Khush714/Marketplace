/** Pure routing policy for the Marketplace Rider admin proxy. */

const BLOCKED_TRAVERSAL = /^(?:\.\.|\.)$|\\|%2f|%5c|%2e/i;
const DOCUMENT_FILE = /(?:^|\/)riders\/[^/]+\/documents\/[^/]+\/file$/;

/** Keep the proxy inside the Rider admin surface and away from browser login. */
export function riderProxyPathBlocked(path: string): boolean {
  const segments = path.split("/").filter(Boolean);
  if (!segments.length) return true;
  if (segments.some((s) => BLOCKED_TRAVERSAL.test(s))) return true;
  return segments[0] === "auth" && (segments[1] === "login" || segments[1] === "logout");
}

export function isRiderDocumentPath(path: string): boolean {
  return DOCUMENT_FILE.test(path);
}

/** Every mutation carries a caller-generated key so retries stay bounded. */
export function riderProxyIdempotencyKey(key: string | null): string | null {
  const value = (key ?? "").trim();
  if (!value) return null;
  return value.length >= 8 && value.length <= 100 ? value : null;
}

export function riderProxyNeedsIdempotencyKey(method: string): boolean {
  return !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
}
