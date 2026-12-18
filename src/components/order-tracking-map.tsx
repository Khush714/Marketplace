"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Bike, House, MapPin, Phone, Share2, Store } from "lucide-react";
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
import { usePerformanceMode } from "@/lib/performance-mode";
import { RollingNumber, useReducedMotion } from "@/components/motion-primitives";

const POLL_INTERVAL_MS = 4000;
const STALE_SECONDS = 180;

const OSM_TILE_URL = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

// Point Leaflet's default marker images at the public copies so
// marker-icon.png / marker-shadow.png resolve correctly.
L.Icon.Default.mergeOptions({
  iconUrl: "/images/marker-icon.png",
  iconRetinaUrl: "/images/marker-icon-2x.png",
  shadowUrl: "/images/marker-shadow.png",
});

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
  onCallRider?: () => void;
  onShare?: () => void;
}

function fmtKm(km: number): string {
  return km > 0 ? km.toFixed(1) : "--";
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
  onCallRider,
  onShare,
}: OrderTrackingMapProps) {
  const reduced = useReducedMotion();
  const { mode } = usePerformanceMode();
  const visible = useDocumentVisible();

  const [riderLocation, setRiderLocation] = useState<RiderLocation | null>(null);
  const mapDivRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<LMap | null>(null);
  const riderMarkerRef = useRef<LMarker | null>(null);
  const routeLineRef = useRef<LPolyline | null>(null);
  const restaurantMarkerRef = useRef<LMarker | null>(null);
  const customerMarkerRef = useRef<LMarker | null>(null);
  const mapInitializedRef = useRef(false);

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

  const fetchRiderLocation = useCallback(async () => {
    if (!riderManaged || !orderCode) return;
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(orderCode)}/rider-location`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data.location) {
        setRiderLocation(data.location);
        const m = mapInstanceRef.current;
        if (m && riderMarkerRef.current && riderLocation) {
          riderMarkerRef.current.setLatLng([riderLocation.latitude, riderLocation.longitude] as L.LatLngTuple);
          m.panTo([riderLocation.latitude, riderLocation.longitude], { animate: true, duration: 1 });
          updateRoute(m);
        }
      }
    } catch {
      // Swallow transient failures; next poll retries.
    }
  }, [orderCode, riderManaged, setRiderLocation]);

  const pollInterval = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopPolling = useCallback(() => {
    if (pollInterval.current) {
      clearInterval(pollInterval.current);
      pollInterval.current = null;
    }
  }, []);

  const updateRoute = (m: LMap) => {
    if (!riderLocation || !restaurantMarkerRef.current || !customerMarkerRef.current || !riderMarkerRef.current) return;
    const restaurantLatLng = [restaurant.lat, restaurant.lng] as L.LatLngTuple;
    const customerLatLng = [customer.lat, customer.lng] as L.LatLngTuple;
    const riderLatLng = [riderLocation.latitude, riderLocation.longitude] as L.LatLngTuple;
    restaurantMarkerRef.current.setLatLng(restaurantLatLng);
    customerMarkerRef.current.setLatLng(customerLatLng);
    riderMarkerRef.current.setLatLng(riderLatLng);
    routeLineRef.current?.setLatLngs([restaurantLatLng, riderLatLng, customerLatLng]);
    m.fitBounds(latLngBounds([restaurantLatLng, customerLatLng]), { padding: [60, 60] });
  };

  useEffect(() => {
    if (!riderManaged || delivered || !visible) {
      stopPolling();
      return;
    }
    const immediate = setTimeout(fetchRiderLocation, 0);
    pollInterval.current = setInterval(fetchRiderLocation, POLL_INTERVAL_MS);
    return () => {
      clearTimeout(immediate);
      stopPolling();
    };
  }, [riderManaged, delivered, orderCode, visible, fetchRiderLocation, stopPolling]);

  // Initialize the Leaflet map once when the div ref is set.
  // Depends ONLY on mapDivRef and static restaurant/customer positions —
  // NOT on rider position (which changes every poll).
  useEffect(() => {
    if (!mapDivRef.current || mapInstanceRef.current || mapInitializedRef.current) return;
    const m = L.map(mapDivRef.current, {
      center: [(restaurant.lat + customer.lat) / 2, (restaurant.lng + customer.lng) / 2] as L.LatLngTuple,
      zoom: 14,
      zoomControl: false,
      attributionControl: false,
    });
    mapInstanceRef.current = m;

    L.tileLayer(OSM_TILE_URL, { attribution: OSM_ATTRIBUTION }).addTo(m);

    restaurantMarkerRef.current = L.marker([restaurant.lat, restaurant.lng] as L.LatLngTuple).addTo(m).bindPopup(order.restaurantName);
    customerMarkerRef.current = L.marker([customer.lat, customer.lng] as L.LatLngTuple).addTo(m).bindPopup(order.addressLabel);

    const riderIcon = LDivIcon({
      className: "rider-icon",
      html: `
        <div style="transform: rotate(${heading}deg); display: flex; align-items: center; justify-content: center;">
          <div style="width: 20px; height: 20px; border-radius: 50%; background-color: ${heading != null ? "#ff7a59" : "#9ca3af"}; border: 2.5px solid #1a0e08; position: relative;">
            <div style="position: absolute; inset: 0; border-radius: 50%; background-color: #fff8ee; opacity: 0.95;"></div>
          </div>
        </div>
      `,
      iconSize: [20, 20],
      iconAnchor: [10, 10],
    });
    riderMarkerRef.current = L.marker([riderLat, riderLng] as L.LatLngTuple, { icon: riderIcon }).addTo(m);

    routeLineRef.current = L.polyline(
      [[restaurant.lat, restaurant.lng], [riderLat, riderLng], [customer.lat, customer.lng]] as L.LatLngTuple[],
      { color: "#ff7a59", weight: 3 }
    ).addTo(m);

    m.fitBounds(latLngBounds([[restaurant.lat, restaurant.lng], [customer.lat, customer.lng]]), { padding: [60, 60] });

    return () => {
      if (m) m.remove();
      mapInstanceRef.current = null;
      mapInitializedRef.current = false;
    };
  }, [mapDivRef.current, restaurant.lat, restaurant.lng, customer.lat, customer.lng, order.restaurantName, order.addressLabel]);

  // Update rider marker position whenever riderLocation changes.
  // This does NOT recreate the map; it only moves the existing marker.
  useEffect(() => {
    const m = mapInstanceRef.current;
    if (!m || !riderLocation || !riderMarkerRef.current) return;
    riderMarkerRef.current.setLatLng([riderLocation.latitude, riderLocation.longitude] as L.LatLngTuple);
    const routeLine = routeLineRef.current;
    if (routeLine) {
      routeLine.setLatLngs([
        [restaurant.lat, restaurant.lng],
        [riderLocation.latitude, riderLocation.longitude],
        [customer.lat, customer.lng],
      ]);
    }
    m.panTo([riderLocation.latitude, riderLocation.longitude], { animate: true, duration: 1 });
  }, [riderLocation, restaurant.lat, restaurant.lng, customer.lat, customer.lng]);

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
      <div
        id="tracking-map"
        ref={(el) => {
          mapDivRef.current = el as HTMLDivElement | null;
        }}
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
