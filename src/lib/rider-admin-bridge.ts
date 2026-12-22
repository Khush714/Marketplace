import "server-only";

import {
  RIDER_ADMIN_INTEGRATION_SECRET,
  makeRiderAdminNonce,
  riderAdminBodyHash,
  riderAdminSignature,
} from "@/lib/rider-admin-bridge-core";

type BaseCall = {
  path: string;
  method?: string;
  adminId?: string;
  query?: URLSearchParams;
  signal?: AbortSignal;
  headers?: Record<string, string>;
};

/** `rawBody` is used by the proxy so the signed hash covers the exact forwarded bytes. */
type JsonCall = BaseCall & { body?: unknown; rawBody?: string };
type RawCall = BaseCall & { rawBody?: string };

export type RiderAdminApiResult =
  | { ok: true; status: number; data: unknown; headers: Headers }
  | { ok: false; status: number; error: string; code?: string; details?: unknown };

type BridgeFailure = Extract<RiderAdminApiResult, { ok: false }>;

export type RiderAdminIdentityShape = {
  adminId: string;
  email: string;
  name: string;
  role: string;
};

function integrationConfig(): { secret: string; origin: string } | null {
  const secret = (process.env[RIDER_ADMIN_INTEGRATION_SECRET] ?? "").trim();
  const configured = (process.env.RIDER_ADMIN_API_URL ?? "").trim();
  if (secret.length < 16 || !configured) return null;
  try {
    const parsed = new URL(configured);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      return null;
    }
    return { secret, origin: parsed.origin };
  } catch {
    return null;
  }
}

export function riderBridgeConfigured(): boolean {
  return integrationConfig() !== null;
}

function unavailable(): BridgeFailure {
  return {
    ok: false,
    status: 503,
    error: "Rider admin integration is not configured on this deployment",
    code: "RIDER_BRIDGE_UNAVAILABLE",
  };
}

function integrationPath(path: string): string {
  return `/api/admin-integration/${path.split("/").filter(Boolean).map(encodeURIComponent).join("/")}`;
}

async function signedFetch(input: BaseCall, bodyText: string): Promise<Response | BridgeFailure> {
  const config = integrationConfig();
  if (!config) return unavailable();

  const method = input.method ?? "GET";
  const path = integrationPath(input.path);
  const url = new URL(`${config.origin}${path}`);
  if (input.query) url.search = input.query.toString();

  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = makeRiderAdminNonce();
  const adminId = input.adminId ?? "service";
  const bodyHash = riderAdminBodyHash(bodyText);
  const signature = riderAdminSignature({ secret: config.secret, ts, method, path, adminId, nonce, bodyHash });

  const headers: Record<string, string> = {
    Accept: "application/json",
    "x-savour-admin-timestamp": ts,
    "x-savour-admin-nonce": nonce,
    "x-savour-admin-signature": signature,
    "x-savour-admin-body-sha256": bodyHash,
    "x-savour-admin-id": adminId,
    ...(input.headers ?? {}),
  };
  if (bodyText) headers["Content-Type"] = "application/json";

  try {
    return await fetch(url, {
      method,
      headers,
      body: bodyText || undefined,
      cache: "no-store",
      signal: input.signal ?? AbortSignal.timeout(20_000),
    });
  } catch {
    return { ok: false, status: 502, error: "Rider admin service is unreachable", code: "RIDER_BRIDGE_OFFLINE" };
  }
}

/**
 * Call the Rider admin API through its signed service-to-service boundary.
 *
 * `adminId` is "service" only for credential verification; every other call
 * carries the id from the Marketplace session, never from the browser.
 */
export async function callRiderAdminApi(input: JsonCall): Promise<RiderAdminApiResult> {
  const res = await signedFetch(
    input,
    input.rawBody ?? (input.body === undefined ? "" : JSON.stringify(input.body)),
  );
  if (res instanceof Response) return parseRiderResponse(res);
  return res;
}

/** Stream a private Rider document without turning its bytes into JSON. */
export async function callRiderAdminDocument(input: RawCall): Promise<Response> {
  const res = await signedFetch(input, input.rawBody ?? "");
  if (res instanceof Response) return res;
  return Response.json(
    { ok: false, error: res.error, code: res.code },
    { status: res.status, headers: { "Cache-Control": "no-store" } },
  );
}

async function parseRiderResponse(res: Response): Promise<RiderAdminApiResult> {
  const text = await res.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      return { ok: false, status: 502, error: "Rider admin service returned an invalid response", code: "RIDER_BRIDGE_BAD_RESPONSE" };
    }
  }
  const envelope = payload as { data?: unknown; error?: { code?: string; message?: string }; message?: string } | null;
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: envelope?.error?.message ?? envelope?.message ?? "Rider admin request failed",
      code: envelope?.error?.code,
      details: (envelope?.error as { details?: unknown } | undefined)?.details,
    };
  }
  return { ok: true, status: res.status, data: envelope?.data ?? payload, headers: res.headers };
}

export function riderBridgeIdentity(data: unknown): RiderAdminIdentityShape | null {
  const admin = (data as { admin?: RiderAdminIdentityShape } | null)?.admin;
  if (
    !admin ||
    !/^[0-9a-f-]{36}$/i.test(admin.adminId) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(admin.email) ||
    admin.role !== "SUPER_ADMIN"
  ) {
    return null;
  }
  return admin;
}
