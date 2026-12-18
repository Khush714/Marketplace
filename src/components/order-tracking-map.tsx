"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Bike, House, MapPin, Phone, Share2, Store, type LucideIcon } from "lucide-react";
import { RollingNumber, useReducedMotion } from "@/components/motion-primitives";
import { useDocumentVisible } from "@/lib/order-access";
import { cn } from "@/lib/domain";
import {
  clamp01,
  distanceRemainingKm,
  MAP_VIEWBOX,
  ROUTE_SCREEN,
  sampleRoute,
  type ScreenPt,
} from "@/lib/tracking-map-core";
import { usePerformanceMode } from "@/lib/performance-mode";

interface Pt { x: number; y: number; }

const TRAIL_STEPS = [7, 5.5, 4];
const RIDER_LERP = 0.035;
const ARRIVED_EPS = 0.00003;

/** Build the route path string from precomputed screen points. */
function buildRouteD(pts: readonly ScreenPt[]): string {
  const [first, ...rest] = pts;
  let d = `M ${first.x} ${first.y}`;
  for (const p of rest) d += ` L ${p.x} ${p.y}`;
  return d;
}

const ROUTE_D = buildRouteD(ROUTE_SCREEN);

/**
 * Rider heading: direction of travel along the route at the current progress,
 * expressed as an SVG rotation angle (0 = east, clockwise) so a forward-pointing
 * arrow rotates correctly.
 */
function riderHeading(progress: number): number {
  const here = sampleRoute(clamp01(progress));
  const ahead = sampleRoute(clamp01(progress + 0.01));
  const dx = ahead.x - here.x;
  const dy = ahead.y - here.y;
  let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  return (angle + 360) % 360;
}

/** Round a distance to one decimal, or "--" when unknown. */
function fmtKm(km: number): string {
  return km > 0 ? km.toFixed(1) : "--";
}

interface OrderTrackingMapProps {
  order: {
    status: {
      stageKey: string;
      stageLabel: string;
      stageSub: string;
      riderProgress: number;
      etaSeconds: number;
      delivered: boolean;
    };
    restaurantName: string;
    addressLabel: string;
    addressText: string;
    riderName: string | null;
    fulfilment: "pickup" | "delivery";
  };
  /**
   * Whether this browser may act on the order. When false the map stays
   * read-only (shared tracking link on another device).
   */
  supportAccess?: boolean;
  onCallRider?: () => void;
  onShare?: () => void;
}

export function OrderTrackingMap({
  order,
  supportAccess = false,
  onCallRider,
  onShare,
}: OrderTrackingMapProps) {
  const reduced = useReducedMotion();
  const { mode } = usePerformanceMode();
  const visible = useDocumentVisible();

  const target = order.status.riderProgress;
  const progress = clamp01(target);
  const riding = !order.status.delivered && order.fulfilment === "delivery";
  const riderDistKm = distanceRemainingKm(progress);
  const etaMin = Math.max(1, Math.ceil(order.status.etaSeconds / 60));
  const pct = Math.round(progress * 100);

  const initial = sampleRoute(progress);
  const [rider, setRider] = useState<Pt | null>(initial);
  const [trail, setTrail] = useState<Pt[]>([initial, initial, initial]);
  const [heading, setHeading] = useState(riderHeading(progress));
  const state = useRef({ t: progress, rider: initial, trail: [initial, initial, initial] });

  // Reduced motion: snap to the live target directly — no animation loop.
  const effRider = reduced ? sampleRoute(progress) : (rider ?? initial);
  const effTrail = reduced ? [effRider, effRider, effRider] : trail;
  const effHeading = reduced ? riderHeading(progress) : heading;

  /* Butter-smooth lerp toward the live target along the route, with a lagging
     comet trail. Stops on arrival and when the tab is hidden. setState only
     fires inside the rAF tick callback, never directly in the effect body. */
  useEffect(() => {
    if (reduced || !riding || !visible) return;
    let raf = 0;

    const tick = () => {
      const st = state.current;
      const delta = target - st.t;

      if (Math.abs(delta) <= ARRIVED_EPS) {
        st.t = target;
        const p = sampleRoute(clamp01(target));
        st.rider = p;
        st.trail = [p, p, p];
        setRider(p);
        setTrail([p, p, p]);
        setHeading(riderHeading(clamp01(target)));
        return;
      }

      st.t = st.t + delta * RIDER_LERP;
      const p = sampleRoute(clamp01(st.t));
      st.rider = p;

      let prev = st.rider;
      st.trail = st.trail.map((pt) => {
        const moved = { x: pt.x + (prev.x - pt.x) * 0.34, y: pt.y + (prev.y - pt.y) * 0.34 };
        prev = moved;
        return moved;
      });

      setRider({ x: st.rider.x, y: st.rider.y });
      setTrail([...st.trail]);
      setHeading(riderHeading(clamp01(st.t)));
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, riding, visible, reduced]);

  const showETA = riding && !order.status.delivered;

  return (
    <div className="glass-strong relative overflow-hidden rounded-[28px] lg:h-auto lg:min-h-[560px]">
      {/* map base — deep city night */}
      <div className="absolute inset-0 bg-[radial-gradient(600px_500px_at_20%_20%,rgba(255,122,89,0.10),transparent_40%),radial-gradient(500px_400px_at_80%_80%,rgba(79,227,172,0.08),transparent_40%),linear-gradient(160deg,#0c0b10_0%,#09080c_100%)]" />

      <svg
        viewBox={`0 0 ${MAP_VIEWBOX.width} ${MAP_VIEWBOX.height}`}
        className="absolute inset-0 h-full w-full"
        preserveAspectRatio="xMidYMid slice"
        role="img"
        aria-label={`Order tracking map: ${order.restaurantName} to ${order.addressLabel}`}
      >
        {/* street grid — subtle real-road hint */}
        <g stroke="rgba(255,255,255,0.05)" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round">
          <path d="M -30 72 H 430" />
          <path d="M -30 168 H 430" />
          <path d="M 72 -20 V 320" />
          <path d="M 180 -20 V 320" />
          <path d="M 288 -20 V 320" />
        </g>
        <g stroke="rgba(255,255,255,0.02)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M -30 120 H 430" />
          <path d="M -30 216 H 430" />
          <path d="M 126 -20 V 320" />
          <path d="M 234 -20 V 320" />
        </g>
        <g fill="rgba(255,255,255,0.015)">
          <circle cx="330" cy="216" r="44" />
          <circle cx="66" cy="122" r="32" />
        </g>

        {/* remaining path — dashed, faint */}
        <path
          d={ROUTE_D}
          fill="none"
          stroke="rgba(255,255,255,0.07)"
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray="1 8"
        />
        {/* traveled path — solid gradient, grows with progress */}
        <path
          d={ROUTE_D}
          fill="none"
          stroke="url(#routeGrad)"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={`${Math.max(0, progress) * 1200} 1200`}
          style={{ filter: "drop-shadow(0 0 10px rgba(255,120,70,0.8))" }}
        />
        <defs>
          <linearGradient id="routeGrad" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--color-ember-400)" />
            <stop offset="100%" stopColor="var(--color-chili-500)" />
          </linearGradient>
        </defs>

        {/* comet trail behind the rider */}
        {!reduced && mode !== "low" && effTrail.map((p, i) => (
          <circle
            key={i}
            cx={p.x}
            cy={p.y}
            r={TRAIL_STEPS[i]}
            fill="var(--color-ember-400)"
            opacity={0.42 - i * 0.11}
          />
        ))}

        {/* restaurant origin pin */}
        <g transform="translate(52 236)" aria-label="Restaurant">
          <circle r="18" fill="rgba(255,122,89,0.16)" />
          <circle r="9" fill="var(--color-chili-500)" stroke="rgba(255,255,255,0.9)" strokeWidth="2" />
        </g>
        {/* customer destination pin */}
        <g transform="translate(352 78)" aria-label="Delivery address">
          <circle r="18" fill="rgba(79,227,172,0.16)" />
          <circle r="9" fill="var(--color-mint-400)" stroke="#1a0e08" strokeWidth="2" />
        </g>

        {/* rider on the live street, with heading arrow */}
        {effRider && (
          <g transform={`translate(${effRider.x} ${effRider.y}) rotate(${effHeading})`}>
            <circle className="animate-glow-breathe" r="20" fill="rgba(255,178,94,0.22)" />
            <circle r="11" fill="var(--color-ember-400)" stroke="#1a0e08" strokeWidth="2.5" />
            <circle r="3.6" fill="#fff8ee" opacity="0.95" />
            {!reduced && mode !== "low" && (
              <path d="M -4 -2 L 6 0 L -4 2 Z" fill="var(--color-ember-400)" opacity="0.9" />
            )}
          </g>
        )}
      </svg>

      {/* origin / destination chips */}
      <div className="absolute left-4 top-4 flex items-center gap-2 rounded-full bg-black/55 px-3.5 py-2 backdrop-blur-md border border-white/10">
        <Store className="size-3.5 text-chili-400" />
        <span className="text-xs font-semibold text-cream-200">{order.restaurantName}</span>
      </div>
      <div className="absolute right-4 top-4 flex items-center gap-2 rounded-full bg-black/55 px-3.5 py-2 backdrop-blur-md border border-white/10">
        <House className="size-3.5 text-mint-400" />
        <span className="text-xs font-semibold text-cream-200" title={order.addressText}>
          {order.addressLabel}
        </span>
      </div>

      {/* ride telemetry strip */}
      <div className="absolute inset-x-4 bottom-[92px] flex gap-3">
        <TelemetryChip
          label="Distance left"
          value={fmtKm(riderDistKm)}
          unit="km"
          icon={MapPin}
          accent="mint"
        />
        <TelemetryChip
          label="ETA"
          value={etaMin.toString()}
          unit="min"
          icon={Bike}
          accent="ember"
          animated={showETA}
        />
        <TelemetryChip
          label="Progress"
          value={pct.toString()}
          unit="%"
          icon={Store}
          accent="chili"
        />
      </div>

      {/* bottom status bar */}
      <div className="absolute inset-x-4 bottom-4 flex items-center justify-between gap-3 rounded-2xl bg-black/60 px-4 py-3 backdrop-blur-md border border-white/10">
        <div className="flex items-center gap-2.5">
          <span className="grid size-9 place-items-center rounded-xl bg-gradient-to-b from-ember-400 to-chili-600 text-white shadow-glow">
            <Bike className="size-4.5" />
          </span>
          <div>
            <p key={order.status.stageKey} className="animate-jelly text-sm font-bold text-cream-50">
              {order.status.delivered ? "Delivered" : order.status.stageLabel}
            </p>
            <p className="text-[11px] text-cream-500">
              {order.status.delivered ? "Enjoy every bite" : order.status.stageSub}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {showETA && (
            <div className="text-right hidden md:block">
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-cream-500">ETA</p>
              <RollingNumber
                value={etaMin}
                className="font-display text-lg font-bold leading-none text-ember-300"
                format={(n) => `${n}m`}
              />
            </div>
          )}
          <ActionChips
            supportAccess={supportAccess}
            riding={riding}
            onCallRider={onCallRider}
            onShare={onShare}
          />
        </div>
      </div>

      {/* address footer */}
      <div className="absolute bottom-[140px] left-4 flex items-center gap-1.5 rounded-full bg-black/50 px-3 py-1.5 backdrop-blur-md border border-white/10">
        <MapPin className="size-3 text-cream-400" />
        <span className="max-w-[260px] truncate text-[11px] text-cream-400" title={order.addressText}>
          {order.addressText}
        </span>
      </div>
    </div>
  );
}

/* --------------------------------- telemetry chip -------------------------------- */

type ChipAccent = "ember" | "mint" | "chili";

const CHIP_COLORS: Record<ChipAccent, { from: string; to: string; text: string }> = {
  ember: { from: "from-ember-400", to: "to-chili-500", text: "text-ember-400" },
  mint: { from: "from-mint-400", to: "to-mint-500/60", text: "text-mint-400" },
  chili: { from: "from-chili-500", to: "to-red-700", text: "text-chili-400" },
};

function TelemetryChip({
  label,
  value,
  unit,
  icon: Icon,
  accent = "chili",
  animated = false,
}: {
  label: string;
  value: string;
  unit: string;
  icon: LucideIcon;
  accent?: ChipAccent;
  animated?: boolean;
}) {
  const colors = CHIP_COLORS[accent];
  return (
    <div className="flex-1 rounded-xl bg-black/50 px-3.5 py-2.5 backdrop-blur-md border border-white/10">
      <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-[0.14em] text-cream-500 mb-1">
        <span>{label}</span>
        <span className="tabular-nums text-cream-300">{value}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
        <div
          className={cn(
            "h-full origin-left rounded-full transition-transform duration-[900ms] ease-[cubic-bezier(0.16,1,0.3,1)]",
            colors.from,
            colors.to,
          )}
          style={{ transform: `scaleX(${animated ? 1 : 0})` }}
        />
      </div>
      <div className="flex items-center justify-center gap-1 text-[10px] text-cream-500 mt-1">
        <Icon className={`size-3.5 shrink-0 ${colors.text}`} />
        <span className={cn("tabular-nums text-xl font-bold text-cream-300", animated && "animate-pulse")}>
          {value}
        </span>
        <div className="text-[10px] text-cream-500">{unit}</div>
      </div>
    </div>
  );
}

/* --------------------------------- action chips ---------------------------------- */

function ActionChips({
  supportAccess,
  riding,
  onCallRider,
  onShare,
}: {
  supportAccess: boolean;
  riding: boolean;
  onCallRider?: () => void;
  onShare?: () => void;
}) {
  return (
    <div className="flex items-center gap-2">
      {riding && onCallRider && supportAccess && (
        <button
          type="button"
          aria-label="Call your rider"
          onClick={onCallRider}
          className="press glass-strong grid size-10 place-items-center rounded-full text-mint-400 transition-colors hover:bg-white/15"
        >
          <Phone className="size-4" />
        </button>
      )}
      {onShare && (
        <button
          type="button"
          aria-label="Share live tracking"
          onClick={onShare}
          className="press glass-strong grid size-10 place-items-center rounded-full text-cream-300 transition-colors hover:bg-white/15"
        >
          <Share2 className="size-4" />
        </button>
      )}
    </div>
  );
}
