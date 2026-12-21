import { apiFetch } from "./client";

/** Driver fuel log (change list 2026-12-20 J). Mileage is worked out by the API. */

export interface FuelVehicle {
  id: number;
  reg_no: string;
  type: string;
  last_km: number | null;
  /** This driver's usual vehicle. */
  mine: boolean;
}

export interface FuelFillRow {
  id: number;
  vehicle: { id: number; reg_no: string; type: string };
  driver: { id: number; name: string } | null;
  filled_on: string;
  odometer_km: number;
  litres: number;
  amount: number;
  full_tank: boolean;
  notes: string | null;
  substitution_reason?: string | null;
  /** km since the last full fill, and the km per litre; null for a part fill or the first one. */
  km: number | null;
  kmpl: number | null;
  /** Well below the vehicle's average. */
  low: boolean;
  can_delete: boolean;
}

export interface FuelVehicleLine {
  id: number;
  reg_no: string;
  type: string;
  fills: number;
  km: number;
  litres: number;
  amount: number;
  kmpl: number | null;
  average_kmpl: number | null;
  per_km: number | null;
  low: number;
}

export interface FuelReport {
  hide_costs?: boolean;
  month: string | null;
  vehicles: FuelVehicleLine[];
  fills: FuelFillRow[];
}

export interface NewFuelFill {
  vehicle_id: number;
  filled_on: string;
  odometer_km: number;
  litres: number;
  amount: number;
  full_tank: boolean;
  notes?: string;
  substitution_reason?: string;
}

export const fetchFuelVehicles = (date: string) => apiFetch<FuelVehicle[]>("/fuel/vehicles?date=" + encodeURIComponent(date));
export const fetchFuel = (q: { month?: string; vehicle_id?: number } = {}) => {
  const p = new URLSearchParams();
  if (q.month) p.set("month", q.month);
  if (q.vehicle_id) p.set("vehicle_id", String(q.vehicle_id));
  const s = p.toString();
  return apiFetch<FuelReport>(`/fuel${s ? `?${s}` : ""}`);
};
export const addFuelFill = (data: NewFuelFill) =>
  apiFetch<{ id: number; km: number | null; kmpl: number | null; low: boolean; average_kmpl: number | null }>("/fuel", { method: "POST", data });
export const deleteFuelFill = (id: number) => apiFetch<{ ok: true }>(`/fuel/${id}`, { method: "DELETE" });
