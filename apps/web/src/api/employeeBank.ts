import { apiFetch } from "./client";
import type { PayQr } from "./payments";
import type { UserRole } from "@/lib/auth-store";

/** An employee's own bank account (owner, 2026-12-31). */
export interface BankForm {
  account_name: string;
  account_number: string;
  bank_name: string;
  ifsc: string;
  /** Their UPI mobile number (owner, 2027-01-01). */
  upi_number: string;
}
export type EmployeeBank = BankForm & { updated_at: string; updater: { id: number; name: string } | null };

export interface EmployeePay {
  id: number;
  name: string;
  username: string;
  role: UserRole;
  roles: UserRole[];
  branch: { id: number; name: string } | null;
  /** Never sent to a CSM, who only keeps the QR of field staff. */
  bank: EmployeeBank | null;
  qr: PayQr | null;
}

export const fetchEmployeePay = () => apiFetch<{ people: EmployeePay[] }>("/employee-bank");
export const fetchEmployeeBank = (userId: number) => apiFetch<{ bank: EmployeeBank | null }>(`/employee-bank/${userId}`);
/** `null` removes the account. */
export const saveEmployeeBank = (userId: number, bank: BankForm | null) =>
  apiFetch<{ bank: EmployeeBank | null }>(`/employee-bank/${userId}`, { method: "PUT", data: { bank } });
