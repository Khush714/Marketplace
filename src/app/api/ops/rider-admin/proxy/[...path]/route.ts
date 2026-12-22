import type { NextRequest } from "next/server";
import { guardRead, guardWrite, readRawBodyCapped } from "@/lib/abuse";
import { callRiderAdminApi, callRiderAdminDocument } from "@/lib/rider-admin-bridge";
import {
  isRiderDocumentPath,
  riderProxyIdempotencyKey,
  riderProxyNeedsIdempotencyKey,
  riderProxyPathBlocked,
} from "@/lib/rider-admin-proxy-core";
import { requireRiderAdminSession } from "@/lib/rider-admin-session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const MAX_PROXY_BODY = 512 * 1024;

function noStoreJson(payload: unknown, status: number): Response {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

async function upstreamError(res: Response): Promise<Response> {
  const text = await res.text();
  let payload: Record<string, unknown> = {};
  if (text) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object") payload = parsed as Record<string, unknown>;
    } catch {
      payload = {};
    }
  }
  const error = (payload.error ?? {}) as { message?: string; code?: string };
  return noStoreJson(
    {
      ok: false,
      error: error.message ?? (typeof payload.message === "string" ? payload.message : "Rider admin request failed"),
      code: error.code,
    },
    res.status,
  );
}

async function handle(req: NextRequest, ctx: { params: Promise<{ path?: string[] }> }) {
  const method = req.method.toUpperCase();
  const mutating = riderProxyNeedsIdempotencyKey(method);
  const blocked = mutating ? await guardWrite(req, "riderAdminWrite") : guardRead(req, "riderAdminRead");
  if (blocked) return blocked;
  if (!ALLOWED_METHODS.has(method)) return noStoreJson({ ok: false, error: "Method not allowed" }, 405);

  const auth = await requireRiderAdminSession(req, { mutating });
  if (!auth.ok) return auth.response;

  const path = (await ctx.params).path?.join("/") ?? "";
  if (riderProxyPathBlocked(path)) {
    return noStoreJson({ ok: false, error: "Endpoint not available through this bridge" }, 403);
  }

  const idempotencyKey = riderProxyIdempotencyKey(req.headers.get("idempotency-key"));
  if (mutating && !idempotencyKey) {
    return noStoreJson(
      { ok: false, error: "A valid Idempotency-Key header is required", code: "IDEMPOTENCY_KEY_REQUIRED" },
      400,
    );
  }

  let rawBody = "";
  if (mutating) {
    const raw = await readRawBodyCapped(req, MAX_PROXY_BODY);
    if (!raw.ok) return raw.response;
    rawBody = raw.text;
  }

  const query = new URL(req.url).searchParams;
  const headers: Record<string, string> = {
    ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    ...(req.headers.get("x-forwarded-for") ? { "x-forwarded-for": req.headers.get("x-forwarded-for") as string } : {}),
  };
  const adminId = auth.session.riderAdminId;

  // Documents return bytes, not JSON, and must never be publicly cacheable.
  if (isRiderDocumentPath(path)) {
    const res = await callRiderAdminDocument({ path, method, rawBody, adminId, query, headers });
    if (!res.ok) return upstreamError(res);
    return new Response(res.body, {
      status: res.status,
      headers: {
        "Content-Type": res.headers.get("content-type") ?? "application/octet-stream",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline",
      },
    });
  }

  const result = await callRiderAdminApi({ path, method, adminId, query, headers, rawBody });
  if (!result.ok) {
    return noStoreJson(
      { ok: false, error: result.error, code: result.code, details: result.details },
      result.status,
    );
  }
  return noStoreJson(result.data, result.status);
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
