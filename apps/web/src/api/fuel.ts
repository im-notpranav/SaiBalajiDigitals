import { apiClient, apiFetch } from "./client";

/** Fuel Refill (2026-12-20, photos and the least mileage 2026-12-28). Mileage is worked out by the API. */

/** In the order the driver takes them. */
export const FUEL_PHOTOS = [
  { kind: "METER", label: "Vehicle meter" },
  { kind: "PUMP_ZERO", label: "Pump at 0" },
  { kind: "PUMP_FULL", label: "Pump after filling" },
  { kind: "BILL", label: "Bill" },
] as const;
export type FuelPhotoKind = (typeof FUEL_PHOTOS)[number]["kind"];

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
  /** On the pump's paper; both optional (owner, 2027-01-02). */
  bill_no: string | null;
  voucher_no: string | null;
  notes: string | null;
  substitution_reason?: string | null;
  /** km since the last full fill, and the km per litre; null for a part fill or the first one. */
  km: number | null;
  kmpl: number | null;
  /** Below the least km per litre allowed. */
  low: boolean;
  /** The photos this person may see. Fills before 2026-12-28 have none. */
  photos: FuelPhotoKind[];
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
  /** The least km per litre allowed. */
  min_kmpl: number;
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
  bill_no?: string;
  voucher_no?: string;
  notes?: string;
  substitution_reason?: string;
  /** Each photo as base64. */
  photos: Record<FuelPhotoKind, string>;
}

export const fuelPhotoUrl = (id: number, kind: FuelPhotoKind) => `${apiClient.defaults.baseURL}/fuel/${id}/photo/${kind}`;
export const fetchFuelVehicles = (date: string) => apiFetch<FuelVehicle[]>("/fuel/vehicles?date=" + encodeURIComponent(date));
export const fetchFuel = (q: { month?: string; vehicle_id?: number } = {}) => {
  const p = new URLSearchParams();
  if (q.month) p.set("month", q.month);
  if (q.vehicle_id) p.set("vehicle_id", String(q.vehicle_id));
  const s = p.toString();
  return apiFetch<FuelReport>(`/fuel${s ? `?${s}` : ""}`);
};
export const addFuelFill = (data: NewFuelFill) =>
  apiFetch<{ id: number; km: number | null; kmpl: number | null; low: boolean; min_kmpl: number; average_kmpl: number | null }>("/fuel", { method: "POST", data });
export const deleteFuelFill = (id: number) => apiFetch<{ ok: true }>(`/fuel/${id}`, { method: "DELETE" });
