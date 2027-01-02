import { apiFetch } from "./client";
import type { StaffDay, StaffPerson } from "./attendance";

/** Corrections of a day, leave of office staff, and permission to come late or leave early. Anyone asks, only the Admin approves (owner, 2027-01-01). */

export type AttendanceAskKind = "TIMES" | "FULL_DAY" | "LEAVE" | "LATE" | "EARLY";
export interface AttendanceRequest {
  id: number;
  /** "u12" for a CRM account, else the number on the machine. */
  key: string;
  user_id: number | null;
  number: string | null;
  name: string;
  role: string;
  kind: AttendanceAskKind;
  day: string;
  to_day: string;
  days: number;
  in_at: string | null;
  out_at: string | null;
  reason: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
  sent_back?: boolean;
  asker: { id: number; name: string };
  decider: { id: number; name: string } | null;
  decision_note: string | null;
  created_at: string;
  /** About the signed-in person, whoever asked. */
  mine: boolean;
  /** In the lists of the office: the day as it counts now. */
  now?: StaffDay | null;
}

/** The signed-in person's requests, and for office staff their calendar. `linked`: the machine knows them. `timing`: when their day begins and ends. */
export const fetchMyAttendanceRequests = (month: string) =>
  apiFetch<{ month: string; today: string; days: StaffDay[]; linked: boolean; timing: { in: string; out: string }; requests: AttendanceRequest[] }>("/attendance-requests/mine", { params: { month } });

export const fetchWaitingAttendance = () => apiFetch<{ today: string; requests: AttendanceRequest[] }>("/attendance-requests", { params: { view: "waiting" } });

export interface AttendanceAsk {
  kind: AttendanceAskKind;
  day: string;
  to_day?: string;
  /** "HH:MM". One left out is taken from the punches. */
  in_time?: string;
  out_time?: string;
  reason: string;
  /** Someone else's, for the Admin and Cost Control. */
  user_id?: number | null;
  number?: string | null;
  return_id?: number;
}
export const askAttendance = (data: AttendanceAsk) => apiFetch<{ request: AttendanceRequest }>("/attendance-requests", { method: "POST", data });
export const decideAttendance = (id: number, how: "approve" | "reject" | "back" | "cancel", note?: string) =>
  apiFetch<{ request: AttendanceRequest }>(`/attendance-requests/${id}/${how === "back" ? "reject" : how}`, { method: "POST", data: { note, ...(how === "back" && { send_back: true }) } });

/** Whose day it is, as the API takes it. */
export const personOf = (p: Pick<StaffPerson, "key" | "user_id">) => (p.user_id ? { user_id: p.user_id } : { number: p.key });
