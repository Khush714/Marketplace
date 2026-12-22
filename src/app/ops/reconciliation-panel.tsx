"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Scale, ShieldCheck } from "lucide-react";
import { dateTime, inr } from "./format";
import { useOpsConsole, type OpsCall } from "./ops-console";
import { Badge, Button, Card, EmptyState, Field, Modal, PageHeader, StatCard, StatusPill, TableScroll, TableWrap, Textarea, useToast } from "./ui";

type ExceptionRow = {
  id: number;
  batchId: string | null;
  reference: string | null;
  expectedAmountPaise: number;
  actualAmountPaise: number;
  variancePaise: number;
  status: string;
  exceptionKind: string | null;
  exceptionDetail: string | null;
  createdAt: string;
};

export function ReconciliationPanel({ canAct, call, restaurantId }: { canAct: boolean; call: OpsCall; restaurantId: string }) {
  const { toast } = useToast();
  const { refreshMeta } = useOpsConsole();
  const [rows, setRows] = useState<ExceptionRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [target, setTarget] = useState<ExceptionRow | null>(null);
  const [note, setNote] = useState("");
  const [resolving, setResolving] = useState(false);

  const load = useCallback(async () => {
    if (!canAct || !restaurantId) return;
    setBusy(true);
    setError(null);
    try {
      const d = await call<{ exceptions?: ExceptionRow[] }>(`/api/admin/payout-reconciliation?restaurantId=${encodeURIComponent(restaurantId)}`);
      setRows(d.exceptions ?? []);
      setLoaded(true);
    } catch (e) {
      setRows([]);
      setError(e instanceof Error ? e.message : "Could not load reconciliation exceptions");
    } finally {
      setBusy(false);
    }
  }, [call, canAct, restaurantId]);

  useEffect(() => {
    const initial = window.setTimeout(() => void load(), 0);
    window.addEventListener("crave:mutated", load);
    return () => {
      window.clearTimeout(initial);
      window.removeEventListener("crave:mutated", load);
    };
  }, [load]);

  const resolve = async () => {
    if (!target || !restaurantId || !note.trim()) return;
    setResolving(true);
    try {
      await call(`/api/admin/payout-reconciliation/${target.id}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ restaurantId: Number(restaurantId), resolutionNote: note.trim(), resolvedBy: "ops" }),
      });
      toast("Exception resolved", { kind: "success" });
      setTarget(null);
      setNote("");
      void load();
      void refreshMeta();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not resolve exception", { kind: "error" });
    } finally {
      setResolving(false);
    }
  };

  const totalVariance = rows.reduce((sum, r) => sum + Math.abs(r.variancePaise ?? 0), 0);
  const exceptionCount = rows.filter((r) => r.status === "exception").length;

  return (
    <div>
      <PageHeader
        eyebrow="Finance"
        title="Reconciliation"
        description="Compare settlement batches against bank payouts and clear any variance with a recorded resolution note."
        actions={
          <Button variant="secondary" onClick={() => void load()} disabled={!canAct || busy || !restaurantId}>
            <RefreshCw className={busy ? "size-4 animate-spin" : "size-4"} /> Refresh
          </Button>
        }
      />

      {!restaurantId ? (
        <Card className="p-8 text-center">
          <ShieldCheck className="mx-auto size-8 text-brand-400" />
          <h2 className="mt-3 font-display text-base font-bold text-stone-100">Restaurant scope required</h2>
          <p className="mt-1 text-sm text-stone-500">Verify an owner key to inspect this restaurant&apos;s reconciliation ledger.</p>
        </Card>
      ) : (
        <>
          <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <StatCard index={0} label="Open exceptions" value={rows.length} icon={Scale} delta={rows.length === 0 ? "Clear" : "Action needed"} deltaPositive={rows.length === 0} />
            <StatCard index={1} label="Hard exceptions" value={exceptionCount} icon={Scale} delta="Bank variance" deltaPositive={exceptionCount === 0} />
            <StatCard index={2} label="Absolute variance" value={inr(totalVariance)} icon={Scale} delta="Across open rows" deltaPositive={totalVariance === 0} />
          </div>

          {error ? (
            <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">{error}</div>
          ) : null}

          <TableWrap>
            <TableScroll>
              <table className="w-full min-w-[760px]">
                <thead>
                  <tr className="border-b border-white/[0.07] bg-white/[0.025]">
                    <th className="px-5 py-3 text-left text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Reference</th>
                    <th className="px-4 py-3 text-left text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Expected</th>
                    <th className="px-4 py-3 text-left text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Actual</th>
                    <th className="px-4 py-3 text-left text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Variance</th>
                    <th className="px-4 py-3 text-left text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Status</th>
                    <th className="px-4 py-3 text-left text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Detected</th>
                    <th className="px-5 py-3 text-right text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {rows.map((r) => (
                    <tr key={r.id} className="transition-colors hover:bg-white/[0.028]">
                      <td className="px-5 py-3.5">
                        <p className="font-mono text-[12.5px] font-bold text-brand-200">{r.reference ?? `#${r.id}`}</p>
                        {r.exceptionKind ? <Badge tone={r.exceptionKind === "missing" ? "warning" : "danger"}>{r.exceptionKind}</Badge> : null}
                      </td>
                      <td className="tabular px-4 py-3.5 text-[13px] font-bold text-stone-100">{inr(r.expectedAmountPaise)}</td>
                      <td className="tabular px-4 py-3.5 text-[13px] text-stone-300">{inr(r.actualAmountPaise)}</td>
                      <td className="tabular px-4 py-3.5 text-[13px] font-bold text-amber-300">{inr(r.variancePaise)}</td>
                      <td className="px-4 py-3.5"><StatusPill status={r.status} /></td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-[11.5px] text-stone-500">{dateTime(r.createdAt)}</td>
                      <td className="px-5 py-3.5 text-right">
                        <Button size="sm" variant="outline" onClick={() => { setTarget(r); setNote(""); }}>Resolve</Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {loaded && rows.length === 0 ? (
                <EmptyState icon={Scale} title="No open exceptions" description="Every settlement batch reconciles with its bank payout." />
              ) : null}
            </TableScroll>
          </TableWrap>
        </>
      )}

      <Modal
        open={target !== null}
        onClose={() => setTarget(null)}
        title="Resolve reconciliation exception"
        subtitle={target ? `${target.reference ?? `#${target.id}`} · variance ${inr(target.variancePaise)}` : undefined}
        footer={
          <>
            <Button variant="ghost" onClick={() => setTarget(null)}>Cancel</Button>
            <Button loading={resolving} disabled={!note.trim()} onClick={() => void resolve()}>Record resolution</Button>
          </>
        }
      >
        <Field label="Resolution note" hint="Recorded in the audit trail; does not mutate money.">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Bank settled in next cycle with UTR …" rows={4} />
        </Field>
      </Modal>
    </div>
  );
}
