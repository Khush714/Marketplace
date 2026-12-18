"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Bike, House, MapPin, Phone, Share2, Star, Store } from "lucide-react";
import L, { latLngBounds, Map as LMap, Marker as LMarker, Polyline as LPolyline, TileLayer as LTileLayer, divIcon as LDivIcon } from "leaflet";
import "leaflet/dist/leaflet.css";
import { cn } from "@/lib/domain";
import {
  bearingDeg,
  clamp01,
  distanceToCustomerKm,
  etaMinutes,
  haversineKm,
  type LatLng as CoreLatLng,
} from "@/lib/tracking-map-core";
import { useDocumentVisible } from "@/lib/order-access";
import { RollingNumber, useReducedMotion } from "@/components/motion-primitives";

const STALE_SECONDS = 180;

// CartoDB Voyager tiles with API key
const OSM_TILE_URL = "https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png?key=cb1_5san_1_203dbc5b98e144993486a300";
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, &copy; <a href="https://carto.com/attributions">CARTO</a>';

if (typeof window !== "undefined") {
  L.Icon.Default.mergeOptions({
    iconUrl: "/images/marker-icon.png",
    iconRetinaUrl: "/images/marker-icon-2x.png",
    shadowUrl: "/images/marker-shadow.png",
  });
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
  supportAccess?: boolean;
  /** HMAC minted at checkout — accepted by the per-order rider-location route. */
  accessToken?: string;
  /** Bearer token on a shared tracking link — accepted by the same route. */
  trackingToken?: string;
  onCallRider?: () => void;
  onShare?: () => void;
}

function fmtKm(km: number): string {
  return km > 0 ? km.toFixed(1) : "--";
}

function riderIcon(heading: number): L.DivIcon {
  return LDivIcon({
    className: "rider-icon",
    html: `
      <div style="transform: rotate(${heading}deg); display: flex; align-items: center; justify-content: center;">
        <div class="rider-shadow" style="width: 24px; height: 24px; border-radius: 50%; background: #ff7a59; opacity: 0.4; position: absolute;"></div>
        <div style="width: 20px; height: 20px; border-radius: 50%; background-color: #ff7a59; border: 3px solid #fff; position: relative; box-shadow: 0 0 10px rgba(255, 122, 89, 0.6);">
          <div style="position: absolute; inset: 0; border-radius: 50%; background-color: #fff8ee; opacity: 1;"></div>
        </div>
      </div>
    `,
    iconSize: [20, 20],
    iconAnchor: [10, 10],
  });
}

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
  icon: React.ElementType;
  accent?: string;
  animated?: boolean;
}) {
  const colors: Record<string, { from: string; to: string; text: string }> = {
    ember: { from: "from-ember-400", to: "to-chili-500", text: "text-ember-400" },
    mint: { from: "from-mint-400", to: "to-mint-500/60", text: "text-mint-400" },
    chili: { from: "from-chili-500", to: "to-red-700", text: "text-chili-400" },
  };
  const c = colors[accent] ?? colors.chili;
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
            c.from,
            c.to,
          )}
          style={{ transform: `scaleX(${animated ? 1 : 0})` }}
        />
      </div>
      <div className="flex items-center justify-center gap-1 text-[10px] text-cream-500 mt-1">
        <Icon className={`size-3.5 shrink-0 ${c.text}`} />
        <span className={cn("tabular-nums text-xl font-bold text-cream-300", animated && "animate-pulse")}>
          {value}
        </span>
        <div className="text-[10px] text-cream-500">{unit}</div>
      </div>
    </div>
  );
}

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

export function OrderTrackingMap({
  order,
  supportAccess = false,
  accessToken,
  trackingToken,
  onCallRider,
  onShare,
}: OrderTrackingMapProps) {
  const reduced = useReducedMotion();
  const visible = useDocumentVisible();

  const [riderLocation, setRiderLocation] = useState<RiderLocation | null>(null);
  const mapDivRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<LMap | null>(null);
  const riderMarkerRef = useRef<LMarker | null>(null);
  const routeLineRef = useRef<LPolyline | null>(null);
  const restaurantMarkerRef = useRef<LMarker | null>(null);
  const customerMarkerRef = useRef<LMarker | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  const lastRiderPosRef = useRef<[number, number] | null>(null);

  // --- Real coordinates from the order ---
  const restaurantLat: number = order?.restaurantLocation?.latitude ?? 21.7053;
  const restaurantLng: number = order?.restaurantLocation?.longitude ?? 72.9937;
  const customerLat: number = order?.deliveryLocation?.latitude ?? 21.6980;
  const customerLng: number = order?.deliveryLocation?.longitude ?? 73.0050;

  const restaurant: CoreLatLng = { lat: restaurantLat, lng: restaurantLng };
  const customer: CoreLatLng = { lat: customerLat, lng: customerLng };

  // --- Rider position: real GPS if available, otherwise interpolated progress ---
  const targetProgress = clamp01(order?.status?.riderProgress ?? 0);
  const progress = order?.riderManaged && riderLocation
    ? Math.min(1, Math.max(0, 1 - distanceToCustomerKm({ lat: riderLocation.latitude, lng: riderLocation.longitude }, customer) / Math.max(haversineKm(restaurant, customer), 0.1)))
    : targetProgress;

  const riderLat: number = riderLocation ? riderLocation.latitude : restaurant.lat + (customer.lat - restaurant.lat) * progress;
  const riderLng: number = riderLocation ? riderLocation.longitude : restaurant.lng + (customer.lng - restaurant.lng) * progress;

  const heading = order?.riderManaged && riderLocation?.headingDegrees != null
    ? riderLocation.headingDegrees
    : bearingDeg({ lat: riderLat, lng: riderLng }, customer);

  const orderCode = order?.code ?? "";
  const riderManaged = !!order?.riderManaged;
  const delivered = !!order?.status?.delivered;

  const updateRoute = useCallback((next: RiderLocation) => {
    const m = mapInstanceRef.current;
    if (!m || !restaurantMarkerRef.current || !customerMarkerRef.current || !riderMarkerRef.current) return;
    const restaurantLatLng = [restaurantLat, restaurantLng] as L.LatLngTuple;
    const customerLatLng = [customerLat, customerLng] as L.LatLngTuple;
    const riderLatLng = [next.latitude, next.longitude] as L.LatLngTuple;
    restaurantMarkerRef.current.setLatLng(restaurantLatLng);
    customerMarkerRef.current.setLatLng(customerLatLng);
    riderMarkerRef.current.setLatLng(riderLatLng);
    riderMarkerRef.current.setIcon(
      riderIcon(
        next.headingDegrees ??
          bearingDeg(
            { lat: next.latitude, lng: next.longitude },
            { lat: customerLat, lng: customerLng },
          ),
      ),
    );
    routeLineRef.current?.setLatLngs([restaurantLatLng, riderLatLng, customerLatLng]);
    m.panTo(riderLatLng, { animate: true, duration: 1 });
    m.invalidateSize();
  }, [restaurantLat, restaurantLng, customerLat, customerLng]);

  const headers: Record<string, string> = {};
  if (accessToken) headers["x-order-token"] = accessToken;
  if (trackingToken) headers["x-tracking-token"] = trackingToken;
  const headersParam = new URLSearchParams(headers).toString();

  // Open an EventSource stream for live rider location updates.
  useEffect(() => {
    if (!riderManaged || delivered || !orderCode || typeof window === "undefined") return;

    const url = `/api/orders/${encodeURIComponent(orderCode)}/rider-location/stream${
      headersParam ? `?${headersParam}` : ""
    }`;
    const es = new EventSource(url);
    eventSourceRef.current = es;

    es.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === "location" && data.location) {
          const next = data.location as RiderLocation;
          setRiderLocation(next);
          updateRoute(next);
        }
      } catch {
        // Swallow malformed events.
      }
    };

    es.onerror = () => {
      // EventSource auto-reconnects. We just swallow errors here.
    };

    return () => {
      es.close();
      eventSourceRef.current = null;
    };
  }, [orderCode, riderManaged, delivered, accessToken, trackingToken, updateRoute]);

  // Initialize the Leaflet map ONCE when the div ref is set.
  useEffect(() => {
    if (!mapDivRef.current || mapInstanceRef.current) return;
    const m = L.map(mapDivRef.current, {
      center: [(restaurantLat + customerLat) / 2, (restaurantLng + customerLng) / 2] as L.LatLngTuple,
      zoom: 14,
      zoomControl: false,
      attributionControl: false,
      touchZoom: true,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
    });
    mapInstanceRef.current = m;

    L.tileLayer(OSM_TILE_URL, { attribution: OSM_ATTRIBUTION }).addTo(m);

    restaurantMarkerRef.current = L.marker([restaurantLat, restaurantLng] as L.LatLngTuple).addTo(m).bindPopup(order.restaurantName);
    customerMarkerRef.current = L.marker([customerLat, customerLng] as L.LatLngTuple).addTo(m).bindPopup(order.addressLabel);

    const riderIcon = LDivIcon({
      className: "rider-icon",
      html: `
        <div style="transform: rotate(${heading}deg); display: flex; align-items: center; justify-content: center;">
          <div style="width: 20px; height: 20px; border-radius: 50%; background-color: #ff7a59; border: 3px solid #fff; position: relative; box-shadow: 0 0 10px rgba(255, 122, 89, 0.6);">
            <div style="position: absolute; inset: 0; border-radius: 50%; background-color: #fff8ee; opacity: 1;"></div>
          </div>
        </div>
      `,
      iconSize: [20, 20],
      iconAnchor: [10, 10],
    });
    riderMarkerRef.current = L.marker([riderLat, riderLng] as L.LatLngTuple, { icon: riderIcon }).addTo(m);

    routeLineRef.current = L.polyline(
      [[restaurant.lat, restaurant.lng], [riderLat, riderLng], [customer.lat, customer.lng]] as L.LatLngTuple[],
      { color: "#ff7a59", weight: 3, opacity: 0.8, dashArray: "6, 6" }
    ).addTo(m);

    m.fitBounds(latLngBounds([[restaurant.lat, restaurant.lng], [customer.lat, customer.lng]]), { padding: [60, 60] });

    return () => {
      if (m) m.remove();
      mapInstanceRef.current = null;
    };
  }, []);

  // Guard: if order is missing required fields, render nothing (after hooks).
  if (!order || !order.code || !order.restaurantName || !order.status) return null;

  const isStale = riderLocation ? riderLocation.staleSeconds > STALE_SECONDS : true;
  const isOnline = riderLocation && !isStale;
  const distanceKm = distanceToCustomerKm(
    riderLocation ? { lat: riderLocation.latitude, lng: riderLocation.longitude } : null,
    customer,
  );
  const etaMin = riderManaged && riderLocation?.speedMps != null
    ? etaMinutes(distanceKm, riderLocation.speedMps)
    : Math.max(1, Math.ceil((order.status.etaSeconds ?? 0) / 60));
  const routeDistanceKm = Math.max(0.1, haversineKm(restaurant, customer));
  const pct = Math.round(progress * 100);

  return (
    <div className="glass-strong relative overflow-hidden rounded-[28px] lg:h-auto lg:min-h-[560px]">
      {/* Map container */}
      <div
        id="tracking-map"
        ref={(el) => {
          mapDivRef.current = el as HTMLDivElement | null;
        }}
        className="absolute inset-0 h-full w-full"
      />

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

      {/* rider info card */}
      {order.riderManaged && riderLocation && order.riderName && (
        <div className="absolute right-4 top-[48px] flex items-center gap-2 rounded-full bg-black/60 px-3 py-1.5 backdrop-blur-md border border-white/10">
          <div className="relative grid size-9 place-items-center rounded-full bg-black/40 px-2 py-1.5 border border-white/10">
            <Bike className="size-4 text-cream-50" />
            <span className="absolute -right-1 -top-1 flex size-2.5">
              <span className="animate-dot-ping absolute inline-flex h-full w-full rounded-full bg-mint-400" />
              <span className="relative inline-flex size-2 rounded-full bg-mint-400" />
            </span>
          </div>
          <span className="text-[10px] font-bold text-cream-50 truncate max-w-[120px]">
            {order.riderName}
          </span>
        </div>
      )}

      {/* ride telemetry strip */}
      <div className="absolute inset-x-4 bottom-[92px] flex gap-3">
        <TelemetryChip label="Distance left" value={fmtKm(distanceKm)} unit="km" icon={MapPin} accent="mint" />
        <TelemetryChip label="ETA" value={etaMin.toString()} unit="min" icon={Bike} accent="ember" animated={order.status.riderProgress < 1 && !order.status.delivered} />
        <TelemetryChip label="Progress" value={pct.toString()} unit="%" icon={Store} accent="chili" />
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
              <RollingNumber value={etaMin} className="font-display text-lg font-bold leading-none text-ember-300" format={(n: number) => `${n}m`} />
            </div>
          )}
          <ActionChips supportAccess={supportAccess} riding={order.status.riderProgress < 1 && !order.status.delivered} onCallRider={onCallRider} onShare={onShare} />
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
