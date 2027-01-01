import { apiClient, apiDownload, apiFetch } from "@/api/client";
import type { UserRole } from "@/lib/auth-store";

/** Payroll (owner, 2026-12-30; docs/planning/PAYROLL_PLAN.md). */

/** Every figure of one person's month, as the API works it out (services/payroll.ts). */
export interface PayLine {
  salary: number;
  day_rate: number;
  days: {
    employed_days: number;
    whole_month: boolean;
    workdays: number;
    present: number;
    half_days: number;
    leave: number;
    absent: number;
    /** Of the absent days, those with only a night's overtime. */
    overtime_only: number;
    /** Days before the office machines were connected, for which nobody is cut. */
    unrecorded: number;
    blank: string[];
    overtime_minutes: number;
  };
  base: number;
  missed: number;
  leave_paid: number;
  cut_days: number;
  cut: number;
  ot_minutes: number;
  ot_rate: number;
  overtime: number;
  adjustments: { id: number; amount: number; reason: string }[];
  adjustment: number;
  gross: number;
  advances: number;
  advance_cut: number;
  owed_before: number;
  loan_cut: number;
  owed_after: number;
  net: number;
}
export type MonthStatus = "OPEN" | "REVIEW" | "APPROVED";
export interface PayRow {
  user_id: number;
  name: string;
  emp_code: string;
  role: UserRole;
  line: PayLine | null;
  problems: string[];
  notes: string[];
  payslip_id: number | null;
  paid_at: string | null;
  bank: string | null;
  reference: string | null;
  messages: number;
  asks: boolean;
}
export interface PayMonth {
  month: string;
  status: MonthStatus;
  over: boolean;
  rows: PayRow[];
  net: number;
  /** People on the office machine without a CRM account, whom payroll cannot pay. */
  no_account: string[];
}
export interface PayPerson {
  id: number;
  name: string;
  emp_code: string;
  role: UserRole;
  is_active: boolean;
  on_payroll: boolean;
  joined_on: string | null;
  added_on: string;
  left_on: string | null;
  /** From the machine setup on the Attendance page. */
  machine_no: string | null;
  /** The Super Admin sets this CSM's salary with their target. */
  with_target: boolean;
  ot_rate: number | null;
  salary: number | null;
  rates: { from_month: string; amount: number }[];
  owed: number;
}
export type AdvanceStatus = "PENDING" | "APPROVED" | "REJECTED" | "PAID" | "CANCELLED";
export interface Advance {
  id: number;
  user_id: number;
  name: string;
  emp_code: string;
  role: UserRole;
  amount: number;
  reason: string;
  status: AdvanceStatus;
  decision_note: string | null;
  paid_at: string | null;
  payslip_id: number | null;
  created_at: string;
  bank: string | null;
  salary: number | null;
  owed: number;
}
export type LoanKind = "GIVEN" | "REPAID" | "CUT" | "ADVANCE_LEFT";
export interface LoanEntry {
  id: number;
  kind: LoanKind;
  amount: number;
  day: string;
  note: string | null;
}
export interface PaySettings {
  payroll_start_month: string;
  payroll_paid_leave: number;
  payroll_ot_rates: Record<"PASTER" | "HELPER" | "DRIVER" | "OTHER", number>;
  loan_cuts: { to: number | null; cut: number }[];
  started: boolean;
}

/** Everything here hangs under one key, since one change moves most of the other figures. */
export const PAY = ["payroll"] as const;
const post = (url: string, data?: unknown) => apiFetch<{ ok: true }>(url, { method: "POST", data });
const put = (url: string, data: unknown) => apiFetch<{ ok: true }>(url, { method: "PUT", data });
const del = (url: string) => apiFetch<{ ok: true }>(url, { method: "DELETE" });

export const fetchPeople = () =>
  apiFetch<{ people: PayPerson[] }>("/payroll/people").then((r) => r.people);
export const savePerson = (
  id: number,
  data: Partial<
    Pick<PayPerson, "on_payroll" | "joined_on" | "left_on" | "ot_rate">
  >,
) => put(`/payroll/people/${id}`, data);
export const saveSalaries = (from_month: string, rows: { user_id: number; amount: number }[]) =>
  put("/payroll/salaries", { from_month, rows });

export const fetchMonths = () =>
  apiFetch<{
    start_month: string;
    months: {
      month: string;
      status: MonthStatus;
      people: number | null;
      net: number | null;
      paid: number;
    }[];
  }>("/payroll/months");
export const fetchMonth = (month: string) => apiFetch<PayMonth>(`/payroll/months/${month}`);
export const sendMonth = (month: string) => post(`/payroll/months/${month}/send`);
export const returnMonth = (month: string, reason: string) =>
  post(`/payroll/months/${month}/return`, { reason });
export const approveMonth = (month: string, net: number) =>
  post(`/payroll/months/${month}/approve`, { net });
export const reopenMonth = (month: string) => post(`/payroll/months/${month}/reopen`);
export const addAdjustment = (
  month: string,
  data: { user_id: number; amount: number; reason: string },
) => post(`/payroll/months/${month}/adjustments`, data);
export const removeAdjustment = (id: number) => del(`/payroll/adjustments/${id}`);
export interface PayMessage {
  id: number;
  sender_id: number;
  sender: { name: string };
  body: string;
  created_at: string;
}
export const fetchPayMessages = (month: string, userId: number) =>
  apiFetch<{ messages: PayMessage[] }>(`/payroll/months/${month}/messages/${userId}`).then(
    (r) => r.messages,
  );
export const answerPay = (month: string, userId: number, body: string) =>
  post(`/payroll/months/${month}/messages/${userId}`, { body });
export const downloadPayslips = (month: string, userId?: number) =>
  apiDownload(`/payroll/months/${month}/payslips`, { params: userId ? { user_id: userId } : {} });
export const downloadSalarySheet = (month: string) => apiDownload(`/payroll/months/${month}/excel`);
export const paySlips = (data: { ids: number[]; bank_id: number; reference: string | null }) =>
  post("/payroll/payslips/pay", data);

export const fetchAdvances = () =>
  apiFetch<{ advances: Advance[] }>("/payroll/advances").then((r) => r.advances);
export const decideAdvance = (id: number, status: "APPROVED" | "REJECTED", note: string | null) =>
  post(`/payroll/advances/${id}/decision`, { status, note });
export const payAdvance = (id: number, data: { bank_id: number; reference: string | null }) =>
  post(`/payroll/advances/${id}/pay`, data);

export const fetchLoan = (userId: number) =>
  apiFetch<{
    owed: number;
    entries: (LoanEntry & {
      bank: string | null;
      payslip_id: number | null;
      bank_id: number | null;
    })[];
  }>(`/payroll/loans/${userId}`);
export const addLoan = (data: {
  user_id: number;
  kind: "GIVEN" | "REPAID";
  amount: number;
  day: string;
  note: string | null;
  bank_id: number | null;
}) => post("/payroll/loans", data);
export const removeLoan = (id: number) => del(`/payroll/loans/entries/${id}`);

export const fetchPaySettings = () => apiFetch<PaySettings>("/payroll/settings");
export const savePaySettings = (data: Partial<Omit<PaySettings, "loan_cuts" | "started">>) =>
  put("/payroll/settings", data);

// ---------------------------------------------------------------------------- my own pay

export interface MyPay {
  months: {
    month: string;
    status: "DRAFT" | "APPROVED" | "PAID";
    line: PayLine;
    paid_at: string | null;
  }[];
  advances: {
    id: number;
    amount: number;
    reason: string;
    status: AdvanceStatus;
    decision_note: string | null;
    paid_at: string | null;
    cut: boolean;
    created_at: string;
  }[];
  owed: number;
  loan_entries: LoanEntry[];
  messages: {
    id: number;
    month: string;
    body: string;
    sender: string;
    mine: boolean;
    created_at: string;
  }[];
}
export const MY_PAY = ["my-pay"] as const;
export const fetchMyPay = () => apiFetch<MyPay>("/my-pay");
export const downloadMyPayslip = (month: string) => apiDownload(`/my-pay/payslips/${month}`);
export const askAdvance = (amount: number, reason: string) =>
  post("/my-pay/advances", { amount, reason });
export const cancelAdvance = (id: number) => post(`/my-pay/advances/${id}/cancel`);
export const askAboutPay = (month: string, body: string) =>
  post("/my-pay/messages", { month, body });
