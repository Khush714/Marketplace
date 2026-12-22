"use client";

import { useCallback, useState } from "react";
import { AlertTriangle, ArrowRightLeft, Check, RefreshCw, X } from "lucide-react";
import { cn, formatWhen } from "./format";
import { useOpsConsole, type OpsCall } from "./ops-console";
import { Badge, Button, Card, EmptyState, StatusPill, useToast } from "./ui";

interface TransferRow {
  id: number;
  status: string;
  marketplaceId: string;
  posRestaurantId: string | null;
  note: string | null;
  requestedAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  requestedBy: { id: number; name: string; slug: string };
  heldBy: { id: number; name: string; slug: string } | null;
  holderRecordStatus: string | null;
  holderStats: { orders: number; openOrders: number };
}

export function TransferPanel({ canAct, call, restaurantId }: { canAct: boolean; call: OpsCall; restaurantId: string }) {
  const { toast } = useToast();
  const { refreshMeta } = useOpsConsole();
  const [rows, setRows] = useState<TransferRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deciding, setDeciding] = useState<number | null>(null);
  const [warnings, setWarnings] = useState<Record<number, string[]>>({});

  const load = useCallback(async () => {
    if (!canAct) return;
    setBusy(true);
    try {
      const d = await call<{ transfers: TransferRow[] }>("/api/ops/integration-transfers");
      setRows(d.transfers ?? []);
      setError(null);
      setLoaded(true);
    } catch (e) {
      setRows([]);
      setError(e instanceof Error ? e.message : "Could not load transfer requests");
    } finally {
      setBusy(false);
    }
  }, [call, canAct]);

  const decide = async (row: TransferRow, decision: "approved" | "denied") => {
    setDeciding(row.id);
    setWarnings((p) => {
      const next = { ...p };
      delete next[row.id];
      return next;
    });
    try {
      const d = await call<{
        ok: boolean;
        outcome?: string;
        grantedTo?: number;
        releasedFrom?: number;
        activated?: boolean;
        warnings?: string[];
        error?: string;
      }>("/api/ops/integration-transfers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: row.id, decision }),
      });
      if (!d.ok) {
        toast(d.error ?? "Could not decide transfer", { kind: "error" });
        return;
      }
      if (decision === "denied") {
        toast(`Transfer to ${row.requestedBy.name} denied`, { kind: "info" });
      } else if (d.warnings?.length) {
        setWarnings((p) => ({ ...p, [row.id]: d.warnings as string[] }));
        toast(`Moved to ${row.requestedBy.name} — with warnings`, { kind: "info" });
      } else {
        toast(`Moved to ${row.requestedBy.name}`, {
          kind: "success",
          sub: d.activated ? "Connection is live" : "Connected, still waiting on the POS secret",
        });
      }
      void load();
      void refreshMeta();
    } catch (e) {
      if (e instanceof Error && e.message === "Ops token rejected") {
        toast(e.message, { kind: "error" });
        void load();
        return;
      }
      toast(e instanceof Error ? e.message : "Could not decide transfer", { kind: "error" });
    } finally {
      setDeciding(null);
    }
  };

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="mb-2 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.24em] text-brand-400">
            <ArrowRightLeft className="size-3.5" /> Platform
          </p>
          <h1 className="font-display text-[26px] font-bold leading-tight tracking-tight text-stone-50 md:text-[32px]">Identity transfers</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-stone-400">
            Listings asking to take a POS identity from another listing. Approving moves the id, closes the old listing&apos;s checkout, and cancels its in-flight status webhooks.
          </p>
        </div>
        <Button variant="secondary" onClick={() => void load()} disabled={!canAct || busy}>
          <RefreshCw className={cn(busy && "animate-spin", "size-4")} /> Refresh
        </Button>
      </div>

      {error ? <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">{error}</div> : null}

      <div className="space-y-3.5">
        {rows.map((row) => (
          <Card key={row.id} className="animate-fade-up p-5">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-bold text-stone-50">{row.requestedBy.name}</span>
              <ArrowRightLeft className="size-4 text-brand-400" />
              <span className="font-semibold text-stone-300">{row.heldBy?.name ?? "unknown"}</span>
              <Badge tone="neutral" className="font-mono">{row.marketplaceId}</Badge>
              <span className="ml-auto"><StatusPill status={row.status} /></span>
            </div>

            <p className="mt-2 text-xs text-stone-500">
              Requested {formatWhen(row.requestedAt)}
              {row.holderRecordStatus ? ` · holder record ${row.holderRecordStatus}` : ""}
              {row.holderStats.orders > 0 ? ` · ${row.holderStats.orders} orders` : ""}
              {row.holderStats.openOrders > 0 ? ` · ${row.holderStats.openOrders} still open` : ""}
            </p>

            {row.note ? <p className="mt-2 text-xs italic text-stone-400">&ldquo;{row.note}&rdquo;</p> : null}

            {warnings[row.id]?.length ? (
              <ul className="mt-3 space-y-1 rounded-xl border border-amber-500/25 bg-amber-500/[0.08] px-3.5 py-2.5">
                {warnings[row.id].map((w) => (
                  <li key={w} className="flex items-start gap-1.5 text-[11px] leading-relaxed text-amber-200">
                    <AlertTriangle className="mt-px size-3 shrink-0" />
                    {w}
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="mt-4 flex flex-wrap gap-2 border-t border-white/[0.07] pt-4">
              <Button variant="success" onClick={() => void decide(row, "approved")} disabled={deciding === row.id}>
                {deciding === row.id ? <RefreshCw className="size-4 animate-spin" /> : <Check className="size-4" />} Approve transfer
              </Button>
              <Button variant="danger" onClick={() => void decide(row, "denied")} disabled={deciding === row.id}>
                <X className="size-4" /> Deny
              </Button>
            </div>
          </Card>
        ))}

        {loaded && rows.length === 0 && !error ? (
          <Card className="p-8">
            <EmptyState icon={ArrowRightLeft} title="No transfer requests" description="Pending POS identity migrations appear here." />
          </Card>
        ) : null}
      </div>
    </div>
  );
}
