export function cx(...parts: Array<unknown>): string {
  return parts.filter(Boolean).map((p) => String(p)).join(" ");
}

export const cn = cx;

const inrFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

const inrFormatterDecimal = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** paise → ₹ string (whole rupees when the value is round). */
export function inr(paise?: number | null): string {
  const value = (paise ?? 0) / 100;
  return Number.isInteger(value) ? inrFormatter.format(value) : inrFormatterDecimal.format(value);
}

/** Compact paise → ₹12.4 L / ₹3.1 Cr style. */
export function inrCompact(paise?: number | null): string {
  const v = (paise ?? 0) / 100;
  if (v >= 1e7) return `₹${(v / 1e7).toFixed(2)} Cr`;
  if (v >= 1e5) return `₹${(v / 1e5).toFixed(1)} L`;
  if (v >= 1e3) return `₹${(v / 1e3).toFixed(1)}k`;
  return `₹${Math.round(v)}`;
}

export function timeAgo(input?: string | Date | null): string {
  if (!input) return "—";
  const date = input instanceof Date ? input : new Date(input);
  const diff = Date.now() - date.getTime();
  if (Number.isNaN(diff)) return "—";
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}

export function dateTime(input?: string | Date | null): string {
  if (!input) return "—";
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

export function date(input?: string | Date | null): string {
  if (!input) return "—";
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

export function formatWhen(iso?: string | Date | null): string {
  if (!iso) return "—";
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

export function titleCase(value?: string | null): string {
  if (!value) return "—";
  return value
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export const STATUS_TONE: Record<string, "neutral" | "brand" | "success" | "warning" | "danger" | "info" | "violet"> = {
  active: "success",
  approved: "success",
  paid: "success",
  delivered: "success",
  completed: "success",
  connected: "success",
  verified: "success",
  resolved: "success",
  online: "success",
  running: "success",
  captured: "success",
  redeemed: "info",
  used: "info",
  pending: "warning",
  pending_approval: "warning",
  processing: "brand",
  preparing: "brand",
  confirmed: "info",
  placed: "violet",
  picked_up: "brand",
  on_route: "brand",
  assigned: "info",
  syncing: "brand",
  requested: "warning",
  open: "warning",
  busy: "brand",
  idle: "neutral",
  offline: "neutral",
  paused: "neutral",
  draft: "neutral",
  unused: "success",
  cancelled: "danger",
  rejected: "danger",
  revoked: "danger",
  suspended: "danger",
  blocked: "danger",
  failed: "danger",
  error: "danger",
  delayed: "danger",
  flagged: "danger",
  refunded: "violet",
  disconnected: "neutral",
  queued: "neutral",
  menu_import: "brand",
  pos_link: "brand",
  keys_issued: "info",
  applied: "neutral",
  verification: "warning",
  provisioning: "brand",
  live: "success",
  urgent: "danger",
  high: "warning",
  normal: "neutral",
  low: "neutral",
  info: "info",
  success: "success",
  warning: "warning",
  critical: "danger",
  email: "info",
  in_app: "violet",
  phone: "brand",
  UPI: "success",
  Card: "info",
  COD: "warning",
  Netbanking: "violet",
  app: "brand",
  web: "neutral",
  restaurant: "brand",
  rider: "violet",
};

export function toneFor(status: string): "neutral" | "brand" | "success" | "warning" | "danger" | "info" | "violet" {
  return STATUS_TONE[status] ?? STATUS_TONE[status.toUpperCase()] ?? "neutral";
}
