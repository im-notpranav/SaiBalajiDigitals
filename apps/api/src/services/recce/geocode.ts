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

/* ------------------------------------------------------------------ typed address search */

/**
 * Typing the address instead of using the phone's location (owner, 2026-12-13): Google Places
 * Autocomplete (New) suggests addresses as the paster types, and picking one gives the address
 * and its map point. Same key, with the "Places API (New)" enabled on it.
 *
 * Cost: the phone sends a session token. Google bills the suggestions of one session (up to 12)
 * and the one Place Details call that ends it; requests past the 12th are free, and each SKU has
 * a free monthly amount. Only Essentials fields are asked for (address, location, parts).
 */

export interface PlaceHit {
  id: string;
  /** e.g. "Hello Mobiles" or "Nakkalagutta Main Road". */
  main: string;
  /** e.g. "Hanumakonda, Telangana, India". */
  secondary: string;
}
export interface PlacePicked extends FoundAddress {
  lat: number;
  lng: number;
}

/** Google refused (key without the Places API, billing, quota): logged, not shown. */
async function placesCall(url: string, init: RequestInit, key: string): Promise<unknown> {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(8000),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: { status?: string; message?: string } };
  if (!res.ok) throw new Error(`Google Places answered ${res.status} ${body.error?.status ?? ""} ${body.error?.message ?? ""}`.trim());
  return body;
}

export async function searchPlaces(input: string, session: string, near?: { lat: number; lng: number }): Promise<PlaceHit[]> {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!key) throw new AddressLookupOff("Address search is not set up.");
  const body = (await placesCall(
    "https://places.googleapis.com/v1/places:autocomplete",
    {
      method: "POST",
      body: JSON.stringify({
        input,
        sessionToken: session,
        includedRegionCodes: ["in"],
        languageCode: "en",
        // Nearby first when the phone knows roughly where it is (50 km).
        ...(near ? { locationBias: { circle: { center: { latitude: near.lat, longitude: near.lng }, radius: 50_000 } } } : {}),
      }),
    },
    key,
  )) as {
    suggestions?: {
      placePrediction?: {
        placeId: string;
        text?: { text: string };
        structuredFormat?: { mainText?: { text: string }; secondaryText?: { text: string } };
      };
    }[];
  };
  return (body.suggestions ?? [])
    .map((s) => s.placePrediction)
    .filter((p): p is NonNullable<typeof p> => !!p?.placeId)
    .slice(0, 6)
    .map((p) => ({
      id: p.placeId,
      main: p.structuredFormat?.mainText?.text ?? p.text?.text ?? "",
      secondary: p.structuredFormat?.secondaryText?.text ?? "",
    }));
}

export async function placeDetails(id: string, session: string): Promise<PlacePicked | null> {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!key) throw new AddressLookupOff("Address search is not set up.");
  const url = new URL(`https://places.googleapis.com/v1/places/${encodeURIComponent(id)}`);
  url.searchParams.set("sessionToken", session);
  url.searchParams.set("languageCode", "en");
  const p = (await placesCall(url.toString(), { headers: { "X-Goog-FieldMask": "formattedAddress,location,addressComponents" } }, key)) as {
    formattedAddress?: string;
    location?: { latitude: number; longitude: number };
    addressComponents?: { longText: string; types: string[] }[];
  };
  if (!p.location || !p.formattedAddress) return null;
  const parts = p.addressComponents ?? [];
  const area = AREA_TYPES.map((t) => parts.find((c) => c.types.includes(t))?.longText).find(Boolean) ?? null;
  return { address: p.formattedAddress.slice(0, 300), area, lat: p.location.latitude, lng: p.location.longitude };
}
