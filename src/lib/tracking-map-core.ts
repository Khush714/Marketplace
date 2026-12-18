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

/** Service area: Bharuch, Gujarat — real lat/lng bounds, projected to screen. */
export const SERVICE_BOUNDS: MapBounds = {
  minLat: 21.6900,
  maxLat: 21.7150,
  minLng: 72.9850,
  maxLng: 73.0120,
};

/** SVG viewBox the map is drawn into. */
export const MAP_VIEWBOX: ViewBox = { width: 400, height: 300 };

/** Anchors in the service area. */
export const MAP_ANCHORS = {
  restaurant: { lat: 21.7053, lng: 72.9937 },
  customer: { lat: 21.6980, lng: 73.0050 },
} as const;

/** Polyline waypoints (lat/lng) tracing a plausible road route restaurant → customer. */
export const ROUTE_WAYPOINTS: readonly LatLng[] = [
  { lat: 21.7053, lng: 72.9937 }, // restaurant
  { lat: 21.7024, lng: 72.9956 },
  { lat: 21.6996, lng: 72.9981 },
  { lat: 21.6982, lng: 73.0014 },
  { lat: 21.6980, lng: 73.0050 }, // customer
] as const;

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
  return { x: nx * box.width, y: ny * box.height };
}

/** Screen points for every route waypoint, precomputed once. */
export const ROUTE_SCREEN: readonly ScreenPt[] = ROUTE_WAYPOINTS.map((p) => project(p));

/**
 * Sample the route at progress fraction t (0–1) by walking real street-segment
 * lengths, so the rider follows the polyline rather than a synthetic curve.
 */
export function sampleRoute(t: number): ScreenPt {
  const tt = Math.min(1, Math.max(0, t));
  if (tt <= 0) return ROUTE_SCREEN[0];
  if (tt >= 1) return ROUTE_SCREEN[ROUTE_SCREEN.length - 1];

  const segLen: number[] = [];
  let total = 0;
  for (let i = 1; i < ROUTE_SCREEN.length; i++) {
    const a = ROUTE_SCREEN[i - 1];
    const b = ROUTE_SCREEN[i];
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    segLen.push(seg);
    total += seg;
  }
  const target = tt * total;
  let acc = 0;
  for (let i = 0; i < segLen.length; i++) {
    if (acc + segLen[i] >= target) {
      const a = ROUTE_SCREEN[i];
      const b = ROUTE_SCREEN[i + 1];
      const segT = (target - acc) / segLen[i];
      return { x: a.x + (b.x - a.x) * segT, y: a.y + (b.y - a.y) * segT };
    }
    acc += segLen[i];
  }
  return ROUTE_SCREEN[ROUTE_SCREEN.length - 1];
}

/** Total route distance in km, computed from real haversine segments. */
export const ROUTE_DISTANCE_KM: number = (() => {
  let total = 0;
  for (let i = 1; i < ROUTE_WAYPOINTS.length; i++) {
    total += haversineKm(ROUTE_WAYPOINTS[i - 1], ROUTE_WAYPOINTS[i]);
  }
  return total;
})();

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

/**
 * Distance remaining along the route in km, given rider progress (0–1).
 */
export function distanceRemainingKm(progress: number): number {
  return Math.max(0, (1 - Math.min(1, Math.max(0, progress))) * ROUTE_DISTANCE_KM);
}

/**
 * Convert a bearing (0 = north, clockwise) to an SVG rotation angle
 * (0 = east, clockwise) so a forward-pointing arrow rotates correctly.
 */
export function bearingToSvgRotation(bearing: number): number {
  return (270 + bearing) % 360;
}

/** Clamp a value to 0–1. */
export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
