import { apiClient, apiDownload, apiFetch } from "./client";

/** Petty cash (owner, 2027-01-02; docs/planning/JAN2_CHANGES.md part B). Every sum is worked out by the API. */

export type PettyMode = "CASH" | "UPI" | "BANK";
export const MODES: { key: PettyMode; label: string }[] = [
  { key: "CASH", label: "Cash" },
  { key: "UPI", label: "UPI" },
  { key: "BANK", label: "Bank" },
];
export const modeName = (m: PettyMode) => MODES.find((x) => x.key === m)!.label;

export interface PettyBalances {
  cash: number;
  /** UPI and bank together. */
  bank: number;
}
export interface PettyOrder {
  id: number;
  order_no: string;
  client_name: string;
  is_general: boolean;
}
export interface PettyMove {
  id: number;
  kind: "GIVEN" | "RETURNED" | "EXTRA";
  mode: PettyMode;
  amount: number;
  day: string;
  reference: string | null;
  note: string | null;
  can_remove: boolean;
}
export interface PettyFile {
  id: number;
  file_name: string;
  mime: string;
  size_bytes: number;
}
export interface PettyEntry {
  id: number;
  day: string;
  person_name: string;
  person_user_id: number | null;
  extra_people: number;
  order: PettyOrder | null;
  category: string;
  details: string;
  paid_by: { id: number; name: string } | null;
  remarks: string | null;
  given: number;
  extra: number;
  returned: number;
  /** Given and extra. */
  paid: number;
  /** What of it did not come back: the cost, once it is settled. */
  net: number;
  settled: boolean;
  moves: PettyMove[];
  files: PettyFile[];
  can_edit: boolean;
  can_settle: boolean;
}
export interface PettyClose {
  id: number;
  day: string;
  cash_expected: number;
  cash_counted: number;
  difference: number;
  bank_expected: number;
  note: string | null;
  closed_by: string | null;
  closed_at: string;
}
export interface PettyBox {
  box: { id: number; name: string };
  today: string;
  balances: PettyBalances;
  has_opening: boolean;
  closed_through: string | null;
  days_to_close: string[];
  open: PettyEntry[];
  /** Money out with people, not accounted for yet. */
  with_people: number;
  closes: PettyClose[];
  can_write: boolean;
  is_admin: boolean;
}
export interface PettyPayment {
  key: string;
  entry_id: number;
  day: string;
  person_name: string;
  extra_people: number;
  order: PettyOrder | null;
  particulars: string;
  amount: number;
  paid_by: string | null;
  remarks: string | null;
  later: boolean;
  given: number;
  extra: number;
  returned: number | null;
  spent: number | null;
  settled: boolean;
  modes: string;
  files: number;
}
export interface PettyReceived {
  id: number;
  day: string;
  from: string;
  order: PettyOrder | null;
  amount: number;
  mode: PettyMode;
  reference: string | null;
  note: string | null;
  kind: "RECEIVED" | "RETURNED";
  is_opening: boolean;
  from_name: string | null;
  from_user_id: number | null;
  entry_id: number | null;
}
export interface PettyBook {
  from: string;
  to: string;
  opening: PettyBalances;
  closing: PettyBalances;
  payments: PettyPayment[];
  received: PettyReceived[];
  totals: { payments: number; received: number; given: number; extra: number; returned: number; spent: number };
  people: string[];
}
export interface PettyOptions {
  people: { id: number; name: string }[];
  admins: { id: number; name: string }[];
  categories: string[];
}
export interface EntryInput {
  day: string;
  person_name: string;
  person_user_id: number | null;
  extra_people: number;
  order_id: number | null;
  category: string;
  details: string;
  amount: number;
  mode: PettyMode;
  reference: string | null;
  paid_by_id: number | null;
  remarks: string | null;
  fully_spent?: boolean;
}
export interface ReceiptInput {
  day: string;
  from_name: string;
  from_user_id: number | null;
  amount: number;
  mode: PettyMode;
  reference: string | null;
  order_id: number | null;
  note: string | null;
}

/** Whose box: left out for one's own. */
export type BoxId = number | undefined;
export const PETTY = ["petty"] as const;
const on = (box: BoxId, more: Record<string, string | undefined> = {}) => ({ params: { ...(box ? { user_id: box } : {}), ...more } });
const post = (box: BoxId, data: unknown) => ({ method: "POST", data, ...on(box) });

export const boxesQuery = { queryKey: [...PETTY, "boxes"], queryFn: () => apiFetch<{ boxes: { id: number; name: string; is_active: boolean; balances: PettyBalances }[] }>("/petty-cash/boxes") };
export const boxQuery = (box: BoxId) => ({ queryKey: [...PETTY, "box", box ?? 0], queryFn: () => apiFetch<PettyBox>("/petty-cash/box", on(box)) });
export const bookQuery = (box: BoxId, q: { from: string; to: string; person?: string }) => ({ queryKey: [...PETTY, "book", box ?? 0, q], queryFn: () => apiFetch<PettyBook>("/petty-cash/book", on(box, q)) });
export const dayQuery = (box: BoxId, day: string) => ({ queryKey: [...PETTY, "day", box ?? 0, day], queryFn: () => apiFetch<{ cash_expected: number; bank_expected: number; unsettled: number }>("/petty-cash/day", on(box, { day })) });
export const entryQuery = (id: number) => ({ queryKey: [...PETTY, "entry", id], queryFn: () => apiFetch<PettyEntry>(`/petty-cash/entries/${id}`) });
export const optionsQuery = { queryKey: ["petty-options"], queryFn: () => apiFetch<PettyOptions>("/petty-cash/options"), staleTime: 5 * 60_000 };
export const findPettyOrders = (q: string) => apiFetch<{ orders: PettyOrder[] }>("/petty-cash/orders", { params: { q } });
export const downloadPetty = (box: BoxId, q: { from: string; to: string; person?: string; kind: "payments" | "received" | "both"; view: "simple" | "detailed" }) => apiDownload("/petty-cash/export", on(box, q));

export const addEntry = (box: BoxId, data: EntryInput) => apiFetch<PettyEntry>("/petty-cash/entries", post(box, data));
export const editEntry = (id: number, data: EntryInput) => apiFetch<PettyEntry>(`/petty-cash/entries/${id}`, { method: "PUT", data });
export const deleteEntry = (id: number) => apiFetch(`/petty-cash/entries/${id}`, { method: "DELETE" });
export const settleEntry = (id: number, data: { fully_spent: true } | { spent: number; mode: PettyMode; day: string; reference: string | null }) => apiFetch<PettyEntry>(`/petty-cash/entries/${id}/settle`, { method: "POST", data });
export const addMove = (id: number, data: { kind: "RETURNED" | "EXTRA"; amount: number; mode: PettyMode; day: string; reference: string | null }) => apiFetch<PettyEntry>(`/petty-cash/entries/${id}/moves`, { method: "POST", data });
export const deleteMove = (id: number) => apiFetch(`/petty-cash/moves/${id}`, { method: "DELETE" });

export const addOpening = (box: BoxId, data: { day: string; cash: number; bank: number }) => apiFetch("/petty-cash/opening", post(box, data));
export const addReceipt = (box: BoxId, data: ReceiptInput) => apiFetch("/petty-cash/receipts", post(box, data));
export const editReceipt = (id: number, data: ReceiptInput) => apiFetch(`/petty-cash/receipts/${id}`, { method: "PUT", data });
export const closeDay = (box: BoxId, data: { day: string; cash_counted: number; note: string | null }) => apiFetch("/petty-cash/closes", post(box, data));
export const editClose = (id: number, data: { cash_counted: number; note: string | null }) => apiFetch(`/petty-cash/closes/${id}`, { method: "PUT", data });

export const addPettyFile = (entryId: number, file: File) =>
  apiFetch<PettyEntry>(`/petty-cash/entries/${entryId}/files`, { method: "POST", params: { name: file.name }, data: file, headers: { "Content-Type": "application/octet-stream" } });
export const removePettyFile = (entryId: number, id: number) => apiFetch(`/petty-cash/entries/${entryId}/files/${id}`, { method: "DELETE" });
/** Where a photo is read from: the sign-in cookie goes with it. */
export const pettyFileUrl = (entryId: number, id: number) => `${apiClient.defaults.baseURL}/petty-cash/entries/${entryId}/files/${id}`;
