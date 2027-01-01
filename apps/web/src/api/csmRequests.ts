import { apiFetch } from "./client";
import type { AttendanceEntry } from "./attendance";

/** A CSM's own days: attendance, visits, no-uniform days and leave with a cover (owner, 2026-12-30). */

type Person = { id: number; name: string };
type AskStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
export interface DayRequest {
  id: number;
  kind: "VISIT" | "NO_UNIFORM";
  kind_name: string;
  status: AskStatus;
  /** Rejected to be corrected and sent again. */
  sent_back?: boolean;
  day: string;
  reason: string;
  client_name: string | null;
  area: string | null;
  user: Person;
  decider: Person | null;
  decision_note: string | null;
  created_at: string;
  attendance: { id: number; status: string; in_at: string; out_at: string | null } | null;
  /** No-uniform days already allowed in the same month. */
  taken_this_month?: number;
}
export type LeaveStatus = "WITH_COVER" | "COVER_REFUSED" | "WITH_ADMIN" | "APPROVED" | "REJECTED" | "CANCELLED";
export interface CsmLeave {
  id: number;
  /** Rejected to be corrected and sent again. */
  sent_back?: boolean;
  user_id: number;
  cover_id: number | null;
  from_date: string;
  to_date: string;
  days: number;
  reason: string;
  urgent: boolean;
  status: LeaveStatus;
  user: Person;
  cover: Person | null;
  cover_note: string | null;
  decider: Person | null;
  decision_note: string | null;
  created_at: string;
  waiting: boolean;
  now: boolean;
  mine: boolean;
  can_answer: boolean;
  can_pick_cover: boolean;
  can_cancel: boolean;
}

export type CsmDayStatus = "PRESENT" | "HALF_DAY" | "ON_LEAVE" | "DAY_OFF" | "NO_LOGIN";
export interface CsmLogin {
  id: number;
  status: AttendanceEntry["status"];
  in_at: string;
  out_at: string | null;
  minutes: number | null;
  away: boolean;
  visit_id: number | null;
  in_address: string | null;
  out_address: string | null;
  in_lat: number | null;
  in_lng: number | null;
  out_lat: number | null;
  out_lng: number | null;
  out_corrected: boolean;
  review_note: string | null;
}
export interface CsmDay {
  day: string;
  day_off: string | null;
  status: CsmDayStatus | null;
  days: number | null;
  minutes: number;
  in_at: string | null;
  out_at: string | null;
  away: boolean;
  no_uniform: boolean;
  cover: string | null;
  visits: { id: number; client_name: string | null; area: string | null; reason: string; done: boolean }[];
  logins: CsmLogin[];
}
export interface CsmTotals {
  user_id: number;
  name: string;
  present: number;
  half_days: number;
  days: number;
  leave: number;
  no_login: number;
  away: number;
  visits: number;
  no_uniform: number;
}
export interface MyCsmDays {
  month: string;
  today: string;
  open: (AttendanceEntry & { visit_id: number | null }) | null;
  days: CsmDay[];
  totals: CsmTotals | null;
  /** False while the app login is only for approved visits. */
  daily_login: boolean;
  /** Today's approved visits not begun. */
  visits: { id: number; client_name: string | null; area: string | null; reason: string }[];
}
export interface CsmAttendance {
  month: string;
  today: string;
  /** False while the app login is only for approved visits. */
  daily_login: boolean;
  people: (CsmTotals & { calendar: CsmDay[] })[];
  missed: { id: number; day: string; in_at: string; in_address: string | null; user: Person }[];
  no_office: string[];
}

const BASE = "/csm-requests";
export const fetchMyCsmDays = (month: string) => apiFetch<MyCsmDays>("/attendance/mine", { params: { month } });
export const fetchCsmAttendance = (month: string) => apiFetch<CsmAttendance>(`${BASE}/attendance`, { params: { month } });

export const fetchDayRequests = (q: { month?: string; view?: "waiting" }) => apiFetch<{ today: string; requests: DayRequest[] }>(`${BASE}/days`, { params: q });
export const askDay = (data: ({ kind: "VISIT"; day: string; reason: string; client_name: string; area: string } | { kind: "NO_UNIFORM"; day: string; reason: string }) & { return_id?: number }) =>
  apiFetch<{ request: DayRequest }>(`${BASE}/days`, { method: "POST", data });
export const decideDay = (id: number, how: "approve" | "reject" | "back" | "cancel", note?: string) =>
  apiFetch<{ request: DayRequest }>(`${BASE}/days/${id}/${how === "back" ? "reject" : how}`, { method: "POST", data: { note: note || null, send_back: how === "back" } });

export const fetchCsmLeaves = (view?: "waiting") => apiFetch<{ today: string; leaves: CsmLeave[] }>(`${BASE}/leaves`, { params: { view } });
export const fetchCovers = (from: string, to: string, user_id?: number) => apiFetch<{ people: Person[] }>(`${BASE}/leaves/covers`, { params: { from, to, user_id } });
export const askCsmLeave = (data: { from: string; to: string; reason: string; cover_id: number; urgent: boolean; return_id?: number }) => apiFetch<{ leave: CsmLeave }>(`${BASE}/leaves`, { method: "POST", data });
export const moveCsmLeave = (id: number, how: "accept" | "refuse" | "cover" | "approve" | "reject" | "back" | "cancel", data: { note?: string | null; cover_id?: number } = {}) =>
  apiFetch<{ leave: CsmLeave }>(`${BASE}/leaves/${id}/${how === "back" ? "reject" : how}`, { method: "POST", data: how === "back" ? { ...data, send_back: true } : data });
export const fetchCovering = () => apiFetch<{ covering: { id: number; name: string }[] }>(`${BASE}/covering`);
