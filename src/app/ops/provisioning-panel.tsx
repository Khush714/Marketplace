"use client";

import { useCallback, useState } from "react";
import { Ban, Check, Copy, Flame, KeyRound, LoaderCircle, RefreshCw } from "lucide-react";
import { cn } from "@/lib/domain";
import { useToast } from "@/lib/toast";
import type { ConnectionCodeDto } from "@/lib/types";

type OpsCall = <T>(url: string, init?: RequestInit) => Promise<T>;

interface ListingSetupDto {
  id: number;
  name: string;
  slug: string;
  externalId: string | null;
  hasOwnerKey: boolean;
  posLinked: boolean;
  posRestaurantId: string | null;
  recordStatus: string | null;
  needsSetup: boolean;
  featured: boolean;
  isActive: boolean;
}

export function ProvisionPanel({ canAct, call, restaurantId }: { canAct: boolean; call: OpsCall; restaurantId: string }) {
  const { toast } = useToast();
  const [rows, setRows] = useState<ListingSetupDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [featureBusyId, setFeatureBusyId] = useState<number | null>(null);
  const [extIds, setExtIds] = useState<Record<number, string>>({});
  const [issued, setIssued] = useState<Record<number, string>>({});
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const load = useCallback(async () => {
    if (!canAct) return;
    try {
      const d = await call<{ listings: ListingSetupDto[] }>("/api/ops/owner-key");
      setRows(d.listings ?? []);
      setError(null);
      setLoaded(true);
    } catch (e) {
      setRows([]);
      setError(e instanceof Error ? e.message : "Could not load listings");
    } finally {
      setLoaded(true);
    }
  }, [call, canAct]);

  const provision = async (row: ListingSetupDto, rotate: boolean) => {
    setBusyId(row.id);
    try {
      const d = await call<{
        ok: boolean;
        externalId: string;
        ownerKey: string | null;
        rotated: boolean;
        unchanged?: boolean;
        warning?: string;
      }>("/api/ops/owner-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          restaurant_id: row.id,
          external_id: extIds[row.id]?.trim() || undefined,
          rotate_owner_key: rotate,
        }),
      });
      if (d.ownerKey) {
        setIssued((p) => ({ ...p, [row.id]: d.ownerKey as string }));
        toast(`Owner key issued for ${row.name}`, { kind: "success" });
      } else {
        toast(d.warning ?? "Listing already provisioned", { kind: "info" });
      }
      void load();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not provision listing", { kind: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const setFeatured = async (row: ListingSetupDto, featured: boolean) => {
    setFeatureBusyId(row.id);
    try {
      const d = await call<{ ok: boolean; error?: string }>("/api/ops/featured", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ restaurant_id: row.id, featured }),
      });
      if (!d.ok) {
        toast(d.error ?? "Could not update the featured rail", { kind: "error" });
        return;
      }
      toast(featured ? `${row.name} is featured tonight` : `${row.name} removed from featured`, {
        kind: "success",
      });
      void load();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not update the featured rail", { kind: "error" });
    } finally {
      setFeatureBusyId(null);
    }
  };

  const copy = async (id: number, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
    } catch {
      toast("Could not copy to the clipboard", { kind: "error" });
    }
  };

  const stranded = rows.filter((r) => r.needsSetup);
  const ready = rows.filter((r) => !r.needsSetup);

  return (
    <section className="glass mt-5 rounded-3xl p-5 md:p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-display text-base font-bold text-cream-50">
            <KeyRound className="size-4.5 text-ember-400" /> Listing provisioning
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-cream-500">
            A listing needs an owner key and an external id before it can connect a POS. Issue them
            here for listings that were seeded without them.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={!canAct}
          className="press flex shrink-0 items-center gap-1.5 rounded-xl bg-white/8 px-3.5 py-2 text-xs font-semibold text-cream-200 transition-colors hover:bg-white/12 disabled:opacity-50"
        >
          <RefreshCw className={cn("size-3.5", loaded && "animate-spin")} />
          Load
        </button>
      </div>

      {error && (
        <p className="mt-3 rounded-xl border border-chili-500/30 bg-chili-600/10 px-3.5 py-2.5 text-xs text-chili-300">
          {error}
        </p>
      )}

      {stranded.length > 0 && (
        <div className="mt-4">
          <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-ember-400">
            Needs setup ({stranded.length})
          </p>
          <ul className="mt-2 space-y-2.5">
            {stranded.map((r) => (
              <li key={r.id} className="rounded-2xl border border-white/10 bg-white/[0.045] p-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-display text-sm font-bold text-cream-50">{r.name}</span>
                  <span className="font-mono text-[11px] text-cream-500">#{r.id}</span>
                  <span className="rounded-full bg-chili-500/15 px-2 py-0.5 text-[11px] font-bold text-chili-400">
                    {!r.hasOwnerKey ? "no key" : "no external id"}
                  </span>
                </div>

                {!r.hasOwnerKey && (
                  <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
                    <input
                      value={extIds[r.id] ?? ""}
                      onChange={(e) => setExtIds((p) => ({ ...p, [r.id]: e.target.value }))}
                      placeholder={r.externalId ? r.externalId : "external id, e.g. rst_04C3A00CA171"}
                      className="flex-1 rounded-xl border border-white/10 bg-black/30 px-3 py-2 font-mono text-xs text-cream-50 placeholder:text-cream-600 focus:border-ember-400/60 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void provision(r, false)}
                      disabled={!canAct || busyId === r.id}
                      className="press shrink-0 rounded-xl bg-gradient-to-b from-ember-400 to-chili-600 px-3.5 py-2 text-xs font-bold text-white transition-opacity disabled:opacity-50"
                    >
                      {busyId === r.id ? "Issuing…" : "Issue owner key"}
                    </button>
                  </div>
                )}

                {r.hasOwnerKey && !r.externalId && (
                  <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
                    <input
                      value={extIds[r.id] ?? ""}
                      onChange={(e) => setExtIds((p) => ({ ...p, [r.id]: e.target.value }))}
                      placeholder="external id to backfill"
                      className="flex-1 rounded-xl border border-white/10 bg-black/30 px-3 py-2 font-mono text-xs text-cream-50 placeholder:text-cream-600 focus:border-ember-400/60 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void provision(r, false)}
                      disabled={!canAct || busyId === r.id}
                      className="press shrink-0 rounded-xl bg-white/8 px-3 py-2 text-xs font-semibold text-cream-200 transition-colors hover:bg-white/12 disabled:opacity-50"
                    >
                      {busyId === r.id ? "Saving…" : "Set external id"}
                    </button>
                  </div>
                )}

                {issued[r.id] && (
                  <div className="mt-2.5 rounded-xl border border-mint-400/25 bg-black/25 p-3">
                    <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-mint-400">
                      Owner key — shown once
                    </p>
                    <div className="mt-2 flex items-center gap-2.5">
                      <span className="min-w-0 flex-1 truncate rounded-lg bg-black/40 px-3 py-2 font-mono text-xs font-bold text-cream-50">
                        {issued[r.id]}
                      </span>
                      <button
                        type="button"
                        onClick={() => void copy(r.id, issued[r.id])}
                        className="press flex shrink-0 items-center gap-1.5 rounded-lg bg-white/8 px-3 py-2 text-xs font-semibold text-cream-200 transition-colors hover:bg-white/12"
                      >
                        {copiedId === r.id ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                        {copiedId === r.id ? "Copied" : "Copy"}
                      </button>
                    </div>
                    <p className="mt-2 text-[11px] leading-relaxed text-cream-500">
                      Store it now. Only a hash is kept, so it cannot be recovered later.
                    </p>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {ready.length > 0 && (
        <div className="mt-5">
          <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-mint-400">Ready ({ready.length})</p>
          <ul className="mt-2 space-y-1.5">
            {ready.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-white/[0.045] px-3.5 py-2.5">
                <span className="font-display text-sm font-bold text-cream-50">{r.name}</span>
                <span className="font-mono text-[11px] text-cream-500">{r.externalId ?? "no external id"}</span>
                {r.posRestaurantId ? (
                  <span className="rounded-full bg-mint-500/12 px-2 py-0.5 text-[11px] font-bold text-mint-400">
                    POS {r.posRestaurantId}
                  </span>
                ) : (
                  <span className="rounded-full bg-white/8 px-2 py-0.5 text-[11px] font-bold text-cream-500">
                    not connected to a POS
                  </span>
                )}
                <span className="ml-auto flex items-center gap-3 text-[11px] text-cream-500">
                  <button
                    type="button"
                    onClick={() => void setFeatured(r, !r.featured)}
                    disabled={!canAct || featureBusyId === r.id}
                    title={
                      r.featured
                        ? "Remove from the home page featured rail"
                        : "Feature on the home page tonight"
                    }
                    className={cn(
                      "press flex items-center gap-1 rounded-full px-2 py-0.5 font-bold transition-colors disabled:opacity-50",
                      r.featured
                        ? "bg-ember-500/20 text-ember-300 hover:bg-ember-500/30"
                        : "bg-white/8 text-cream-500 hover:bg-white/12",
                    )}
                  >
                    {featureBusyId === r.id ? (
                      <RefreshCw className="size-3 animate-spin" />
                    ) : (
                      <Flame className={cn("size-3", !r.featured && "opacity-50")} />
                    )}
                    {r.featured ? "Featured" : "Feature"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void provision(r, true)}
                    disabled={!canAct || busyId === r.id}
                    title="Issue a new owner key for this listing. The POS passkey is a separate credential and is left untouched, so an existing connection keeps working."
                    className="press text-cream-400 underline decoration-white/20 underline-offset-2 transition-colors hover:text-ember-300 disabled:opacity-50"
                  >
                    rotate key
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {loaded && rows.length === 0 && !error && (
        <p className="mt-4 text-sm text-cream-500">No listings found.</p>
      )}
    </section>
  );
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}


