"use client";

import { createContext, useCallback, useContext, useState } from "react";
import { usePathname } from "next/navigation";
import { ClipboardList, RefreshCw } from "lucide-react";
import { CodesPanel } from "@/app/ops/codes-panel";
import { ConnectionsPanel } from "@/app/ops/connections-panel";
import { FinancePanel } from "@/app/ops/finance-panel";
import { ProvisionPanel } from "@/app/ops/provisioning-panel";
import { RazorpayXBeneficiaryPanel } from "@/app/ops/razorpayx-beneficiary-panel";
import { ReconciliationPanel } from "@/app/ops/reconciliation-panel";
import RiderManagement from "@/app/ops/rider-management";
import { OverviewPanel } from "@/app/ops/overview-panel";
import SupportPanel from "@/app/ops/support-panel";
import { TransferPanel } from "@/app/ops/transfer-panel";
import { WorkersPanel } from "@/app/ops/workers-panel";
import { formatWhen } from "./format";
import type { AlertItem, OpsMeta } from "./ops-shell";
import { Badge, Button, Card, Input, PageHeader, Select, useToast } from "./ui";

export type OpsCall = <T>(url: string, init?: RequestInit) => Promise<T>;

/**
 * x-ops-token is the legacy header; routes that still gate on it are satisfied
 * in dev (open surface) or by the owner key where migrated.
 */
export function buildOpsCall(ownerKey: string, restaurantId: string): OpsCall {
  return async <T,>(url: string, init?: RequestInit): Promise<T> => {
    const headers: Record<string, string> = {};
    if (ownerKey) headers["x-owner-key"] = ownerKey;
    if (restaurantId) headers["x-restaurant-id"] = restaurantId;
    headers["x-ops-token"] = "";
    const res = await fetch(url, {
      ...init,
      cache: "no-store",
      headers: { ...headers, ...(init?.headers ?? {}) },
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) {
      throw new Error(
        res.status === 401
          ? "Owner key rejected"
          : res.status === 503
            ? "This deployment has no ops surface configured"
            : (data?.error ?? `Request failed (${res.status})`),
      );
    }
    return data;
  };
}

export type OpsConsoleValue = {
  canAct: boolean;
  call: OpsCall;
  restaurantId: string;
  verified: boolean;
  open: boolean;
  meta: OpsMeta;
  openGate: () => void;
  closeGate: () => void;
  gateOpen: boolean;
  clearKey: () => void;
  refreshMeta: () => Promise<void>;
  restaurantIdInput: string;
  ownerKeyInput: string;
  setRestaurantIdInput: (value: string) => void;
  setOwnerKeyInput: (value: string) => void;
  verify: () => Promise<boolean>;
  verifyBusy: boolean;
};

export const OpsConsoleContext = createContext<OpsConsoleValue | null>(null);

export function useOpsConsole(): OpsConsoleValue {
  const ctx = useContext(OpsConsoleContext);
  if (!ctx) throw new Error("useOpsConsole must be used inside OpsApp");
  return ctx;
}

export default function OpsConsole() {
  return <OpsSection />;
}

export function OpsSection() {
  const pathname = usePathname();
  const { canAct, call, restaurantId } = useOpsConsole();
  const section = pathname.split("/")[2] ?? "overview";

  switch (section) {
    case "codes":
      return <CodesPanel canAct={canAct} call={call} restaurantId={restaurantId} />;
    case "provisioning":
      return <ProvisionPanel canAct={canAct} call={call} restaurantId={restaurantId} />;
    case "connections":
      return <ConnectionsPanel canAct={canAct} call={call} restaurantId={restaurantId} />;
    case "workers":
      return <WorkersPanel canAct={canAct} call={call} restaurantId={restaurantId} />;
    case "payouts":
      return <FinancePanel canAct={canAct} call={call} restaurantId={restaurantId} />;
    case "reconciliation":
      return <ReconciliationPanel canAct={canAct} call={call} restaurantId={restaurantId} />;
    case "beneficiaries":
      return <RazorpayXBeneficiaryPanel canAct={canAct} call={call} restaurantId={restaurantId} />;
    case "riders":
      return <RiderManagement />;
    case "audit":
      return <IntegrationAuditPanel canAct={canAct} call={call} restaurantId={restaurantId} />;
    case "transfers":
      return <TransferPanel canAct={canAct} call={call} restaurantId={restaurantId} />;
    case "support":
      return <SupportPanel canAct={canAct} call={call} restaurantId={restaurantId} />;
    default:
      return <OverviewPanel canAct={canAct} call={call} restaurantId={restaurantId} />;
  }
}

export function IntegrationAuditPanel({ canAct, call, restaurantId }: { canAct: boolean; call: OpsCall; restaurantId: string }) {
  const { toast } = useToast();
  const [actor, setActor] = useState("");
  const [event, setEvent] = useState("");
  const [auditRestaurantId, setAuditRestaurantId] = useState<string | null>(null);
  const [rows, setRows] = useState<AuditRowDto[]>([]);
  const [actors, setActors] = useState<readonly string[]>([]);
  const [limit, setLimit] = useState(50);
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(
    async (nextOffset = 0) => {
      if (!canAct) return;
      setBusy(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          limit: String(limit),
          offset: String(nextOffset),
        });
        if (actor) params.set("actor", actor);
        if (event.trim()) params.set("event", event.trim());
        const scope = auditRestaurantId ?? restaurantId;
        if (scope.trim() && /^\d+$/.test(scope.trim())) params.set("restaurant_id", scope.trim());
        const data = await call<AuditReply>(`/api/ops/integration-audit?${params.toString()}`);
        setRows(data.rows ?? []);
        setActors(data.actors ?? []);
        setOffset(data.offset);
        setLoaded(true);
      } catch (e) {
        setRows([]);
        setError(e instanceof Error ? e.message : "Could not load audit rows");
        toast(e instanceof Error ? e.message : "Could not load audit rows", { kind: "error" });
      } finally {
        setBusy(false);
      }
    },
    [actor, call, canAct, event, limit, restaurantId, auditRestaurantId, toast],
  );

  return (
    <div>
      <PageHeader
        eyebrow="Platform"
        title="Integration audit"
        description="Read-only integration history. Secrets are redacted and client addresses are masked before they leave the server."
        actions={
          <Button variant="secondary" onClick={() => void load()} disabled={!canAct || busy}>
            <RefreshCw className={busy ? "size-4 animate-spin" : "size-4"} /> Load
          </Button>
        }
      />

      <Card className="p-5">
        <div className="grid gap-3 sm:grid-cols-4">
          <Select value={actor} onChange={(e) => setActor(e.target.value)} aria-label="Audit actor">
            <option value="">All actors</option>
            {(actors.length ? actors : ["restaurant", "partner", "system", "ops"]).map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </Select>
          <Input value={event} onChange={(e) => setEvent(e.target.value.slice(0, 64))} placeholder="Event contains…" aria-label="Audit event" />
          <Input value={auditRestaurantId ?? restaurantId} onChange={(e) => setAuditRestaurantId(e.target.value.replace(/\D/g, "").slice(0, 10))} placeholder="Restaurant ID" inputMode="numeric" aria-label="Restaurant ID" className="font-mono" />
          <Select value={limit} onChange={(e) => { setLimit(Number(e.target.value)); setOffset(0); }} aria-label="Rows per page">
            {[25, 50, 100].map((value) => (
              <option key={value} value={value}>{value} rows</option>
            ))}
          </Select>
        </div>

        {error ? (
          <div className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">{error}</div>
        ) : null}

        {canAct && !error && loaded ? (
          <>
            <div className="mt-4">
              {rows.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/12 bg-white/[0.03] px-4 py-8 text-center text-xs text-stone-500">
                  No audit rows match these filters.
                </div>
              ) : (
                <ul className="space-y-1.5">
                  {rows.map((row) => (
                    <details
                      key={row.id}
                      className="rounded-xl border border-white/10 bg-white/[0.045] px-3.5 py-2.5 text-xs transition hover:bg-white/[0.07]"
                    >
                      <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-stone-300">
                        <span className="font-mono text-[11px] text-stone-500">{formatWhen(row.createdAt)}</span>
                        <span className="font-bold text-stone-50">{row.event}</span>
                        <Badge tone="neutral">{row.actor}</Badge>
                        {row.restaurantSlug ? <span className="font-mono text-[11px] text-stone-500">{row.restaurantSlug}</span> : null}
                        {row.ipAddress ? <span className="ml-auto font-mono text-[11px] text-stone-600">{row.ipAddress}</span> : null}
                      </summary>
                      <div className="mt-2.5 border-t border-white/10 pt-2.5">
                        <p className="text-[11px] text-stone-500">
                          Audit #{row.id}
                          {row.restaurantId !== null ? ` · restaurant ${row.restaurantId}` : ""}
                        </p>
                        <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/40 p-2.5 font-mono text-[11px] text-stone-300">
                          {JSON.stringify(row.detail ?? null, null, 2).slice(0, 4000)}
                        </pre>
                      </div>
                    </details>
                  ))}
                </ul>
              )}
            </div>

            <div className="mt-4 flex items-center justify-between gap-2 border-t border-white/[0.07] pt-4 text-[11px] text-stone-500">
              <Button size="sm" variant="secondary" onClick={() => void load(Math.max(0, offset - limit))} disabled={busy || offset === 0}>
                Previous
              </Button>
              <span className="tabular font-mono">{offset + 1}–{offset + rows.length}</span>
              <Button size="sm" variant="secondary" onClick={() => void load(offset + limit)} disabled={busy || rows.length < limit}>
                Next
              </Button>
            </div>
          </>
        ) : null}

        {!loaded && !error ? (
          <div className="flex flex-col items-center gap-2 py-12 text-center">
            <ClipboardList className="size-7 text-stone-600" />
            <p className="text-sm font-semibold text-stone-400">Load the audit trail</p>
            <p className="text-xs text-stone-600">Redacted integration events appear here once loaded.</p>
          </div>
        ) : null}
      </Card>
    </div>
  );
}

interface AuditRowDto {
  id: number;
  restaurantId: number | null;
  restaurantSlug: string | null;
  actor: string;
  event: string;
  detail: unknown;
  ipAddress: string;
  createdAt: string;
}

interface AuditReply {
  ok: boolean;
  rows: AuditRowDto[];
  actors: readonly string[];
  limit: number;
  offset: number;
}

// Keep the alert type reachable for the shell's metadata contract.
export type { AlertItem };
