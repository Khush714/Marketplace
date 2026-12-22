"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Bell,
  Check,
  CornerDownLeft,
  Flame,
  KeyRound,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  SearchX,
  Settings as SettingsIcon,
} from "lucide-react";
import { COMMAND_ITEMS, NAV_GROUPS, SECTION_META, type BadgeKey } from "./nav";
import { Avatar } from "./ui";
import { cx } from "./format";

export type AlertItem = { id: string; tone: "critical" | "warning" | "info"; title: string; detail: string };
export type OpsMeta = { counts: Partial<Record<BadgeKey, number>>; alerts: AlertItem[] };

const CountsContext = createContext<OpsMeta>({ counts: {}, alerts: [] });
export function useOpsMeta(): OpsMeta {
  return useContext(CountsContext);
}

export default function OpsShell({
  meta,
  open,
  verified,
  restaurantId,
  onOpenKeyGate,
  onClearKey,
  children,
}: {
  meta: OpsMeta;
  open: boolean;
  verified: boolean;
  restaurantId: string;
  onOpenKeyGate: () => void;
  onClearKey: () => void;
  children: ReactNode;
}) {
  return (
    <ShellInner
      meta={meta}
      open={open}
      verified={verified}
      restaurantId={restaurantId}
      onOpenKeyGate={onOpenKeyGate}
      onClearKey={onClearKey}
    >
      {children}
    </ShellInner>
  );
}

function ShellInner({
  meta,
  open,
  verified,
  restaurantId,
  onOpenKeyGate,
  onClearKey,
  children,
}: {
  meta: OpsMeta;
  open: boolean;
  verified: boolean;
  restaurantId: string;
  onOpenKeyGate: () => void;
  onClearKey: () => void;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const section = pathname.split("/")[2] ?? "overview";
  const currentMeta = SECTION_META[section];
  const operator = verified && restaurantId ? `Restaurant #${restaurantId}` : open ? "Dev operator" : "Ops operator";
  const role = verified ? "Owner key verified" : open ? "Open surface" : "Key required";

  return (
    <CountsContext.Provider value={meta}>
      <div className="ops-root relative min-h-screen">
        <div className="app-bg">
          <span className="orb left-[-140px] top-[-120px] size-[420px] bg-brand-700/20" />
          <span className="orb right-[-160px] top-[30%] size-[460px] bg-admin-gold-500/[0.08]" style={{ animationDelay: "-7s" }} />
        </div>

        {/* Desktop sidebar */}
        <aside
          className={cx(
            "fixed inset-y-0 left-0 z-40 hidden flex-col border-r border-white/[0.07] bg-[#0d0b09]/85 backdrop-blur-2xl transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] lg:flex",
            collapsed ? "w-[80px]" : "w-[276px]",
          )}
        >
          <Brand collapsed={collapsed} />
          <SidebarNav collapsed={collapsed} />
          <div className="border-t border-white/[0.06] p-3">
            {!collapsed ? (
              <div className="mb-2.5 flex items-center gap-2.5 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.08] px-3 py-2.5">
                <span className="relative flex size-2 shrink-0">
                  <span className="pulse-dot absolute inline-flex h-full w-full rounded-full bg-emerald-400" />
                  <span className="relative inline-flex size-2 rounded-full bg-emerald-400" />
                </span>
                <div className="min-w-0">
                  <p className="text-[11px] font-bold text-emerald-300">All systems operational</p>
                  <p className="truncate text-[10px] text-stone-500">Settlement rail · v2.4.1</p>
                </div>
              </div>
            ) : null}
            <button
              onClick={() => setCollapsed((v) => !v)}
              className="flex h-9 w-full items-center justify-center gap-2 rounded-xl text-stone-500 transition hover:bg-white/[0.07] hover:text-stone-200"
              aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
            >
              {collapsed ? <PanelLeftOpen className="size-[18px]" /> : <PanelLeftClose className="size-[18px]" />}
              {!collapsed ? <span className="text-xs font-semibold">Collapse</span> : null}
            </button>
          </div>
        </aside>

        {/* Mobile drawer */}
        {mobileOpen ? (
          <div className="fixed inset-0 z-[90] lg:hidden">
            <div className="animate-fade-in absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setMobileOpen(false)} />
            <aside className="animate-slide-in-right absolute inset-y-0 left-0 flex w-[292px] flex-col border-r border-white/10 bg-[#0f0d0b]">
              <Brand collapsed={false} onClose={() => setMobileOpen(false)} />
              <SidebarNav collapsed={false} onNavigate={() => setMobileOpen(false)} />
            </aside>
          </div>
        ) : null}

        <div
          className={cx(
            "flex min-h-screen flex-col transition-[padding] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]",
            collapsed ? "lg:pl-[80px]" : "lg:pl-[276px]",
          )}
        >
          {/* Top bar */}
          <header className="sticky top-0 z-30 border-b border-white/[0.07] bg-[#0b0908]/82 backdrop-blur-xl">
            <div className="flex h-16 items-center gap-2.5 px-4 md:gap-4 md:px-7">
              <button
                className="grid size-10 place-items-center rounded-xl border border-white/10 bg-white/[0.05] text-stone-300 transition hover:bg-white/[0.1] lg:hidden"
                onClick={() => setMobileOpen(true)}
                aria-label="Open navigation"
              >
                <Menu className="size-5" />
              </button>

              <div className="hidden min-w-0 shrink-0 md:block">
                <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-stone-600">Marketplace / Admin</p>
                <p className="truncate font-display text-[15px] font-bold leading-tight text-stone-100">{currentMeta?.label ?? "Overview"}</p>
              </div>

              <button
                onClick={() => setPaletteOpen(true)}
                className="group mx-auto flex h-10 w-full min-w-0 flex-1 items-center gap-2.5 rounded-xl border border-white/[0.09] bg-black/25 px-3.5 text-sm text-stone-500 transition-all hover:border-brand-500/35 hover:bg-black/40 hover:text-stone-300 md:mx-6 md:w-auto md:flex-none md:max-w-[440px]"
              >
                <Search className="size-4 shrink-0" />
                <span className="truncate">Search sections, orders, riders…</span>
                <kbd className="ml-auto hidden shrink-0 items-center gap-0.5 rounded-md border border-white/10 bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-bold text-stone-400 sm:flex">
                  ⌘K
                </kbd>
              </button>

              <div className="ml-auto flex shrink-0 items-center gap-2 md:ml-0">
                <span className="hidden items-center gap-2 rounded-full border border-emerald-500/25 bg-emerald-500/[0.09] px-3 py-1.5 text-[11px] font-bold text-emerald-300 xl:inline-flex">
                  <span className="pulse-dot size-1.5 rounded-full bg-emerald-400" />
                  Production · Bharuch
                </span>
                <button
                  onClick={onOpenKeyGate}
                  title="Owner key sign-in"
                  className={cx(
                    "inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-[11px] font-bold transition",
                    verified || open
                      ? "border-brand-500/25 bg-brand-500/[0.1] text-brand-300 hover:bg-brand-500/20"
                      : "border-amber-500/30 bg-amber-500/[0.12] text-amber-300 hover:bg-amber-500/20",
                  )}
                >
                  <KeyRound className="size-3.5" />
                  <span className="hidden sm:inline">{verified ? `Restaurant #${restaurantId}` : open ? "Open surface" : "Sign in with key"}</span>
                </button>
                <BellMenu alerts={meta.alerts} onOpenPalette={() => router.push("/ops/overview")} />
                <UserMenu
                  name={operator}
                  role={role}
                  onOpenKeyGate={onOpenKeyGate}
                  onClearKey={onClearKey}
                  canClear={verified || !!restaurantId}
                />
              </div>
            </div>
          </header>

          <main className="mx-auto w-full max-w-[1500px] flex-1 px-4 py-6 md:px-7 md:py-8">
            <div key={pathname} className="animate-fade-up">
              {children}
            </div>
            <footer className="mt-12 flex flex-col items-center justify-between gap-2 border-t border-white/[0.06] pt-6 text-center text-[11px] text-stone-600 sm:flex-row sm:text-left">
              <p>© 2026 Crave Marketplace · Crafted with fire in Bharuch 392001, IN</p>
              <p className="font-semibold">Powered by Marketplace settlement system</p>
            </footer>
          </main>
        </div>

        {paletteOpen ? <CommandPalette onClose={() => setPaletteOpen(false)} /> : null}
      </div>
    </CountsContext.Provider>
  );
}

/* ------------------------------------------------------------------ */
/* Brand                                                               */
/* ------------------------------------------------------------------ */

function Brand({ collapsed, onClose }: { collapsed: boolean; onClose?: () => void }) {
  return (
    <div className={cx("flex h-16 shrink-0 items-center gap-3 border-b border-white/[0.06] px-4", collapsed && "justify-center px-2")}>
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 shadow-[0_10px_26px_-8px_rgb(249,87,18,0.8)] ring-1 ring-brand-300/30">
        <Flame className="size-5 text-white" strokeWidth={2.5} />
      </span>
      {!collapsed ? (
        <div className="min-w-0 flex-1">
          <p className="font-display text-[21px] font-bold leading-none tracking-tight text-stone-50">
            crave<span className="text-brand-500">.</span>
            <span className="ml-2 rounded-md bg-brand-500/15 px-1.5 py-0.5 align-middle text-[9px] font-bold uppercase tracking-[0.22em] text-brand-300 ring-1 ring-brand-500/30">
              Admin
            </span>
          </p>
          <p className="mt-1 truncate text-[10.5px] font-medium text-stone-500">Marketplace operations console</p>
        </div>
      ) : null}
      {onClose ? (
        <button onClick={onClose} className="ml-auto grid size-8 place-items-center rounded-lg text-stone-500 hover:bg-white/[0.08] hover:text-stone-200 lg:hidden" aria-label="Close navigation">
          ×
        </button>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Sidebar navigation                                                  */
/* ------------------------------------------------------------------ */

function SidebarNav({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  const { counts } = useOpsMeta();

  return (
    <nav className="scrollbar-thin flex-1 space-y-5 overflow-y-auto overflow-x-hidden px-3 py-5">
      {NAV_GROUPS.map((group) => (
        <div key={group.label}>
          {!collapsed ? (
            <p className="mb-1.5 px-3 text-[10px] font-bold uppercase tracking-[0.22em] text-stone-600">{group.label}</p>
          ) : (
            <div className="mx-auto mb-2 h-px w-8 bg-white/[0.08]" />
          )}
          <ul className="space-y-0.5">
            {group.items.map((item) => {
              const active = pathname === `/ops/${item.id}` || (item.id === "overview" && (pathname === "/ops" || pathname === "/ops/overview"));
              const badge = item.badge ? counts[item.badge] ?? 0 : 0;
              const Icon = item.icon;
              return (
                <li key={item.id}>
                  <Link
                    href={`/ops/${item.id}`}
                    onClick={onNavigate}
                    title={collapsed ? item.label : undefined}
                    className={cx(
                      "group relative flex items-center gap-3 rounded-xl px-3 py-[9px] text-[13.5px] font-semibold transition-all duration-200",
                      collapsed && "justify-center px-0",
                      active
                        ? "bg-gradient-to-r from-brand-500/[0.2] via-brand-500/[0.09] to-transparent text-brand-100 ring-1 ring-inset ring-brand-500/25"
                        : "text-stone-400 hover:bg-white/[0.055] hover:text-stone-100",
                    )}
                  >
                    {active ? <span className="absolute left-0 top-1/2 h-6 w-[3px] -translate-y-1/2 rounded-r-full bg-gradient-to-b from-brand-300 to-brand-600 shadow-[0_0_12px_rgb(249,87,18,0.8)]" /> : null}
                    <Icon className={cx("size-[18px] shrink-0 transition-colors", active ? "text-brand-300" : "text-stone-500 group-hover:text-stone-300")} strokeWidth={2.1} />
                    {!collapsed ? <span className="truncate">{item.label}</span> : null}
                    {!collapsed && badge > 0 ? (
                      <span className="tabular ml-auto grid min-w-[20px] place-items-center rounded-full bg-brand-500/90 px-1.5 py-px text-[10px] font-bold leading-[16px] text-white shadow-[0_4px_12px_-2px_rgb(249,87,18,0.7)]">
                        {badge > 99 ? "99+" : badge}
                      </span>
                    ) : null}
                    {collapsed && badge > 0 ? <span className="absolute right-1.5 top-1.5 size-2 rounded-full bg-brand-400 ring-2 ring-[#0d0b09]" /> : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/* ------------------------------------------------------------------ */
/* Command palette                                                     */
/* ------------------------------------------------------------------ */

function CommandPalette({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return COMMAND_ITEMS;
    return COMMAND_ITEMS.filter((i) => `${i.label} ${i.group} ${i.hint ?? ""}`.toLowerCase().includes(q));
  }, [query]);

  useEffect(() => {
    const t = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => window.clearTimeout(t);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setIndex((i) => Math.min(results.length - 1, i + 1));
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setIndex((i) => Math.max(0, i - 1));
      }
      if (e.key === "Enter" && results[index]) {
        e.preventDefault();
        router.push(`/ops/${results[index].id}`);
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [results, index, router, onClose]);

  useEffect(() => {
    document.getElementById(`cmd-opt-${index}`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  return (
    <div className="fixed inset-0 z-[130]">
      <div className="animate-fade-in absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div className="panel animate-scale-in relative mx-auto mt-[10vh] w-[calc(100%-2rem)] max-w-xl overflow-hidden rounded-3xl">
        <div className="flex items-center gap-3 border-b border-white/[0.08] px-4">
          <Search className="size-4.5 shrink-0 text-brand-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
            placeholder="Jump to a workspace…"
            className="h-14 w-full bg-transparent text-[15px] text-stone-100 placeholder:text-stone-600 focus:outline-none"
          />
          <kbd className="rounded-md border border-white/10 bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-bold text-stone-400">ESC</kbd>
        </div>
        <div className="scrollbar-thin max-h-[52vh] overflow-y-auto p-2">
          {results.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-12 text-center">
              <SearchX className="size-7 text-stone-600" />
              <p className="text-sm font-semibold text-stone-400">No workspace matches “{query}”</p>
              <p className="text-xs text-stone-600">Try “payout”, “rider”, “code” or “audit”.</p>
            </div>
          ) : (
            results.map((item, i) => {
              const Icon = item.icon;
              return (
                <button
                  id={`cmd-opt-${i}`}
                  key={item.id}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => {
                    router.push(`/ops/${item.id}`);
                    onClose();
                  }}
                  className={cx("flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition", i === index ? "bg-brand-500/[0.16] ring-1 ring-inset ring-brand-500/25" : "hover:bg-white/[0.05]")}
                >
                  <span className={cx("grid size-9 shrink-0 place-items-center rounded-lg ring-1", i === index ? "bg-brand-500/20 text-brand-300 ring-brand-500/30" : "bg-white/[0.05] text-stone-400 ring-white/[0.08]")}>
                    <Icon className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-bold text-stone-100">{item.label}</span>
                    <span className="block truncate text-[11px] text-stone-500">{item.group} · {item.hint}</span>
                  </span>
                  {i === index ? <CornerDownLeft className="size-3.5 shrink-0 text-brand-400" /> : null}
                </button>
              );
            })
          )}
        </div>
        <div className="flex items-center gap-4 border-t border-white/[0.07] bg-black/25 px-4 py-2.5 text-[10.5px] font-semibold text-stone-600">
          <span className="flex items-center gap-1.5"><kbd className="rounded border border-white/10 bg-white/[0.06] px-1">↑↓</kbd> navigate</span>
          <span className="flex items-center gap-1.5"><kbd className="rounded border border-white/10 bg-white/[0.06] px-1">↵</kbd> open</span>
          <span className="ml-auto">{COMMAND_ITEMS.length} workspaces</span>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Notification menu                                                   */
/* ------------------------------------------------------------------ */

function BellMenu({ alerts, onOpenPalette }: { alerts: AlertItem[]; onOpenPalette: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const toneDot: Record<AlertItem["tone"], string> = { critical: "bg-rose-400", warning: "bg-amber-400", info: "bg-sky-400" };

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-label="Notifications"
        className="relative grid size-10 place-items-center rounded-xl border border-white/10 bg-white/[0.05] text-stone-300 transition hover:bg-white/[0.1] hover:text-stone-50"
      >
        <Bell className="size-[18px]" />
        {alerts.length > 0 ? <span className="absolute -right-1 -top-1 grid size-5 place-items-center rounded-full bg-brand-500 text-[10px] font-bold text-white ring-2 ring-[#0b0908]">{alerts.length}</span> : null}
      </button>
      {open ? (
        <div className="animate-scale-in absolute right-0 top-12 w-[min(88vw,360px)] overflow-hidden rounded-2xl border border-white/10 bg-[#1d1814]/98 shadow-2xl backdrop-blur-xl">
          <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-3">
            <p className="text-sm font-bold text-stone-100">Operational alerts</p>
            <span className="rounded-full bg-brand-500/15 px-2 py-0.5 text-[10px] font-bold text-brand-300 ring-1 ring-brand-500/25">{alerts.length} live</span>
          </div>
          <div className="scrollbar-thin max-h-[340px] overflow-y-auto p-1.5">
            {alerts.length === 0 ? (
              <div className="flex items-center gap-3 px-3 py-6 text-sm text-stone-500">
                <Check className="size-4 text-emerald-400" /> No active alerts — all queues healthy.
              </div>
            ) : (
              alerts.map((a) => (
                <button key={a.id} onClick={() => { setOpen(false); onOpenPalette(); }} className="flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-white/[0.06]">
                  <span className={cx("mt-1.5 size-2 shrink-0 rounded-full", toneDot[a.tone], a.tone !== "info" && "pulse-dot")} />
                  <span className="min-w-0">
                    <span className="block truncate text-[13px] font-bold text-stone-200">{a.title}</span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-stone-500">{a.detail}</span>
                  </span>
                </button>
              ))
            )}
          </div>
          <button onClick={() => { setOpen(false); onOpenPalette(); }} className="w-full border-t border-white/[0.07] bg-white/[0.03] py-2.5 text-xs font-bold text-brand-300 transition hover:bg-brand-500/10">
            Open overview
          </button>
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* User menu                                                           */
/* ------------------------------------------------------------------ */

function UserMenu({
  name,
  role,
  onOpenKeyGate,
  onClearKey,
  canClear,
}: {
  name: string;
  role: string;
  onOpenKeyGate: () => void;
  onClearKey: () => void;
  canClear: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((v) => !v)} className="flex items-center gap-2.5 rounded-xl border border-transparent p-1 pr-2 transition hover:border-white/10 hover:bg-white/[0.05]">
        <Avatar name={name} size={34} />
        <span className="hidden text-left sm:block">
          <span className="block max-w-[130px] truncate text-[13px] font-bold leading-tight text-stone-100">{name}</span>
          <span className="block text-[10.5px] font-semibold leading-tight text-brand-400">{role}</span>
        </span>
      </button>
      {open ? (
        <div className="animate-scale-in absolute right-0 top-12 w-64 overflow-hidden rounded-2xl border border-white/10 bg-[#1d1814]/98 shadow-2xl backdrop-blur-xl">
          <div className="flex items-center gap-3 border-b border-white/[0.07] p-4">
            <Avatar name={name} size={42} />
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-stone-100">{name}</p>
              <p className="truncate text-[11px] text-stone-500">{role}</p>
            </div>
          </div>
          <div className="p-1.5">
            <button onClick={() => { setOpen(false); onOpenKeyGate(); }} className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-[13px] font-semibold text-stone-300 transition hover:bg-white/[0.07] hover:text-stone-50">
              <SettingsIcon className="size-4" /> Owner key &amp; scope
            </button>
            {canClear ? (
              <button onClick={() => { setOpen(false); onClearKey(); }} className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-[13px] font-semibold text-rose-300 transition hover:bg-rose-500/15">
                <LogOut className="size-4" /> Clear owner key
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
