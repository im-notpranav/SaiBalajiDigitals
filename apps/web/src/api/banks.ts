import { apiFetch } from "./client";

/** The company's bank accounts. Cost Control gets short names only; the Admin gets everything. */
export type BankStatus = "PENDING" | "ACTIVE" | "REJECTED" | "ARCHIVED";

export interface BankInput {
  account_name: string;
  account_number: string;
  bank_name: string;
  ifsc: string;
  short_name: string;
}

export interface Bank extends Partial<Omit<BankInput, "short_name">> {
  id: number;
  /** Rejected to be corrected and sent again. */
  sent_back?: boolean;
  short_name: string;
  status: BankStatus;
  reject_reason: string | null;
  /** What is in it now; null until somebody enters it the first time. */
  balance: number | null;
  balance_set_at: string | null;
  balance_set_by: { id: number; name: string } | null;
  /** Its balance was checked today (India time). */
  updated_today: boolean;
  created_at?: string;
  created_by?: { id: number; name: string } | null;
}

export const banksQuery = {
  queryKey: ["banks"],
  queryFn: () => apiFetch<{ banks: Bank[] }>("/banks").then((r) => r.banks),
};

export const saveBank = (data: BankInput & { return_id?: number }, id?: number) =>
  apiFetch<{ bank: Bank }>(id ? `/banks/${id}` : "/banks", { method: id ? "PATCH" : "POST", data });

export const decideBank = (id: number, action: "approve" | "reject" | "archive" | "restore", reason?: string, send_back = false) =>
  apiFetch<{ bank: Bank }>(`/banks/${id}/${action}`, { method: "POST", data: { reason, send_back } });

/** What is in each bank now. All are saved, or none. */
export const saveBalances = (balances: { bank_id: number; balance: number }[]) =>
  apiFetch<{ banks: Bank[] }>("/banks/balances", { method: "PUT", data: { balances } });

export const addMoneyIn = (id: number, data: { amount: number; note: string | null; idempotency_key: string }) =>
  apiFetch<{ banks: Bank[] }>(`/banks/${id}/money-in`, { method: "POST", data });

export type BankEntryKind = "BALANCE" | "MONEY_IN" | "PAYMENT" | "EXTRA" | "RETURN";

/** One change to a bank's balance. */
export interface BankEntry {
  id: number;
  kind: BankEntryKind;
  /** Signed: + into the bank, − out of it. */
  amount: number;
  balance_after: number | null;
  reference: string | null;
  note: string | null;
  by: { id: number; name: string } | null;
  created_at: string;
  request: { id: number; order_no: string; person: string } | null;
}

export const fetchBankEntries = (id: number, before?: number) =>
  apiFetch<{ entries: BankEntry[]; more: boolean }>(`/banks/${id}/entries`, { params: before ? { before: String(before) } : {} });
