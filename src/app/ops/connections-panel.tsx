"use client";

import { useCallback, useState } from "react";
import { PlugZap, RefreshCw, SearchX, Store } from "lucide-react";
import { cn } from "./format";
import { useToast } from "./ui";
import type { ConnectionDto } from "@/lib/types";

type OpsCall = <T>(url: string, init?: RequestInit) => Promise<T>;

export function ConnectionsPanel({ canAct, call, restaurantId }: { canAct: boolean; call: OpsCall; restaurantId: string }) {
  const { toast } = useToast();
  const [rows, setRows] = useState<ConnectionDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    if (!canAct) return;
    setBusy(true);
    try {
      const d = await call<{ connections: ConnectionDto[] }>("/api/partner/connect");
      setRows(d.connections ?? []);
      setError(null);
      setLoaded(true);
    } catch (e) {
      setRows([]);
      setError(e instanceof Error ? e.message : "Could not load connections");
    } finally {
      setBusy(false);
    }
  }, [call, canAct]);

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="mb-2 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.24em] text-brand-400">
            <PlugZap className="size-3.5" /> Operations
          </p>
          <h1 className="font-display text-[26px] font-bold leading-tight tracking-tight text-stone-50 md:text-[32px]">POS connections</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-stone-400">
            Restaurants bound to a Marketplace external id through the POS bridge.
          </p>
        </div>
        <button type="button" onClick={() => void load()} disabled={!canAct || busy} className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-white/[0.06] px-4 text-sm font-semibold text-stone-200 transition hover:bg-white/[0.12] disabled:opacity-50">
          <RefreshCw className={cn("size-4", busy && "animate-spin")} /> Refresh
        </button>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[
          { label: "Total connections", value: rows.length, icon: PlugZap },
          { label: "Active", value: rows.filter((c) => c.status === "active").length, icon: Store },
        ].map((s, i) => (
          <div key={s.label} className="panel panel-hover animate-fade-up flex items-start justify-between p-4" style={{ animationDelay: `${i * 55}ms` }}>
            <div>
              <p className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-stone-500">{s.label}</p>
              <p className="tabular mt-1.5 font-display text-[27px] font-bold leading-none text-stone-50">{s.value}</p>
            </div>
            <span className="grid size-10 place-items-center rounded-xl bg-brand-500/15 text-brand-300 ring-1 ring-brand-500/25"><s.icon className="size-5" /></span>
          </div>
        ))}
      </div>

      {error ? <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">{error}</div> : null}

      <div className="panel overflow-hidden">
        <div className="border-b border-white/[0.07] p-5 pb-4">
          <h2 className="font-display text-lg font-bold text-stone-50">Live connections</h2>
          <p className="mt-0.5 text-xs text-stone-500">Bridge identity bindings across restaurants</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] border-collapse">
            <thead>
              <tr className="border-b border-white/[0.07] bg-white/[0.025]">
                <th className="px-5 py-3 text-left text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Restaurant</th>
                <th className="px-4 py-3 text-left text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Marketplace</th>
                <th className="px-5 py-3 text-right text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {rows.map((c) => (
                <tr key={c.id} className="transition-colors hover:bg-white/[0.028]">
                  <td className="px-5 py-3.5 text-[13px] font-bold text-stone-100">{c.restaurantName}</td>
                  <td className="px-4 py-3.5 font-mono text-[11.5px] text-stone-500">{c.marketplace}</td>
                  <td className="px-5 py-3.5 text-right">
                    <span className={cn("inline-block rounded-full border px-2.5 py-1 text-[11px] font-bold", c.status === "active" ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-300" : "border-white/10 bg-white/[0.05] text-stone-300")}>
                      {c.status}
                    </span>
                  </td>
                </tr>
              ))}
              {loaded && rows.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-5 py-10">
                    <div className="flex flex-col items-center gap-2 text-center">
                      <SearchX className="size-7 text-stone-600" />
                      <p className="text-sm font-semibold text-stone-400">No POS connections yet.</p>
                    </div>
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
