"use client";

import { useCallback, useState } from "react";
import { RefreshCw, Store } from "lucide-react";
import { cn } from "@/lib/domain";
import { useToast } from "@/lib/toast";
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
    <section className="glass mt-5 rounded-3xl p-5 md:p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-display text-base font-bold text-cream-50">
            <Store className="size-4.5 text-ember-400" /> Live connections
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-cream-500">
            Restaurants bound to a Marketplace external id.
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
        <p className="mt-4 rounded-xl border border-chili-500/30 bg-chili-600/10 px-3.5 py-2.5 text-xs text-chili-300">
          {error}
        </p>
      )}

      {canAct && !error && loaded && (
        <div className="mt-4">
          {rows.length === 0 ? (
            <p className="rounded-xl border border-dashed border-white/12 bg-white/[0.03] px-4 py-6 text-center text-xs text-cream-500">
              No POS connections yet.
            </p>
          ) : (
            <ul className="space-y-2">
              {rows.map((c) => (
                <li
                  key={c.id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-white/[0.045] px-3.5 py-2.5"
                >
                  <span className="text-sm font-semibold text-cream-100">{c.restaurantName}</span>
                  <span className="font-mono text-[11px] text-cream-500">{c.marketplace}</span>
                  <span
                    className={cn(
                      "ml-auto rounded-full px-2 py-0.5 text-[10px] font-bold",
                      c.status === "active"
                        ? "bg-mint-500/12 text-mint-400"
                        : "bg-white/8 text-cream-300",
                    )}
                  >
                    {c.status}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {!canAct && !loaded && (
        <p className="mt-4 rounded-xl border border-dashed border-white/12 bg-white/[0.03] px-4 py-6 text-center text-xs text-cream-500">
          Paste the ops token to enable actions.
        </p>
      )}
    </section>
  );
}
