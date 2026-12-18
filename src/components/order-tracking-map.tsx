"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Bike, House, MapPin, Phone, Share2, Store, type LucideIcon } from "lucide-react";
import { RollingNumber, useReducedMotion } from "@/components/motion-primitives";
import { useDocumentVisible } from "@/lib/order-access";
import { cn } from "@/lib/domain";
import {
  bearingDeg,
  buildRouteD,
  clamp01,
  computeBounds,
  distanceToCustomerKm,
  etaMinutes,
  haversineKm,
  MAP_VIEWBOX,
  project,
  sampleRoute,
  type LatLng,
  type MapBounds,
  type ScreenPt,
  VIEWBOX_PAD,
} from "@/lib/tracking-map-core";
import { usePerformanceMode } from "@/lib/performance-mode";

interface Pt { x: number; y: number; }

const TRAIL_STEPS = [7, 5.5, 4];
const RIDER_LERP = 0.05;
const ARRIVED_EPS = 0.00003;
const POLL_INTERVAL_MS = 4000;
// A rider ping older than this is considered stale (device offline / no signal).
const STALE_SECONDS = 180;

/** Build the route path string from screen points. */
function buildRouteDLocal(pts: readonly ScreenPt[]): string {
  const [first, ...rest] = pts;
  let d = `M ${first.x} ${first.y}`;
  for (const p of rest) d += ` L ${p.x} ${p.y}`;
  return d;
}

/** Rider heading: SVG rotation angle (0 = east, clockwise) from direction of travel. */
function riderHeadingFromLatLng(
  rider: LatLng,
  target: LatLng,
): number {
  const bearing = bearingDeg(rider, target);
  // bearing: 0=north, clockwise. SVG rotation: 0=east, clockwise.
  // rotation = (bearing - 90 + 360) % 360
  return (bearing - 90 + 360) % 360;
}

/** Round a distance to one decimal, or "--" when unknown. */
function fmtKm(km: number): string {
  return km > 0 ? km.toFixed(1) : "--";
}

interface RiderLocation {
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  speedMps: number | null;
  headingDegrees: number | null;
  recordedAt: string;
  staleSeconds: number;
}

interface OrderTrackingMapProps {
  order: {
    code: string;
    status: {
      stageKey: string;
      stageLabel: string;
      stageSub: string;
      riderProgress: number;
      etaSeconds: number;
      delivered: boolean;
    };
    restaurantName: string;
    restaurantLocation: { latitude: number; longitude: number } | null;
    addressLabel: string;
    addressText: string;
    deliveryLocation: { latitude: number; longitude: number } | null;
    riderName: string | null;
    fulfilment: "pickup" | "delivery";
    riderManaged: boolean;
    riderDeliveryTaskId: string | null;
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

  const [riderLocation, setRiderLocation] = useState<RiderLocation | null>(null);
  const pollingRef = useRef(false);

  // --- Real coordinates from the order ---
  const restaurant: LatLng = order.restaurantLocation
    ? { lat: order.restaurantLocation.latitude, lng: order.restaurantLocation.longitude }
    : { lat: 21.7053, lng: 72.9937 };
  const customer: LatLng = order.deliveryLocation
    ? { lat: order.deliveryLocation.latitude, lng: order.deliveryLocation.longitude }
    : { lat: 21.6980, lng: 73.0050 };

  // --- Compute map bounds from real points ---
  const bounds = computeBounds(restaurant, customer);
  const restaurantScreen = project(restaurant, bounds, MAP_VIEWBOX);
  const customerScreen = project(customer, bounds, MAP_VIEWBOX);

  // --- Rider position: real GPS if available, otherwise interpolated progress ---
  const targetProgress = clamp01(order.status.riderProgress);
  const progress = order.riderManaged && riderLocation
    ? Math.min(1, Math.max(0, 1 - distanceToCustomerKm({ lat: riderLocation.latitude, lng: riderLocation.longitude }, customer) / Math.max(haversineKm(restaurant, customer), 0.1)))
    : targetProgress;

  const riderLatLng: LatLng = riderLocation
    ? { lat: riderLocation.latitude, lng: riderLocation.longitude }
    : {
        lat: restaurant.lat + (customer.lat - restaurant.lat) * progress,
        lng: restaurant.lng + (customer.lng - restaurant.lng) * progress,
      };

  const riderScreen = project(riderLatLng, bounds, MAP_VIEWBOX);
  const heading = order.riderManaged && riderLocation?.headingDegrees != null
    ? riderLocation.headingDegrees
    : riderHeadingFromLatLng(riderLatLng, customer);

  // --- Live rider location polling ---
  const pollInterval = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopPolling = useCallback(() => {
    if (pollInterval.current) {
      clearInterval(pollInterval.current);
      pollInterval.current = null;
    }
    pollingRef.current = false;
  }, []);

  const fetchRiderLocation = useCallback(async () => {
    if (!order.riderManaged || !order.code) return;
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(order.code)}/rider-location`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!res.ok) {
        // Rider location not available yet — not an error, just wait.
        return;
      }
      const data = await res.json();
      if (data.location) {
        setRiderLocation(data.location);
      }
    } catch {
      // Swallow transient failures; next poll retries.
    }
  }, [order.code, order.riderManaged]);

  useEffect(() => {
    // Poll rider location while the order is live and the tab is visible.
    if (!order.riderManaged || order.status.delivered || !visible) {
      stopPolling();
      return;
    }

    // Fetch immediately (deferred to avoid setState-in-effect), then on interval.
    const immediate = setTimeout(fetchRiderLocation, 0);
    if (!pollingRef.current) {
      pollingRef.current = true;
      pollInterval.current = setInterval(fetchRiderLocation, POLL_INTERVAL_MS);
    }

    return () => {
      clearTimeout(immediate);
      stopPolling();
    };
  }, [order.riderManaged, order.status.delivered, order.code, visible, fetchRiderLocation, stopPolling]);

  const isStale = riderLocation ? riderLocation.staleSeconds > STALE_SECONDS : true;
  const isOnline = riderLocation && !isStale;
  const distanceKm = distanceToCustomerKm(
    riderLocation ? { lat: riderLocation.latitude, lng: riderLocation.longitude } : null,
    customer,
  );
  const etaMin = order.riderManaged && riderLocation?.speedMps != null
    ? etaMinutes(distanceKm, riderLocation.speedMps)
    : Math.max(1, Math.ceil(order.status.etaSeconds / 60));
  const routeDistanceKm = Math.max(0.1, haversineKm(restaurant, customer));
  const pct = Math.round(progress * 100);

  const routePts = [restaurantScreen, riderScreen, customerScreen];
  const ROUTE_D = buildRouteDLocal(routePts);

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

        {/* restaurant → customer full route (faint dashed) */}
        <path
          d={buildRouteDLocal([restaurantScreen, customerScreen])}
          fill="none"
          stroke="rgba(255,255,255,0.07)"
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray="1 8"
        />
        {/* traveled path — solid gradient from restaurant to rider */}
        <path
          d={buildRouteDLocal([restaurantScreen, riderScreen])}
          fill="none"
          stroke="url(#routeGrad)"
          strokeWidth="3.5"
          strokeLinecap="round"
          style={{ filter: "drop-shadow(0 0 10px rgba(255,120,70,0.8))" }}
        />
        {/* remaining path — dashed from rider to customer */}
        <path
          d={buildRouteDLocal([riderScreen, customerScreen])}
          fill="none"
          stroke="rgba(255,255,255,0.20)"
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray="4 6"
        />
        <defs>
          <linearGradient id="routeGrad" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--color-ember-400)" />
            <stop offset="100%" stopColor="var(--color-chili-500)" />
          </linearGradient>
        </defs>

        {/* breadcrumb trail — last few rider positions (when we have real GPS) */}
        {!reduced && mode !== "low" && riderLocation && (
          <g opacity="0.55">
            <circle cx={riderScreen.x} cy={riderScreen.y} r={TRAIL_STEPS[0]} fill="var(--color-ember-400)" />
          </g>
        )}

        {/* restaurant origin pin */}
        <g transform={`translate(${restaurantScreen.x} ${restaurantScreen.y})`} aria-label="Restaurant">
          <circle r="18" fill="rgba(255,122,89,0.16)" />
          <circle r="9" fill="var(--color-chili-500)" stroke="rgba(255,255,255,0.9)" strokeWidth="2" />
        </g>
        {/* customer destination pin */}
        <g transform={`translate(${customerScreen.x} ${customerScreen.y})`} aria-label="Delivery address">
          <circle r="18" fill="rgba(79,227,172,0.16)" />
          <circle r="9" fill="var(--color-mint-400)" stroke="#1a0e08" strokeWidth="2" />
        </g>

        {/* rider on the live street, with heading arrow */}
        <g transform={`translate(${riderScreen.x} ${riderScreen.y}) rotate(${heading})`}>
          {/* accuracy halo when real GPS is available */}
          {riderLocation && riderLocation.accuracyMeters != null && !reduced && mode !== "low" && (
            <circle
              r={Math.min(40, Math.max(8, riderLocation.accuracyMeters / 2))}
              fill="rgba(255,178,94,0.10)"
              stroke="rgba(255,178,94,0.30)"
              strokeWidth="1"
            />
          )}
          <circle className="animate-glow-breathe" r="20" fill="rgba(255,178,94,0.22)" />
          <circle
            r="11"
            fill={isOnline ? "var(--color-ember-400)" : "var(--color-cream-600)"}
            stroke="#1a0e08"
            strokeWidth="2.5"
          />
          <circle r="3.6" fill="#fff8ee" opacity="0.95" />
          {/* heading arrow — shows direction of travel */}
          {!reduced && mode !== "low" && (
            <path d="M -4 -2 L 6 0 L -4 2 Z" fill="var(--color-ember-400)" opacity="0.9" />
          )}
          {/* stale indicator — pulsing ring when GPS is old */}
          {!isOnline && riderLocation && (
            <circle
              r="16"
              fill="none"
              stroke="var(--color-cream-600)"
              strokeWidth="2"
              strokeDasharray="4 4"
              className="animate-pulse"
            />
          )}
        </g>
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

      {/* rider status banner — online/offline + staleness */}
      {order.riderManaged && (
        <div className="absolute left-4 top-[48px] flex items-center gap-2 rounded-full bg-black/60 px-3 py-1.5 backdrop-blur-md border border-white/10">
          <span
            className={cn(
              "flex size-2 rounded-full",
              isOnline ? "bg-mint-400 animate-pulse" : "bg-cream-600",
            )}
            aria-hidden
          />
          <span className="text-[10px] font-bold text-cream-300">
            {isOnline ? "Rider live" : riderLocation ? "Location stale" : "No rider location"}
          </span>
        </div>
      )}

      {/* ride telemetry strip */}
      <div className="absolute inset-x-4 bottom-[92px] flex gap-3">
        <TelemetryChip
          label="Distance left"
          value={fmtKm(distanceKm)}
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
          animated={order.status.riderProgress < 1 && !order.status.delivered}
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
          {order.status.riderProgress < 1 && !order.status.delivered && (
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
            riding={order.status.riderProgress < 1 && !order.status.delivered}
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
