import { apiClient, apiDownload, apiFetch } from "./client";
import type { TrackStatus } from "./tracking";

/** Login and logout of field staff, each with a photo, the place and the time (change list 2026-12-22). */

export interface AttendanceEntry {
  id: number;
  user_id: number;
  user: { id: number; name: string; role: string };
  /** The India-time day of the login, yyyy-MM-dd. */
  day: string;
  kind: "DUTY" | "OVERTIME";
  /** Overtime only: the work, as written at the login and the logout. */
  in_details: string | null;
  out_details: string | null;
  /** What an overtime counts, once it is logged out of or closed. */
  overtime: { id: number; status: "PENDING" | "APPROVED" | "REJECTED"; minutes: number; missed_logout: boolean; reject_reason: string | null } | null;
  status: "OPEN" | "DONE" | "NO_LOGOUT";
  in_at: string;
  in_lat: number;
  in_lng: number;
  in_accuracy_m: number | null;
  in_address: string | null;
  out_at: string | null;
  out_lat: number | null;
  out_lng: number | null;
  out_accuracy_m: number | null;
  out_address: string | null;
  /** From the login to the logout. */
  minutes: number | null;
  /** In lists of field staff's duty: the minutes that count, at most 10 hours a day (2026-12-31). */
  counted?: number;
  /** In the same lists: the day is a half day, being under 8 hours or without a logout. */
  half_day?: boolean;
  reviewed_at: string | null;
  reviewer: { id: number; name: string } | null;
  review_note: string | null;
  out_corrected: boolean;
  in_photo: boolean;
  out_photo: boolean;
}

export const fetchMyAttendance = (month: string) =>
  apiFetch<{
    month: string;
    today: string;
    open: AttendanceEntry | null;
    entries: AttendanceEntry[];
    /** Every date of the month with its status, for the calendar's colours. */
    days: FieldDay[];
    /** Whether the phone is sending its location; null when not logged in. */
    tracking: TrackStatus | null;
    /** "Sunday" or a holiday's name: overtime only. */
    day_off: string | null;
    overtime: { can_start: boolean; why: string | null };
    /** When the duty now open becomes a full day; a logout before it is a half day. */
    full_day_at: string | null;
  }>("/attendance/mine", { params: { month } });

export const fetchAttendance = (month: string) =>
  apiFetch<{
    month: string;
    today: string;
    entries: AttendanceEntry[];
    people: { id: number; name: string; role: string }[];
    /** Every login still without a logout, from any month, oldest first. */
    missed: AttendanceEntry[];
  }>("/attendance", { params: { month } });

/** `work` is set for overtime: what is being done, or was done. `visit` is the approved visit a CSM logs in for. */
export const stampAttendance = (way: "in" | "out", photo: Blob, place: { lat: number; lng: number; accuracy: number }, work?: string, visit?: number) =>
  apiFetch<{ entry: AttendanceEntry }>(`/attendance/${work ? "overtime/" : ""}${way}`, {
    method: "POST",
    data: photo,
    headers: { "Content-Type": photo.type || "image/jpeg", "X-Place": JSON.stringify(place), ...(work && { "X-Work-Details": encodeURIComponent(work) }), ...(visit && { "X-Visit": String(visit) }) },
  });

/** One date of one field person. */
export interface FieldDay {
  day: string;
  day_off: string | null;
  /** Null for a day to come, or one that nothing can be said about. */
  status: DayStatus | null;
  /** Approved overtime only. */
  overtime: DayOvertime[];
}
export interface DayOvertime {
  in_at: string;
  out_at: string | null;
  minutes: number;
  missed_logout: boolean;
}

/** One person's every date of a month, for their calendar in the office. */
export const fetchPersonDays = (month: string, user_id: number) =>
  apiFetch<{ month: string; days: FieldDay[] }>("/attendance/days", { params: { month, user_id } });

export interface ReportRow {
  user_id: number;
  name: string;
  emp_code: string | null;
  role: string;
  day: string;
  day_off: string | null;
  in_at: string | null;
  out_at: string | null;
  /** 1 full, 0.5 half, 0 overtime only, null while logged in. */
  days: number | null;
  minutes: number;
  overtime: DayOvertime[];
  overtime_minutes: number;
}

export const fetchAttendanceReport = (month: string) =>
  apiFetch<{
    month: string;
    rows: ReportRow[];
    /** Every field person, also one who never came. */
    totals: { user_id: number; name: string; emp_code: string | null; role: string; full_days: number; half_days: number; days: number; absent: number; leave: number; minutes: number; overtimes: number; overtime_minutes: number }[];
  }>("/attendance/report", { params: { month } });

/** The month in Excel: everyone's register, or every date of one person. */
export const downloadMonthAttendance = (month: string, user_id?: number) => apiDownload("/attendance/report/excel", { params: { month, user_id } });

export type DayStatus = "PRESENT" | "HALF_DAY" | "ABSENT" | "ON_LEAVE" | "DAY_OFF" | "OVERTIME";
export interface DailyRow {
  user_id: number;
  name: string;
  emp_code: string | null;
  role: string;
  status: DayStatus;
  in_at: string | null;
  out_at: string | null;
  minutes: number;
  overtime: DayOvertime[];
  overtime_minutes: number;
}

/** Every field person on one day, in employee code order. */
export const fetchDailyAttendance = (date: string) =>
  apiFetch<{ day: string; today: string; day_off: string | null; rows: DailyRow[] }>("/attendance/daily", { params: { date } });

/** The Absent Detail Excel file for the day. */
export const downloadDailyAttendance = (date: string) => apiDownload("/attendance/daily/excel", { params: { date } });

/** Everyone on the day in Excel, with overtime and the counts. */
export const downloadDayReport = (date: string) => apiDownload("/attendance/daily/report/excel", { params: { date } });

export const attendanceAddress = (lat: number, lng: number) =>
  apiFetch<{ address: string | null; area: string | null }>("/attendance/address", { params: { lat, lng } });

export const reviewAttendance = (id: number, data: { out_at?: string; note?: string }) =>
  apiFetch<{ entry: AttendanceEntry }>(`/attendance/${id}/review`, { method: "POST", data });

export const attendancePhotoUrl = (id: number, kind: "in" | "out") => `${apiClient.defaults.baseURL}/attendance/${id}/photo/${kind}`;

/** One day of the BioMax machines (owner, 2026-12-31). */
export interface MachineDay {
  day: string;
  today: string;
  machines: {
    id: number;
    name: string;
    branch: string | null;
    last_seen: string | null;
    /** Minutes between its last punch arriving and the time the machine put on it. */
    clock_off: number;
  }[];
  rows: {
    user: { id: number; name: string; role: string; emp_code: string } | null;
    /** In the office's list, without a CRM account. With no user either, the number is nobody's yet. */
    listed: { name: string; designation: string | null } | null;
    number: string;
    first_at: string;
    /** Null after a single punch. */
    last_at: string | null;
    minutes: number | null;
    punches: { at: string; machine_id: number }[];
  }[];
}
export const fetchMachineDay = (date: string) => apiFetch<MachineDay>("/attendance/machine", { params: { date } });

/** WOP and HP: worked on a Sunday, on a holiday. WO and H: those days off. */
export type MachineMark = "P" | "WOP" | "HP" | "WO" | "H" | "L" | "A";
export interface MachineMonthPerson {
  key: string;
  number: string;
  name: string | null;
  code: string;
  job: string | null;
  office: string;
}
export interface MachineMonth {
  month: string;
  today: string;
  days: { day: string; off: string | null }[];
  /** A null mark: nothing is known about that day. `one_punch` holds places in `marks`. */
  rows: (MachineMonthPerson & { marks: (MachineMark | null)[]; one_punch: number[]; present: number; absent: number; leave: number; day_off: number; worked_off: number })[];
  /** No punch and no login in the app the whole month. */
  missing: MachineMonthPerson[];
}
export const fetchMachineMonth = (month: string) => apiFetch<MachineMonth>("/attendance/machine/month", { params: { month } });
export const downloadMachineMonth = (month: string, office?: string) => apiDownload("/attendance/machine/month/excel", { params: { month, office } });

export interface MachinePerson {
  number: string;
  /** Null for a number that punched but is not in the office's list. */
  name: string | null;
  designation: string | null;
  user: { id: number; name: string } | null;
  /**
   * Who it may be, offered but not linked. same: code and name agree. name: the name agrees, the code
   * does not. code: the list has no name to compare. clash: the code is someone else's in the CRM.
   */
  hint: { kind: "same" | "name" | "code" | "clash"; user_id: number } | null;
  last_at: string | null;
  last_machine_id: number | null;
}
export interface MachineSetup {
  machines: { id: number; cloud_id: string; name: string; branch_id: number | null }[];
  branches: { id: number; name: string }[];
  people: MachinePerson[];
  staff: { id: number; name: string; emp_code: string; role: string }[];
}
export const fetchMachineSetup = () => apiFetch<MachineSetup>("/attendance/machine/setup");
export const saveMachineList = (rows: { number: string; name: string; designation: string }[]) =>
  apiFetch<{ added: number; changed: number; unlinked: number }>("/attendance/machine/setup/people", { method: "POST", data: { rows } });
export const linkMachineNumbers = (links: { number: string; user_id: number | null }[]) => apiFetch<{ ok: true }>("/attendance/machine/setup/links", { method: "PUT", data: { links } });
export const saveMachine = (id: number, data: { name: string; branch_id: number | null }) => apiFetch<{ ok: true }>(`/attendance/machine/${id}`, { method: "PATCH", data });
