"use client";

import { useCallback, useState } from "react";
import { AlertTriangle, ArrowRightLeft, Check, LoaderCircle, RefreshCw, X } from "lucide-react";
import { cn } from "@/lib/domain";
import { useToast } from "@/lib/toast";

type OpsCall = <T>(url: string, init?: RequestInit) => Promise<T>;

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
    <section className="glass mt-5 rounded-3xl p-5 md:p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-display text-base font-bold text-cream-50">
            <ArrowRightLeft className="size-4.5 text-ember-400" /> Identity transfers
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-cream-500">
            Listings asking to take a POS identity from another listing. Approving moves the id,
            closes the old listing&apos;s checkout, and cancels its in-flight status webhooks.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={!canAct || busy}
          className="press flex shrink-0 items-center gap-1.5 rounded-xl bg-white/8 px-3.5 py-2 text-xs font-semibold text-cream-200 transition-colors hover:bg-white/12 disabled:opacity-50"
        >
          <RefreshCw className={cn("size-3.5", busy && "animate-spin")} />
          Load
        </button>
      </div>

      {error && (
        <p className="mt-3 rounded-xl border border-chili-500/30 bg-chili-600/10 px-3.5 py-2.5 text-xs text-chili-300">
          {error}
        </p>
      )}

      {loaded && !rows.length && !error && (
        <p className="mt-4 rounded-xl border border-dashed border-white/12 bg-white/[0.03] px-4 py-6 text-center text-xs text-cream-500">
          No pending transfer requests.
        </p>
      )}

      <div className="mt-4 space-y-3">
        {rows.map((row) => (
          <div key={row.id} className="rounded-2xl border border-white/10 bg-white/[0.045] p-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-semibold text-cream-50">{row.requestedBy.name}</span>
              <ArrowRightLeft className="size-3.5 text-ember-400" />
              <span className="font-semibold text-cream-300">{row.heldBy?.name ?? "unknown"}</span>
              <span className="rounded-full bg-white/8 px-2 py-0.5 font-mono text-[11px] text-cream-400">
                {row.marketplaceId}
              </span>
            </div>

            <p className="mt-1.5 text-xs text-cream-500">
              Requested {formatWhen(row.requestedAt)}
              {row.holderRecordStatus ? ` · holder record ${row.holderRecordStatus}` : ""}
              {row.holderStats.orders > 0 ? ` · ${row.holderStats.orders} orders` : ""}
              {row.holderStats.openOrders > 0 ? ` · ${row.holderStats.openOrders} still open` : ""}
            </p>

            {row.note && <p className="mt-1.5 text-xs italic text-cream-400">&ldquo;{row.note}&rdquo;</p>}

            {warnings[row.id]?.length ? (
              <ul className="mt-3 space-y-1 rounded-xl border border-ember-500/25 bg-ember-500/8 px-3.5 py-2.5">
                {warnings[row.id].map((w) => (
                  <li key={w} className="flex items-start gap-1.5 text-[11px] leading-relaxed text-ember-200">
                    <AlertTriangle className="mt-px size-3 shrink-0" />
                    {w}
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="mt-3.5 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void decide(row, "approved")}
                disabled={deciding === row.id}
                className="press flex items-center gap-1.5 rounded-xl bg-gradient-to-b from-mint-400 to-mint-600 px-4 py-2 text-xs font-bold text-emerald-950 transition-opacity disabled:opacity-60"
              >
                {deciding === row.id ? (
                  <LoaderCircle className="size-3 animate-spin" />
                ) : (
                  <Check className="size-3.5" />
                )}
                Approve transfer
              </button>
              <button
                type="button"
                onClick={() => void decide(row, "denied")}
                disabled={deciding === row.id}
                className="press flex items-center gap-1.5 rounded-xl bg-white/8 px-4 py-2 text-xs font-semibold text-cream-200 transition-colors hover:bg-chili-500/20 hover:text-chili-300 disabled:opacity-60"
              >
                <X className="size-3.5" />
                Deny
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}
