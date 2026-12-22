"use client";

import { useCallback, useState } from "react";
import { Check, Copy, Flame, KeyRound, RefreshCw, Rocket, ShieldCheck } from "lucide-react";
import { cn } from "./format";
import { useOpsConsole, type OpsCall } from "./ops-console";
import { Badge, Button, Card, Input, PageHeader, StatCard, useToast } from "./ui";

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
  const { refreshMeta } = useOpsConsole();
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
      void refreshMeta();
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
      toast(featured ? `${row.name} is featured tonight` : `${row.name} removed from featured`, { kind: "success" });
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
  const featuredCount = rows.filter((r) => r.featured).length;

  return (
    <div>
      <PageHeader
        icon={Rocket}
        eyebrow="Operations"
        title="Listing provisioning"
        description="Issue owner keys and external ids, link POS records and feature listings. Owner keys are shown once and stored only as a hash."
        actions={
          <Button variant="secondary" onClick={() => void load()} disabled={!canAct}>
            <RefreshCw className={cn("size-4", loaded && "animate-spin")} /> Load
          </Button>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard index={0} label="Total listings" value={rows.length} icon={Rocket} />
        <StatCard index={1} label="Needs setup" value={stranded.length} icon={KeyRound} delta={stranded.length === 0 ? "Ready" : "Action needed"} deltaPositive={stranded.length === 0} />
        <StatCard index={2} label="POS linked" value={rows.filter((r) => r.posLinked).length} icon={ShieldCheck} />
        <StatCard index={3} label="Featured" value={featuredCount} icon={Flame} />
      </div>

      {error ? <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">{error}</div> : null}

      {stranded.length > 0 ? (
        <Card className="p-5 md:p-6">
          <div className="mb-4 flex items-center gap-2">
            <h2 className="font-display text-lg font-bold text-stone-50">Needs setup</h2>
            <Badge tone="warning">{stranded.length}</Badge>
          </div>
          <ul className="space-y-3">
            {stranded.map((r) => (
              <li key={r.id} className="rounded-2xl border border-white/[0.08] bg-white/[0.035] p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-display text-sm font-bold text-stone-50">{r.name}</span>
                  <span className="font-mono text-[11px] text-stone-500">#{r.id}</span>
                  <Badge tone="danger">{!r.hasOwnerKey ? "no key" : "no external id"}</Badge>
                </div>

                {!r.hasOwnerKey ? (
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <Input
                      value={extIds[r.id] ?? ""}
                      onChange={(e) => setExtIds((p) => ({ ...p, [r.id]: e.target.value }))}
                      placeholder={r.externalId ? r.externalId : "external id, e.g. rst_04C3A00CA171"}
                      className="flex-1 font-mono"
                    />
                    <Button loading={busyId === r.id} disabled={!canAct} onClick={() => void provision(r, false)}>
                      <KeyRound className="size-4" /> Issue owner key
                    </Button>
                  </div>
                ) : null}

                {r.hasOwnerKey && !r.externalId ? (
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <Input
                      value={extIds[r.id] ?? ""}
                      onChange={(e) => setExtIds((p) => ({ ...p, [r.id]: e.target.value }))}
                      placeholder="external id to backfill"
                      className="flex-1 font-mono"
                    />
                    <Button variant="secondary" loading={busyId === r.id} disabled={!canAct} onClick={() => void provision(r, false)}>
                      Set external id
                    </Button>
                  </div>
                ) : null}

                {issued[r.id] ? (
                  <div className="mt-3 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.07] p-3.5">
                    <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-emerald-300">Owner key — shown once</p>
                    <div className="mt-2 flex items-center gap-2.5">
                      <span className="min-w-0 flex-1 truncate rounded-lg bg-black/40 px-3 py-2 font-mono text-xs font-bold text-stone-50">
                        {issued[r.id]}
                      </span>
                      <Button size="sm" variant="secondary" onClick={() => void copy(r.id, issued[r.id])}>
                        {copiedId === r.id ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                        {copiedId === r.id ? "Copied" : "Copy"}
                      </Button>
                    </div>
                    <p className="mt-2 text-[11px] leading-relaxed text-stone-400">
                      Store it now. Only a hash is kept, so it cannot be recovered later.
                    </p>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card className="mt-5 p-5 md:p-6">
        <div className="mb-4 flex items-center gap-2">
          <h2 className="font-display text-lg font-bold text-stone-50">Ready listings</h2>
          <Badge tone="success" dot>{ready.length}</Badge>
        </div>
        {ready.length === 0 ? (
          <p className="py-6 text-center text-xs text-stone-500">No provisioned listings yet.</p>
        ) : (
          <ul className="space-y-2">
            {ready.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-white/[0.06] bg-white/[0.03] px-3.5 py-2.5">
                <span className="font-display text-sm font-bold text-stone-50">{r.name}</span>
                <span className="font-mono text-[11px] text-stone-500">{r.externalId ?? "no external id"}</span>
                {r.posRestaurantId ? (
                  <Badge tone="success">POS {r.posRestaurantId}</Badge>
                ) : (
                  <Badge tone="neutral">not connected to a POS</Badge>
                )}
                <span className="ml-auto flex items-center gap-3 text-[11px]">
                  <Button
                    size="sm"
                    variant={r.featured ? "outline" : "secondary"}
                    loading={featureBusyId === r.id}
                    disabled={!canAct}
                    title={r.featured ? "Remove from the home page featured rail" : "Feature on the home page tonight"}
                    onClick={() => void setFeatured(r, !r.featured)}
                  >
                    <Flame className={cn("size-3.5", !r.featured && "opacity-60")} />
                    {r.featured ? "Featured" : "Feature"}
                  </Button>
                  <button
                    type="button"
                    onClick={() => void provision(r, true)}
                    disabled={!canAct || busyId === r.id}
                    title="Issue a new owner key for this listing. The POS passkey is a separate credential and is left untouched, so an existing connection keeps working."
                    className="font-semibold text-stone-500 underline decoration-white/20 underline-offset-2 transition hover:text-brand-300 disabled:opacity-50"
                  >
                    rotate key
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {loaded && rows.length === 0 && !error ? (
        <Card className="mt-5 p-8 text-center text-sm text-stone-500">No listings found.</Card>
      ) : null}
    </div>
  );
}
