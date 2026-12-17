"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import {
  Activity,
  ArrowRightLeft,
  ClipboardList,
  KeyRound,
  Play,
  RefreshCw,
  ShieldAlert,
  Store,
  Wallet,
} from "lucide-react";
import { FinancePanel } from "@/app/ops/finance-panel";
import { CodesPanel } from "@/app/ops/codes-panel";
import { ConnectionsPanel } from "@/app/ops/connections-panel";
import { ProvisionPanel } from "@/app/ops/provisioning-panel";
import SupportPanel from "@/app/ops/support-panel";
import { TransferPanel } from "@/app/ops/transfer-panel";
import { WorkersPanel } from "@/app/ops/workers-panel";
import { cn } from "@/lib/domain";
import { useToast } from "@/lib/toast";

export type OpsCall = <T>(url: string, init?: RequestInit) => Promise<T>;

export default function OpsConsole({ open }: { open: boolean }) {
  const { toast } = useToast();
  const [token, setToken] = useState("");
  const [activePanel, setActivePanel] = useState("overview");

  const call = useCallback(
    async <T,>(url: string, init?: RequestInit): Promise<T> => {
      const res = await fetch(url, {
        ...init,
        cache: "no-store",
        headers: { "x-ops-token": token, ...(init?.headers ?? {}) },
      });
      const data = (await res.json().catch(() => ({}))) as T & { error?: string };
      if (!res.ok) {
        throw new Error(
          res.status === 401
            ? "Ops token rejected"
            : res.status === 503
              ? "This deployment has no ops token configured"
              : (data?.error ?? `Request failed (${res.status})`),
        );
      }
      return data;
    },
    [token],
  );

  const canAct = token.trim().length > 0 || open;

  const panels = [
    { id: "overview", label: "Overview", icon: Activity },
    { id: "finance", label: "Finance & payouts", icon: Wallet },
    { id: "codes", label: "Onboarding codes", icon: KeyRound },
    { id: "provisioning", label: "Listing provisioning", icon: Store },
    { id: "connections", label: "POS connections", icon: Activity },
    { id: "audit", label: "Integration audit", icon: ClipboardList },
    { id: "transfers", label: "Identity transfers", icon: ArrowRightLeft },
    { id: "workers", label: "Workers", icon: Play },
  ];

  return (
    <div className="mx-auto max-w-7xl px-4 pb-16 pt-8 md:mx-0 md:max-w-none md:px-6 md:pt-11">
      <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.22em] text-ember-400">
        <ShieldAlert className="size-3.5" /> Marketplace operations
      </p>
      <h1 className="mt-1.5 font-display text-3xl font-bold tracking-tight text-cream-50 md:text-4xl">
        Ops console
      </h1>
      <p className="mt-2 max-w-xl text-sm leading-relaxed text-cream-400">
        Privileged actions only. A deployment with{" "}
        <span className="font-mono text-cream-300">POS_DELIVERY_OPS_TOKEN</span> set requires it
        on every request; one without it accepts them.
      </p>

      <TokenGate token={token} open={open} onSave={setToken} onTest={() => testToken(call, toast, open)} />

      <div className="flex flex-col lg:flex-row gap-6 mt-6">
        <aside className="flex-none w-[260px]">
          <nav className="space-y-1">
            {panels.map((panel) => {
              const active = activePanel === panel.id;
              return (
                <button
                  key={panel.id}
                  onClick={() => setActivePanel(panel.id)}
                  className={cn(
                    "w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm transition-colors",
                    active
                      ? "bg-ember-400/20 text-ember-300 ring-1 ring-ember-400/50"
                      : "text-cream-400 hover:bg-white/6 hover:text-cream-100",
                  )}
                >
                  <panel.icon className="size-4 shrink-0" />
                  <span className="font-medium">{panel.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        <main className="flex-1">
          <FinancePanel token={token} canAct={canAct} call={call} />
        </main>
      </div>

      <div className="mt-8 flex items-center justify-between">
        <Link
          href="/partner"
          className="press inline-flex items-center gap-1.5 text-sm font-medium text-cream-400 transition-colors hover:text-cream-50"
        >
          ← Back to partner onboarding
        </Link>
        <div className="text-[11px] text-cream-500">
          Powered by Marketplace settlement system
        </div>
      </div>
    </div>
  );
}

function testToken(
  call: <T>(url: string, init?: RequestInit) => Promise<T>,
  toast: ReturnType<typeof useToast>["toast"],
  open: boolean,
) {
  void (async () => {
    try {
      await call<{ codes: unknown[] }>("/api/partner/codes");
      if (open) toast("No ops token required on this deployment", { kind: "success" });
      else toast("Ops token accepted", { kind: "success" });
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not verify the token", { kind: "error" });
    }
  })();
}

function TokenGate({
  token,
  open,
  onSave,
  onTest,
}: {
  token: string;
  open: boolean;
  onSave: (value: string) => void;
  onTest: () => void;
}) {
  const canActVerify = token.trim().length > 0 || open;

  return (
    <section className="glass mt-5 rounded-3xl p-5 md:p-6">
      <h2 className="flex items-center gap-2 font-display text-base font-bold text-cream-50">
        <KeyRound className="size-4.5 text-ember-400" /> Ops token
      </h2>
      <p className="mt-1 text-[13px] leading-relaxed text-cream-500">
        Must match <span className="font-mono text-cream-300">POS_DELIVERY_OPS_TOKEN</span> on the
        server. Held in memory for this page only — never stored in the browser.
      </p>
      <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
        <input
          type="password"
          value={token}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => onSave(e.target.value.trim())}
          placeholder="Paste ops token"
          aria-label="Ops token"
          className="w-full rounded-xl border border-white/10 bg-black/30 px-3.5 py-2.5 font-mono text-sm text-cream-50 placeholder:text-cream-600 focus:border-ember-400/60 focus:outline-none"
        />
        <button
          type="button"
          onClick={onTest}
          disabled={!canActVerify}
          className="press shrink-0 rounded-xl bg-white/8 px-4 py-2.5 text-sm font-semibold text-cream-200 transition-colors hover:bg-white/12 disabled:opacity-50"
        >
          Verify
        </button>
      </div>
      {open === true && (
        <p className="mt-2.5 rounded-xl border border-ember-500/25 bg-ember-500/8 px-3.5 py-2.5 text-xs leading-relaxed text-ember-200">
          <span className="font-bold">No ops token on this deployment.</span> POS_DELIVERY_OPS_TOKEN
          is unset and this is not a production build, so the server accepts privileged calls from
          anyone who can reach it. Leave the field empty — the buttons below work as-is. Set the
          variable before deploying anywhere reachable.
        </p>
      )}
      {!open && !token && (
        <p className="mt-2.5 rounded-xl border border-ember-500/25 bg-ember-500/8 px-3.5 py-2.5 text-xs leading-relaxed text-ember-200">
          <span className="font-bold">Paste the ops token to enable actions.</span> It must match{" "}
          <span className="font-mono">POS_DELIVERY_OPS_TOKEN</span> on the server. Without it this
          deployment answers 503 for every privileged route — nobody, including a restaurant, can
          mint an onboarding code.
        </p>
      )}
    </section>
  );
}

export function IntegrationAuditPanel({ canAct, call }: { canAct: boolean; call: OpsCall }) {
  const { toast } = useToast();
  const [actor, setActor] = useState("");
  const [event, setEvent] = useState("");
  const [restaurantId, setRestaurantId] = useState("");
  const [rows, setRows] = useState<AuditRowDto[]>([]);
  const [actors, setActors] = useState<readonly string[]>([]);
  const [limit, setLimit] = useState(50);
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(
    async (nextOffset = 0) => {
      if (!canAct) return;
      setBusy(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          limit: String(limit),
          offset: String(nextOffset),
        });
        if (actor) params.set("actor", actor);
        if (event.trim()) params.set("event", event.trim());
        if (/^\d+$/.test(restaurantId.trim())) params.set("restaurant_id", restaurantId.trim());
        const data = await call<AuditReply>(`/api/ops/integration-audit?${params.toString()}`);
        setRows(data.rows ?? []);
        setActors(data.actors ?? []);
        setOffset(data.offset);
        setLoaded(true);
      } catch (e) {
        setRows([]);
        setError(e instanceof Error ? e.message : "Could not load audit rows");
      } finally {
        setBusy(false);
      }
    },
    [actor, call, canAct, event, limit, restaurantId],
  );

  return (
    <section className="glass mt-5 rounded-3xl p-5 md:p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-display text-base font-bold text-cream-50">
            <ClipboardList className="size-4.5 text-ember-400" /> Integration audit
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-cream-500">
            Read-only integration history. Secrets are redacted and client addresses are masked
            before they leave the server.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={!canAct || busy}
          className="press flex shrink-0 items-center gap-1.5 rounded-xl bg-white/8 px-3.5 py-2 text-xs font-semibold text-cream-200 transition-colors hover:bg-white/12 disabled:opacity-50"
        >
          <RefreshCw className={cn("size-3.5", busy && "animate-spin")} />
          Load
        </button>
      </div>

      <div className="mt-4 grid gap-2 sm:grid-cols-4">
        <select
          value={actor}
          onChange={(e) => setActor(e.target.value)}
          aria-label="Audit actor"
          className="rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-cream-50 focus:border-ember-400/60 focus:outline-none"
        >
          <option value="">All actors</option>
          {(actors.length ? actors : ["restaurant", "partner", "system", "ops"]).map((value) => (
            <option key={value} value={value} className="bg-coal">
              {value}
            </option>
          ))}
        </select>
        <input
          value={event}
          onChange={(e) => setEvent(e.target.value.slice(0, 64))}
          placeholder="Event contains\u2026"
          aria-label="Audit event"
          className="rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-cream-50 placeholder:text-cream-600 focus:border-ember-400/60 focus:outline-none"
        />
        <input
          value={restaurantId}
          onChange={(e) => setRestaurantId(e.target.value.replace(/\D/g, "").slice(0, 10))}
          placeholder="Restaurant ID"
          inputMode="numeric"
          aria-label="Restaurant ID"
          className="rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-cream-50 placeholder:text-cream-600 focus:border-ember-400/60 focus:outline-none"
        />
        <select
          value={limit}
          onChange={(e) => {
            setLimit(Number(e.target.value));
            setOffset(0);
          }}
          aria-label="Rows per page"
          className="rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-cream-50 focus:border-ember-400/60 focus:outline-none"
        >
          {[25, 50, 100].map((value) => (
            <option key={value} value={value} className="bg-coal">
              {value} rows
            </option>
          ))}
        </select>
      </div>

      {error && (
        <p className="mt-3 rounded-xl border border-chili-500/30 bg-chili-600/10 px-3.5 py-2.5 text-xs text-chili-300">
          {error}
        </p>
      )}

      {canAct && !error && loaded && (
        <div className="mt-4">
          {rows.length === 0 ? (
            <p className="rounded-xl border border-dashed border-white/12 bg-white/[0.03] px-4 py-6 text-center text-xs text-cream-500">
              No audit rows match these filters.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {rows.map((row) => (
                <details
                  key={row.id}
                  className="rounded-xl border border-white/10 bg-white/[0.045] px-3.5 py-2.5 text-xs"
                >
                  <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-cream-300">
                    <span className="font-mono text-[11px] text-cream-500">{auditWhen(row.createdAt)}</span>
                    <span className="font-bold text-cream-50">{row.event}</span>
                    <span className="rounded-full bg-white/8 px-2 py-0.5 text-[10px] font-bold text-cream-400">
                      {row.actor}
                    </span>
                    {row.restaurantSlug && (
                      <span className="font-mono text-[11px] text-cream-500">{row.restaurantSlug}</span>
                    )}
                    {row.ipAddress && (
                      <span className="ml-auto font-mono text-[11px] text-cream-600">{row.ipAddress}</span>
                    )}
                  </summary>
                  <div className="mt-2.5 border-t border-white/10 pt-2.5">
                    <p className="text-[11px] text-cream-500">
                      Audit #{row.id}
                      {row.restaurantId !== null ? ` \u00b7 restaurant ${row.restaurantId}` : ""}
                    </p>
                    <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/40 p-2.5 font-mono text-[11px] text-cream-300">
                      {JSON.stringify(row.detail ?? null, null, 2).slice(0, 4000)}
                    </pre>
                  </div>
                </details>
              ))}
            </ul>
          )}
        </div>
      )}

      {canAct && !error && loaded && (
        <div className="mt-3 flex items-center justify-between gap-2 text-[11px] text-cream-500">
          <button
            type="button"
            onClick={() => void load(Math.max(0, offset - limit))}
            disabled={busy || offset === 0}
            className="press rounded-lg bg-white/8 px-3 py-1.5 font-semibold text-cream-200 transition-colors hover:bg-white/12 disabled:opacity-40"
          >
            Previous
          </button>
          <span className="font-mono">
            {offset + 1}\u2013{offset + rows.length}
          </span>
          <button
            type="button"
            onClick={() => void load(offset + limit)}
            disabled={busy || rows.length < limit}
            className="press rounded-lg bg-white/8 px-3 py-1.5 font-semibold text-cream-200 transition-colors hover:bg-white/12 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      )}
    </section>
  );
}

function auditWhen(iso: string): string {
  return `${new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" })} ${new Date(iso).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}

interface AuditRowDto {
  id: number;
  restaurantId: number | null;
  restaurantSlug: string | null;
  actor: string;
  event: string;
  detail: unknown;
  ipAddress: string;
  createdAt: string;
}

interface AuditReply {
  ok: boolean;
  rows: AuditRowDto[];
  actors: readonly string[];
  limit: number;
  offset: number;
}
