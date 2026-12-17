"use client";

import { useCallback, useState } from "react";
import { Play, Store, Wallet } from "lucide-react";
import { cn } from "@/lib/domain";
import { useToast } from "@/lib/toast";

type OpsCall = <T>(url: string, init?: RequestInit) => Promise<T>;

interface PosDrainSummary {
  processed: number;
  delivered: number;
  retryScheduled: number;
  terminalFailed: number;
  skipped: number;
  errored: number;
}

export function WorkersPanel({ canAct, call, restaurantId }: { canAct: boolean; call: OpsCall; restaurantId: string }) {
  const { toast } = useToast();
  const [pos, setPos] = useState<PosDrainSummary | null>(null);
  const [payments, setPayments] = useState<string | null>(null);
  const [busy, setBusy] = useState<"pos" | "payments" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const drainPos = async () => {
    setBusy("pos");
    setError(null);
    try {
      const d = await call<PosDrainSummary>("/api/integrations/pos/drain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      setPos(d);
      toast("POS delivery drain finished", { sub: `${d.delivered} delivered` });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Drain failed");
    } finally {
      setBusy(null);
    }
  };

  const runPayments = async () => {
    setBusy("payments");
    setError(null);
    try {
      const d = await call<{ ok: boolean; drain: unknown; reconcile: unknown }>(
        "/api/integrations/payments/ops",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
      );
      setPayments(JSON.stringify(d, null, 2));
      toast("Payment pipeline processed", { kind: "success" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Payment ops failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="glass mt-5 rounded-3xl p-5 md:p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-display text-base font-bold text-cream-50">
            <Play className="size-4.5 text-ember-400" /> Workers
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-cream-500">
            The delivery and payment pipelines retry on their own schedule. These run one pass now.
          </p>
        </div>
      </div>

      {error && (
        <p className="mt-3 rounded-xl border border-chili-500/30 bg-chili-600/10 px-3.5 py-2.5 text-xs text-chili-300">
          {error}
        </p>
      )}

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={drainPos}
          disabled={!canAct || busy !== null}
          className="press flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-b from-ember-400 to-chili-600 py-3 text-sm font-bold text-white shadow-glow disabled:opacity-50"
        >
          {busy === "pos" ? <span className="size-4 animate-spin" /> : <Store className="size-4" />}
          Drain POS deliveries
        </button>
        <button
          type="button"
          onClick={runPayments}
          disabled={!canAct || busy !== null}
          className="press flex items-center justify-center gap-2 rounded-2xl bg-white/8 py-3 text-sm font-bold text-cream-50 transition-colors hover:bg-white/12 disabled:opacity-50"
        >
          {busy === "payments" ? <span className="size-4 animate-spin" /> : <Wallet className="size-4" />}
          Reconcile payments
        </button>
      </div>

      {pos && (
        <dl className="mt-4 grid gap-3 sm:grid-cols-3">
          {["processed", "delivered", "retryScheduled", "terminalFailed", "skipped", "errored"].map(
            (label) => {
              const value = (pos as any)[label];
              return (
                <div key={label} className="rounded-xl bg-white/[0.045] px-3 py-2">
                  <dt className="text-cream-500">{label}</dt>
                  <dd className="font-bold text-cream-50 tabular-nums">{value}</dd>
                </div>
              );
            })
          }
        </dl>
      )}

      {payments && (
        <pre className="mt-4 max-h-64 overflow-auto rounded-2xl bg-black/40 p-3.5 text-[11px] leading-relaxed text-cream-300">
          {payments}
        </pre>
      )}
    </section>
  );
}
