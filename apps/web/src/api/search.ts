import { apiFetch } from "./client";

export interface RecordHit {
  kind: "order" | "client" | "user" | "field_staff" | "vehicle" | "fuel_card";
  id: number;
  title: string;
  detail: string;
}

/** Orders, clients, people, vehicles and cards this person's own pages list. */
export const searchRecords = (q: string, signal?: AbortSignal) =>
  apiFetch<{ hits: RecordHit[] }>(`/search?q=${encodeURIComponent(q)}`, { signal });
