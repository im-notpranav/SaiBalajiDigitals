import type { Zone, ZoneSpan } from "@/api/zoneBoard";

// Kept apart from the board: the zones route needs these to read its address, and whatever it
// imports for that ships in the app's first download.

export interface ZoneSearch {
  date?: string;
  span?: ZoneSpan;
  zone?: Zone;
  /** A district's name, or NO_DISTRICT for non-local work whose area has none. */
  district?: string;
}

export const NO_DISTRICT = "__none__";
