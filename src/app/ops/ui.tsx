"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowDownRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  Loader2,
  MoreHorizontal,
  Search,
  X,
  type LucideIcon,
} from "lucide-react";
import { cx, inrCompact, titleCase, toneFor } from "./format";

/* ------------------------------------------------------------------ */
/* Toast system                                                        */
/* ------------------------------------------------------------------ */

type ToastKind = "success" | "error" | "info";
type ToastItem = { id: number; kind: ToastKind; title: string; sub?: string };
type ToastApi = { toast: (title: string, opts?: { kind?: ToastKind; sub?: string }) => void };

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const idRef = useRef(0);

  const push: ToastApi["toast"] = (title, opts) => {
    const id = ++idRef.current;
    setItems((prev) => [...prev.slice(-3), { id, title, kind: opts?.kind ?? "success", sub: opts?.sub }]);
    window.setTimeout(() => setItems((prev) => prev.filter((t) => t.id !== id)), 4600);
  };

  const icons: Record<ToastKind, ReactNode> = {
    success: <Check className="size-4 text-emerald-300" />,
    error: <X className="size-4 text-rose-300" />,
    info: <ArrowUpRight className="size-4 text-sky-300" />,
  };

  return (
    <ToastContext.Provider value={{ toast: push }}>
      {children}
      {typeof document !== "undefined" && items.length > 0
        ? createPortal(
            <div className="pointer-events-none fixed bottom-4 right-4 z-[140] flex w-[min(92vw,380px)] flex-col gap-2">
              {items.map((t) => (
                <div
                  key={t.id}
                  className="animate-toast-in pointer-events-auto flex items-start gap-3 rounded-2xl border border-white/10 bg-[#1c1713]/95 p-3.5 shadow-2xl backdrop-blur-xl"
                >
                  <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-white/8 ring-1 ring-white/10">{icons[t.kind]}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-semibold leading-snug text-stone-50">{t.title}</p>
                    {t.sub ? <p className="mt-0.5 text-xs leading-relaxed text-stone-400">{t.sub}</p> : null}
                  </div>
                  <button
                    onClick={() => setItems((prev) => prev.filter((x) => x.id !== t.id))}
                    className="rounded-md p-1 text-stone-500 transition hover:bg-white/8 hover:text-stone-200"
                    aria-label="Dismiss notification"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>,
            document.body,
          )
        : null}
    </ToastContext.Provider>
  );
}

/* ------------------------------------------------------------------ */
/* Buttons                                                             */
/* ------------------------------------------------------------------ */

type ButtonVariant = "primary" | "secondary" | "outline" | "ghost" | "danger" | "success";
type ButtonSize = "sm" | "md" | "icon";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
};

const buttonVariants: Record<ButtonVariant, string> = {
  primary:
    "bg-gradient-to-br from-brand-400 to-brand-600 text-white shadow-[0_10px_30px_-10px_rgb(249,87,18,0.7)] hover:brightness-110 border border-brand-300/30",
  secondary: "bg-white/[0.07] text-stone-100 border border-white/10 hover:bg-white/[0.12]",
  outline: "bg-brand-500/10 text-brand-300 border border-brand-500/35 hover:bg-brand-500/20",
  ghost: "text-stone-300 hover:bg-white/[0.08] hover:text-stone-50 border border-transparent",
  danger: "bg-rose-500/12 text-rose-300 border border-rose-500/30 hover:bg-rose-500/22",
  success: "bg-emerald-500/14 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/24",
};

const buttonSizes: Record<ButtonSize, string> = {
  sm: "h-8 gap-1.5 rounded-lg px-3 text-xs",
  md: "h-10 gap-2 rounded-xl px-4 text-sm",
  icon: "size-9 rounded-xl",
};

export function Button({ variant = "primary", size = "md", loading, className, children, disabled, ...rest }: ButtonProps) {
  return (
    <button
      className={cx(
        "inline-flex select-none items-center justify-center font-semibold transition-all duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50",
        buttonVariants[variant],
        buttonSizes[size],
        className,
      )}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <Loader2 className="size-4 animate-spin" /> : null}
      {children}
    </button>
  );
}

export function IconButton({ className, children, label, ...rest }: ButtonProps & { label: string }) {
  return (
    <button
      aria-label={label}
      title={label}
      className={cx(
        "grid size-9 place-items-center rounded-xl border border-white/10 bg-white/[0.05] text-stone-300 transition-all duration-200 hover:border-white/20 hover:bg-white/[0.12] hover:text-stone-50 active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-400",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Badges & status pills                                               */
/* ------------------------------------------------------------------ */

export type Tone = "neutral" | "brand" | "success" | "warning" | "danger" | "info" | "violet";

const toneClasses: Record<Tone, string> = {
  neutral: "bg-white/[0.07] text-stone-300 ring-white/10",
  brand: "bg-brand-500/[0.16] text-brand-300 ring-brand-500/30",
  success: "bg-emerald-500/[0.13] text-emerald-300 ring-emerald-500/25",
  warning: "bg-amber-500/[0.13] text-amber-300 ring-amber-500/25",
  danger: "bg-rose-500/[0.13] text-rose-300 ring-rose-500/25",
  info: "bg-sky-500/[0.13] text-sky-300 ring-sky-500/25",
  violet: "bg-violet-500/[0.14] text-violet-300 ring-violet-500/25",
};

export function Badge({ tone = "neutral", children, className, dot }: { tone?: Tone; children: ReactNode; className?: string; dot?: boolean }) {
  return (
    <span className={cx("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset", toneClasses[tone], className)}>
      {dot ? <span className="size-1.5 rounded-full bg-current" /> : null}
      {children}
    </span>
  );
}

const LABEL_OVERRIDES: Record<string, string> = {
  out_for_delivery: "On the way",
  pending_approval: "Pending approval",
  in_app: "In-app",
  pos: "POS",
  kyc: "KYC",
  cod: "COD",
  upi: "UPI",
};

export function StatusPill({ status, className }: { status: string; className?: string }) {
  const tone = toneFor(status);
  const label = LABEL_OVERRIDES[status] ?? titleCase(status);
  const live = ["online", "running", "syncing", "on_route", "picked_up", "processing"].includes(status);
  return (
    <Badge tone={tone} className={cx("capitalize", className)}>
      <span className={cx("size-1.5 rounded-full bg-current", live && "pulse-dot")} />
      {label}
    </Badge>
  );
}

/* ------------------------------------------------------------------ */
/* Surfaces & headers                                                  */
/* ------------------------------------------------------------------ */

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cx("panel", className)}>{children}</section>;
}

export function PageHeader({
  icon: Icon,
  eyebrow,
  title,
  description,
  actions,
}: {
  icon?: LucideIcon;
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div className="min-w-0">
        {eyebrow ? (
          <p className="mb-2 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.24em] text-brand-400">
            {Icon ? (
              <span className="grid size-6 place-items-center rounded-lg bg-brand-500/15 ring-1 ring-brand-500/30">
                <Icon className="size-3.5" />
              </span>
            ) : null}
            {eyebrow}
          </p>
        ) : null}
        <h1 className="font-display text-[26px] font-bold leading-tight tracking-tight text-stone-50 md:text-[32px]">{title}</h1>
        {description ? <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-stone-400">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2.5">{actions}</div> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Form controls                                                       */
/* ------------------------------------------------------------------ */

export function Field({ label, hint, children, className }: { label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <label className={cx("block", className)}>
      <span className="mb-1.5 block text-xs font-semibold text-stone-400">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-[11px] leading-relaxed text-stone-500">{hint}</span> : null}
    </label>
  );
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cx("input-base", className)} {...rest} />;
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cx("input-base min-h-[92px] resize-y", className)} {...rest} />;
}

export function Select({ className, children, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className={cx("relative", className)}>
      <select className="input-base w-full cursor-pointer appearance-none pr-9" {...rest}>
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-stone-500" />
    </div>
  );
}

export function Switch({ checked, onChange, disabled }: { checked: boolean; onChange: (next: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        "relative h-6 w-11 shrink-0 rounded-full border transition-colors duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-400 disabled:opacity-50",
        checked ? "border-brand-400/50 bg-brand-500/80" : "border-white/12 bg-white/[0.08]",
      )}
    >
      <span
        className={cx(
          "absolute top-1/2 size-[18px] -translate-y-1/2 rounded-full bg-white shadow transition-all duration-200",
          checked ? "left-[22px]" : "left-[3px]",
        )}
      />
    </button>
  );
}

export function SearchInput({ value, onChange, placeholder = "Search…", className }: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string }) {
  return (
    <div className={cx("relative", className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-500" />
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="pl-9" />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Modal & Drawer                                                      */
/* ------------------------------------------------------------------ */

function useOverlay(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  useOverlay(open, onClose);
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div className="fixed inset-0 z-[110] flex items-end justify-center sm:items-center sm:p-6">
      <div className="animate-fade-in absolute inset-0 bg-black/72 backdrop-blur-sm" onClick={onClose} />
      <div role="dialog" aria-modal="true" className={cx("panel animate-scale-in relative flex max-h-[92vh] w-full flex-col overflow-hidden rounded-b-none rounded-t-3xl sm:rounded-3xl", wide ? "sm:max-w-3xl" : "sm:max-w-lg")}>
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.07] p-5 pb-4">
          <div>
            <h3 className="font-display text-lg font-bold text-stone-50">{title}</h3>
            {subtitle ? <p className="mt-0.5 text-xs leading-relaxed text-stone-400">{subtitle}</p> : null}
          </div>
          <IconButton label="Close dialog" onClick={onClose} className="size-8">
            <X className="size-4" />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">{children}</div>
        {footer ? <div className="flex flex-wrap items-center justify-end gap-2 border-t border-white/[0.07] bg-black/20 p-4">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

export function Drawer({ open, onClose, title, subtitle, children, footer }: { open: boolean; onClose: () => void; title: string; subtitle?: string; children: ReactNode; footer?: ReactNode }) {
  useOverlay(open, onClose);
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div className="fixed inset-0 z-[110]">
      <div className="animate-fade-in absolute inset-0 bg-black/72 backdrop-blur-sm" onClick={onClose} />
      <aside role="dialog" aria-modal="true" className="panel animate-slide-in-right absolute right-0 top-0 flex h-full w-full max-w-md flex-col overflow-hidden rounded-none border-l border-white/10">
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.07] p-5">
          <div>
            <h3 className="font-display text-lg font-bold text-stone-50">{title}</h3>
            {subtitle ? <p className="mt-0.5 text-xs leading-relaxed text-stone-400">{subtitle}</p> : null}
          </div>
          <IconButton label="Close panel" onClick={onClose} className="size-8">
            <X className="size-4" />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">{children}</div>
        {footer ? <div className="flex items-center justify-end gap-2 border-t border-white/[0.07] bg-black/20 p-4">{footer}</div> : null}
      </aside>
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------ */
/* Data display                                                        */
/* ------------------------------------------------------------------ */

export function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  const palette = [
    "from-brand-500 to-admin-gold-400",
    "from-sky-500 to-indigo-500",
    "from-emerald-500 to-teal-500",
    "from-violet-500 to-fuchsia-500",
    "from-rose-500 to-orange-500",
  ];
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  const initials = name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
  return (
    <span
      style={{ width: size, height: size, fontSize: size * 0.36 }}
      className={cx("grid shrink-0 select-none place-items-center rounded-full bg-gradient-to-br font-bold text-white ring-2 ring-white/10", palette[hash % palette.length])}
    >
      {initials || "A"}
    </span>
  );
}

export function StatCard({
  label,
  value,
  icon: Icon,
  delta,
  deltaPositive = true,
  deltaLabel,
  index = 0,
}: {
  label: string;
  value: ReactNode;
  icon: LucideIcon;
  delta?: string;
  deltaPositive?: boolean;
  deltaLabel?: string;
  index?: number;
}) {
  return (
    <Card className="panel-hover animate-fade-up overflow-hidden p-5" >
      <div style={{ animationDelay: `${index * 70}ms` }} className="animate-fade-up">
        <div className="flex items-start justify-between gap-3">
          <span className="grid size-10 place-items-center rounded-xl bg-gradient-to-br from-brand-500/25 to-brand-600/10 text-brand-300 ring-1 ring-brand-500/25">
            <Icon className="size-[18px]" />
          </span>
          {delta ? (
            <span className={cx("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ring-inset", deltaPositive ? "bg-emerald-500/12 text-emerald-300 ring-emerald-500/25" : "bg-rose-500/12 text-rose-300 ring-rose-500/25")}>
              {deltaPositive ? <ArrowUpRight className="size-3" /> : <ArrowDownRight className="size-3" />}
              {delta}
            </span>
          ) : null}
        </div>
        <p className="mt-4 text-[11px] font-bold uppercase tracking-[0.16em] text-stone-500">{label}</p>
        <p className="tabular mt-1 font-display text-[27px] font-bold leading-none tracking-tight text-stone-50">{value}</p>
        {deltaLabel ? <p className="mt-2 text-[11px] text-stone-500">{deltaLabel}</p> : null}
      </div>
    </Card>
  );
}

export function Progress({ value, tone = "brand" }: { value: number; tone?: "brand" | "success" | "warning" | "danger" }) {
  const colors = { brand: "from-brand-400 to-brand-600", success: "from-emerald-400 to-emerald-600", warning: "from-amber-400 to-amber-600", danger: "from-rose-400 to-rose-600" };
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
      <div className={cx("h-full rounded-full bg-gradient-to-r transition-[width] duration-700", colors[tone])} style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
    </div>
  );
}

export function Tabs({ tabs, active, onChange, className }: { tabs: { id: string; label: string; icon?: LucideIcon; badge?: number }[]; active: string; onChange: (id: string) => void; className?: string }) {
  return (
    <div className={cx("no-scrollbar flex items-center gap-1 overflow-x-auto rounded-2xl border border-white/[0.08] bg-black/25 p-1", className)}>
      {tabs.map((t) => {
        const Icon = t.icon;
        const isActive = t.id === active;
        return (
          <button
            key={t.id}
            onClick={() => onChange(t.id)}
            className={cx(
              "relative flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 text-[13px] font-semibold transition-all duration-200",
              isActive ? "bg-white/[0.1] text-stone-50 shadow-[inset_0_1px_0_rgb(255,255,255,0.08)]" : "text-stone-400 hover:bg-white/[0.05] hover:text-stone-200",
            )}
          >
            {Icon ? <Icon className="size-4" /> : null}
            {t.label}
            {typeof t.badge === "number" && t.badge > 0 ? (
              <span className={cx("grid min-w-5 place-items-center rounded-full px-1.5 py-px text-[10px] font-bold", isActive ? "bg-brand-500 text-white" : "bg-white/10 text-stone-300")}>{t.badge}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export function SearchInputDeprecated() {
  return null;
}

/* ------------------------------------------------------------------ */
/* Charts                                                              */
/* ------------------------------------------------------------------ */

export function AreaChart({ data, height = 240, valueFormat }: { data: { label: string; gmv: number }[]; height?: number; valueFormat?: (n: number) => string }) {
  const W = 760;
  const H = height;
  const padL = 52;
  const padR = 14;
  const padT = 16;
  const padB = 30;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const max = Math.max(1, ...data.map((d) => d.gmv)) * 1.12;
  const [hover, setHover] = useState<number | null>(null);

  const x = (i: number) => padL + (data.length <= 1 ? innerW / 2 : (i / (data.length - 1)) * innerW);
  const y = (v: number) => padT + innerH - (v / max) * innerH;

  const linePath = data.map((d, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(1)} ${y(d.gmv).toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L ${x(data.length - 1).toFixed(1)} ${padT + innerH} L ${x(0).toFixed(1)} ${padT + innerH} Z`;
  const gridVals = [0.25, 0.5, 0.75, 1].map((f) => max * f);

  return (
    <div className="relative w-full">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const vx = ((e.clientX - rect.left) / rect.width) * W;
          let nearest = 0;
          let best = Infinity;
          data.forEach((_, i) => {
            const dist = Math.abs(x(i) - vx);
            if (dist < best) {
              best = dist;
              nearest = i;
            }
          });
          setHover(nearest);
        }}
      >
        <defs>
          <linearGradient id="areaFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f95712" stopOpacity="0.38" />
            <stop offset="55%" stopColor="#f95712" stopOpacity="0.1" />
            <stop offset="100%" stopColor="#f95712" stopOpacity="0" />
          </linearGradient>
        </defs>
        {gridVals.map((v, i) => (
          <g key={i}>
            <line x1={padL} x2={W - padR} y1={y(v)} y2={y(v)} stroke="rgb(255 255 255 / 0.07)" strokeDasharray="4 6" />
            <text x={padL - 8} y={y(v) + 3.5} textAnchor="end" className="fill-stone-500" fontSize="10" fontWeight="600">
              {inrCompact(v)}
            </text>
          </g>
        ))}
        <path d={areaPath} fill="url(#areaFill)" className="animate-fade-in" />
        <path d={linePath} fill="none" stroke="#fb7a37" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="chart-line" style={{ ["--dash" as string]: 1800 }} />
        {data.map((d, i) =>
          i % 2 === 0 ? (
            <text key={d.label} x={x(i)} y={H - 9} textAnchor="middle" fontSize="10" fontWeight="600" className="fill-stone-500">
              {d.label}
            </text>
          ) : null,
        )}
        {hover !== null && data[hover] ? (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={padT} y2={padT + innerH} stroke="rgb(255 255 255 / 0.25)" strokeDasharray="3 4" />
            <circle cx={x(hover)} cy={y(data[hover].gmv)} r="5.5" fill="#0b0908" stroke="#fb7a37" strokeWidth="3" />
          </g>
        ) : null}
      </svg>
      {hover !== null && data[hover] ? (
        <div
          className="pointer-events-none absolute top-1 z-10 -translate-x-1/2 rounded-xl border border-white/10 bg-[#211a15]/95 px-3 py-2 text-center shadow-xl backdrop-blur"
          style={{ left: `${(x(hover) / W) * 100}%` }}
        >
          <p className="text-[10px] font-bold uppercase tracking-wider text-stone-500">{data[hover].label}</p>
          <p className="tabular text-sm font-bold text-brand-300">{valueFormat ? valueFormat(data[hover].gmv) : inrCompact(data[hover].gmv)}</p>
        </div>
      ) : null}
    </div>
  );
}

export function DonutChart({ segments, size = 188, thickness = 22, centerTop, centerBottom }: { segments: { label: string; value: number; color: string }[]; size?: number; thickness?: number; centerTop?: string; centerBottom?: string }) {
  const total = segments.reduce((s, x) => s + x.value, 0) || 1;
  const radius = (size - thickness) / 2;
  const circumference = 2 * Math.PI * radius;
  const offsets = segments.map((_, i) =>
    segments.slice(0, i).reduce((sum, s) => sum + (s.value / total) * circumference, 0),
  );
  return (
    <div className="flex flex-col items-center gap-5 sm:flex-row sm:gap-7">
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90">
          <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="rgb(255 255 255 / 0.06)" strokeWidth={thickness} />
          {segments.map((s, i) => {
            const len = (s.value / total) * circumference;
            return (
              <circle
                key={s.label}
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke={s.color}
                strokeWidth={thickness}
                strokeLinecap="butt"
                strokeDasharray={`${Math.max(0, len - 2)} ${circumference - len + 2}`}
                strokeDashoffset={-offsets[i]}
                style={{ transition: "stroke-dasharray 0.9s cubic-bezier(0.22,1,0.36,1)" }}
              />
            );
          })}
        </svg>
        <div className="absolute inset-0 grid place-items-center text-center">
          <div>
            <p className="font-display text-2xl font-bold text-stone-50">{centerTop ?? total}</p>
            <p className="mt-0.5 text-[10px] font-bold uppercase tracking-[0.18em] text-stone-500">{centerBottom ?? "Total"}</p>
          </div>
        </div>
      </div>
      <ul className="w-full min-w-0 flex-1 space-y-2">
        {segments.map((s) => (
          <li key={s.label} className="flex items-center gap-2.5 text-[13px]">
            <span className="size-2.5 shrink-0 rounded-[4px]" style={{ background: s.color }} />
            <span className="truncate text-stone-300">{s.label}</span>
            <span className="tabular ml-auto font-bold text-stone-100">{s.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function BarsChart({ data, height = 190, format }: { data: { label: string; value: number }[]; height?: number; format?: (n: number) => string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div className="flex items-end gap-2.5" style={{ height: height + 26 }}>
      {data.map((d, i) => (
        <div key={d.label + i} className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-2">
          <span className="tabular text-[10px] font-bold text-stone-400 opacity-0 transition-opacity group-hover:opacity-100">{format ? format(d.value) : d.value}</span>
          <div className="flex w-full flex-1 items-end">
            <div
              className="grow-bar w-full rounded-t-lg bg-gradient-to-t from-brand-600/70 to-brand-400 transition-all duration-200 group-hover:from-brand-500 group-hover:to-brand-300"
              style={{ height: `${(d.value / max) * 100}%`, animationDelay: `${i * 60}ms`, minHeight: 4 }}
              title={`${d.label}: ${format ? format(d.value) : d.value}`}
            />
          </div>
          <span className="w-full truncate text-center text-[10px] font-semibold text-stone-500">{d.label}</span>
        </div>
      ))}
    </div>
  );
}

export function Sparkline({ points, color = "#fb7a37", width = 120, height = 36 }: { points: number[]; color?: string; width?: number; height?: number }) {
  const max = Math.max(1, ...points);
  const min = Math.min(...points, 0);
  const range = max - min || 1;
  const path = points.map((p, i) => `${i === 0 ? "M" : "L"} ${(i / Math.max(1, points.length - 1)) * width} ${height - 3 - ((p - min) / range) * (height - 6)}`).join(" ");
  return (
    <svg width={width} height={height} className="overflow-visible">
      <path d={path} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Misc                                                                */
/* ------------------------------------------------------------------ */

export function EmptyState({ icon: Icon = Search, title, description, action }: { icon?: LucideIcon; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <span className="grid size-14 place-items-center rounded-2xl bg-white/[0.05] text-stone-500 ring-1 ring-white/10">
        <Icon className="size-6" />
      </span>
      <h3 className="mt-4 font-display text-base font-bold text-stone-200">{title}</h3>
      {description ? <p className="mt-1 max-w-sm text-sm leading-relaxed text-stone-500">{description}</p> : null}
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

export function TableSkeleton({ columns = 5, rows = 6 }: { columns?: number; rows?: number }) {
  return (
    <Card className="overflow-hidden p-0">
      <div className="border-b border-white/[0.07] p-4">
        <div className="skeleton h-9 w-full max-w-md" />
      </div>
      <div className="divide-y divide-white/[0.05]">
        {Array.from({ length: rows }).map((_, r) => (
          <div key={r} className="flex items-center gap-4 p-4">
            {Array.from({ length: columns }).map((_, c) => (
              <div key={c} className="skeleton h-4 flex-1" style={{ maxWidth: `${40 + ((r + c * 3) % 5) * 12}%`, animationDelay: `${(r + c) * 60}ms` }} />
            ))}
          </div>
        ))}
      </div>
    </Card>
  );
}

export function ViewLoading({ label = "Loading workspace data…" }: { label?: string }) {
  return (
    <div className="flex min-h-[420px] flex-col items-center justify-center gap-4">
      <span className="relative grid size-14 place-items-center">
        <span className="absolute inset-0 rounded-full border-2 border-brand-500/20" />
        <Loader2 className="size-7 animate-spin text-brand-400" />
      </span>
      <p className="text-sm font-medium text-stone-400">{label}</p>
    </div>
  );
}

export function CopyButton({ text, className, label }: { text: string; className?: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          const ta = document.createElement("textarea");
          ta.value = text;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
        }
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      }}
      className={cx("inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.06] px-2.5 py-1.5 text-[11px] font-bold text-stone-300 transition hover:border-white/20 hover:text-stone-50", className)}
    >
      {copied ? <Check className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5" />}
      {copied ? "Copied" : label ?? "Copy"}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Row actions menu (portal, overflow-safe)                            */
/* ------------------------------------------------------------------ */

export type RowMenuItem = { label: string; icon?: LucideIcon; onClick: () => void; tone?: "default" | "danger" | "success" };

export function RowMenu({ items }: { items: RowMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect) {
      const width = 188;
      setPos({ top: rect.bottom + 6, left: Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width)) });
    }
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node) && btnRef.current && !btnRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onScroll = () => setOpen(false);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open]);

  return (
    <>
      <button ref={btnRef} onClick={() => setOpen((v) => !v)} aria-label="Row actions" className="grid size-8 place-items-center rounded-lg text-stone-500 transition hover:bg-white/[0.08] hover:text-stone-200">
        <MoreHorizontal className="size-4" />
      </button>
      {open && typeof document !== "undefined"
        ? createPortal(
            <div ref={menuRef} style={{ top: pos.top, left: pos.left, width: 188 }} className="animate-scale-in fixed z-[120] overflow-hidden rounded-2xl border border-white/10 bg-[#211a15]/98 p-1.5 shadow-2xl backdrop-blur-xl">
              {items.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.label}
                    onClick={() => {
                      setOpen(false);
                      item.onClick();
                    }}
                    className={cx(
                      "flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-semibold transition",
                      item.tone === "danger" ? "text-rose-300 hover:bg-rose-500/15" : item.tone === "success" ? "text-emerald-300 hover:bg-emerald-500/15" : "text-stone-300 hover:bg-white/[0.08] hover:text-stone-50",
                    )}
                  >
                    {Icon ? <Icon className="size-4" /> : null}
                    {item.label}
                  </button>
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Table primitives                                                    */
/* ------------------------------------------------------------------ */

export const thClass = "px-4 py-3 text-left text-[10.5px] font-bold uppercase tracking-[0.14em] text-stone-500 whitespace-nowrap";
export const tdClass = "px-4 py-3.5 text-[13px] text-stone-300 align-middle";

export function TableWrap({ children, className }: { children: ReactNode; className?: string }) {
  return <Card className={cx("overflow-hidden p-0", className)}>{children}</Card>;
}

export function TableScroll({ children }: { children: ReactNode }) {
  return <div className="overflow-x-auto">{children}</div>;
}
