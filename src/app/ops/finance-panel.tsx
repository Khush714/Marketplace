"use client";

import { useCallback, useState } from "react";
import { BadgeCheck, Check, Clock, LoaderCircle, RefreshCw, ShieldAlert, Wallet, X } from "lucide-react";
import { cn } from "@/lib/domain";
import { useToast } from "@/lib/toast";

type OpsCall = <T>(url: string, init?: RequestInit) => Promise<T>;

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

function fmt(paise: number): string {
  return `₹${(paise / 100).toLocaleString("en-IN")}`;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "-";
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function statusClass(status: string): string {
  switch (status) {
    case "PAID": return "bg-mint-500/10 text-mint-300 border border-mint-500/25";
    case "APPROVED": return "bg-ember-500/10 text-ember-300 border border-ember-500/25";
    case "PROCESSING": return "bg-cream-500/10 text-cream-400 border border-cream-500/25";
    case "FAILED": return "bg-chili-500/10 text-chili-400 border border-chili-500/25";
    case "DRAFT": return "bg-white/8 text-cream-400 border border-white/10";
    case "CANCELLED": return "bg-coal/50 text-cream-500 border border-white/10";
    default: return "bg-white/8 text-cream-400 border border-white/10";
  }
}

export function FinancePanel({ canAct, call, restaurantId }: { canAct: boolean; call: OpsCall; restaurantId: string }) {
  const { toast } = useToast();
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
    } catch (e) {
      toast(e instanceof Error ? e.message : "Approval failed", { kind: "error" });
    } finally {
      setBusy(null);
    }
  };

  const approveRequest = async (requestId: number) => {
    setBusy(String(requestId));
    try {
      const d = await call<{ ok: boolean; error?: string }>(`/api/admin/settlement-schedule-requests/${requestId}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decisionReason: "Approved via ops console", actor: "ops" }),
      });
      if (!d.ok) {
        toast(d.error || "Approval failed", { kind: "error" });
        return;
      }
      toast("Schedule change approved", { kind: "success" });
      void load();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Approval failed", { kind: "error" });
    } finally {
      setBusy(null);
    }
  };

  const rejectRequest = async (requestId: number) => {
    setBusy(String(requestId));
    try {
      const d = await call<{ ok: boolean; error?: string }>(`/api/admin/settlement-schedule-requests/${requestId}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decisionReason: "Rejected via ops console", actor: "ops" }),
      });
      if (!d.ok) {
        toast(d.error || "Rejection failed", { kind: "error" });
        return;
      }
      toast("Schedule change rejected", { kind: "success" });
      void load();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Rejection failed", { kind: "error" });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="ops-finance-panel glass mt-5 rounded-3xl p-5 md:p-7">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-display text-base font-bold text-cream-50">
            <Wallet className="size-4.5 text-ember-400" /> Finance &amp; payouts
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-cream-400">
            Settlement batches, schedule change requests, and reconciliation.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={!canAct || !!busy}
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

      {!loaded && (
        <p className="mt-4 text-xs text-cream-400">Loading payout data…</p>
      )}

      {/* Settlement batches */}
      <section className="ops-finance-section mt-7">
        <h3 className="ops-finance-heading mb-3 flex items-center gap-2 font-display text-lg font-bold text-cream-50">
          <ShieldAlert className="size-3.5" /> Payout batches
        </h3>
        {!loaded ? (
          <p className="text-xs text-cream-400">Loading…</p>
        ) : batches.length === 0 ? (
          <p className="rounded-xl border border-dashed border-white/12 bg-white/[0.03] px-4 py-6 text-center text-xs text-cream-500">
            No payout batches found.
          </p>
        ) : (
          <div className="ops-finance-table-scroll">
            <table className="ops-finance-table payout-batches-table">
              <thead>
                <tr className="border-b border-white/10 mb-3">
                  <th className="text-left font-bold text-cream-500">Reference</th>
                  <th className="text-left font-bold text-cream-500">Restaurant</th>
                  <th className="text-left font-bold text-cream-500">Cycle</th>
                  <th className="text-left font-bold text-cream-500">Period</th>
                  <th className="font-bold text-cream-500">Net</th>
                  <th className="font-bold text-cream-500">Lines</th>
                  <th className="text-left font-bold text-cream-500">Status</th>
                  <th className="text-left font-bold text-cream-500">Action</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id} className="border-b border-white/5">
                    <td className="font-mono text-xs font-bold text-cream-300">{b.reference}</td>
                    <td className="text-xs text-cream-400">#{b.restaurantId}</td>
                    <td className="text-xs text-cream-400">{b.cycle}</td>
                    <td className="text-xs text-cream-400">{fmtDate(b.targetProcessingDate)}</td>
                    <td className="font-mono text-xs text-cream-300">{fmt(b.netCents)}</td>
                    <td className="text-xs text-cream-400">{b.lineCount}</td>
                    <td className="text-xs font-medium">
                      <span className={cn("rounded-full px-2 py-0.5", statusClass(b.status))}>
                        {b.status}
                      </span>
                    </td>
                    <td className="text-xs">
                      {b.status === "DRAFT" && canAct ? (
                        <button
                          type="button"
                          onClick={() => void approveBatch(b.id)}
                          disabled={busy === b.id}
                          className="press flex items-center gap-1.5 rounded-xl bg-white/8 px-3 py-1.5 text-xs font-semibold text-cream-200 transition-colors hover:bg-white/12 disabled:opacity-50"
                        >
                          {busy === b.id ? <LoaderCircle className="size-3 animate-spin" /> : <Check className="size-3.5" />}
                          Approve
                        </button>
                      ) : (
                        <span className="text-[11px] text-cream-500">{b.status === "APPROVED" ? "Approved" : b.status}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Schedule change requests */}
      <section className="ops-finance-section mt-7">
        <h3 className="ops-finance-heading flex items-center gap-2 font-display text-lg font-bold text-cream-50">
          <Check className="size-3.5 text-chili-400" /> Schedule change requests
        </h3>
        {!loaded ? (
          <p className="text-xs text-cream-400">Loading…</p>
        ) : scheduleRequests.length === 0 ? (
          <p className="rounded-xl border border-dashed border-white/12 bg-white/[0.03] px-4 py-6 text-center text-xs text-cream-500">
            No pending schedule change requests.
          </p>
        ) : (
          <div className="ops-finance-table-scroll">
            <table className="ops-finance-table schedule-requests-table">
              <thead>
                <tr className="border-b border-white/10 mb-3">
                  <th className="text-left font-bold text-cream-500">Restaurant</th>
                  <th className="text-left font-bold text-cream-500">Requested cycle</th>
                  <th className="text-left font-bold text-cream-500">Effective from</th>
                  <th className="text-left font-bold text-cream-500">Requested by</th>
                  <th className="text-left font-bold text-cream-500">Created</th>
                  <th className="font-bold text-cream-500">Decision</th>
                  <th className="text-left font-bold text-cream-500">Action</th>
                </tr>
              </thead>
              <tbody>
                {scheduleRequests.map((r) => (
                  <tr key={r.id} className="border-b border-white/5">
                    <td className="font-mono text-xs font-bold text-cream-300">#{r.restaurantId}</td>
                    <td className="text-xs text-cream-400">{r.requestedCycle}</td>
                    <td className="text-xs text-cream-400">{fmtDate(r.requestedEffectiveAt)}</td>
                    <td className="text-xs text-cream-400">{r.requestedBy}</td>
                    <td className="text-xs text-cream-400">{fmtDate(r.createdAt)}</td>
                    <td className="text-xs font-medium">
                      {r.decision ? (
                        <span className={cn("rounded-full px-2 py-0.5", r.decision === "APPROVED" ? "bg-mint-500/10 text-mint-300" : r.decision === "REJECTED" ? "bg-chili-500/10 text-chili-400" : "bg-cream-500/10 text-cream-400")}>
                          {r.decision}
                        </span>
                      ) : (
                        <span className="text-[11px] text-cream-500">Pending</span>
                      )}
                    </td>
                    <td className="text-xs">
                      {(r.decision === null || r.decision === "PENDING") && canAct ? (
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => void approveRequest(r.id)}
                            disabled={busy === String(r.id)}
                            className="press flex items-center gap-1.5 rounded-xl bg-mint-500/10 px-3 py-1.5 text-xs font-bold text-mint-300 transition-colors hover:bg-mint-500/20 disabled:opacity-50"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => void rejectRequest(r.id)}
                            disabled={busy === String(r.id)}
                            className="press flex items-center gap-1.5 rounded-xl bg-white/8 px-3 py-1.5 text-xs font-bold text-cream-200 transition-colors hover:bg-white/12 disabled:opacity-50"
                          >
                            Deny
                          </button>
                        </div>
                      ) : r.decision === "APPROVED" ? (
                        <span className="text-[11px] text-mint-300">
                          Approved → {r.requestedCycle}{r.requestedEffectiveAt ? ` from ${fmtDate(r.requestedEffectiveAt)}` : ""}
                        </span>
                      ) : (
                        <span className="text-[11px] text-cream-500">{r.decisionReason || "Rejected"}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}
