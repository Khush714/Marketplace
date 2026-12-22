"use client";

import { useCallback, useState } from "react";
import { Ban, CheckCircle2, KeyRound, MinusCircle, Plus, RefreshCw, ShieldCheck, UserRoundCheck } from "lucide-react";
import { cn, date } from "./format";
import { useToast } from "./ui";
import type { ConnectionCodeDto } from "@/lib/types";

type OpsCall = <T>(url: string, init?: RequestInit) => Promise<T>;

export function CodesPanel({ canAct, call, restaurantId }: { canAct: boolean; call: OpsCall; restaurantId: string }) {
  const { toast } = useToast();
  const [codes, setCodes] = useState<ConnectionCodeDto[]>([]);
  const [last, setLast] = useState<ConnectionCodeDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!canAct) return;
    setBusy(true);
    try {
      const d = await call<{ codes: ConnectionCodeDto[] }>("/api/partner/codes");
      setCodes(d.codes ?? []);
      setError(null);
      setLoaded(true);
    } catch (e) {
      setCodes([]);
      setError(e instanceof Error ? e.message : "Could not load codes");
    } finally {
      setBusy(false);
    }
  }, [call, canAct]);

  const mint = async () => {
    setBusy(true);
    try {
      const d = await call<{ code: ConnectionCodeDto }>("/api/partner/codes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      setLast(d.code);
      setCopied(false);
      toast("Connection code minted", { kind: "success" });
      void load();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not mint a code", { kind: "error" });
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (code: string) => {
    setRevoking(code);
    try {
      await call(`/api/partner/codes/${encodeURIComponent(code)}`, { method: "DELETE" });
      toast(`${code} revoked`, { kind: "success", sub: "It can no longer be redeemed" });
      setLast((prev) => (prev?.code === code ? null : prev));
      void load();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not revoke the code", { kind: "error" });
    } finally {
      setRevoking(null);
      setConfirming(null);
    }
  };

  const copy = async () => {
    if (!last) return;
    try {
      await navigator.clipboard.writeText(last.code);
      setCopied(true);
    } catch {
      toast("Copy failed", { kind: "error" });
    }
  };

  const unused = codes.filter((c) => c.status === "unused").length;
  const used = codes.filter((c) => c.status === "used").length;
  const revoked = codes.filter((c) => c.status === "revoked").length;

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="mb-2 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.24em] text-brand-400">
            <KeyRound className="size-3.5" /> Operations
          </p>
          <h1 className="font-display text-[26px] font-bold leading-tight tracking-tight text-stone-50 md:text-[32px]">Onboarding codes</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-stone-400">
            A code is the single-use capability that lets a restaurant claim its listing. Withdraw one that leaked or went to the wrong address — a redeemed code cannot be revoked.
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <button type="button" onClick={() => void load()} disabled={!canAct || busy} className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-white/[0.06] px-4 text-sm font-semibold text-stone-200 transition hover:bg-white/[0.12] disabled:opacity-50">
            <RefreshCw className={cn("size-4", busy && "animate-spin")} /> Load
          </button>
          <button type="button" onClick={mint} disabled={!canAct || busy} className="inline-flex h-10 items-center gap-2 rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 px-4 text-sm font-semibold text-white shadow-[0_10px_30px_-10px_rgb(249,87,18,0.7)] transition hover:brightness-110 disabled:opacity-50">
            <Plus className="size-4" /> Mint code
          </button>
        </div>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[
          { label: "Total codes", value: codes.length, icon: KeyRound },
          { label: "Unused", value: unused, icon: ShieldCheck },
          { label: "Redeemed", value: used, icon: UserRoundCheck },
          { label: "Revoked", value: revoked, icon: Ban },
        ].map((s, i) => (
          <div key={s.label} className="panel panel-hover animate-fade-up flex items-start justify-between p-4" style={{ animationDelay: `${i * 55}ms` }}>
            <div className="min-w-0">
              <p className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-stone-500">{s.label}</p>
              <p className="tabular mt-1.5 font-display text-[27px] font-bold leading-none tracking-tight text-stone-50">{s.value}</p>
            </div>
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-500/15 text-brand-300 ring-1 ring-brand-500/25">
              <s.icon className="size-5" />
            </span>
          </div>
        ))}
      </div>

      {error ? <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">{error}</div> : null}

      {last ? (
        <div className="panel animate-fade-in mb-4 border-emerald-500/25 bg-emerald-500/[0.08] p-5">
          <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-emerald-300">Latest code</p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <span className="tabular font-display text-3xl font-bold tracking-tight text-stone-50">{last.code}</span>
            <button type="button" onClick={copy} className={cn("inline-flex h-9 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-semibold transition", copied ? "border-emerald-500/30 bg-emerald-500/20 text-emerald-200" : "border-white/10 bg-white/[0.07] text-stone-200 hover:bg-white/[0.12]")}>
              {copied ? <CheckCircle2 className="size-3.5" /> : <KeyRound className="size-3.5" />}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <p className="mt-1.5 text-xs text-stone-400">
            {last.expiresAt ? `Valid through ${date(last.expiresAt)}` : "No expiry set — redeemable until used or revoked."}
          </p>
        </div>
      ) : null}

      <div className="panel overflow-hidden">
        <div className="flex items-center justify-between border-b border-white/[0.07] p-5 pb-4">
          <div>
            <h2 className="font-display text-lg font-bold text-stone-50">Code history</h2>
            <p className="mt-0.5 text-xs text-stone-500">Single-use restaurant connection credentials</p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse">
            <thead>
              <tr className="border-b border-white/[0.07] bg-white/[0.025]">
                <th className="px-5 py-3 text-left text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Code</th>
                <th className="px-4 py-3 text-left text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Restaurant</th>
                <th className="px-4 py-3 text-left text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Status</th>
                <th className="px-4 py-3 text-left text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Created</th>
                <th className="px-5 py-3 text-right text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {codes.map((c) => {
                const expired = !!c.expiresAt && new Date(c.expiresAt) < new Date();
                const armed = confirming === c.code;
                const status = c.status === "revoked" ? "revoked" : c.status === "used" ? "redeemed" : expired ? "expired" : "active";
                return (
                  <tr key={c.id} className={cn("transition-colors hover:bg-white/[0.028]", armed && "bg-rose-500/[0.06]")}>
                    <td className={cn("px-5 py-3.5 font-mono text-[12.5px] font-bold tracking-wide", c.status === "revoked" ? "text-stone-600 line-through" : "text-brand-200")}>{c.code}</td>
                    <td className="px-4 py-3.5 text-[13px] font-semibold text-stone-300">{c.restaurantName ?? "—"}</td>
                    <td className="px-4 py-3.5">
                      <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold", status === "redeemed" ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-300" : status === "revoked" ? "border-rose-500/25 bg-rose-500/10 text-rose-300" : status === "expired" ? "border-white/10 bg-white/[0.05] text-stone-500" : "border-amber-500/25 bg-amber-500/10 text-amber-300")}>
                        {status === "redeemed" ? <UserRoundCheck className="size-3" /> : status === "revoked" || status === "expired" ? <MinusCircle className="size-3" /> : <ShieldCheck className="size-3" />}
                        {status === "active" ? "Unused" : status.charAt(0).toUpperCase() + status.slice(1)}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-[11.5px] text-stone-500">{date(c.createdAt)}</td>
                    <td className="px-5 py-3.5 text-right">
                      {status === "active" ? (
                        armed ? (
                          <span className="inline-flex items-center gap-1.5">
                            <button type="button" onClick={() => void revoke(c.code)} disabled={revoking === c.code} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-rose-500 px-2.5 text-[11px] font-bold text-white transition hover:bg-rose-400 disabled:opacity-50">
                              {revoking === c.code ? <RefreshCw className="size-3 animate-spin" /> : <Ban className="size-3" />} Confirm
                            </button>
                            <button type="button" onClick={() => setConfirming(null)} className="rounded-lg px-2 py-1 text-[11px] font-semibold text-stone-400 hover:text-stone-200">Cancel</button>
                          </span>
                        ) : (
                          <button type="button" onClick={() => setConfirming(c.code)} className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[11px] font-bold text-stone-500 transition hover:bg-rose-500/15 hover:text-rose-300">
                            <Ban className="size-3" /> Revoke
                          </button>
                        )
                      ) : (
                        <span className="text-[11.5px] font-semibold text-stone-600">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {loaded && codes.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-10 text-center text-xs text-stone-500">Nothing minted yet.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
