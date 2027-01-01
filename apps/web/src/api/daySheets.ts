import { apiFetch } from "./client";

/** Work the system lists by itself. */
export interface WorkRow {
  kind: "order" | "production" | "design" | "line" | "job" | "recce" | "bill" | "payment";
  ref_id: number;
  date: string;
  order_id: number | null;
  order_no: string | null;
  client_name: string | null;
  area: string | null;
  work: string | null;
  status: string;
  /** What the person does about it next. */
  next: string | null;
  /** Days since the bill, on an order that waits for its payment alone. */
  payment_days?: number;
  done_at: string | null;
  /** Completed by the person's own mark; the work itself is not finished. */
  marked: boolean;
  ageing: number;
  remark: string | null;
}

/** A job the person wrote themself, or the Admin gave them. */
export interface Entry {
  id: number;
  day: string;
  client_name: string | null;
  area: string | null;
  note: string;
  /** On a job the Admin gave, these are the Admin's. */
  remarks: string | null;
  /** What the person wrote on a job the Admin gave them. */
  my_remark: string | null;
  time: string | null;
  order_id: number | null;
  order_no: string | null;
  remind_at: string | null;
  reminded_at: string | null;
  completed_at: string | null;
  ageing: number;
  monthly_id: number | null;
  batch: string | null;
  given_by_name: string | null;
}

export type Repeat = "DAILY" | "WEEKLY" | "MONTHLY" | "CUSTOM";

/** A job that comes back on the sheet. */
export interface RepeatingJob {
  id: number;
  starts_on: string;
  time: string;
  note: string;
  client_name: string | null;
  area: string | null;
  remarks: string | null;
  order_no: string | null;
  repeat: Repeat;
  /** 0 for Sunday to 6 for Saturday. */
  weekdays: number[];
  every_days: number | null;
  repeat_text: string;
  next_day: string;
  batch: string | null;
  given_by_name: string | null;
}

export interface Sheet {
  day: string;
  person: { id: number; name: string; role: string };
  rows: WorkRow[];
  entries: Entry[];
  deleted: { rows: WorkRow[]; entries: Entry[] };
  monthly: RepeatingJob[];
  can_edit: boolean;
}

export interface SheetPerson {
  id: number;
  name: string;
  role: string;
  roles: string[];
  entries: number;
  /** The Admin may give them a job in the branch picked at the top. */
  can_be_given: boolean;
}

export type GivenState = "done" | "deleted" | "pending";
export interface GivenBatch {
  batch: string;
  note: string;
  client_name: string | null;
  area: string | null;
  remarks: string | null;
  order_no: string | null;
  given_by: string | null;
  given_at: string;
  day: string;
  repeat: string | null;
  next_day: string | null;
  people: { id: number; name: string; role: string; state: GivenState; at: string | null; /** Their own remark. */ note: string | null; copies: number; done: number }[];
}

export const fetchDaySheet = (day: string, user?: number) => apiFetch<Sheet>(`/day-sheets?day=${day}${user ? `&user=${user}` : ""}`);
export const fetchSheetPeople = (day: string) => apiFetch<{ people: SheetPerson[] }>(`/day-sheets/people?day=${day}`);

export const addEntry = (data: Record<string, unknown>) => apiFetch("/day-sheets", { method: "POST", data });
export const updateEntry = (id: number, data: Record<string, unknown>) => apiFetch(`/day-sheets/${id}`, { method: "PATCH", data });
/** `later`: a repeating job stops too, and its unfinished copies from that day on go. */
export const deleteEntry = (id: number, later = false) => apiFetch(`/day-sheets/${id}${later ? "?later=1" : ""}`, { method: "DELETE" });

export const addRepeating = (data: Record<string, unknown>) => apiFetch("/day-sheets/monthly", { method: "POST", data });
export const updateRepeating = (id: number, data: Record<string, unknown>) => apiFetch(`/day-sheets/monthly/${id}`, { method: "PATCH", data });
export const stopRepeating = (id: number) => apiFetch(`/day-sheets/monthly/${id}`, { method: "DELETE" });

/** "given" is a job of the Admin's, by its entry id. */
export const saveRowRemark = (row: { kind: WorkRow["kind"] | "given"; ref_id: number }, remark: string) => apiFetch("/day-sheets/remark", { method: "PUT", data: { kind: row.kind, ref_id: row.ref_id, remark } });
/** Completes or deletes a row on one's own sheet alone, or takes that back. "given" is a deleted job of the Admin's. */
export const markRow = (row: { kind: WorkRow["kind"] | "given"; ref_id: number }, mark: { done: boolean } | { hidden: boolean }) =>
  apiFetch("/day-sheets/mark", { method: "PUT", data: { kind: row.kind, ref_id: row.ref_id, ...mark } });
export const saveOrderWork = (orderId: number, work_details: string) => apiFetch(`/day-sheets/orders/${orderId}/work`, { method: "PUT", data: { work_details } });

export const fetchGivenJobs = () => apiFetch<{ batches: GivenBatch[] }>("/day-sheets/given");
export const giveJob = (data: Record<string, unknown>) => apiFetch<{ batch: string; people: number }>("/day-sheets/given", { method: "POST", data });
export const withdrawGiven = (batch: string) => apiFetch<{ jobs: number; copies: number }>(`/day-sheets/given/${batch}`, { method: "DELETE" });
