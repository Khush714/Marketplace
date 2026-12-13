import { NextResponse } from "next/server";

/** Allowed origins for Merchant App (Savour Partner) CORS requests. */
function allowedMerchantOrigins(): string[] {
  const configured = (process.env.MERCHANT_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
  // Default to the production Merchant App
  return [...configured, "https://savour-partner.vercel.app"];
}

/** Check if origin is allowed for Merchant App CORS. */
export function isMerchantOriginAllowed(origin: string | null): boolean {
  if (!origin) return false;
  const allowed = allowedMerchantOrigins();
  return allowed.some((o) => o === origin || (o.endsWith("vercel.app") && origin.endsWith(".vercel.app")));
}

/** Apply CORS headers for Merchant App endpoints. */
export function withMerchantCors(res: NextResponse, requestOrigin: string | null): NextResponse {
  const origin = requestOrigin;
  if (origin && isMerchantOriginAllowed(origin)) {
    res.headers.set("Access-Control-Allow-Origin", origin);
    res.headers.set("Access-Control-Allow-Credentials", "true");
    res.headers.set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    res.headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-CSRF-Token");
    res.headers.set("Access-Control-Max-Age", "86400");
  }
  return res;
}

/** Handle OPTIONS preflight for Merchant App endpoints. */
export function handleMerchantOptions(requestOrigin: string | null): NextResponse | null {
  if (!isMerchantOriginAllowed(requestOrigin)) return null;
  const res = new NextResponse(null, { status: 204 });
  res.headers.set("Access-Control-Allow-Origin", requestOrigin!);
  res.headers.set("Access-Control-Allow-Credentials", "true");
  res.headers.set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
  res.headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-CSRF-Token");
  res.headers.set("Access-Control-Max-Age", "86400");
  return res;
}