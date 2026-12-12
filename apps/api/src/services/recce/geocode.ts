/**
 * The street address for a recce's location (owner, 2026-12-12: "the address must be taken
 * automatically by the current location"; Google Maps chosen for its Indian addresses).
 *
 * The phone sends its coordinates here and the server asks Google, so the API key never reaches
 * the phone. Needs GOOGLE_MAPS_API_KEY with the Geocoding API enabled; without it the lookup is
 * "not set up" and the paster types the address, as before.
 */

export class AddressLookupOff extends Error {}

export interface FoundAddress {
  /** The full address, e.g. "12-3-45, Main Road, Hanumakonda, Telangana 506001, India". */
  address: string;
  /** The neighbourhood or town, offered for the Area field when it is empty. */
  area: string | null;
}

type Component = { long_name: string; types: string[] };
type Result = { formatted_address: string; types: string[]; address_components: Component[] };

/** Recent answers by position (4 decimals is about 11 m), so "Take again" does not pay twice. */
const cache = new Map<string, FoundAddress | null>();
const CACHE_MAX = 500;

/** Read at call time, so the key can be added to .env without a code change. */
export const addressLookupOn = () => !!process.env.GOOGLE_MAPS_API_KEY;

const AREA_TYPES = ["sublocality_level_1", "sublocality", "neighborhood", "locality"];

function areaOf(results: Result[]): string | null {
  for (const type of AREA_TYPES) {
    for (const r of results) {
      const c = r.address_components.find((x) => x.types.includes(type));
      if (c) return c.long_name;
    }
  }
  return null;
}

export async function findAddress(lat: number, lng: number): Promise<FoundAddress | null> {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!key) throw new AddressLookupOff("Address lookup is not set up.");
  const at = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  if (cache.has(at)) return cache.get(at)!;

  const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
  url.searchParams.set("latlng", `${lat},${lng}`);
  url.searchParams.set("language", "en");
  url.searchParams.set("region", "in");
  url.searchParams.set("key", key);
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Google Geocoding answered ${res.status}`);
  const body = (await res.json()) as { status: string; error_message?: string; results?: Result[] };
  if (body.status !== "OK" && body.status !== "ZERO_RESULTS") {
    // REQUEST_DENIED (key or billing), OVER_QUERY_LIMIT ...: logged for the admin, not shown.
    throw new Error(`Google Geocoding: ${body.status} ${body.error_message ?? ""}`.trim());
  }
  // Skip bare plus codes ("7J9W+X2 Hanumakonda"); the first real address is the most exact.
  const results = (body.results ?? []).filter((r) => !r.types.includes("plus_code"));
  const found = results.length
    ? { address: results[0].formatted_address.slice(0, 300), area: areaOf(results) }
    : null;
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(at, found);
  return found;
}
