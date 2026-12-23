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
  short_name: string;
  status: BankStatus;
  reject_reason: string | null;
  created_at?: string;
  created_by?: { id: number; name: string } | null;
}

export const banksQuery = {
  queryKey: ["banks"],
  queryFn: () => apiFetch<{ banks: Bank[] }>("/banks").then((r) => r.banks),
};

export const saveBank = (data: BankInput, id?: number) =>
  apiFetch<{ bank: Bank }>(id ? `/banks/${id}` : "/banks", { method: id ? "PATCH" : "POST", data });

export const decideBank = (id: number, action: "approve" | "reject" | "archive" | "restore", reason?: string) =>
  apiFetch<{ bank: Bank }>(`/banks/${id}/${action}`, { method: "POST", data: { reason } });
