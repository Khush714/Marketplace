"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ClipboardCheck,
  KeyRound,
  LifeBuoy,
  ReceiptText,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { cx, inrCompact, timeAgo } from "./format";
import { useOpsConsole, type OpsCall } from "./ops-console";
import { Badge, BarsChart, Card, PageHeader, StatCard, StatusPill } from "./ui";

const QUICK_ACTIONS = [
  { href: "/ops/codes", label: "Onboarding codes", desc: "Mint partner & POS codes", icon: KeyRound, badgeKey: "codesActive" as const },
  { href: "/ops/payouts", label: "Approve payouts", desc: "Batches awaiting approval", icon: Wallet, badgeKey: "batchesPending" as const },
  { href: "/ops/provisioning", label: "Listing provisioning", desc: "Owner keys, POS link, featured", icon: ClipboardCheck, badgeKey: "restaurantsPending" as const },
  { href: "/ops/support", label: "Support inbox", desc: "Open customer & partner threads", icon: LifeBuoy, badgeKey: "ticketsOpen" as const },
];

const alertStyles = {
  critical: { wrap: "border-rose-500/25 bg-rose-500/[0.08]", icon: "text-rose-300", Icon: AlertTriangle },
  warning: { wrap: "border-amber-500/25 bg-amber-500/[0.08]", icon: "text-amber-300", Icon: AlertTriangle },
  info: { wrap: "border-sky-500/25 bg-sky-500/[0.08]", icon: "text-sky-300", Icon: CheckCircle2 },
};

type Batch = { id: string; status: string; netCents: number; cycle: string; createdAt?: string };
type AuditRow = { id: number; event: string; actor: string; createdAt: string; restaurantSlug?: string | null };

export function OverviewPanel({ canAct, call, restaurantId }: { canAct: boolean; call: OpsCall; restaurantId: string }) {
  const { meta, verified, open } = useOpsConsole();
  const counts = meta.counts;
  const alerts = meta.alerts;
  const [batches, setBatches] = useState<Batch[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);

  const load = useCallback(async () => {
    if (!canAct) return;
    const [b, a] = await Promise.allSettled([
      call<{ batches?: Batch[] }>("/api/admin/payout-batches"),
      call<{ rows?: AuditRow[] }>("/api/ops/integration-audit?limit=8"),
    ]);
    if (b.status === "fulfilled") setBatches(b.value.batches ?? []);
    if (a.status === "fulfilled") setAudit(a.value.rows ?? []);
  }, [call, canAct]);

  useEffect(() => {
    const initial = window.setTimeout(() => void load(), 0);
    window.addEventListener("crave:mutated", load);
    return () => {
      window.clearTimeout(initial);
      window.removeEventListener("crave:mutated", load);
    };
  }, [load]);

  const pendingValue = batches.filter((b) => b.status === "pending_approval").reduce((sum, b) => sum + (b.netCents ?? 0), 0);
  const byStatus = ["approved", "pending_approval", "processing", "paid", "failed", "cancelled"].map((status) => ({
    label: status.replace(/_/g, " "),
    value: batches.filter((b) => b.status === status).length,
  }));

  return (
    <div>
      <PageHeader
        eyebrow="Marketplace operations"
        title="Ops overview"
        description="The pulse of the Crave marketplace — codes, provisioning, payouts, fleet and platform alerts."
        actions={
          <>
            <Link href="/ops/support" className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-white/[0.06] px-4 text-sm font-semibold text-stone-200 transition hover:bg-white/[0.12]">
              Support inbox
            </Link>
            <Link href="/ops/codes" className="inline-flex h-10 items-center gap-2 rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 px-4 text-sm font-semibold text-white shadow-[0_10px_30px_-10px_rgb(249,87,18,0.7)] transition hover:brightness-110">
              Onboarding codes <ArrowRight className="size-4" />
            </Link>
          </>
        }
      />

      {/* KPI row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard index={0} label="Open support threads" value={counts.ticketsOpen ?? 0} icon={LifeBuoy} delta="Inbox" deltaPositive={(counts.ticketsOpen ?? 0) === 0} deltaLabel="Across customer & partner threads" />
        <StatCard index={1} label="Active onboarding codes" value={counts.codesActive ?? 0} icon={KeyRound} delta="Unused" deltaPositive deltaLabel="Claimable restaurant credentials" />
        <StatCard index={2} label="Payouts awaiting approval" value={counts.batchesPending ?? 0} icon={Wallet} delta={inrCompact(pendingValue)} deltaPositive={(counts.batchesPending ?? 0) === 0} deltaLabel="Value of pending settlement batches" />
        <StatCard index={3} label="Queue failures" value={counts.workersFailed ?? 0} icon={ShieldCheck} delta={(counts.workersFailed ?? 0) === 0 ? "Healthy" : "Critical"} deltaPositive={(counts.workersFailed ?? 0) === 0} deltaLabel="Terminal delivery / payment failures" />
      </div>

      {/* Quick actions */}
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {QUICK_ACTIONS.map((q, i) => {
          const badge = counts[q.badgeKey] ?? 0;
          const Icon = q.icon;
          return (
            <Link
              key={q.href}
              href={q.href}
              className="panel panel-hover group animate-fade-up flex items-center gap-3.5 p-4"
              style={{ animationDelay: `${120 + i * 60}ms` }}
            >
              <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-500/[0.14] text-brand-300 ring-1 ring-brand-500/25 transition-transform duration-300 group-hover:scale-110">
                <Icon className="size-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-[13.5px] font-bold text-stone-100">
                  <span className="truncate">{q.label}</span>
                  {badge > 0 ? <Badge tone="brand">{badge}</Badge> : null}
                </span>
                <span className="mt-0.5 block truncate text-[11.5px] text-stone-500">{q.desc}</span>
              </span>
              <ArrowUpRight className="size-4 shrink-0 text-stone-600 transition-all duration-300 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-brand-400" />
            </Link>
          );
        })}
      </div>

      {/* Main grid */}
      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-3">
        <div className="space-y-5 xl:col-span-2">
          <Card className="p-5 md:p-6">
            <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-bold text-stone-50">Payout batch pipeline</h2>
                <p className="mt-0.5 text-xs text-stone-500">Settlement batches by lifecycle status</p>
              </div>
              <div className="flex items-center gap-2">
                <Badge tone="brand" dot>Live</Badge>
                <span className="rounded-lg border border-white/10 bg-white/[0.05] px-2.5 py-1 text-[11px] font-bold text-stone-400">{batches.length} batches</span>
              </div>
            </div>
            <BarsChart data={byStatus} height={190} />
            <div className="mt-4 grid grid-cols-3 gap-3 border-t border-white/[0.07] pt-4">
              {[
                { label: "Total batches", value: String(batches.length) },
                { label: "Pending approval", value: String(counts.batchesPending ?? 0) },
                { label: "Pending value", value: inrCompact(pendingValue) },
              ].map((s) => (
                <div key={s.label}>
                  <p className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">{s.label}</p>
                  <p className="tabular mt-1 font-display text-lg font-bold text-stone-100">{s.value}</p>
                </div>
              ))}
            </div>
          </Card>

          <Card className="overflow-hidden p-0">
            <div className="flex items-center justify-between gap-3 p-5 pb-4">
              <div>
                <h2 className="font-display text-lg font-bold text-stone-50">Recent audit events</h2>
                <p className="mt-0.5 text-xs text-stone-500">Latest redacted integration activity</p>
              </div>
              <Link href="/ops/audit" className="inline-flex items-center gap-1 text-xs font-bold text-brand-400 transition hover:text-brand-300">
                View all <ArrowRight className="size-3.5" />
              </Link>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] border-collapse">
                <thead>
                  <tr className="border-y border-white/[0.06] bg-white/[0.025]">
                    <th className="px-5 py-2.5 text-left text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Event</th>
                    <th className="px-4 py-2.5 text-left text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Actor</th>
                    <th className="px-4 py-2.5 text-left text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Restaurant</th>
                    <th className="px-5 py-2.5 text-right text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">When</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {audit.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-5 py-8 text-center text-xs text-stone-500">No recent audit events.</td>
                    </tr>
                  ) : (
                    audit.map((row) => (
                      <tr key={row.id} className="transition-colors hover:bg-white/[0.03]">
                        <td className="px-5 py-3 font-mono text-[12px] font-bold text-stone-200">{row.event}</td>
                        <td className="px-4 py-3"><StatusPill status={row.actor} /></td>
                        <td className="px-4 py-3 text-[13px] font-semibold text-stone-300">{row.restaurantSlug ?? "—"}</td>
                        <td className="px-5 py-3 text-right text-[11.5px] font-medium text-stone-500">{timeAgo(row.createdAt)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>

        {/* Right column */}
        <div className="space-y-5">
          <Card className="p-5 md:p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-stone-50">Attention needed</h2>
              <Badge tone={alerts.length ? "warning" : "success"} dot>{alerts.length ? `${alerts.length} alerts` : "Healthy"}</Badge>
            </div>
            <div className="space-y-2.5">
              {alerts.length === 0 ? (
                <div className="flex items-center gap-3 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.07] px-4 py-3.5 text-[13px] font-semibold text-emerald-300">
                  <CheckCircle2 className="size-4.5 shrink-0" /> Every queue and integration is healthy.
                </div>
              ) : (
                alerts.map((a) => {
                  const s = alertStyles[a.tone] ?? alertStyles.info;
                  return (
                    <div key={a.id} className={cx("flex items-start gap-3 rounded-xl border px-3.5 py-3", s.wrap)}>
                      <s.Icon className={cx("mt-0.5 size-4 shrink-0", s.icon)} />
                      <div className="min-w-0">
                        <p className="text-[13px] font-bold leading-snug text-stone-100">{a.title}</p>
                        <p className="mt-0.5 text-[11.5px] leading-relaxed text-stone-400">{a.detail}</p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </Card>

          <Card className="p-5 md:p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-stone-50">Access scope</h2>
              <Badge tone={verified ? "success" : open ? "warning" : "danger"} dot>
                {verified ? "Verified" : open ? "Dev open" : "Locked"}
              </Badge>
            </div>
            <p className="text-[13px] leading-relaxed text-stone-400">
              {verified
                ? `Every privileged call is scoped to restaurant ${restaurantId} through its verified owner key.`
                : open
                  ? "No owner key on this development deployment. Sign in with a key to scope actions to one restaurant."
                  : "Sign in with an owner key to unlock privileged actions."}
            </p>
            <dl className="mt-4 space-y-2 border-t border-white/[0.07] pt-4 text-xs">
              <div className="flex items-center justify-between">
                <dt className="text-stone-500">Restaurant scope</dt>
                <dd className="font-mono font-bold text-stone-200">{verified ? `#${restaurantId}` : "All"}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-stone-500">Delivery queues</dt>
                <dd className={cx("font-bold", (counts.workersFailed ?? 0) === 0 ? "text-emerald-300" : "text-rose-300")}>
                  {(counts.workersFailed ?? 0) === 0 ? "Operational" : `${counts.workersFailed} failed`}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-stone-500">Reconciliation</dt>
                <dd className="font-bold text-stone-200">{counts.reconciliationOpen ?? 0} open</dd>
              </div>
            </dl>
          </Card>

          <Card className="p-5 md:p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-stone-50">Platform health</h2>
              <ReceiptText className="size-4 text-stone-600" />
            </div>
            <ul className="space-y-2.5 text-[12.5px]">
              {[
                { label: "POS connections", href: "/ops/connections" },
                { label: "Workers & queues", href: "/ops/workers" },
                { label: "Identity transfers", href: "/ops/transfers" },
                { label: "Rider management", href: "/ops/riders" },
              ].map((item) => (
                <li key={item.href}>
                  <Link href={item.href} className="flex items-center justify-between rounded-xl border border-white/[0.07] bg-white/[0.03] px-3.5 py-2.5 font-semibold text-stone-300 transition hover:border-brand-500/30 hover:bg-brand-500/[0.07] hover:text-brand-200">
                    {item.label}
                    <ArrowUpRight className="size-3.5 text-stone-600" />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
