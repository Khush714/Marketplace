"use client";

import { useCallback, useState } from "react";
import { Check, CheckCircle2, RefreshCw, ShieldAlert, Wallet, X } from "lucide-react";
import { cn, date, inr } from "./format";
import { useOpsConsole, type OpsCall } from "./ops-console";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  PageHeader,
  StatCard,
  StatusPill,
  TableScroll,
  TableWrap,
  thClass,
  tdClass,
  useToast,
} from "./ui";

type PayoutBatch = {
  id: string;
  reference: string;
  restaurantId: number;
  cycle: string;
  status: string;
  periodStart: string;
  periodEnd: string;
  targetProcessingDate: string | null;
  netCents: number;
  lineCount: number;
  checksum: string;
  approvedAt: string | null;
  paidAt: string | null;
};

type ScheduleRequest = {
  id: number;
  restaurantId: number;
  requestedCycle: string;
  requestedWeeklyDay: string | null;
  requestedEffectiveAt: string | null;
  decision: string | null;
  decisionReason: string | null;
  requestedBy: string;
  reason: string | null;
  createdAt: string;
};

export function FinancePanel({ canAct, call, restaurantId }: { canAct: boolean; call: OpsCall; restaurantId: string }) {
  const { toast } = useToast();
  const { refreshMeta } = useOpsConsole();
  const [batches, setBatches] = useState<PayoutBatch[]>([]);
  const [scheduleRequests, setScheduleRequests] = useState<ScheduleRequest[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    if (!canAct) return;
    try {
      const [b, r] = await Promise.all([
        call<{ ok: boolean; batches: PayoutBatch[] }>("/api/admin/payout-batches"),
        call<{ ok: boolean; requests: ScheduleRequest[] }>("/api/admin/settlement-schedule-requests"),
      ]);
      setBatches(b.ok ? b.batches : []);
      setScheduleRequests(r.ok ? r.requests : []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load payout data");
    } finally {
      setLoaded(true);
    }
  }, [call, canAct]);

  const approveBatch = async (batchId: string) => {
    setBusy(batchId);
    try {
      const d = await call<{ ok: boolean; error?: string; batch?: PayoutBatch }>(`/api/admin/payout-batches/${batchId}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ checksum: "", actor: "ops" }),
      });
      if (!d.ok) {
        toast(d.error || "Approval failed", { kind: "error" });
        return;
      }
      toast(`Batch ${d.batch?.reference} approved`, { kind: "success" });
      void load();
      void refreshMeta();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Approval failed", { kind: "error" });
    } finally {
      setBusy(null);
    }
  };

  const decideRequest = async (requestId: number, decision: "approve" | "reject") => {
    setBusy(String(requestId));
    try {
      const d = await call<{ ok: boolean; error?: string }>(`/api/admin/settlement-schedule-requests/${requestId}/${decision}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decisionReason: decision === "approve" ? "Approved via ops console" : "Rejected via ops console", actor: "ops" }),
      });
      if (!d.ok) {
        toast(d.error || "Decision failed", { kind: "error" });
        return;
      }
      toast(decision === "approve" ? "Schedule change approved" : "Schedule change rejected", { kind: "success" });
      void load();
      void refreshMeta();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Decision failed", { kind: "error" });
    } finally {
      setBusy(null);
    }
  };

  const pending = batches.filter((b) => b.status === "DRAFT" || b.status === "pending_approval");
  const pendingValue = pending.reduce((sum, b) => sum + (b.netCents ?? 0), 0);
  const pendingRequests = scheduleRequests.filter((r) => r.decision === null || r.decision === "PENDING");

  return (
    <div>
      <PageHeader
        icon={Wallet}
        eyebrow="Finance"
        title="Payouts & settlements"
        description="Approve settlement batches, review cycle change requests and track payout lifecycle."
        actions={
          <Button variant="secondary" onClick={() => void load()} disabled={!canAct || !!busy}>
            <RefreshCw className={cn(!!busy && "animate-spin", "size-4")} /> Refresh
          </Button>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard index={0} label="Payout batches" value={batches.length} icon={Wallet} />
        <StatCard index={1} label="Pending approval" value={pending.length} icon={ShieldAlert} delta={inr(pendingValue)} deltaPositive={pending.length === 0} />
        <StatCard index={2} label="Schedule requests" value={pendingRequests.length} icon={CheckCircle2} delta={pendingRequests.length === 0 ? "Clear" : "Awaiting decision"} deltaPositive={pendingRequests.length === 0} />
        <StatCard index={3} label="Paid batches" value={batches.filter((b) => b.status === "PAID" || b.status === "paid").length} icon={Check} />
      </div>

      {error ? <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">{error}</div> : null}

      <Card className="overflow-hidden p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 p-5 pb-4">
          <div>
            <h2 className="font-display text-lg font-bold text-stone-50">Payout batches</h2>
            <p className="mt-0.5 text-xs text-stone-500">Settlement runs by reference, cycle and net value</p>
          </div>
          <Badge tone="brand" dot>{batches.length} total</Badge>
        </div>
        <TableWrap className="rounded-none border-0 border-t border-white/[0.07]">
          <TableScroll>
            <table className="w-full min-w-[860px]">
              <thead>
                <tr className="border-b border-white/[0.07] bg-white/[0.025]">
                  <th className={thClass}>Reference</th>
                  <th className={thClass}>Restaurant</th>
                  <th className={thClass}>Cycle</th>
                  <th className={thClass}>Target date</th>
                  <th className={thClass}>Net</th>
                  <th className={thClass}>Lines</th>
                  <th className={thClass}>Status</th>
                  <th className={thClass}>Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {batches.map((b) => (
                  <tr key={b.id} className="transition-colors hover:bg-white/[0.03]">
                    <td className={cn(tdClass, "font-mono text-[12px] font-bold text-brand-200")}>{b.reference}</td>
                    <td className={tdClass}>#{b.restaurantId}</td>
                    <td className={tdClass}>{b.cycle}</td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-[13px] text-stone-300">{date(b.targetProcessingDate)}</td>
                    <td className="tabular px-4 py-3.5 text-[13px] font-bold text-stone-100">{inr(b.netCents)}</td>
                    <td className="tabular px-4 py-3.5 text-[13px] text-stone-300">{b.lineCount}</td>
                    <td className="px-4 py-3.5"><StatusPill status={b.status} /></td>
                    <td className="px-4 py-3.5">
                      {b.status === "DRAFT" && canAct ? (
                        <Button size="sm" variant="success" loading={busy === b.id} onClick={() => void approveBatch(b.id)}>
                          <Check className="size-3.5" /> Approve
                        </Button>
                      ) : (
                        <span className="text-[11.5px] text-stone-500">{b.status}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {loaded && batches.length === 0 ? (
              <EmptyState icon={Wallet} title="No payout batches" description="Settlement runs appear here once generated." />
            ) : null}
          </TableScroll>
        </TableWrap>
      </Card>

      <Card className="mt-5 overflow-hidden p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 p-5 pb-4">
          <div>
            <h2 className="font-display text-lg font-bold text-stone-50">Schedule change requests</h2>
            <p className="mt-0.5 text-xs text-stone-500">Restaurant requests to change their settlement cycle</p>
          </div>
          <Badge tone={pendingRequests.length ? "warning" : "success"} dot>{pendingRequests.length} pending</Badge>
        </div>
        <TableWrap className="rounded-none border-0 border-t border-white/[0.07]">
          <TableScroll>
            <table className="w-full min-w-[860px]">
              <thead>
                <tr className="border-b border-white/[0.07] bg-white/[0.025]">
                  <th className={thClass}>Restaurant</th>
                  <th className={thClass}>Requested cycle</th>
                  <th className={thClass}>Effective from</th>
                  <th className={thClass}>Requested by</th>
                  <th className={thClass}>Created</th>
                  <th className={thClass}>Decision</th>
                  <th className={thClass}>Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {scheduleRequests.map((r) => (
                  <tr key={r.id} className="transition-colors hover:bg-white/[0.03]">
                    <td className={cn(tdClass, "font-mono font-bold")}>#{r.restaurantId}</td>
                    <td className={tdClass}>{r.requestedCycle}</td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-[13px] text-stone-300">{date(r.requestedEffectiveAt)}</td>
                    <td className={tdClass}>{r.requestedBy}</td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-[13px] text-stone-300">{date(r.createdAt)}</td>
                    <td className="px-4 py-3.5">
                      {r.decision ? <StatusPill status={r.decision} /> : <Badge tone="warning">Pending</Badge>}
                    </td>
                    <td className="px-4 py-3.5">
                      {(r.decision === null || r.decision === "PENDING") && canAct ? (
                        <div className="flex gap-2">
                          <Button size="sm" variant="success" loading={busy === String(r.id)} onClick={() => void decideRequest(r.id, "approve")}>
                            Approve
                          </Button>
                          <Button size="sm" variant="danger" loading={busy === String(r.id)} onClick={() => void decideRequest(r.id, "reject")}>
                            <X className="size-3.5" /> Deny
                          </Button>
                        </div>
                      ) : r.decision === "APPROVED" ? (
                        <span className="text-[11.5px] text-emerald-300">
                          Approved → {r.requestedCycle}{r.requestedEffectiveAt ? ` from ${date(r.requestedEffectiveAt)}` : ""}
                        </span>
                      ) : (
                        <span className="text-[11.5px] text-stone-500">{r.decisionReason || "Rejected"}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {loaded && scheduleRequests.length === 0 ? (
              <EmptyState icon={CheckCircle2} title="No schedule change requests" description="New restaurant cycle requests appear here." />
            ) : null}
          </TableScroll>
        </TableWrap>
      </Card>
    </div>
  );
}
