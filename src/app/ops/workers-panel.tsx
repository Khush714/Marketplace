"use client";

import { useState } from "react";
import { Cpu, Play, RefreshCw, Store, Wallet } from "lucide-react";
import { useOpsConsole, type OpsCall } from "./ops-console";
import { Card, useToast } from "./ui";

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
  const { refreshMeta } = useOpsConsole();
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
      void refreshMeta();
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
      void refreshMeta();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Payment ops failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <div className="mb-6">
        <p className="mb-2 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.24em] text-brand-400">
          <Cpu className="size-3.5" /> Operations
        </p>
        <h1 className="font-display text-[26px] font-bold leading-tight tracking-tight text-stone-50 md:text-[32px]">Workers &amp; queues</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-stone-400">
          The delivery and payment pipelines retry on their own schedule. These run one pass now.
        </p>
      </div>

      {error ? <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">{error}</div> : null}

      <div className="mb-5 grid gap-3 sm:grid-cols-2">
        <button type="button" onClick={drainPos} disabled={!canAct || busy !== null} className="panel panel-hover group flex items-center gap-4 p-5 text-left disabled:opacity-50">
          <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-brand-500/15 text-brand-300 ring-1 ring-brand-500/25 transition-transform duration-300 group-hover:scale-110">
            <Store className="size-5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-display text-[15px] font-bold text-stone-50">Drain POS deliveries</span>
            <span className="mt-0.5 block text-[11.5px] text-stone-500">One pass of the marketplace→POS journal</span>
          </span>
          {busy === "pos" ? <RefreshCw className="size-4 animate-spin text-brand-400" /> : <Play className="size-4 text-stone-600 transition group-hover:text-brand-400" />}
        </button>
        <button type="button" onClick={runPayments} disabled={!canAct || busy !== null} className="panel panel-hover group flex items-center gap-4 p-5 text-left disabled:opacity-50">
          <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-brand-500/15 text-brand-300 ring-1 ring-brand-500/25 transition-transform duration-300 group-hover:scale-110">
            <Wallet className="size-5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-display text-[15px] font-bold text-stone-50">Reconcile payments</span>
            <span className="mt-0.5 block text-[11.5px] text-stone-500">Drain provider events and settle orders</span>
          </span>
          {busy === "payments" ? <RefreshCw className="size-4 animate-spin text-brand-400" /> : <Play className="size-4 text-stone-600 transition group-hover:text-brand-400" />}
        </button>
      </div>

      {pos ? (
        <Card className="p-5 md:p-6">
          <h2 className="font-display text-lg font-bold text-stone-50">POS drain result</h2>
          <p className="mt-0.5 mb-4 text-xs text-stone-500">Counters from the last manual pass</p>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {["processed", "delivered", "retryScheduled", "terminalFailed", "skipped", "errored"].map((label, i) => (
              <div key={label} className="rounded-xl border border-white/[0.07] bg-white/[0.03] px-3.5 py-3">
                <dt className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">{label}</dt>
                <dd className="tabular mt-1 font-display text-xl font-bold text-stone-50">{String((pos as any)[label])}</dd>
              </div>
            ))}
          </dl>
        </Card>
      ) : null}

      {payments ? (
        <Card className="p-5 md:p-6">
          <h2 className="font-display text-lg font-bold text-stone-50">Payment pipeline result</h2>
          <pre className="mt-3 max-h-64 overflow-auto rounded-xl bg-black/40 p-3.5 text-[11px] leading-relaxed text-stone-300">{payments}</pre>
        </Card>
      ) : null}

      {!pos && !payments ? (
        <Card className="p-8 text-center">
          <Cpu className="mx-auto size-8 text-stone-600" />
          <p className="mt-3 text-sm font-semibold text-stone-400">No manual run yet</p>
          <p className="mt-1 text-xs text-stone-600">Trigger a drain above to inspect its counters.</p>
        </Card>
      ) : null}
    </div>
  );
}
