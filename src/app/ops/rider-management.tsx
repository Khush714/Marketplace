"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  ArrowRightLeft,
  Bike,
  ClipboardList,
  Gauge,
  LifeBuoy,
  RefreshCw,
  Shield,
  ShieldAlert,
  SlidersHorizontal,
  Wallet,
  X,
} from "lucide-react";
import { cn } from "./format";
import { useToast } from "./ui";
import {
  canPerformPayoutAction,
  normalizePayoutStatus,
  canPerformRiderAction,
  canPerformDocumentAction,
  isTerminalPayoutStatus,
  reasonIsRequiredFor,
  requireReason,
  type DocumentAction,
  type DocumentStatus,
  type PayoutAction,
  type RiderAction,
  type RiderStatus,
} from "@/lib/rider-management-core";

type PanelId =
  | "overview"
  | "riders"
  | "documents"
  | "deliveries"
  | "finance"
  | "support"
  | "configuration"
  | "benefits"
  | "audit";
type RiderAdmin = { adminId: string; email: string; name: string; role: string };
type SessionReply = { ok: boolean; admin?: RiderAdmin };
type RiderCall = <T>(path: string, init?: RequestInit) => Promise<T>;
type RiderMutate = <T>(path: string, body: unknown, prefix: string, method?: string) => Promise<T>;
type Row = Record<string, unknown>;
type Column = { label: string; cell: (row: Row) => ReactNode };

const PANELS: { id: PanelId; label: string; icon: typeof Gauge; path: string; description: string }[] = [
  { id: "overview", label: "Overview", icon: Gauge, path: "dashboard", description: "KPIs, pending approvals and operational alerts." },
  { id: "riders", label: "Riders", icon: Bike, path: "riders", description: "Rider profiles, onboarding and account status." },
  { id: "documents", label: "Documents", icon: ClipboardList, path: "documents", description: "KYC and document verification queue." },
  { id: "deliveries", label: "Deliveries", icon: ClipboardList, path: "deliveries", description: "Live and historical delivery management." },
  { id: "finance", label: "Finance", icon: Wallet, path: "finance/summary", description: "Payouts, batches, ledger and adjustments." },
  { id: "support", label: "Support", icon: LifeBuoy, path: "support/tickets", description: "Tickets and incidents." },
  { id: "configuration", label: "Configuration", icon: SlidersHorizontal, path: "config", description: "Dispatch and compensation settings." },
  { id: "benefits", label: "Benefits", icon: ShieldAlert, path: "benefits/programs", description: "Programs and rider requests." },
  { id: "audit", label: "Audit", icon: Activity, path: "audit", description: "Complete administrative activity history." },
];

const SECTION_ICONS: Record<PanelId, typeof Gauge> = {
  overview: Gauge,
  riders: Bike,
  documents: ClipboardList,
  deliveries: ClipboardList,
  finance: Wallet,
  support: LifeBuoy,
  configuration: SlidersHorizontal,
  benefits: ShieldAlert,
  audit: Activity,
};

const INPUT = "rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-cream-50 placeholder:text-cream-600 focus:border-ember-400/60 focus:outline-none";
const BUTTON = "press shrink-0 rounded-xl bg-white/8 px-3 py-2 text-xs font-semibold text-cream-200 transition-colors hover:bg-white/12 disabled:opacity-50";
const DANGER = "press shrink-0 rounded-xl bg-chili-900/20 border border-chili-500/30 px-3 py-2 text-xs font-semibold text-chili-300 transition-colors hover:bg-chili-900/40 disabled:opacity-50";

function isRow(value: unknown): value is Row {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function rowsOf(value: unknown): Row[] {
  if (Array.isArray(value)) return value.filter(isRow);
  if (!isRow(value)) return [];
  for (const key of [
    "items", "rows", "messages", "payouts", "adjustments", "programs", "requests",
    "documents", "batches", "tickets",
  ]) {
    if (Array.isArray(value[key])) return value[key].filter(isRow);
  }
  return [];
}

function text(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "object") return JSON.stringify(value).slice(0, 120);
  return String(value);
}

function money(paise: unknown): string {
  const n = Number(paise ?? 0);
  if (!Number.isFinite(n)) return "—";
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(n / 100);
}

function when(value: unknown): string {
  if (!value || typeof value !== "string") return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

function maskDestination(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return "-";
  if (raw.includes("@")) {
    const [name, domain] = raw.split("@");
    const head = name.slice(0, Math.min(2, name.length));
    return head + "*".repeat(Math.max(2, name.length - head.length)) + "@" + (domain ?? "");
  }
  const compact = raw.replace(/\s+/g, "");
  if (compact.length <= 4) return "****";
  return "*".repeat(Math.max(0, compact.length - 4)) + compact.slice(-4);
}

function pickText(row: Row, keys: string[]): string {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "-";
}

function pickPaise(row: Row, keys: string[]): unknown {
  for (const key of keys) {
    const v = row[key];
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return null;
}

const PAYOUT_REF_KEYS = ["payoutRef", "reference", "payoutReference", "utr", "providerReference", "transactionReference"];

function payoutReferenceIsValid(value: unknown): boolean {
  return typeof value === "string" && value.trim().length >= 6 && value.trim().length <= 80;
}

function confirmationReasonIsValid(value: unknown): boolean {
  return typeof value === "string" && value.trim().length >= 3;
}

function freshKey(prefix: string): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}_${random}`;
}

function csrfToken(): string {
  const name = "crave_rider_admin_csrf=";
  for (const part of document.cookie.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(name)) return decodeURIComponent(trimmed.slice(name.length));
  }
  return "";
}

function statusPill(status: unknown): ReactNode {
  const s = text(status);
  const lower = s.toLowerCase();
  let className = "rounded-full px-2.5 py-0.5 text-[10px] font-bold border";
  let color = "text-cream-400 border-white/10";
  if (lower.includes("approved") || lower.includes("verified") || lower.includes("paid")) {
    color = "text-mint-300 border-mint-500/25 bg-mint-500/10";
  } else if (lower.includes("pending") || lower.includes("processing")) {
    color = "text-cream-400 border-cream-500/25 bg-cream-500/10";
  } else if (lower.includes("reject") || lower.includes("failed") || lower.includes("deactivated")) {
    color = "text-chili-300 border-chili-500/25 bg-chili-500/10";
  } else if (lower.includes("suspend")) {
    color = "text-ember-300 border-ember-500/25 bg-ember-500/10";
  }
  return <span className={cn(className, color)}>{s}</span>;
}

function DataTable({ data, columns, selectedId, onSelect, empty }: {
  data: Row[];
  columns: Column[];
  selectedId?: string;
  onSelect?: (row: Row) => void;
  empty?: string;
}) {
  if (!data.length) return <p className="mt-3 text-xs text-cream-500">{empty ?? "No rows yet."}</p>;
  return (
    <div className="mt-3 overflow-x-auto rounded-xl border border-white/10">
      <table className="w-full min-w-[40rem] text-left text-xs">
        <thead className="bg-white/5 text-[10px] uppercase tracking-wider text-cream-500">
          <tr>{columns.map((c) => <th key={c.label} className="px-3 py-2 font-semibold">{c.label}</th>)}</tr>
        </thead>
        <tbody>
          {data.map((row, i) => {
            const id = text(row.id ?? i);
            const active = selectedId === id;
            return (
              <tr
                key={id}
                className={cn("border-t border-white/5 transition-colors", onSelect && "cursor-pointer hover:bg-white/5", active && "bg-ember-400/10")}
                onClick={onSelect ? () => onSelect(row) : undefined}
              >
                {columns.map((c) => <td key={c.label} className="px-3 py-2 align-top text-cream-300">{c.cell(row)}</td>)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-xl border border-white/10 bg-black/25 p-3">
      <p className="text-[10px] uppercase tracking-wider text-cream-500">{label}</p>
      <p className="mt-1 font-display text-lg font-bold text-cream-50">{value}</p>
    </div>
  );
}

function JsonDetails({ value, label = "Raw response" }: { value: unknown; label?: string }) {
  if (value === null || value === undefined) return null;
  return (
    <details className="mt-3 rounded-xl border border-white/10 bg-black/25 p-3">
      <summary className="cursor-pointer text-xs font-semibold text-cream-300">{label}</summary>
      <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-[10px] text-cream-400">
        {JSON.stringify(value, null, 2).slice(0, 20_000)}
      </pre>
    </details>
  );
}

type Confirmation = {
  kind: "rider" | "document" | "payout" | "adjustment";
  path: string;
  label: string;
  body: Record<string, unknown>;
  method?: string;
  reasonRequired: boolean;
};

export default function RiderManagement() {
  const { toast } = useToast();
  const [admin, setAdmin] = useState<RiderAdmin | null>(null);
  const [checked, setChecked] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [panel, setPanel] = useState<PanelId>("overview");
  const [data, setData] = useState<unknown>(null);
  const [detail, setDetail] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Record<string, string>>({
    riderQ: "",
    riderStatus: "",
    documentStatus: "",
    deliveryQ: "",
    deliveryStatus: "ACTIVE",
    supportStatus: "",
    benefitStatus: "",
    auditEntityType: "",
    auditEntityId: "",
    payoutStatus: "",
    adjustmentStatus: "",
  });
  const [form, setForm] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [noTransferConfirmed, setNoTransferConfirmed] = useState(false);
  const busyRef = useRef(false);

  const loadSession = useCallback(async () => {
    try {
      const res = await fetch("/api/ops/rider-admin/session", { cache: "no-store" });
      const reply = (await res.json().catch(() => ({}))) as SessionReply;
      setAdmin(res.ok && reply.ok ? reply.admin ?? null : null);
    } catch {
      setAdmin(null);
    } finally {
      setChecked(true);
    }
  }, []);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void loadSession();
    });
    return () => { active = false; };
  }, [loadSession]);

  const call = useCallback<RiderCall>(async (path, init = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    headers.set("Cache-Control", "no-store");
    if (!["GET", "HEAD"].includes(method)) headers.set("x-rider-admin-csrf", csrfToken());
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const res = await fetch(`/api/ops/rider-admin/proxy/${path.replace(/^\/+/, "")}`, {
      ...init,
      method,
      cache: "no-store",
      headers,
    });
    const payload = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok) throw new Error(payload?.error ?? `Rider admin request failed (${res.status})`);
    return payload as never;
  }, []);

  const mutate = useCallback<RiderMutate>(async (path, body, prefix, method = "POST") => {
    if (busyRef.current) throw new Error("A mutation is already in progress.");
    busyRef.current = true;
    try {
      return await call(path, {
        method,
        headers: { "Content-Type": "application/json", "Idempotency-Key": freshKey(prefix) },
        body: JSON.stringify(body ?? {}),
      });
    } finally {
      busyRef.current = false;
    }
  }, [call]);

  const setFormValue = (key: string, value: string) => setForm((prev) => ({ ...prev, [key]: value }));
  const setFilterValue = (key: string, value: string) => setFilter((prev) => ({ ...prev, [key]: value }));

  const loadPanel = useCallback(async () => {
    if (!admin) return;
    setBusy(true);
    setError(null);
    setDetail(null);
    try {
      switch (panel) {
        case "overview":
          setData(await call("dashboard"));
          break;
        case "riders": {
          const q = new URLSearchParams({ limit: "50" });
          if (filter.riderQ.trim()) q.set("q", filter.riderQ.trim());
          if (filter.riderStatus) q.set("status", filter.riderStatus);
          setData(await call(`riders?${q.toString()}`));
          break;
        }
        case "documents": {
          const q = new URLSearchParams({ limit: "50" });
          if (filter.documentStatus) q.set("status", filter.documentStatus);
          setData(await call(`documents${q.size ? `?${q.toString()}` : ""}`));
          break;
        }
        case "deliveries": {
          const q = new URLSearchParams({ limit: "50", status: filter.deliveryStatus || "ACTIVE" });
          if (filter.deliveryQ.trim()) q.set("q", filter.deliveryQ.trim());
          setData(await call(`deliveries?${q.toString()}`));
          break;
        }
        case "finance": {
          const [summary, payouts, adjustments] = await Promise.all([
            call("finance/summary"),
            call("finance/payouts?limit=50"),
            call("finance/adjustments"),
          ]);
          setData({ summary, payouts, adjustments });
          const freshPayouts = rowsOf(payouts);
          setSelected((prev) => {
            if (!prev.payout) return prev;
            const row = freshPayouts.find((p) => text(p.id) === prev.payout);
            if (!row) return prev;
            const nextStatus = normalizePayoutStatus(row.status) ?? text(row.status);
            return nextStatus === prev.payoutStatus ? prev : { ...prev, payoutStatus: nextStatus };
          });
          break;
        }
        case "support": {
          const q = new URLSearchParams();
          if (filter.supportStatus) q.set("status", filter.supportStatus);
          setData(await call(`support/tickets${q.size ? `?${q.toString()}` : ""}`));
          break;
        }
        case "configuration": {
          const [config, incentives] = await Promise.all([call("config"), call("incentives")]);
          setData({ config, incentives });
          setForm((prev) => ({ ...prev, dispatchJson: JSON.stringify(isRow(config) ? config.dispatch ?? {} : {}, null, 2) }));
          break;
        }
        case "benefits": {
          const q = new URLSearchParams();
          if (filter.benefitStatus) q.set("status", filter.benefitStatus);
          const [programs, requests] = await Promise.all([
            call("benefits/programs"),
            call(`benefits/requests${q.size ? `?${q.toString()}` : ""}`),
          ]);
          setData({ programs, requests });
          break;
        }
        case "audit": {
          const q = new URLSearchParams({ limit: "50" });
          if (filter.auditEntityType.trim()) q.set("entityType", filter.auditEntityType.trim());
          if (filter.auditEntityId.trim()) q.set("entityId", filter.auditEntityId.trim());
          setData(await call(`audit?${q.toString()}`));
          break;
        }
      }
    } catch (e) {
      setData(null);
      setDetail(null);
      setError(e instanceof Error ? e.message : "Could not load rider data");
    } finally {
      setBusy(false);
    }
  }, [admin, call, filter, panel]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void loadPanel();
    });
    return () => { active = false; };
  }, [loadPanel]);

  const openDetail = useCallback(async (kind: "rider" | "delivery" | "ticket" | "document", id: string) => {
    setSelected((prev) => ({ ...prev, [kind]: id }));
    setDetail(null);
    setActionBusy(true);
    setError(null);
    try {
      const path =
        kind === "rider"
          ? `riders/${encodeURIComponent(id)}`
          : kind === "delivery"
            ? `deliveries/${encodeURIComponent(id)}`
            : kind === "ticket"
              ? `support/tickets/${encodeURIComponent(id)}`
              : `riders/${encodeURIComponent(selected.rider ?? "")}/documents/${encodeURIComponent(id)}`;
      setDetail(await call(path));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open details");
    } finally {
      setActionBusy(false);
    }
  }, [call, selected.rider]);

  const openPayoutDetail = useCallback(async (row: Row) => {
    const id = text(row.id);
    const status = normalizePayoutStatus(row.status) ?? text(row.status);
    setSelected((prev) => ({ ...prev, payout: id, payoutStatus: status }));
    // Never carry UTR, statement or reason inputs from a previously selected payout.
    setForm((prev) => ({ ...prev, payoutRef: "", statementRef: "", financeReason: "", confirmationReason: "" }));
    setDetail({ payout: row, audit: null, history: null });
    setActionBusy(true);
    setError(null);
    try {
      const riderId = pickText(row, ["riderId", "rider_id"]);
      const [auditRes, historyRes] = await Promise.allSettled([
        call("audit?entityType=PAYOUT&entityId=" + encodeURIComponent(id) + "&limit=20"),
        riderId !== "-" ? call("finance/payouts?riderId=" + encodeURIComponent(riderId) + "&limit=10") : Promise.resolve(null),
      ]);
      setDetail({
        payout: row,
        audit: auditRes.status === "fulfilled" ? auditRes.value : null,
        history: historyRes.status === "fulfilled" ? historyRes.value : null,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load payout details");
    } finally {
      setActionBusy(false);
    }
  }, [call]);

  const runAction = useCallback(async (message: string, action: () => Promise<unknown>) => {
    setActionBusy(true);
    setError(null);
    try {
      await action();
      toast(message, { kind: "success" });
      setDetail(null);
      await loadPanel();
    } catch (e) {
      const messageText = e instanceof Error ? e.message : "Rider action failed";
      setError(messageText);
      toast(messageText, { kind: "error" });
    } finally {
      setActionBusy(false);
    }
  }, [loadPanel, toast]);

  const openConfirmation = (confirmation: Confirmation) => {
    setError(null);
    setNoTransferConfirmed(false);
    setForm((prev) => ({
      ...prev,
      confirmationReason: "",
      payoutRef: confirmation.label === "markPaid" && typeof confirmation.body.payoutRef === "string" ? confirmation.body.payoutRef : "",
      statementRef: confirmation.label === "reconcile" && typeof confirmation.body.statementRef === "string" ? confirmation.body.statementRef : "",
    }));
    setConfirm(confirmation);
  };

  const closeConfirmation = () => {
    setConfirm(null);
    setNoTransferConfirmed(false);
    setForm((prev) => {
      const next = { ...prev };
      delete next.confirmationReason;
      next.payoutRef = "";
      next.statementRef = "";
      return next;
    });
  };

  const runConfirmation = async () => {
    if (!confirm) return;
    if (confirm.reasonRequired) {
      const check = requireReason(confirm.label, form.confirmationReason);
      if (!check.ok) {
        setError(check.message);
        return;
      }
      if (!confirmationReasonIsValid(form.confirmationReason)) {
        setError("A reason of at least 3 characters is required.");
        return;
      }
    }
    const ref = (form.payoutRef ?? "").trim();
    const statementRef = (form.statementRef ?? "").trim();
    if (confirm.label === "markPaid" && !payoutReferenceIsValid(ref)) {
      setError("A UTR/reference of at least 6 characters is required before marking a payout paid.");
      return;
    }
    if (confirm.label === "reconcile" && statementRef.length < 3) {
      setError("A bank statement reference is required to reconcile a paid payout.");
      return;
    }
    if (confirm.label === "markFailed" && !noTransferConfirmed) {
      setError("Confirm that no transfer occurred before marking this payout failed.");
      return;
    }
    const body = {
      ...confirm.body,
      ...(confirm.label === "markFailed" ? { confirmNoTransfer: true } : {}),
      ...(confirm.label === "markPaid" ? { payoutRef: ref } : {}),
      ...(confirm.label === "reconcile" ? { statementRef } : {}),
      ...(confirm.reasonRequired && form.confirmationReason?.trim() ? { reason: form.confirmationReason.trim() } : {}),
    };
    setActionBusy(true);
    setError(null);
    try {
      await mutate(confirm.path, body, confirm.label + "-" + Date.now(), confirm.method);
      toast(confirm.label + " saved", { kind: "success" });
      setDetail(null);
      setConfirm(null);
      await loadPanel();
    } catch (e) {
      const messageText = e instanceof Error ? e.message : "Action failed";
      setError(messageText);
      toast(messageText, { kind: "error" });
    } finally {
      setActionBusy(false);
    }
  };

  const signIn = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/ops/rider-admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const reply = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; admin?: RiderAdmin };
      if (!res.ok || !reply.ok) throw new Error(reply.error ?? "Rider admin sign-in failed");
      setAdmin(reply.admin ?? null);
      setPassword("");
      toast("Rider Super Admin verified", { kind: "success" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Rider admin sign-in failed");
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    await fetch("/api/ops/rider-admin/logout", {
      method: "POST",
      headers: { "x-rider-admin-csrf": csrfToken() },
    }).catch(() => {});
    setAdmin(null);
    setData(null);
    setDetail(null);
    setConfirm(null);
    toast("Rider admin session ended", { kind: "success" });
  };

  const viewDocument = (riderId: string, docId: string) => {
    window.open(
      `/api/ops/rider-admin/proxy/riders/${encodeURIComponent(riderId)}/documents/${encodeURIComponent(docId)}/file`,
      "_blank",
      "noopener,noreferrer",
    );
  };

  // ------------------------------------------------------------------
  // Toolbar
  // ------------------------------------------------------------------

  const renderToolbar = () => {
    const controls: ReactNode[] = [];
    if (panel === "riders") {
      controls.push(
        <input
          key="rq"
          className={INPUT}
          value={filter.riderQ}
          onChange={(e) => setFilterValue("riderQ", e.target.value)}
          placeholder="Search name or phone"
          aria-label="Search riders"
        />,
        <select
          key="rs"
          className={INPUT}
          value={filter.riderStatus}
          onChange={(e) => setFilterValue("riderStatus", e.target.value)}
          aria-label="Rider status"
        >
          <option value="">All statuses</option>
          {["REGISTRATION_INCOMPLETE", "PENDING_VERIFICATION", "APPROVED", "REJECTED", "SUSPENDED", "DEACTIVATED"].map((s) => (
            <option key={s} value={s}>
              {s.replace(/_/g, " ")}
            </option>
          ))}
        </select>,
      );
    }
    if (panel === "documents") {
      controls.push(
        <select
          key="ds"
          className={INPUT}
          value={filter.documentStatus}
          onChange={(e) => setFilterValue("documentStatus", e.target.value)}
          aria-label="Document status"
        >
          <option value="">All statuses</option>
          <option value="PENDING">Pending verification</option>
          <option value="VERIFIED">Verified</option>
          <option value="REJECTED">Rejected</option>
        </select>,
      );
    }
    if (panel === "deliveries") {
      controls.push(
        <input
          key="dq"
          className={INPUT}
          value={filter.deliveryQ}
          onChange={(e) => setFilterValue("deliveryQ", e.target.value)}
          placeholder="Order or restaurant"
          aria-label="Search deliveries"
        />,
        <select
          key="ds2"
          className={INPUT}
          value={filter.deliveryStatus}
          onChange={(e) => setFilterValue("deliveryStatus", e.target.value)}
          aria-label="Delivery status"
        >
          <option value="ACTIVE">Active</option>
          <option value="">All statuses</option>
          {["AWAITING_MERCHANT", "SEARCHING", "OFFERED", "UNASSIGNABLE", "ASSIGNED", "EN_ROUTE_PICKUP", "AT_RESTAURANT", "PICKED_UP", "DELIVERING", "DELIVERED", "FAILED", "CANCELLED"].map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>,
      );
    }
    if (panel === "finance") {
      controls.push(
        <select
          key="ps"
          className={INPUT}
          value={filter.payoutStatus}
          onChange={(e) => setFilterValue("payoutStatus", e.target.value)}
          aria-label="Payout status"
        >
          <option value="">All statuses</option>
          <option value="PENDING">Pending</option>
          <option value="APPROVED">Approved</option>
          <option value="PROCESSING">Processing</option>
          <option value="PAID">Paid</option>
          <option value="FAILED">Failed</option>
          <option value="REJECTED">Rejected</option>
        </select>,
        <select
          key="as"
          className={INPUT}
          value={filter.adjustmentStatus}
          onChange={(e) => setFilterValue("adjustmentStatus", e.target.value)}
          aria-label="Adjustment status"
        >
          <option value="">All statuses</option>
          <option value="PENDING">Pending</option>
          <option value="APPROVED">Approved</option>
          <option value="REJECTED">Rejected</option>
        </select>,
      );
    }
    if (panel === "support") {
      controls.push(
        <select
          key="ss"
          className={INPUT}
          value={filter.supportStatus}
          onChange={(e) => setFilterValue("supportStatus", e.target.value)}
          aria-label="Ticket status"
        >
          <option value="">All tickets</option>
          {["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"].map((s) => <option key={s} value={s}>{s}</option>)}
        </select>,
      );
    }
    if (panel === "benefits") {
      controls.push(
        <select
          key="bs"
          className={INPUT}
          value={filter.benefitStatus}
          onChange={(e) => setFilterValue("benefitStatus", e.target.value)}
          aria-label="Benefit request status"
        >
          <option value="">All requests</option>
          {["REQUESTED", "CONTACTED", "ENROLLED", "DECLINED", "CLOSED"].map((s) => <option key={s} value={s}>{s}</option>)}
        </select>,
      );
    }
    if (panel === "audit") {
      controls.push(
        <input
          key="aet"
          className={INPUT}
          value={filter.auditEntityType}
          onChange={(e) => setFilterValue("auditEntityType", e.target.value)}
          placeholder="Entity type"
          aria-label="Audit entity type"
        />,
        <input
          key="aei"
          className={INPUT}
          value={filter.auditEntityId}
          onChange={(e) => setFilterValue("auditEntityId", e.target.value)}
          placeholder="Entity id"
          aria-label="Audit entity id"
        />,
      );
    }
    return (
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {controls}
        <button
          type="button"
          onClick={() => void loadPanel()}
          disabled={busy || actionBusy}
          className={BUTTON}
        >
          <span className="inline-flex items-center gap-1.5">
            <RefreshCw className={cn("size-3.5", busy && "animate-spin")} /> Refresh
          </span>
        </button>
      </div>
    );
  };

  // ------------------------------------------------------------------
  // Section views
  // ------------------------------------------------------------------

  const renderOverview = () => {
    const d = isRow(data) ? data : {};
    const kpis = isRow(d.kpis) ? d.kpis : {};
    const status = isRow(d.tasksByStatus) ? d.tasksByStatus : {};
    const leaders = rowsOf(d.riderLeaders);
    const riders = rowsOf(d.riders);
    const pendingVerification = riders.filter((r) => text(r.onboardingStatus) === "PENDING_VERIFICATION").length;
    const suspended = riders.filter((r) => text(r.onboardingStatus) === "SUSPENDED").length;
    return (
      <>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Metric label="Active deliveries" value={text(kpis.activeDeliveries)} />
          <Metric label="Pending verification" value={pendingVerification} />
          <Metric label="Unassigned" value={text(kpis.unassigned)} />
          <Metric label="Riders online" value={text(kpis.ridersOnline)} />
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Metric label="Delayed" value={text(kpis.delayed)} />
          <Metric label="Suspended" value={suspended} />
          <Metric label="Alerts" value={text(d.alertsCount ?? 0)} />
          <Metric label="Unread tickets" value={text(d.unreadTickets ?? 0)} />
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {Object.entries(status).map(([key, value]) => (
            <span key={key} className="rounded-lg bg-white/6 px-2.5 py-1 text-[11px] text-cream-300">
              {key}: <b className="text-cream-50">{text(value)}</b>
            </span>
          ))}
        </div>
        <DataTable
          data={leaders}
          empty="No rider performance rows."
          columns={[
            { label: "Rider", cell: (r) => text(r.name) },
            { label: "Delivered", cell: (r) => text(r.delivered) },
            { label: "Avg min", cell: (r) => text(r.avgMinutes) },
            { label: "Acceptance", cell: (r) => text(r.acceptance) },
          ]}
        />
        {d.raw && <JsonDetails value={d} label="Overview payload" />}
      </>
    );
  };

  const renderRiders = () => {
    const items = rowsOf(isRow(data) ? data.items : data);
    const d = isRow(detail) ? detail : {};
    const rider = isRow(d.rider) ? d.rider : {};
    const docs = rowsOf(d.documents);
    const riderId = text(rider.id);
    const status = text(rider.onboardingStatus ?? rider.status);
    return (
      <>
        <DataTable
          data={items}
          empty="No riders match this filter."
          selectedId={selected.rider}
          onSelect={(r) => void openDetail("rider", text(r.id))}
          columns={[
            { label: "Rider", cell: (r) => <span className="font-semibold text-cream-100">{text(r.fullName)}</span> },
            { label: "City", cell: (r) => text(r.city) },
            { label: "Onboarding", cell: (r) => statusPill(r.onboardingStatus) },
            { label: "Availability", cell: (r) => text(r.availability) },
            { label: "Submitted", cell: (r) => when(r.submittedAt) },
            {
              label: "Actions",
              cell: (r) => {
                const id = text(r.id);
                const st = (text(r.onboardingStatus ?? r.status) as RiderStatus) ?? "PENDING_VERIFICATION";
                return (
                  <span className="flex gap-1.5">
                    {canPerformRiderAction("approve", st) && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        className={BUTTON}
                        onClick={() =>
                          openConfirmation({
                            kind: "rider",
                            path: `riders/${encodeURIComponent(id)}/review`,
                            label: "approve",
                            body: { action: "approve" },
                            reasonRequired: false,
                          })
                        }
                      >
                        Approve
                      </button>
                    )}
                    {canPerformRiderAction("reject", st) && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        className={DANGER}
                        onClick={() =>
                          openConfirmation({
                            kind: "rider",
                            path: `riders/${encodeURIComponent(id)}/review`,
                            label: "reject",
                            body: { action: "reject" },
                            reasonRequired: true,
                          })
                        }
                      >
                        Reject
                      </button>
                    )}
                    {canPerformRiderAction("suspend", st) && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        className={DANGER}
                        onClick={() =>
                          openConfirmation({
                            kind: "rider",
                            path: `riders/${encodeURIComponent(id)}/review`,
                            label: "suspend",
                            body: { action: "suspend" },
                            reasonRequired: false,
                          })
                        }
                      >
                        Suspend
                      </button>
                    )}
                  </span>
                );
              },
            },
          ]}
        />
        {selected.rider && detail && (
          <div className="mt-4 rounded-xl border border-white/10 bg-black/25 p-3.5">
            <div className="flex items-start justify-between gap-2 mb-3">
              <div>
                <p className="text-sm font-semibold text-cream-100">{text(rider.fullName)}</p>
                <p className="mt-1 text-[11px] text-cream-500">
                  {riderId} · {status} · {text(rider.phone)}
                </p>
              </div>
              {text(rider.email) !== "—" && (
                <button type="button" className={BUTTON} onClick={() => viewDocument(riderId, "profile")}>
                  View profile
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3 mb-3">
              <div className="rounded-lg bg-black/40 p-2">
                <p className="text-[10px] uppercase tracking-wider text-cream-500">Vehicle</p>
                <p className="text-[11px] text-cream-300">{text(rider.vehicleType)} · {text(rider.vehicleNumber)}</p>
              </div>
              <div className="rounded-lg bg-black/40 p-2">
                <p className="text-[10px] uppercase tracking-wider text-cream-500">Documents</p>
                <p className="text-[11px] text-cream-300">{docs.length} submitted</p>
              </div>
            </div>
            <p className="mt-3 text-[11px] font-semibold uppercase tracking-wider text-cream-500">Documents</p>
            {docs.length === 0 ? (
              <p className="text-xs text-cream-500">No documents on file.</p>
            ) : (
              <div className="mt-2 space-y-1.5">
                {docs.map((doc) => {
                  const docId = text(doc.id);
                  return (
                    <div key={docId} className="flex flex-wrap items-center gap-2 rounded-lg bg-white/4 px-2.5 py-2 text-[11px]">
                      <span className="min-w-24 font-semibold text-cream-200">{text(doc.kind)}</span>
                      {statusPill(doc.status)}
                      <button type="button" className={BUTTON} onClick={() => viewDocument(riderId, docId)}>
                        View
                      </button>
                      {(text(doc.status) === "PENDING" || text(doc.status) === "pending") && (
                        <>
                          <button
                            type="button"
                            disabled={actionBusy}
                            className={BUTTON}
                            onClick={() =>
                              openConfirmation({
                                kind: "document",
                                path: `riders/${encodeURIComponent(riderId)}/documents/${encodeURIComponent(docId)}/review`,
                                label: "approve",
                                body: { status: "VERIFIED" },
                                reasonRequired: false,
                              })
                            }
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={actionBusy}
                            className={DANGER}
                            onClick={() =>
                              openConfirmation({
                                kind: "document",
                                path: `riders/${encodeURIComponent(riderId)}/documents/${encodeURIComponent(docId)}/review`,
                                label: "reject",
                                body: { status: "REJECTED" },
                                reasonRequired: true,
                              })
                            }
                          >
                            Reject
                          </button>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            <JsonDetails value={detail} label="Rider detail" />
          </div>
        )}
      </>
    );
  };

  const renderDocuments = () => {
    const items = rowsOf(isRow(data) ? data.items : data);
    return (
      <>
        <DataTable
          data={items}
          empty="No documents match this filter."
          columns={[
            { label: "Rider", cell: (r) => text(r.riderName ?? r.rider) },
            { label: "Rider ID", cell: (r) => text(r.riderId ?? r.id) },
            { label: "Document type", cell: (r) => text(r.kind ?? r.documentType) },
            { label: "Submitted", cell: (r) => when(r.submittedAt ?? r.createdAt) },
            { label: "Status", cell: (r) => statusPill(r.status) },
            { label: "Preview", cell: (r) => {
                const riderId = text(r.riderId ?? r.rider);
                const docId = text(r.id);
                return (
                  <button
                    type="button"
                    className={BUTTON}
                    disabled={actionBusy}
                    onClick={() => viewDocument(riderId, docId)}
                  >
                    View
                  </button>
                );
              }
            },
            {
              label: "Action",
              cell: (r) => {
                const docId = text(r.id);
                const riderId = text(r.riderId ?? r.rider);
                const st = (text(r.status) as DocumentStatus) ?? "PENDING";
                return (
                  <span className="flex gap-1.5">
                    {canPerformDocumentAction("approve", st) && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        className={BUTTON}
                        onClick={() =>
                          openConfirmation({
                            kind: "document",
                            path: `riders/${encodeURIComponent(riderId)}/documents/${encodeURIComponent(docId)}/review`,
                            label: "approve",
                            body: { status: "VERIFIED" },
                            reasonRequired: false,
                          })
                        }
                      >
                        Approve
                      </button>
                    )}
                    {canPerformDocumentAction("reject", st) && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        className={DANGER}
                        onClick={() =>
                          openConfirmation({
                            kind: "document",
                            path: `riders/${encodeURIComponent(riderId)}/documents/${encodeURIComponent(docId)}/review`,
                            label: "reject",
                            body: { status: "REJECTED" },
                            reasonRequired: true,
                          })
                        }
                      >
                        Reject
                      </button>
                    )}
                  </span>
                );
              },
            },
          ]}
        />
      </>
    );
  };

  const renderDeliveries = () => {
    const items = rowsOf(isRow(data) ? data.items : undefined);
    const id = selected.delivery ?? "";
    return (
      <>
        <DataTable
          data={items}
          empty="No deliveries match this filter."
          selectedId={id}
          onSelect={(r) => void openDetail("delivery", text(r.id))}
          columns={[
            { label: "Order", cell: (r) => <span className="font-semibold text-cream-100">{text(r.orderRef)}</span> },
            { label: "Status", cell: (r) => <span className={cn(r.delayed === true && "text-chili-300")}>{text(r.status)}</span> },
            { label: "Restaurant", cell: (r) => text(r.restaurantName) },
            { label: "Drop area", cell: (r) => text(r.dropArea) },
            { label: "Rider", cell: (r) => text(r.riderName) },
          ]}
        />
        {id && detail && (
          <div className="mt-4 rounded-xl border border-white/10 bg-black/25 p-3.5">
            <p className="text-sm font-semibold text-cream-100">Delivery {id}</p>
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <input className={INPUT} value={form.assignRiderId ?? ""} onChange={(e) => setFormValue("assignRiderId", e.target.value)} placeholder="Rider id" aria-label="Assign rider id" />
              <input className={INPUT} value={form.deliveryReason ?? ""} onChange={(e) => setFormValue("deliveryReason", e.target.value)} placeholder="Reason" aria-label="Delivery reason" />
              <button
                type="button"
                disabled={actionBusy || !form.assignRiderId || !form.deliveryReason?.trim()}
                className={BUTTON}
                onClick={() => void runAction("Delivery assigned", () => mutate(`deliveries/${encodeURIComponent(id)}/assign`, {
                  riderId: form.assignRiderId,
                  reason: form.deliveryReason.trim(),
                }, "delivery-assign"))}
              >
                Assign
              </button>
              <button
                type="button"
                disabled={actionBusy}
                className={BUTTON}
                onClick={() => void runAction("Delivery redispatched", () => mutate(`deliveries/${encodeURIComponent(id)}/redispatch`, {}, "delivery-redispatch"))}
              >
                Redispatch
              </button>
              <button
                type="button"
                disabled={actionBusy || !form.deliveryReason?.trim()}
                className={BUTTON}
                onClick={() => void runAction("Delivery cancelled", () => mutate(`deliveries/${encodeURIComponent(id)}/cancel`, { reason: form.deliveryReason.trim() }, "delivery-cancel"))}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={actionBusy || (form.deliveryReason?.trim().length ?? 0) < 10}
                className={BUTTON}
                onClick={() => void runAction("Delivery force-completed", () => mutate(`deliveries/${encodeURIComponent(id)}/force-complete`, { reason: form.deliveryReason.trim() }, "delivery-complete"))}
              >
                Force complete
              </button>
            </div>
            <JsonDetails value={detail} label="Delivery detail" />
          </div>
        )}
      </>
    );
  };

  const renderFinance = () => {
    const d = isRow(data) ? data : {};
    const summary = isRow(d.summary) ? d.summary : {};
    const totals = isRow(summary.totals) ? summary.totals : {};
    const payouts = rowsOf(d.payouts);
    const adjustments = rowsOf(d.adjustments);
    const payoutId = selected.payout ?? "";
    const filteredPayouts = filter.payoutStatus ? payouts.filter((r) => normalizePayoutStatus(r.status) === filter.payoutStatus) : payouts;
    const filteredAdjustments = filter.adjustmentStatus ? adjustments.filter((r) => text(r.status).toUpperCase() === filter.adjustmentStatus) : adjustments;
    const payoutDetail = isRow(detail) ? detail : {};
    const payoutRow = isRow(payoutDetail.payout) ? (payoutDetail.payout as Row) : (payouts.find((r) => text(r.id) === payoutId) ?? null);
    const selectedPayoutStatus = normalizePayoutStatus((payoutRow as Row | null)?.status) ?? normalizePayoutStatus(selected.payoutStatus);
    const payoutAudit = rowsOf(payoutDetail.audit);
    const historyRows = rowsOf(payoutDetail.history).length ? rowsOf(payoutDetail.history) : rowsOf((payoutRow as Row | null)?.payouts);
    const selectedRiderId = payoutRow ? pickText(payoutRow as Row, ["riderId", "rider_id"]) : "-";
    const payoutRefValue = (form.payoutRef ?? "").trim();
    const canMarkPaidNow = selectedPayoutStatus !== null && canPerformPayoutAction("markPaid", selectedPayoutStatus) && payoutReferenceIsValid(payoutRefValue);
    const detailEntries = payoutRow && isRow(payoutRow)
      ? Object.entries(payoutRow).filter(([k, v]) => v !== null && v !== undefined && typeof v !== "object" && !/(account|upi|ifsc|bank|destination|holder|beneficiary|email|phone|mobile)/i.test(k)).slice(0, 24)
      : [];
    return (
      <>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Metric label="Earned" value={money(totals.earnedPaise)} />
          <Metric label="Paid" value={money(totals.paidPaise)} />
          <Metric label="Pending" value={money(totals.pendingPaise)} />
          <Metric label="Unreconciled" value={text(summary.unreconciledPaid)} />
        </div>
        <p className="mt-4 text-[11px] font-semibold uppercase tracking-wider text-cream-500">Payouts</p>
        <DataTable
          data={filteredPayouts}
          empty="No payouts match this filter."
          selectedId={payoutId}
          onSelect={(r) => void openPayoutDetail(r)}
          columns={[
            { label: "Payout ID", cell: (r) => <span className="font-semibold text-cream-100">{pickText(r, ["id", "payoutId"])}</span> },
            { label: "Rider", cell: (r) => <span>{pickText(r, ["riderName", "riderFullName", "name"])}<span className="block text-[10px] text-cream-500">ID: {pickText(r, ["riderId", "rider_id"])}</span></span> },
            { label: "Requested", cell: (r) => money(pickPaise(r, ["amountPaise", "requestedAmountPaise", "amount"])) },
            { label: "Available / Reserved", cell: (r) => <span>{money(pickPaise(r, ["availableBalancePaise", "availablePaise", "balancePaise", "walletAvailablePaise"]))}<span className="block text-[10px] text-cream-500">Reserved {money(pickPaise(r, ["reservedBalancePaise", "reservedPaise", "walletReservedPaise"]))}</span></span> },
            { label: "Requested at", cell: (r) => when(pickText(r, ["requestedAt", "createdAt", "created_at", "submittedAt"])) },
            { label: "Destination", cell: (r) => <span>{pickText(r, ["destinationType", "method", "payoutMethod", "paymentMethod"])}<span className="block text-[10px] text-cream-500">{maskDestination(pickText(r, ["destinationMasked", "destination", "upiIdMasked", "upiId", "bankAccountMasked", "bankAccountNumber", "accountNumberMasked"]))}</span></span> },
            { label: "Status", cell: (r) => statusPill(normalizePayoutStatus(r.status) ?? r.status) },
            { label: "UTR / Ref", cell: (r) => pickText(r, PAYOUT_REF_KEYS) },
            {
              label: "Action",
              cell: (r) => {
                const id = text(r.id);
                const st = normalizePayoutStatus(r.status);
                const rowRef = pickText(r, PAYOUT_REF_KEYS);
                const rowRefValue = rowRef === "-" ? "" : rowRef;
                return (
                  <span className="flex gap-1.5 flex-wrap">
                    {st !== null && canPerformPayoutAction("approve", st) && (
                      <button type="button" disabled={actionBusy} className={BUTTON} onClick={() => openConfirmation({ kind: "payout", path: "finance/payouts/" + encodeURIComponent(id) + "/approve", label: "approve", body: {}, reasonRequired: false })}>Approve</button>
                    )}
                    {st !== null && canPerformPayoutAction("reject", st) && (
                      <button type="button" disabled={actionBusy} className={DANGER} onClick={() => openConfirmation({ kind: "payout", path: "finance/payouts/" + encodeURIComponent(id) + "/reject", label: "reject", body: {}, reasonRequired: true })}>Reject</button>
                    )}
                    {st !== null && canPerformPayoutAction("startProcessing", st) && (
                      <button type="button" disabled={actionBusy} className={BUTTON} onClick={() => openConfirmation({ kind: "payout", path: "finance/payouts/" + encodeURIComponent(id) + "/processing", label: "startProcessing", body: {}, reasonRequired: false })}>Start processing</button>
                    )}
                    {st !== null && canPerformPayoutAction("markPaid", st) && (
                      <button type="button" disabled={actionBusy || !payoutReferenceIsValid(rowRefValue)} className={BUTTON} onClick={() => openConfirmation({ kind: "payout", path: "finance/payouts/" + encodeURIComponent(id) + "/paid", label: "markPaid", body: { payoutRef: rowRefValue }, reasonRequired: false })}>Mark paid</button>
                    )}
                    {st !== null && canPerformPayoutAction("markFailed", st) && (
                      <button type="button" disabled={actionBusy} className={DANGER} onClick={() => openConfirmation({ kind: "payout", path: "finance/payouts/" + encodeURIComponent(id) + "/failed", label: "markFailed", body: { confirmNoTransfer: true }, reasonRequired: true })}>Mark failed</button>
                    )}
                    {st !== null && canPerformPayoutAction("reconcile", st) && (
                      <button type="button" disabled={actionBusy} className={BUTTON} onClick={() => openConfirmation({ kind: "payout", path: "finance/payouts/" + encodeURIComponent(id) + "/reconcile", label: "reconcile", body: { statementRef: "" }, reasonRequired: false })}>Reconcile</button>
                    )}
                  </span>
                );
              },
            },
          ]}
        />

        {payoutId && (
          <div className="mt-3 rounded-xl border border-white/10 bg-black/25 p-3">
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-[11px] text-cream-400">Selected payout <b className="text-cream-100">{payoutId}</b> <span className="text-cream-500">(rider {selectedRiderId})</span></p>
                <p className="mt-1 text-[11px] text-cream-500">Status: <b className="text-cream-200">{text(selectedPayoutStatus ?? "UNKNOWN")}</b>. Approving does not send money. Start processing only when you are about to make the manual bank/UPI transfer.</p>
              </div>
              <div className="grid grid-cols-2 gap-2 text-[11px] text-cream-300 sm:grid-cols-4">
                <div><p className="text-cream-500">Requested</p><p className="font-semibold text-cream-100">{money(pickPaise((payoutRow ?? {}) as Row, ["amountPaise", "requestedAmountPaise", "amount"]))}</p><p className="text-[10px] text-cream-500">{when(pickText((payoutRow ?? {}) as Row, ["requestedAt", "createdAt", "created_at"]))}</p></div>
                <div><p className="text-cream-500">Available</p><p className="font-semibold text-cream-100">{money(pickPaise((payoutRow ?? {}) as Row, ["availableBalancePaise", "availablePaise", "balancePaise", "walletAvailablePaise"]))}</p><p className="text-[10px] text-cream-500">Reserved {money(pickPaise((payoutRow ?? {}) as Row, ["reservedBalancePaise", "reservedPaise", "walletReservedPaise"]))}</p></div>
                <div><p className="text-cream-500">Destination</p><p className="font-semibold text-cream-100">{pickText((payoutRow ?? {}) as Row, ["destinationType", "method", "payoutMethod", "paymentMethod"])}</p><p className="text-[10px] text-cream-500">{maskDestination(pickText((payoutRow ?? {}) as Row, ["destinationMasked", "destination", "upiIdMasked", "upiId", "bankAccountMasked", "bankAccountNumber", "accountNumberMasked"]))}</p></div>
                <div><p className="text-cream-500">UTR / reference</p><p className="font-semibold text-cream-100">{pickText((payoutRow ?? {}) as Row, PAYOUT_REF_KEYS)}</p></div>
              </div>
            </div>

            {(selectedPayoutStatus !== null && (!isTerminalPayoutStatus(selectedPayoutStatus) || selectedPayoutStatus === "PAID")) && (
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1 text-[10px] uppercase tracking-wider text-cream-500">UTR / reference (required for Mark paid)
                  <input className={INPUT} value={form.payoutRef ?? ""} onChange={(e) => setFormValue("payoutRef", e.target.value)} placeholder="Enter bank/UPI UTR" aria-label="Payout reference" />
                </label>
                <label className="flex flex-col gap-1 text-[10px] uppercase tracking-wider text-cream-500">Statement reference
                  <input className={INPUT} value={form.statementRef ?? ""} onChange={(e) => setFormValue("statementRef", e.target.value)} placeholder="Optional reconcile ref" aria-label="Statement reference" />
                </label>
                <label className="flex flex-col gap-1 text-[10px] uppercase tracking-wider text-cream-500">Failure / rejection reason
                  <input className={INPUT} value={form.financeReason ?? ""} onChange={(e) => setFormValue("financeReason", e.target.value)} placeholder="Required for reject/fail" aria-label="Failure reason" />
                </label>
                {selectedPayoutStatus === "PENDING" && (
                  <>
                    <button type="button" disabled={actionBusy} className={BUTTON} onClick={() => openConfirmation({ kind: "payout", path: "finance/payouts/" + encodeURIComponent(payoutId) + "/approve", label: "approve", body: {}, reasonRequired: false })}>Approve</button>
                    <button type="button" disabled={actionBusy} className={DANGER} onClick={() => openConfirmation({ kind: "payout", path: "finance/payouts/" + encodeURIComponent(payoutId) + "/reject", label: "reject", body: {}, reasonRequired: true })}>Reject</button>
                  </>
                )}
                {selectedPayoutStatus === "APPROVED" && (
                  <button type="button" disabled={actionBusy} className={BUTTON} onClick={() => openConfirmation({ kind: "payout", path: "finance/payouts/" + encodeURIComponent(payoutId) + "/processing", label: "startProcessing", body: {}, reasonRequired: false })}>Start processing</button>
                )}
                {selectedPayoutStatus === "PROCESSING" && (
                  <>
                    <button type="button" disabled={actionBusy || !canMarkPaidNow} className={BUTTON} onClick={() => openConfirmation({ kind: "payout", path: "finance/payouts/" + encodeURIComponent(payoutId) + "/paid", label: "markPaid", body: { payoutRef: payoutRefValue }, reasonRequired: false })}>Mark paid</button>
                    <button type="button" disabled={actionBusy} className={DANGER} onClick={() => openConfirmation({ kind: "payout", path: "finance/payouts/" + encodeURIComponent(payoutId) + "/failed", label: "markFailed", body: { confirmNoTransfer: true }, reasonRequired: true })}>Mark failed</button>
                  </>
                )}
                {selectedPayoutStatus === "PAID" && (
                  <button type="button" disabled={actionBusy} className={BUTTON} onClick={() => openConfirmation({ kind: "payout", path: "finance/payouts/" + encodeURIComponent(payoutId) + "/reconcile", label: "reconcile", body: { statementRef: (form.statementRef ?? "").trim() }, reasonRequired: false })}>Reconcile</button>
                )}
              </div>
            )}
            {selectedPayoutStatus === "PROCESSING" && !payoutReferenceIsValid(payoutRefValue) && (
              <p className="mt-2 text-[11px] text-amber-300">Enter a UTR/reference before marking this payout paid.</p>
            )}
            {(selectedPayoutStatus === null || (isTerminalPayoutStatus(selectedPayoutStatus) && selectedPayoutStatus !== "PAID")) && (
              <p className="mt-3 text-[11px] text-cream-500">No further payout mutation is available for this status.</p>
            )}

            <div className="mt-4 grid gap-3 lg:grid-cols-2">
              <div className="rounded-xl border border-white/10 bg-black/20 p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-cream-500">Previous payouts for rider</p>
                {historyRows.length === 0 ? (
                  <p className="mt-2 text-xs text-cream-500">No previous payout history was returned by the Rider backend for this rider.</p>
                ) : (
                  <div className="mt-2 space-y-1.5">
                    {historyRows.filter((h) => text(h.id) !== payoutId).slice(0, 8).map((h, i) => (
                      <div key={text(h.id ?? i)} className="rounded-lg bg-white/4 px-2.5 py-2 text-[11px] text-cream-300">
                        <div className="flex items-center justify-between gap-2"><span className="font-semibold text-cream-100">{money(pickPaise(h, ["amountPaise", "requestedAmountPaise", "amount"]))}</span>{statusPill(normalizePayoutStatus(h.status) ?? h.status)}</div>
                        <p className="mt-1 text-cream-500">{when(pickText(h, ["requestedAt", "createdAt"]))} {pickText(h, ["reference", "payoutReference", "utr"]) !== "-" ? "· Ref " + pickText(h, ["reference", "payoutReference", "utr"]) : ""}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="rounded-xl border border-white/10 bg-black/20 p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-cream-500">Approval / processing / payment history</p>
                {payoutAudit.length === 0 ? (
                  <p className="mt-2 text-xs text-cream-500">No payout audit rows were returned. The Rider backend should expose payout actions (who/when/why/reference) for full audit visibility.</p>
                ) : (
                  <div className="mt-2 space-y-1.5">
                    {payoutAudit.slice(0, 10).map((a, i) => (
                      <div key={text(a.id ?? i)} className="rounded-lg bg-white/4 px-2.5 py-2 text-[11px] text-cream-300">
                        <p className="font-semibold text-cream-100">{text(a.action ?? a.eventType ?? a.type)}</p>
                        <p className="text-cream-500">{pickText(a, ["actorName", "actorEmail", "actorId", "actorType"])} · {when(pickText(a, ["createdAt", "timestamp", "occurredAt"]))}</p>
                        {pickText(a, ["reason", "message", "failureReason", "note"]) !== "-" ? <p className="mt-1 text-cream-400">Reason: {pickText(a, ["reason", "message", "failureReason", "note"])}</p> : null}
                        {pickText(a, ["reference", "utr", "payoutReference", "transactionReference"]) !== "-" ? <p className="mt-1 text-cream-400">Ref: {pickText(a, ["reference", "utr", "payoutReference", "transactionReference"])}</p> : null}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {detailEntries.length > 0 && (
              <div className="mt-3 rounded-xl border border-white/10 bg-black/20 p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-cream-500">Payout record fields</p>
                <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] sm:grid-cols-3">
                  {detailEntries.map(([k, v]) => (
                    <div key={k}><span className="text-cream-500">{k}: </span><span className="text-cream-200 break-all">{String(v)}</span></div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <p className="mt-4 text-[11px] font-semibold uppercase tracking-wider text-cream-500">Adjustments</p>
        <DataTable
          data={filteredAdjustments}
          empty="No adjustments match this filter."
          columns={[
            { label: "Rider", cell: (r) => text(r.riderName) },
            { label: "Kind", cell: (r) => text(r.kind) },
            { label: "Amount", cell: (r) => money(r.amountPaise) },
            { label: "Status", cell: (r) => statusPill(r.status) },
            { label: "Maker", cell: (r) => text(r.makerName) },
            {
              label: "Decision",
              cell: (r) => {
                const id = text(r.id);
                const st = (text(r.status) as DocumentStatus) ?? "PENDING";
                return (
                  <span className="flex gap-1.5">
                    {canPerformDocumentAction("approve", st) && (
                      <button type="button" disabled={actionBusy} className={BUTTON} onClick={() => void runAction("Adjustment approved", () => mutate("finance/adjustments/" + encodeURIComponent(id) + "/approve", {}, "adjustment-approve"))}>Approve</button>
                    )}
                    {canPerformDocumentAction("reject", st) && (
                      <button type="button" disabled={actionBusy} className={DANGER} onClick={() => openConfirmation({ kind: "adjustment", path: "finance/adjustments/" + encodeURIComponent(id) + "/reject", label: "reject", body: {}, reasonRequired: true })}>Reject</button>
                    )}
                  </span>
                );
              },
            },
          ]}
        />
        <div className="mt-3 flex flex-wrap items-end gap-2 rounded-xl border border-white/10 bg-black/25 p-3">
          <input className={INPUT} value={form.adjustmentRiderId ?? ""} onChange={(e) => setFormValue("adjustmentRiderId", e.target.value)} placeholder="Rider id" aria-label="Adjustment rider id" />
          <input className={INPUT} type="number" value={form.adjustmentAmount ?? ""} onChange={(e) => setFormValue("adjustmentAmount", e.target.value)} placeholder="Amount (paise)" aria-label="Adjustment amount in paise" />
          <input className={INPUT} value={form.adjustmentReason ?? ""} onChange={(e) => setFormValue("adjustmentReason", e.target.value)} placeholder="Reason" aria-label="Adjustment reason" />
          <select className={INPUT} value={form.adjustmentKind ?? "ADJUSTMENT"} onChange={(e) => setFormValue("adjustmentKind", e.target.value)} aria-label="Adjustment kind">
            {["ADJUSTMENT", "BONUS", "REVERSAL"].map((k) => <option key={k}>{k}</option>)}
          </select>
          <button type="button" disabled={actionBusy || !form.adjustmentRiderId || !form.adjustmentAmount || (form.adjustmentReason ?? "").trim().length < 5} className={BUTTON} onClick={() => void runAction("Adjustment created", () => mutate("finance/adjustments", { riderId: form.adjustmentRiderId, amountPaise: Number.parseInt(form.adjustmentAmount, 10), reason: form.adjustmentReason.trim(), kind: form.adjustmentKind ?? "ADJUSTMENT" }, "adjustment-create"))}>Create adjustment</button>
        </div>
        <JsonDetails value={data} label="Finance payload" />
      </>
    );
  };

  const renderSupport = () => {
    const items = rowsOf(data);
    const d = isRow(detail) ? detail : {};
    const messages = rowsOf(d.messages);
    const ticket = isRow(d.ticket) ? d.ticket : {};
    const id = selected.ticket ?? "";
    return (
      <>
        <DataTable
          data={items}
          empty="No support tickets."
          selectedId={id}
          onSelect={(r) => void openDetail("ticket", text(r.id))}
          columns={[
            { label: "Ticket", cell: (r) => text(r.subject ?? r.id) },
            { label: "Rider", cell: (r) => text(r.riderName) },
            { label: "Status", cell: (r) => text(r.status) },
            { label: "Order", cell: (r) => text(r.orderRef) },
            { label: "Updated", cell: (r) => when(r.updatedAt) },
          ]}
        />
        {id && detail && (
          <div className="mt-4 rounded-xl border border-white/10 bg-black/25 p-3.5">
            <p className="text-sm font-semibold text-cream-100">{text(ticket.subject ?? id)} · {text(ticket.status)}</p>
            <div className="mt-2 space-y-1.5">
              {messages.map((m, i) => (
                <p key={text(m.id ?? i)} className="rounded-lg bg-white/4 px-2.5 py-1.5 text-[11px] text-cream-300">
                  <b className="mr-1.5 text-cream-100">{text(m.authorType)}</b>{text(m.body)}
                </p>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <input className={INPUT} value={form.ticketBody ?? ""} onChange={(e) => setFormValue("ticketBody", e.target.value)} placeholder="Reply" aria-label="Ticket reply" />
              <select className={INPUT} value={form.ticketStatus ?? "IN_PROGRESS"} onChange={(e) => setFormValue("ticketStatus", e.target.value)} aria-label="Ticket status">
                {["IN_PROGRESS", "RESOLVED", "CLOSED", "OPEN"].map((s) => <option key={s}>{s}</option>)}
              </select>
              <button
                type="button"
                disabled={actionBusy || !form.ticketBody?.trim()}
                className={BUTTON}
                onClick={() => void runAction("Ticket replied", () => mutate(`support/tickets/${encodeURIComponent(id)}/reply`, {
                  body: form.ticketBody.trim(),
                  status: form.ticketStatus ?? "IN_PROGRESS",
                }, "ticket-reply"))}
              >
                Send reply
              </button>
            </div>
            <JsonDetails value={detail} label="Ticket detail" />
          </div>
        )}
      </>
    );
  };

  const renderConfiguration = () => {
    const d = isRow(data) ? data : {};
    const config = isRow(d.config) ? d.config : {};
    const incentives = isRow(d.incentives) ? d.incentives : {};
    return (
      <>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Metric label="Service areas" value={Array.isArray(config.areas) ? config.areas.length : 0} />
          <Metric label="Zones" value={Array.isArray(config.zones) ? config.zones.length : 0} />
          <Metric label="Comp rules" value={Array.isArray(config.rules) ? config.rules.length : 0} />
          <Metric label="Campaigns" value={Array.isArray(incentives.campaigns) ? incentives.campaigns.length : 0} />
        </div>
        <div className="mt-3 rounded-xl border border-white/10 bg-black/25 p-3">
          <label className="text-[11px] font-semibold uppercase tracking-wider text-cream-500" htmlFor="rider-dispatch-config">Dispatch configuration</label>
          <textarea
            id="rider-dispatch-config"
            className={cn(INPUT, "mt-2 h-48 w-full font-mono text-[11px]")}
            value={form.dispatchJson ?? ""}
            onChange={(e) => setFormValue("dispatchJson", e.target.value)}
          />
          <button
            type="button"
            disabled={actionBusy}
            className={cn(BUTTON, "mt-2")}
            onClick={() => void runAction("Dispatch configuration saved", async () => {
              let parsed: unknown;
              try {
                parsed = JSON.parse(form.dispatchJson ?? "{}");
              } catch {
                throw new Error("Dispatch configuration must be valid JSON");
              }
              if (!isRow(parsed)) throw new Error("Dispatch configuration must be a JSON object");
              return mutate("config/dispatch", parsed, "config-dispatch", "PUT");
            })}
          >
            Save dispatch config
          </button>
        </div>
        <JsonDetails value={data} label="Configuration payload" />
      </>
    );
  };

  const renderBenefits = () => {
    const d = isRow(data) ? data : {};
    const programs = rowsOf(d.programs);
    const requests = rowsOf(d.requests);
    const selectedBenefit = selected.benefit ?? "";
    return (
      <>
        <p className="text-[11px] font-semibold uppercase tracking-wider text-cream-500">Programs</p>
        <DataTable
          data={programs}
          empty="No benefit programs."
          columns={[
            { label: "Program", cell: (r) => text(r.name) },
            { label: "Kind", cell: (r) => text(r.kind) },
            { label: "Status", cell: (r) => text(r.status) },
            { label: "Provider", cell: (r) => text(r.providerName) },
          ]}
        />
        <p className="mt-4 text-[11px] font-semibold uppercase tracking-wider text-cream-500">Requests</p>
        <DataTable
          data={requests}
          empty="No benefit requests."
          selectedId={selectedBenefit}
          onSelect={(r) => setSelected((prev) => ({ ...prev, benefit: text(r.id) }))}
          columns={[
            { label: "Rider", cell: (r) => text(r.riderName) },
            { label: "Benefit", cell: (r) => text(r.benefitName) },
            { label: "Status", cell: (r) => text(r.status) },
            { label: "Requested", cell: (r) => when(r.createdAt) },
          ]}
        />
        {selectedBenefit && (
          <div className="mt-3 flex flex-wrap items-end gap-2 rounded-xl border border-white/10 bg-black/25 p-3">
            <span className="mr-auto text-[11px] text-cream-400">Request <b className="text-cream-100">{selectedBenefit}</b></span>
            <select className={INPUT} value={form.benefitStatus ?? "CONTACTED"} onChange={(e) => setFormValue("benefitStatus", e.target.value)} aria-label="Benefit request status">
              {["CONTACTED", "ENROLLED", "DECLINED", "CLOSED"].map((s) => <option key={s}>{s}</option>)}
            </select>
            <input className={INPUT} value={form.benefitNote ?? ""} onChange={(e) => setFormValue("benefitNote", e.target.value)} placeholder="Note" aria-label="Benefit note" />
            <button
              type="button"
              disabled={actionBusy || ((form.benefitStatus ?? "CONTACTED") === "DECLINED" && !form.benefitNote?.trim())}
              className={BUTTON}
              onClick={() => void runAction("Benefit request updated", () => mutate(`benefits/requests/${encodeURIComponent(selectedBenefit)}`, {
                status: form.benefitStatus ?? "CONTACTED",
                ...(form.benefitNote?.trim() ? { note: form.benefitNote.trim() } : {}),
              }, "benefit-request"))}
            >
              Update request
            </button>
          </div>
        )}
        <JsonDetails value={data} label="Benefits payload" />
      </>
    );
  };

  const renderAudit = () => (
    <>
      <DataTable
        data={rowsOf(data)}
        empty="No audit rows."
        columns={[
          { label: "Action", cell: (r) => <span className="font-semibold text-cream-100">{text(r.action)}</span> },
          { label: "Actor", cell: (r) => `${text(r.actorType)} · ${text(r.actorId)}` },
          { label: "Entity", cell: (r) => `${text(r.entityType)} · ${text(r.entityId)}` },
          { label: "When", cell: (r) => when(r.createdAt) },
        ]}
      />
      <JsonDetails value={data} label="Audit payload" />
    </>
  );

  const content: Record<PanelId, () => ReactNode> = {
    overview: renderOverview,
    riders: renderRiders,
    documents: renderDocuments,
    deliveries: renderDeliveries,
    finance: renderFinance,
    support: renderSupport,
    configuration: renderConfiguration,
    benefits: renderBenefits,
    audit: renderAudit,
  };

  const section = PANELS.find((p) => p.id === panel);
  const SectionIcon = SECTION_ICONS[panel];
  const render = content[panel];

  // ------------------------------------------------------------------
  // Confirmation dialog
  // ------------------------------------------------------------------

  const confirmDialog = confirm ? (
    <div className="fixed inset-0 z-50 flex items-center justify-center" role="dialog" aria-modal="true" aria-label="Confirm action">
      <div className="fixed inset-0 bg-black/60 backdrop-blur-sm" onClick={closeConfirmation} />
      <div className="relative z-10 bg-black/80 border border-white/10 rounded-2xl p-5 md:p-7 w-full max-w-md shadow-2xl">
        <h3 className="font-display text-base font-bold text-cream-50 mb-1">Confirm {confirm.label}</h3>
        <p className="text-[12px] text-cream-400 mb-4">
          {confirm.label === "markFailed"
            ? "Only continue after checking the bank/UPI account or provider status and confirming the transfer did not succeed. This releases the reserved payout amount."
            : confirm.label === "markPaid"
            ? "Mark paid only after the manual transfer succeeded. UTR/reference is required and will be recorded in audit/history."
            : "This will " + confirm.label + " the selected item. The change is recorded in the audit log and the table refreshes after the action completes."}
        </p>
        {confirm.label === "markPaid" && (
          <div className="mb-4">
            <label className="block text-[11px] uppercase tracking-wider text-cream-500 mb-1.5">UTR / reference (required)</label>
            <input
              value={form.payoutRef ?? ""}
              onChange={(e) => setFormValue("payoutRef", e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-cream-50 focus:border-ember-400/60 focus:outline-none"
              placeholder="Enter bank/UPI UTR/reference"
              aria-label="UTR reference"
            />
          </div>
        )}
        {confirm.label === "reconcile" && (
          <div className="mb-4">
            <label className="block text-[11px] uppercase tracking-wider text-cream-500 mb-1.5">Statement reference (required)</label>
            <input
              value={form.statementRef ?? ""}
              onChange={(e) => setFormValue("statementRef", e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-cream-50 focus:border-ember-400/60 focus:outline-none"
              placeholder="Enter bank statement reference"
              aria-label="Statement reference"
            />
          </div>
        )}
        {confirm.reasonRequired && (
          <div className="mb-4">
            <label className="block text-[11px] uppercase tracking-wider text-cream-500 mb-1.5">Reason (required)</label>
            <textarea
              value={form.confirmationReason ?? ""}
              onChange={(e) => setFormValue("confirmationReason", e.target.value)}
              rows={3}
              className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-cream-50 focus:border-ember-400/60 focus:outline-none"
              placeholder={confirm.label === "markFailed" ? "Confirm why the transfer failed..." : "Why are you rejecting this?"}
              aria-label="Rejection reason"
            />
          </div>
        )}
        {confirm.label === "markFailed" && (
          <label className="mb-4 flex items-start gap-2 text-xs text-cream-300">
            <input
              type="checkbox"
              checked={noTransferConfirmed}
              onChange={(e) => setNoTransferConfirmed(e.target.checked)}
              className="mt-0.5"
              aria-label="Confirm no transfer occurred"
            />
            <span>I confirm that no bank/UPI transfer was sent for this payout.</span>
          </label>
        )}
        {error && <p className="mb-4 text-xs text-chili-300">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={closeConfirmation} disabled={actionBusy} className={BUTTON}>
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void runConfirmation()}
            disabled={actionBusy || (confirm.reasonRequired && !confirmationReasonIsValid(form.confirmationReason)) || (confirm.label === "markPaid" && !payoutReferenceIsValid(form.payoutRef)) || (confirm.label === "reconcile" && !(form.statementRef ?? "").trim()) || (confirm.label === "markFailed" && !noTransferConfirmed)}
            className={cn(DANGER, (confirm.reasonRequired || confirm.label === "markFailed") && "bg-chili-900/40")}
          >
            {actionBusy ? <RefreshCw className="size-3.5 animate-spin" /> : "Confirm"}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  if (!checked) {
    return <section className="glass mt-5 rounded-3xl p-5 md:p-6 text-sm text-cream-400">Checking Rider admin session…</section>;
  }

  if (!admin) {
    return (
      <section className="glass mt-5 rounded-3xl p-5 md:p-6">
        <h2 className="flex items-center gap-2 font-display text-base font-bold text-cream-50">
          <Shield className="size-4.5 text-ember-400" /> Rider management
        </h2>
        <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-cream-500">
          Active Rider Super Admins can manage riders here. Credentials are verified in the Rider
          backend; Marketplace stores only a revocable session and never a Rider password.
        </p>
        <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
          <input
            type="email"
            value={email}
            autoComplete="username"
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Rider admin email"
            aria-label="Rider admin email"
            className={cn(INPUT, "flex-1 py-2.5 text-sm")}
          />
          <input
            type="password"
            value={password}
            autoComplete="current-password"
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            aria-label="Rider admin password"
            className={cn(INPUT, "flex-1 py-2.5 text-sm")}
          />
          <button type="button" onClick={() => void signIn()} disabled={busy || !email.trim() || !password} className={cn(BUTTON, "py-2.5 text-sm")}>
            {busy ? <RefreshCw className="size-4 animate-spin" /> : "Sign in"}
          </button>
        </div>
        {error && <p className="mt-3 text-xs text-chili-300">{error}</p>}
      </section>
    );
  }

  return (
    <section className="glass mt-5 rounded-3xl p-5 md:p-6 min-h-[60vh]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-display text-base font-bold text-cream-50">
            <SectionIcon className="size-4.5 text-ember-400" /> {section?.label}
          </h2>
          <p className="mt-1 text-[13px] text-cream-500">{section?.description}</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-cream-500">Signed in as <span className="font-medium text-cream-200">{admin.email}</span></span>
          <button type="button" onClick={() => void signOut()} className={BUTTON}>Sign out</button>
        </div>
      </div>

      <nav className="mt-4 flex flex-wrap gap-1.5">
        {PANELS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              setPanel(item.id);
              setDetail(null);
              setConfirm(null);
            }}
            className={cn(
              "flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition-colors",
              panel === item.id
                ? "bg-ember-400/20 text-ember-300 ring-1 ring-ember-400/50"
                : "bg-white/6 text-cream-400 hover:text-cream-100",
            )}
          >
            <item.icon className="size-3.5" />
            {item.label}
          </button>
        ))}
      </nav>

      {busy && <p className="mt-3 text-xs text-cream-500">Loading…</p>}
      {error && !confirm && <p className="mt-3 text-xs text-chili-300">{error}</p>}
      {renderToolbar()}
      <div className="mt-3 text-xs text-cream-300">{render()}</div>
      {actionBusy && !confirm && <p className="mt-3 text-[11px] text-cream-500">Saving…</p>}
      {confirmDialog}
    </section>
  );
}
