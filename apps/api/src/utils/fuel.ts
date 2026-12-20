/**
 * Mileage from a vehicle's fuel fills, by the full-tank method (owner, 2026-12-20).
 *
 * The driver fills the tank full and notes the odometer. At the next full fill, the km driven
 * since the last full fill divided by the litres put in since then (this fill and any part fills
 * between) is the mileage. Part fills carry no mileage of their own. The first full fill of a
 * vehicle has nothing to compare with, so it has none either.
 */

export interface FillIn {
  id: number;
  odometer_km: number;
  litres: number;
  full_tank: boolean;
}

export interface FillMileage {
  id: number;
  /** km since the last full fill; null when there is none to compare with. */
  km: number | null;
  /** Litres put in since the last full fill, this fill included. */
  litres: number | null;
  kmpl: number | null;
  /** More than 25% below the vehicle's average: worth a look (leak, theft, wrong reading). */
  low: boolean;
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/** Below this share of the vehicle's average, a fill is flagged. */
export const LOW_SHARE = 0.75;

/** One vehicle's fills, in any order. */
export function vehicleMileage(fills: FillIn[]): { rows: FillMileage[]; average: number | null; km: number; litres: number } {
  const sorted = [...fills].sort((a, b) => a.odometer_km - b.odometer_km || a.id - b.id);
  const rows: FillMileage[] = [];
  let lastFull: number | null = null;
  let pending = 0;
  let totalKm = 0;
  let totalLitres = 0;
  for (const f of sorted) {
    if (lastFull === null) {
      rows.push({ id: f.id, km: null, litres: null, kmpl: null, low: false });
      if (f.full_tank) lastFull = f.odometer_km;
      continue;
    }
    pending += f.litres;
    if (!f.full_tank) {
      rows.push({ id: f.id, km: null, litres: null, kmpl: null, low: false });
      continue;
    }
    const km = f.odometer_km - lastFull;
    const litres = pending;
    rows.push({ id: f.id, km, litres: round(litres), kmpl: litres > 0 && km > 0 ? round(km / litres) : null, low: false });
    if (litres > 0 && km > 0) {
      totalKm += km;
      totalLitres += litres;
    }
    lastFull = f.odometer_km;
    pending = 0;
  }
  // The average is over all the km and litres, not a mean of the fills' km/l.
  const average = totalLitres > 0 ? round(totalKm / totalLitres) : null;
  if (average) for (const r of rows) r.low = r.kmpl !== null && r.kmpl < average * LOW_SHARE;
  return { rows, average, km: totalKm, litres: round(totalLitres) };
}
