import { apiFetch } from "./client";

/** Credit cards that pay for fuel (owner, 2026-12-27). Card numbers are never kept. */
export interface CardVehicle {
  id: number;
  reg_no: string;
  type: string;
  is_active: boolean;
}

export interface FuelCard {
  id: number;
  bank_name: string;
  short_name: string;
  is_active: boolean;
  vehicles: CardVehicle[];
}

export interface FuelCardInput {
  bank_name: string;
  short_name: string;
  is_active?: boolean;
  vehicle_ids?: number[];
}

/** Every card, and the vehicles one may be given to. */
export const fuelCardsQuery = {
  queryKey: ["fuel-cards"],
  queryFn: () => apiFetch<{ cards: FuelCard[]; vehicles: CardVehicle[] }>("/fuel-cards"),
};

export const saveFuelCard = (id: number | null, data: FuelCardInput) =>
  apiFetch<{ card: FuelCard }>(id ? `/fuel-cards/${id}` : "/fuel-cards", { method: id ? "PATCH" : "POST", data });
