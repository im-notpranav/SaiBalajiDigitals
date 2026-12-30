export interface Point {
  lat: number;
  lng: number;
}

/** Metres between two points on the map. */
export function metresBetween(a: Point, b: Point): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** A phone's fix may be this far out and still count as at the office. */
const MAX_FIX_ERROR_M = 500;

/** Whether a login was away from the office. Null when the office's place is not set. */
export function isAway(at: Point & { accuracy?: number | null }, office: { office_lat: number | null; office_lng: number | null; office_radius_m: number } | null): boolean | null {
  if (!office || office.office_lat == null || office.office_lng == null) return null;
  return metresBetween(at, { lat: office.office_lat, lng: office.office_lng }) - Math.min(at.accuracy ?? 0, MAX_FIX_ERROR_M) > office.office_radius_m;
}
