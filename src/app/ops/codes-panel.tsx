"use client";

import { useCallback, useState } from "react";
import { Ban, BadgeCheck, Check, Clock, Copy, KeyRound, LoaderCircle, RefreshCw, UserRoundCheck } from "lucide-react";
import { cn } from "@/lib/domain";
import { useToast } from "@/lib/toast";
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
      const d = await call<{ ok: boolean; code: ConnectionCodeDto }>(
        `/api/partner/codes/${encodeURIComponent(code)}`,
        { method: "DELETE" },
      );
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

  return (
    <section className="glass mt-5 rounded-3xl p-5 md:p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-display text-base font-bold text-cream-50">
            <KeyRound className="size-4.5 text-mint-400" /> Onboarding codes
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-cream-500">
            A code is the single-use capability that lets a restaurant claim its listing. Withdraw
            one that leaked or went to the wrong address — a redeemed code cannot be revoked.
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            onClick={() => void load()}
            disabled={!canAct || busy}
            className="press flex shrink-0 items-center gap-1.5 rounded-xl bg-white/8 px-3.5 py-2 text-xs font-semibold text-cream-200 transition-colors hover:bg-white/12 disabled:opacity-50"
          >
            <RefreshCw className={cn("size-3.5", busy && "animate-spin")} />
            Load
          </button>
          <button
            type="button"
            onClick={mint}
            disabled={!canAct || busy}
            className="press flex items-center gap-1.5 rounded-xl bg-gradient-to-b from-mint-400 to-mint-600 px-4 py-2 text-sm font-bold text-emerald-950 transition-opacity disabled:opacity-60"
          >
            {busy ? <LoaderCircle className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
            Mint
          </button>
        </div>
      </div>

      {error && (
        <p className="mt-4 rounded-xl border border-chili-500/30 bg-chili-600/10 px-3.5 py-2.5 text-xs text-chili-300">
          {error}
        </p>
      )}

      {last && (
        <div className="mt-4 rounded-2xl border border-mint-400/25 bg-mint-500/10 p-4">
          <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-mint-400">Latest code</p>
          <div className="mt-2 flex items-center gap-3">
            <span className="font-display text-3xl font-bold tracking-tight text-cream-50 tabular-nums">
              {last.code}
            </span>
            <button
              type="button"
              onClick={copy}
              className={cn(
                "press flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition-colors",
                copied ? "bg-mint-500/20 text-mint-300" : "bg-white/8 text-cream-200 hover:bg-white/12",
              )}
            >
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          {last.expiresAt && (
            <p className="mt-1.5 text-xs text-cream-500">Valid through {formatWhen(last.expiresAt)}</p>
          )}
          {!last.expiresAt && (
            <p className="mt-1.5 text-xs text-cream-500">No expiry set — this code stays redeemable until it is used or revoked.</p>
          )}
        </div>
      )}

      {canAct && !error && loaded && (
        <div className="mt-5">
          <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-cream-500">History</p>
          {codes.length === 0 ? (
            <p className="rounded-xl border border-dashed border-white/12 bg-white/[0.03] px-4 py-6 text-center text-xs text-cream-500">
              Nothing minted yet.
            </p>
          ) : (
            <ul className="space-y-2">
              {codes.map((c) => {
                const expired = !!c.expiresAt && new Date(c.expiresAt) < new Date();
                const armed = confirming === c.code;
                return (
                  <li
                    key={c.id}
                    className={cn(
                      "flex flex-wrap items-center gap-3 rounded-xl px-3.5 py-2.5",
                      armed ? "bg-chili-500/12" : "bg-white/[0.045]",
                    )}
                  >
                    <span className={cn("font-mono text-sm font-bold tabular-nums", c.status === "revoked" ? "text-cream-600 line-through" : "text-cream-100")}>
                      {c.code}
                    </span>
                    {c.status === "used" ? (
                      <>
                        <span className="ml-auto max-w-[9rem] truncate text-xs text-cream-400">{c.restaurantName}</span>
                        <span className="flex items-center gap-1 rounded-full bg-mint-500/12 px-2 py-0.5 text-[10px] font-bold text-mint-400">
                          <UserRoundCheck className="size-3" /> Used
                        </span>
                      </>
                    ) : c.status === "revoked" ? (
                      <span className="ml-auto flex items-center gap-1 rounded-full bg-white/8 px-2 py-0.5 text-[10px] font-bold text-cream-400">
                        <Ban className="size-3" /> Revoked
                      </span>
                    ) : expired ? (
                      <span className="ml-auto flex items-center gap-1 rounded-full bg-white/8 px-2 py-0.5 text-[10px] font-bold text-cream-500">
                        <Clock className="size-3" /> Expired
                      </span>
                    ) : (
                      <>
                        <span className="ml-auto flex items-center gap-1 rounded-full bg-white/8 px-2 py-0.5 text-[10px] font-bold text-cream-300">
                          <BadgeCheck className="size-3" /> Unused
                        </span>
                        {armed ? (
                          <span className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void revoke(c.code)}
                              disabled={revoking === c.code}
                              className="press flex items-center gap-1 rounded-lg bg-chili-500 px-2.5 py-1 text-[11px] font-bold text-white transition-opacity disabled:opacity-60"
                            >
                              {revoking === c.code ? <LoaderCircle className="size-3 animate-spin" /> : <Ban className="size-3" />}
                              Confirm revoke
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirming(null)}
                              className="press rounded-lg px-2 py-1 text-[11px] font-semibold text-cream-400 transition-colors hover:text-cream-200"
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirming(c.code)}
                            title="Withdraw this code so it can never be redeemed"
                            className="press flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold text-cream-500 transition-colors hover:bg-chili-500/15 hover:text-chili-300"
                          >
                            <Ban className="size-3" /> Revoke
                          </button>
                        )}
                      </>
                    )}
                    <span className="hidden shrink-0 text-[11px] text-cream-600 sm:block">{formatWhen(c.createdAt)}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}
