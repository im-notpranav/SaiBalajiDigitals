import { apiFetch } from "./client";

/** Work the system lists by itself. */
export interface WorkRow {
  kind: "order" | "production" | "design" | "line" | "job" | "recce" | "bill" | "payment";
  ref_id: number;
  /** When the work came to the person. */
  date: string;
  order_id: number | null;
  order_no: string | null;
  order_date: string | null;
  client_name: string | null;
  area: string | null;
  work: string | null;
  status: string;
  /** What the person does about it next. */
  next: string | null;
  /** Days since the bill, on an order that waits for its payment alone. */
  payment_days?: number;
  done_at: string | null;
  ageing: number;
  remark: string | null;
}

/** A job the person wrote themself, or the Admin or an Accountant gave them. Only these are completed or deleted on the sheet. */
export interface Entry {
  id: number;
  day: string;
  client_name: string | null;
  area: string | null;
  note: string;
  /** On a job that was given, these are the giver's. */
  remarks: string | null;
  /** What the person wrote on a job given to them. */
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
  /** Jobs of a later date; on today's sheet alone. */
  coming: Entry[];
  /** Custom jobs deleted that day or since, which can be put back. */
  deleted: Entry[];
  monthly: RepeatingJob[];
  can_edit: boolean;
  /** One's own sheet, or any for the Admin. */
  can_share: boolean;
  /** The person's WhatsApp group, for whoever may share. */
  group: { link: string | null; name: string | null } | null;
}

export interface SheetPerson {
  id: number;
  name: string;
  role: string;
  /** Custom jobs on that day's sheet. */
  entries: number;
}

/** Someone the signed-in person may give a job, in the branch picked at the top. */
export interface Receiver {
  id: number;
  name: string;
  role: string;
  roles: string[];
}

/** A person and the WhatsApp group their day sheet goes to. */
export interface GroupPerson extends Receiver {
  group: string | null;
  link: string | null;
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
/** What one deletion took off the sheet, for putting it back. */
export interface Gone {
  entries: number[];
  repeating: number | null;
}
/** `later`: a repeating job stops too, and its unfinished copies from that day on go. */
export const deleteEntry = (id: number, later = false) => apiFetch<{ gone: Gone }>(`/day-sheets/${id}${later ? "?later=1" : ""}`, { method: "DELETE" });

export const addRepeating = (data: Record<string, unknown>) => apiFetch("/day-sheets/monthly", { method: "POST", data });
export const updateRepeating = (id: number, data: Record<string, unknown>) => apiFetch(`/day-sheets/monthly/${id}`, { method: "PATCH", data });
export const stopRepeating = (id: number) => apiFetch(`/day-sheets/monthly/${id}`, { method: "DELETE" });

export const putBackEntries = (gone: Gone) => apiFetch("/day-sheets/put-back", { method: "PUT", data: gone });

/** "given" is a job someone gave, by its entry id. */
export const saveRowRemark = (row: { kind: WorkRow["kind"] | "given"; ref_id: number }, remark: string) => apiFetch("/day-sheets/remark", { method: "PUT", data: { kind: row.kind, ref_id: row.ref_id, remark } });
export const saveOrderWork = (orderId: number, work_details: string) => apiFetch(`/day-sheets/orders/${orderId}/work`, { method: "PUT", data: { work_details } });

export const fetchReceivers = () => apiFetch<{ people: Receiver[] }>("/day-sheets/receivers");
export const fetchGivenJobs = () => apiFetch<{ batches: GivenBatch[] }>("/day-sheets/given");
export const giveJob = (data: Record<string, unknown>) => apiFetch<{ batch: string; people: number }>("/day-sheets/given", { method: "POST", data });
export const withdrawGiven = (batch: string) => apiFetch<{ jobs: number; copies: number }>(`/day-sheets/given/${batch}`, { method: "DELETE" });

export const fetchGroups = () => apiFetch<{ people: GroupPerson[] }>("/day-sheets/groups");
/** Both blank takes the group away. */
export const saveGroup = (data: { user_ids: number[]; name: string | null; link: string | null }) => apiFetch<{ people: number }>("/day-sheets/groups", { method: "PUT", data });
