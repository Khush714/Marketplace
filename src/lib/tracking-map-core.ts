/**
 * Tracking map core — pure, dependency-free geometry for the order tracker.
 *
 * Projects real lat/lng coordinates into the SVG viewBox so the map is honest
 * (no invented street grid) and works without any map tiles, API keys or
 * network access. All functions are side-effect free so they can be unit
 * tested with `node --test`, following the `*-core.ts` convention.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

export interface ScreenPt {
  x: number;
  y: number;
}

export interface MapBounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

export interface ViewBox {
  width: number;
  height: number;
}

/** Service area: Bharuch, Gujarat — real lat/lng bounds, projected to screen.
 *  Fallback centre used when a restaurant has no geocoded coordinates. */
export const SERVICE_BOUNDS: MapBounds = {
  minLat: 21.6900,
  maxLat: 21.7150,
  minLng: 72.9850,
  maxLng: 73.0120,
};

export const SERVICE_CENTRE: LatLng = {
  lat: (SERVICE_BOUNDS.minLat + SERVICE_BOUNDS.maxLat) / 2,
  lng: (SERVICE_BOUNDS.minLng + SERVICE_BOUNDS.maxLng) / 2,
};

/** SVG viewBox the map is drawn into. */
export const MAP_VIEWBOX: ViewBox = { width: 400, height: 300 };

/** Padding around the projected route inside the viewBox. */
export const VIEWBOX_PAD = 44;

/**
 * Compute a bounds box that contains both restaurant and customer, expanded
 * by a margin so both pins fit with breathing room.
 */
export function computeBounds(
  restaurant: LatLng,
  customer: LatLng,
  marginDeg = 0.008,
): MapBounds {
  const minLat = Math.min(restaurant.lat, customer.lat) - marginDeg;
  const maxLat = Math.max(restaurant.lat, customer.lat) + marginDeg;
  const minLng = Math.min(restaurant.lng, customer.lng) - marginDeg;
  const maxLng = Math.max(restaurant.lng, customer.lng) + marginDeg;
  return { minLat, maxLat, minLng, maxLng };
}

/**
 * Project a lat/lng into the SVG viewBox with an equirectangular projection.
 * Y is flipped so north is up in screen space. Aspect is preserved by scaling
 * each axis independently against its own span.
 */
export function project(
  point: LatLng,
  bounds: MapBounds = SERVICE_BOUNDS,
  box: ViewBox = MAP_VIEWBOX,
): ScreenPt {
  const nx = (point.lng - bounds.minLng) / (bounds.maxLng - bounds.minLng);
  const ny = 1 - (point.lat - bounds.minLat) / (bounds.maxLat - bounds.minLat);
  return {
    x: Math.max(0, Math.min(box.width, nx * box.width)),
    y: Math.max(0, Math.min(box.height, ny * box.height)),
  };
}

/**
 * Sample a polyline at progress fraction t (0–1) by walking real segment
 * lengths. Returns the point on the route at that fraction of total length.
 */
export function sampleRoute(
  pts: readonly ScreenPt[],
  t: number,
): ScreenPt {
  const tt = Math.min(1, Math.max(0, t));
  if (tt <= 0) return pts[0];
  if (tt >= 1) return pts[pts.length - 1];

  const segLen: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    segLen.push(seg);
    total += seg;
  }
  if (total <= 0) return pts[0];
  const target = tt * total;
  let acc = 0;
  for (let i = 0; i < segLen.length; i++) {
    if (acc + segLen[i] >= target) {
      const a = pts[i];
      const b = pts[i + 1];
      const segT = (target - acc) / segLen[i];
      return { x: a.x + (b.x - a.x) * segT, y: a.y + (b.y - a.y) * segT };
    }
    acc += segLen[i];
  }
  return pts[pts.length - 1];
}

/** Build an SVG path string from screen points. */
export function buildRouteD(pts: readonly ScreenPt[]): string {
  const [first, ...rest] = pts;
  let d = `M ${first.x} ${first.y}`;
  for (const p of rest) d += ` L ${p.x} ${p.y}`;
  return d;
}

/** Haversine great-circle distance between two lat/lng points, in km. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const R = 6371;
  const φ1 = toRad(a.lat);
  const φ2 = toRad(b.lat);
  const Δφ = toRad(b.lat - a.lat);
  const Δλ = toRad(b.lng - a.lng);
  const h = Math.sin(Δφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Distance remaining from the rider to the customer, in km, computed from real
 * haversine distance between rider position and customer dropoff.
 */
export function distanceToCustomerKm(rider: LatLng | null, customer: LatLng): number {
  if (!rider) return haversineKm(SERVICE_CENTRE, customer);
  return haversineKm(rider, customer);
}

/**
 * Initial bearing from `a` to `b`, degrees clockwise from north (0–360).
 * Used to rotate the rider heading arrow.
 */
export function bearingDeg(a: LatLng, b: LatLng): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const φ1 = toRad(a.lat);
  const φ2 = toRad(b.lat);
  const Δλ = toRad(b.lng - a.lng);
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  let brg = (Math.atan2(y, x) * 180) / Math.PI;
  return (brg + 360) % 360;
}

/** Cardinal compass label from a bearing. */
export function compassLabel(bearing: number): string {
  const dirs = [
    "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
  ];
  return dirs[Math.round(((bearing % 360) + 360) / 360 * 16) % 16];
}

/** Clamp a value to 0–1. */
export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * Estimate ETA minutes from distance and rider speed. Falls back to a
 * conservative 18 km/h city speed when no real speed is available.
 */
export function etaMinutes(
  distanceKm: number,
  speedMps: number | null,
): number {
  const speedKmh = speedMps != null ? speedMps * 3.6 : 18;
  const kmh = Math.max(5, speedKmh); // floor at 5 km/h for slow/stopped traffic
  const minutes = (distanceKm / kmh) * 60;
  return Math.max(1, Math.round(minutes));
}

/**
 * Build a polyline from restaurant → rider → customer screen points, with the
 * rider inserted at their proportional position along the route.
 */
export function buildRoutePoints(
  restaurantScreen: ScreenPt,
  customerScreen: ScreenPt,
  riderProgress: number,
): ScreenPt[] {
  const t = clamp01(riderProgress);
  const rider = {
    x: restaurantScreen.x + (customerScreen.x - restaurantScreen.x) * t,
    y: restaurantScreen.y + (customerScreen.y - restaurantScreen.y) * t,
  };
  return [restaurantScreen, rider, customerScreen];
}
