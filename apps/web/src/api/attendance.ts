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
    days: StaffDay[];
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
    /** Everyone with a calendar this month, by name. */
    people: StaffPerson[];
  }>("/attendance", { params: { month } });

/** `work` is set for overtime: what is being done, or was done. `visit` is the approved visit a CSM logs in for. */
export const stampAttendance = (way: "in" | "out", photo: Blob, place: { lat: number; lng: number; accuracy: number }, work?: string, visit?: number) =>
  apiFetch<{ entry: AttendanceEntry }>(`/attendance/${work ? "overtime/" : ""}${way}`, {
    method: "POST",
    data: photo,
    headers: { "Content-Type": photo.type || "image/jpeg", "X-Place": JSON.stringify(place), ...(work && { "X-Work-Details": encodeURIComponent(work) }), ...(visit && { "X-Visit": String(visit) }) },
  });

/** `user_id` is null for someone in the office's list without a CRM account; `key` is then their number. */
export interface StaffPerson {
  key: string;
  user_id: number | null;
  name: string;
  role: string;
}
const whoIs = (p: Pick<StaffPerson, "key" | "user_id">) => (p.user_id ? { user_id: p.user_id } : { number: p.key });

/** One date of one person. */
export interface StaffDay {
  day: string;
  day_off: string | null;
  /** Null for a day to come, or one that nothing can be said about. */
  status: DayStatus | null;
  /** The first time in and the last time out, from the office machine or the phone. */
  in_at: string | null;
  out_at: string | null;
  /** 1 full, 0.5 half, 0 no duty, null while the day is not over. */
  days: number | null;
  minutes: number;
  /** Shown also on a half day, which is not one of the month's. For field staff only to know: their hours decide. */
  late: boolean;
  early: boolean;
  /** Permission from the Admin for it: one that is given is not counted. */
  late_permit: "ASKED" | "GIVEN" | null;
  early_permit: "ASKED" | "GIVEN" | null;
  /** Which one of the month's late or early days it is, when it is counted. */
  late_no: number | null;
  /** Why the day counts less than a full one. NO_IN: the first punch was the one on the way out. */
  cut: "SHORT" | "LEFT_EARLY" | "ONE_PUNCH" | "NO_IN" | "LATES" | null;
  source: "MACHINE" | "PHONE" | "BOTH" | "REQUEST" | null;
  /** The Admin approved other times for it, or that it counts as a full day (2027-01-01). */
  corrected: "TIMES" | "FULL_DAY" | null;
  /** Who approved that. */
  corrected_by: string | null;
  /** A correction or leave for it waits for the Admin. */
  asked: boolean;
  /** On the staff that day: joined, and not left. */
  employed: boolean;
  /** After the day's end and before 10 pm, for office staff and CSMs: only shown, never paid. */
  extra_minutes: number;
  /** Approved overtime only. */
  overtime: DayOvertime[];
  overtime_minutes: number;
  /** Overtime waiting for approval. */
  overtime_waiting: number;
}
export interface DayOvertime {
  in_at: string;
  out_at: string | null;
  minutes: number;
  missed_logout: boolean;
}

/** One person's every date of a month, for their calendar in the office. */
export const fetchPersonDays = (month: string, who: Pick<StaffPerson, "key" | "user_id">) =>
  apiFetch<{ month: string; days: StaffDay[] }>("/attendance/days", { params: { month, ...whoIs(who) } });

export interface ReportRow extends StaffPerson, StaffDay {
  emp_code: string | null;
}
/** Everyone is here, also one who never came. */
export interface MonthPerson extends StaffPerson {
  emp_code: string | null;
  office: string;
  full_days: number;
  half_days: number;
  days: number;
  lates: number;
  absent: number;
  leave: number;
  minutes: number;
  overtimes: number;
  overtime_minutes: number;
  calendar: StaffDay[];
}

export const fetchAttendanceReport = (month: string) =>
  apiFetch<{
    month: string;
    today: string;
    rows: ReportRow[];
    totals: MonthPerson[];
  }>("/attendance/report", { params: { month } });

/** The month in Excel: everyone's register, or every date of one person. */
export const downloadMonthAttendance = (month: string, who?: Pick<StaffPerson, "key" | "user_id">) => apiDownload("/attendance/report/excel", { params: { month, ...(who && whoIs(who)) } });

export type DayStatus = "PRESENT" | "HALF_DAY" | "ABSENT" | "ON_LEAVE" | "DAY_OFF" | "OVERTIME";
export interface DailyRow extends StaffPerson, Omit<StaffDay, "status"> {
  emp_code: string | null;
  group: AttendanceGroup;
  status: DayStatus;
  blocks: DayBlock[];
}
/** The groups of the page and its report (owner, 2027-01-02), as in the API's utils/attendance-groups.ts. */
export const ATTENDANCE_GROUPS = {
  CSM: "CSM",
  PASTER: "Pasters",
  HELPER: "Helpers",
  DRIVER: "Drivers",
  PRODUCTION: "Operators and Production",
  ACCOUNTS: "Accounts",
  OFFICE: "Other Office Staff",
  NO_LOGIN: "People Without A Login",
} as const;
export type AttendanceGroup = keyof typeof ATTENDANCE_GROUPS;
/** The blocks of the day's report. Someone may be in more than one. */
export const DAY_BLOCKS = { PRESENT: "Present", ABSENT: "Absent", LATE: "Late", NO_IN: "Login Missing", NO_OUT: "Logout Missing" } as const;
export type DayBlock = keyof typeof DAY_BLOCKS;
export interface DailyReport {
  day: string;
  today: string;
  day_off: string | null;
  rows: DailyRow[];
  /** Without a logout: that day's, and for today those of the working day before. */
  no_out: { day: string; rows: DailyRow[] };
  /** When the day's report first went to WhatsApp. */
  shared: { at: string; by: string | null } | null;
  /** The WhatsApp group of the signed-in person. */
  whatsapp: { link: string | null; name: string | null };
}

/** Everyone on one day, in employee code order. */
export const fetchDailyAttendance = (date: string) =>
  apiFetch<DailyReport>("/attendance/daily", { params: { date } });

/** The five blocks in Excel, of one group or everyone. */
export const downloadDayBlocks = (date: string, group?: AttendanceGroup) => apiDownload("/attendance/daily/blocks/excel", { params: { date, group } });
/** The day's report went to WhatsApp, so Cost Control is not reminded of it any more. */
export const markDayShared = (day: string) => apiFetch<{ ok: true }>("/attendance/daily/shared", { method: "POST", data: { day } });

/** The office timing by role, and of people with their own (owner, 2027-01-02). */
export interface ShiftTimes { in: string; out: string }
export type TimingKind = "CSM" | "ACCOUNTS" | "OFFICE" | "FIELD";
export type RoleTiming = Record<TimingKind, ShiftTimes> & { from: string };
export interface AttendanceTiming {
  today: string;
  /** The first day that this timing could begin on. */
  first: string;
  now: RoleTiming;
  /** Changes saved for later days. */
  coming: RoleTiming[];
  /** With a timing of their own now, and the day it counts from, or with a change of it to come. */
  people: { id: number; name: string; role: string; now: ShiftTimes | null; since: string | null; coming: { from: string; timing: ShiftTimes | null }[] }[];
}
export const fetchTiming = () => apiFetch<AttendanceTiming>("/attendance/timing");
export const saveTiming = (data: RoleTiming) => apiFetch<AttendanceTiming>("/attendance/timing", { method: "PUT", data });
/** `timing` null: the one of their role again, from that day on. */
export const savePersonTiming = (id: number, timing: ShiftTimes | null, from: string) => apiFetch<AttendanceTiming>(`/attendance/timing/people/${id}`, { method: "PUT", data: { timing, from } });

/** The Absent Detail Excel file for the day. */
export const downloadDailyAttendance = (date: string) => apiDownload("/attendance/daily/excel", { params: { date } });

/** Everyone on the day in Excel, with overtime and the counts. */
export const downloadDayReport = (date: string) => apiDownload("/attendance/daily/report/excel", { params: { date } });

export const attendanceAddress = (lat: number, lng: number) =>
  apiFetch<{ address: string | null; area: string | null }>("/attendance/address", { params: { lat, lng } });

/** Days without a time out or a time in that nobody asked about yet, and numbers on the machine that are nobody's. */
export interface ToFix {
  today: string;
  days: (StaffPerson & { emp_code: string | null; day: StaffDay })[];
  unknown: { number: string; last_at: string; punches: number }[];
  /** Working days that say nothing, in runs; payroll waits for them. Empty for the Production Manager. */
  blanks: (StaffPerson & { emp_code: string | null; days: string[]; ranges: { from: string; to: string; days: number }[] })[];
}
export const fetchToFix = () => apiFetch<ToFix>("/attendance/to-fix");

export const reviewAttendance = (id: number, data: { note?: string }) =>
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

/** The month as SmartOffice's own monthly sheet has it, from the machines. */
export const downloadMachineMonth = (month: string) => apiDownload("/attendance/machine/month/excel", { params: { month } });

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
