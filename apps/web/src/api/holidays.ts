import { apiFetch } from "./client";

/** Public holidays (2026-12-27): field staff do overtime only on them, as on Sundays. */
export interface PublicHoliday {
  id: number;
  day: string;
  name: string;
}
export const fetchHolidays = () => apiFetch<{ holidays: PublicHoliday[] }>("/holidays");
export const addHoliday = (data: { day: string; name: string }) =>
  apiFetch<PublicHoliday>("/holidays", { method: "POST", data });
export const removeHoliday = (id: number) =>
  apiFetch<{ message: string }>(`/holidays/${id}`, { method: "DELETE" });
export const editHoliday = (id: number, data: { day: string; name: string }) =>
  apiFetch<PublicHoliday>(`/holidays/${id}`, { method: "PUT", data });
export const importHolidays = (rows: { day: string; name: string }[]) =>
  apiFetch<{ added: number; skipped: number }>("/holidays/import", {
    method: "POST",
    data: { rows },
  });
