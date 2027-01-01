import type { UserRole } from "@sb-oms/shared-types";
import type { AttendanceEntry } from "./attendance";
import { apiFetch } from "./client";
import { friendlyError } from "@/lib/friendly-error";

/** Client for the work-allocation portal: field staff and the allocation masters. */

export type FieldRole = "PASTER" | "HELPER" | "DRIVER";
export type AreaLocality = "LOCAL" | "NON_LOCAL";
export type CsmCodeKind = "CSM" | "TEAM" | "BRANCH" | "UNKNOWN";

export interface FieldStaff {
  id: number;
  name: string;
  username: string;
  role: FieldRole;
  field_roles?: FieldRole[];
  primary_field?: boolean;
  phone: string | null;
  email: string | null;
  /** The code shown for the person: the username without its leading SBD. */
  code?: string;
  /** The older typed-in code, edited on the Field Staff page. */
  emp_code: string | null;
  photo_url?: string | null;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
}

export interface Area {
  id: number;
  name: string;
  locality: AreaLocality;
  district: string | null;
  needs_confirmation: boolean;
  is_active: boolean;
}

export interface Vehicle {
  id: number;
  reg_no: string;
  type: string;
  usual_driver_id: number | null;
  usualDriver: { id: number; name: string } | null;
  /** A driver without a login, typed in; empty when a login is linked. */
  driver_name: string | null;
  notes: string | null;
  is_active: boolean;
  /** The credit cards that pay for its fuel. */
  cards: { id: number; bank_name: string; short_name: string; is_active: boolean }[];
}

export type VehicleInput = Partial<Omit<Vehicle, "id" | "usualDriver" | "cards">> & { card_ids?: number[] };

export interface CsmCode {
  id: number;
  code: string;
  kind: CsmCodeKind;
  label: string | null;
  user_id: number | null;
  user: { id: number; name: string; username: string } | null;
  is_active: boolean;
}

export const FIELD_ROLE_LABELS: Record<FieldRole, string> = {
  PASTER: "Paster",
  HELPER: "Helper",
  DRIVER: "Driver",
};

export const LOCALITY_LABELS: Record<AreaLocality, string> = {
  LOCAL: "Base City",
  NON_LOCAL: "Out of Base City",
};

export const CSM_CODE_KIND_LABELS: Record<CsmCodeKind, string> = {
  CSM: "CSM",
  TEAM: "Team",
  BRANCH: "Branch",
  UNKNOWN: "Not confirmed",
};

// --- Field staff -----------------------------------------------------------

export const fetchFieldStaff = () => apiFetch<{ staff: FieldStaff[] }>("/field-staff");

export const createFieldStaff = (data: {
  name: string;
  username: string;
  password: string;
  role: FieldRole;
  phone: string;
  email: string;
  emp_code?: string | null;
}) => apiFetch<FieldStaff>("/field-staff", { method: "POST", data });

export const updateFieldStaff = (
  id: number,
  data: { name?: string; username?: string; role?: FieldRole; phone: string; email: string; emp_code?: string | null },
) => apiFetch<FieldStaff>(`/field-staff/${id}`, { method: "PATCH", data });

/** `warning` comes back on deactivation when the person still has open work to reassign. */
export const setFieldStaffStatus = (id: number, is_active: boolean) =>
  apiFetch<FieldStaff & { warning?: string }>(`/field-staff/${id}/status`, { method: "PUT", data: { is_active } });

export const resetFieldStaffPassword = (id: number, new_password: string) =>
  apiFetch<{ message: string }>(`/field-staff/${id}/password`, {
    method: "PUT",
    data: { new_password },
  });

/** The manager sets a field-staff member's picture, already shrunk by the browser. */
export const uploadFieldStaffPhoto = (id: number, picture: Blob) =>
  apiFetch<{ id: number; photo_url: string | null }>(`/field-staff/${id}/photo`, {
    method: "POST",
    data: picture,
    headers: { "Content-Type": "application/octet-stream" },
  });

export const removeFieldStaffPhoto = (id: number) =>
  apiFetch<{ id: number; photo_url: string | null }>(`/field-staff/${id}/photo`, { method: "DELETE" });

/** Delete permanently, keeping history. Refused while they still have open work. */
export const deleteFieldStaff = (id: number) =>
  apiFetch<{ message: string }>(`/field-staff/${id}`, { method: "DELETE" });

// --- Masters ---------------------------------------------------------------

export const fetchAreas = () => apiFetch<{ areas: Area[] }>("/masters/areas");
export const createArea = (data: Partial<Area>) =>
  apiFetch<Area>("/masters/areas", { method: "POST", data });
export const updateArea = (id: number, data: Partial<Area>) =>
  apiFetch<Area>(`/masters/areas/${id}`, { method: "PATCH", data });

export const fetchVehicles = () => apiFetch<{ vehicles: Vehicle[] }>("/masters/vehicles");
export const createVehicle = (data: VehicleInput) =>
  apiFetch<Vehicle>("/masters/vehicles", { method: "POST", data });
export const updateVehicle = (id: number, data: VehicleInput) =>
  apiFetch<Vehicle>(`/masters/vehicles/${id}`, { method: "PATCH", data });

export const fetchCsmCodes = () => apiFetch<{ codes: CsmCode[] }>("/masters/csm-codes");
export const createCsmCode = (data: Partial<CsmCode>) =>
  apiFetch<CsmCode>("/masters/csm-codes", { method: "POST", data });
export const updateCsmCode = (id: number, data: Partial<CsmCode>) =>
  apiFetch<CsmCode>(`/masters/csm-codes/${id}`, { method: "PATCH", data });

/** The API answers validation failures as { message, errors: ["field: problem"] }. */
export function apiErrorMessage(err: any, fallback: string): string {
  return friendlyError(err, fallback);
}

// --- Work jobs -------------------------------------------------------------

export type WorkJobStatus = "ASSIGNED" | "STARTED" | "COMPLETED" | "HOLD" | "CANCELLED";
export type FieldJobFlag = "HOLD" | "CANCELLED" | "REJECTED";
export const FIELD_FLAG_LABEL: Record<FieldJobFlag, string> = { HOLD: "Hold", CANCELLED: "Cancel", REJECTED: "Rejected" };

export const JOB_STATUS_LABELS: Record<WorkJobStatus, string> = {
  ASSIGNED: "Assigned",
  STARTED: "Started",
  COMPLETED: "Completed",
  HOLD: "On hold",
  CANCELLED: "Cancelled",
};

/** Mirrors STATUS_TRANSITIONS in the API (utils/work-allocation.ts). */
export const JOB_STATUS_NEXT: Record<WorkJobStatus, WorkJobStatus[]> = {
  ASSIGNED: ["STARTED", "HOLD", "CANCELLED"],
  STARTED: ["COMPLETED", "HOLD", "CANCELLED"],
  HOLD: ["ASSIGNED", "STARTED", "CANCELLED"],
  COMPLETED: ["STARTED"],
  CANCELLED: [],
};

export const JOB_EDITABLE: WorkJobStatus[] = ["ASSIGNED", "STARTED", "HOLD"];

export interface JobStore {
  id: number;
  s_no: number;
  store_name: string;
  location: string | null;
  /** From the order picker: printing is done, so a team can go (owner, 2026-12-12). */
  ready?: boolean;
  installed?: boolean;
  /** Direct install: no printing, so it is ready at once (2026-12-13). */
  no_printing?: boolean;
  /** From the order picker: lines made again still to be fitted on a store already installed. */
  again?: number;
}

/** The stores of an order a team can go to now: printed and not installed yet. */
export const printedStoreIds = (order: { stores: JobStore[] }) =>
  order.stores.filter((s) => s.ready !== false && !s.installed).map((s) => s.id);

/**
 * The stores a new job on this order starts with: the only store, or, when not every store is
 * printed, the printed ones (a team can go nowhere else yet). Otherwise none: the whole order.
 */
export function firstStores(o: { ready?: boolean; stores: JobStore[] }): number[] {
  if (o.stores.length === 1) return [o.stores[0].id];
  return o.ready === false ? printedStoreIds(o) : [];
}

/**
 * A warning when these stores are still printing, or null. A team may be booked before printing
 * ends (owner, 2026-12-20; refused from 2026-12-12), but installation waits for it. No stores
 * picked means the whole order.
 */
export function printingBlock(order: { ready?: boolean; stores: JobStore[] } | null, storeIds: number[]): string | null {
  if (!order) return null;
  if (storeIds.length) {
    const waiting = order.stores.filter((s) => storeIds.includes(s.id) && s.ready === false);
    return waiting.length
      ? `Still printing at ${waiting.map((s) => s.store_name).join(", ")}. You can book the team now; installation waits for printing.`
      : null;
  }
  if (order.ready !== false) return null;
  return printedStoreIds(order).length
    ? "Some stores are still printing. You can book the team now; installation waits for printing."
    : "This order is still printing. You can book the team now; installation waits for printing.";
}
interface CodeRef {
  id: number;
  code: string;
  kind: CsmCodeKind;
  label: string | null;
  user: { id: number; name: string } | null;
}

/** An outside vendor doing a job, picked as "Others" in place of a paster. They have no login. */
export interface SubVendor {
  name: string;
  phone: string;
}

export interface WorkJob {
  id: number;
  status: WorkJobStatus;
  start_date: string;
  end_date: string;
  days: number;
  work_details: string | null;
  locality: AreaLocality | null;
  route: string | null;
  extra_tag: string | null;
  instructions: string | null;
  allow_double_booking: boolean;
  label: string;
  /** Set on a custom job: the store or place it is for. It has no order. */
  custom_name: string | null;
  /** Null until the job is linked to an order. */
  order: {
    id: number;
    order_no: string;
    client_name: string;
    status: string;
    created_by: number | null;
    creator_name: string | null;
    /** Entries in the order's shared notes thread. */
    notes_count?: number;
  } | null;
  area: { id: number; name: string; locality: AreaLocality } | null;
  csm: { id: number; name: string } | null;
  csm_code: CodeRef | null;
  csm2_code: CodeRef | null;
  creator: { id: number; name: string } | null;
  members: { user_id: number; name: string; phone: string | null; slot_role: FieldRole }[];
  sub_vendor: SubVendor | null;
  stores: JobStore[];
  /** Sent only to a CSM: the job is his (Q10), so he may update its work details and order. */
  mine?: boolean;
  started_at: string | null;
  started_by: { id: number; name: string } | null;
  completed_at: string | null;
  completed_by: { id: number; name: string } | null;
  completion_note: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  /** A team member asked to hold, cancel or reject; the job is on hold until the OM decides. */
  field_flag?: FieldJobFlag | null;
  field_flag_reason?: string | null;
  field_flag_at?: string | null;
  /** The CSM sent the team back to this job after it was completed. */
  sent_back_reason?: string | null;
  sent_back_at?: string | null;
  sent_back_count?: number;
  /** Route Plan (D19): the trip this job is a stop on, and its place in the visit order. */
  route_plan_id?: number | null;
  route_seq?: number | null;
  created_at: string;
  updated_at: string;
}

export interface JobConflict {
  user_id: number;
  name: string;
  job_id: number;
  /** A job goes by its order's number, once it has one. */
  order_no: string | null;
  custom_name: string | null;
  work_details: string | null;
  start_date: string;
  end_date: string;
}

export interface WorkJobInput {
  order_id: number | null;
  /** Makes it a custom job: no order, no CSM, the area is a must. */
  custom_name?: string | null;
  store_ids: number[];
  start_date: string;
  end_date?: string;
  csm_user_id: number | null;
  csm2_code_id?: number | null;
  work_details: string | null;
  locality: AreaLocality | null;
  /** Picked from the active areas; the API refuses a name not in the Master Library. */
  area_name: string | null;
  route?: string | null;
  extra_tag?: string | null;
  instructions?: string | null;
  allow_double_booking: boolean;
  member_ids: number[];
  member_roles?: Record<number, FieldRole>;
  sub_vendor_name?: string | null;
  sub_vendor_phone?: string | null;
}

export interface OrderOption {
  id: number;
  order_no: string;
  client_name: string;
  status: string;
  created_by: number | null;
  creator_name: string | null;
  stores: JobStore[];
  /** Every store still to install is printed, so a job may cover the whole order. */
  ready?: boolean;
  csm_code: { id: number; code: string } | null;
  /** The listed area one of its store locations names, or null when none matches. */
  area?: { name: string; locality: AreaLocality; district: string | null } | null;
}

export interface StaffBrief {
  id: number;
  name: string;
  role: FieldRole;
  phone: string | null;
  emp_code: string | null;
}
type JobRef = { job_id: number; order_no: string | null; custom_name?: string | null; label: string };

export interface DailyBoard {
  date: string;
  counts: {
    jobs: number;
    free_pasters: number;
    free_helpers: number;
    free_drivers: number;
    busy: number;
    double_booked: number;
    on_leave: number;
  };
  free: Record<FieldRole, StaffBrief[]>;
  busy: (StaffBrief & { jobs: JobRef[]; leave: LeaveRef | null })[];
  /** Everyone on leave that day; those with jobs too were booked before the leave. */
  on_leave: (StaffBrief & { jobs: JobRef[]; leave: LeaveRef })[];
  jobs: WorkJob[];
}

type LeaveRef = { id: number; from_date: string; to_date: string; reason: string | null };

export interface WeeklyGrid {
  from: string;
  to: string;
  dates: string[];
  /** Field staff get only their own row. */
  rows: (StaffBrief & { days: (JobRef & { status: WorkJobStatus })[][]; leave: boolean[] })[];
  /** Free people per day by role; empty for field staff. */
  free: Record<FieldRole, number>[];
  /** What a cell's box shows, by job id. */
  jobs: Record<number, GridJob>;
}

export interface GridJob {
  order_no: string | null;
  custom_name: string | null;
  client_name: string | null;
  csm: string | null;
  /** The team by role, any number of each. Empty for field staff, who see only their own work. */
  pasters: string[];
  helpers: string[];
  drivers: string[];
  place: string | null;
  locality: AreaLocality | null;
  work_details: string | null;
  start_date: string;
  end_date: string;
  days: number;
  status: WorkJobStatus;
  /** CSM grid only: the job is his. */
  mine?: boolean;
}

export interface MyJob extends Omit<WorkJob, "order" | "csm" | "stores"> {
  /** Photos the CSM asked them to take again (2026-12-30). */
  photo_retakes?: number;
  order: { id: number; order_no: string; client_name: string; notes_count?: number } | null;
  csm: { id: number; name: string; phone: string | null } | null;
  /** With the place and manager from the order's linked Recce, when there is one (2026-12-27). */
  stores: MyJobStore[];
}

export interface MyJobStore extends JobStore {
  address: string | null;
  lat: number | null;
  lng: number | null;
  manager_name: string | null;
  manager_phone: string | null;
}

/** A job and what its order asks for. Rates and amounts are not sent. */
export interface JobDetails {
  job: WorkJob;
  order_stores: {
    id: number;
    s_no: number;
    store_name: string;
    location: string | null;
    items: {
      id: number;
      s_no: number;
      media: string;
      width_inches: number;
      height_inches: number;
      qty: number;
      total_sft: number;
    }[];
  }[];
}

export type JobFilters = Partial<
  Record<
    | "from"
    | "to"
    | "status"
    | "user_id"
    | "area_id"
    | "csm_code_id"
    | "locality"
    | "area"
    | "order_id"
    | "q",
    string
  >
>;

const qs = (params: Record<string, string | undefined>) => {
  const s = new URLSearchParams(
    Object.entries(params).filter(([, v]) => v) as [string, string][],
  ).toString();
  return s ? `?${s}` : "";
};

export const fetchWorkJobs = (filters: JobFilters) =>
  apiFetch<{ from: string; to: string; jobs: WorkJob[] }>(`/work-jobs${qs(filters)}`);
export const fetchWorkJob = (id: number) => apiFetch<WorkJob>(`/work-jobs/${id}`);
export const createWorkJob = (data: WorkJobInput) =>
  apiFetch<WorkJob>("/work-jobs", { method: "POST", data });
export const updateWorkJob = (id: number, data: WorkJobInput) =>
  apiFetch<WorkJob>(`/work-jobs/${id}`, { method: "PUT", data });

/** A job no order names (owner, 2026-12-27), asked for by field staff and approved by a manager. */
export interface CustomJobRequest {
  id: number;
  /** Rejected to be corrected and sent again. */
  sent_back?: boolean;
  name: string;
  area: { id: number; name: string; locality: AreaLocality };
  work_details: string | null;
  work_date: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  decided_at: string | null;
  decider: { id: number; name: string } | null;
  reject_reason: string | null;
  work_job_id: number | null;
  user: { id: number; name: string; role: FieldRole; phone: string | null };
  created_at: string;
}
export const fetchCustomJobs = () => apiFetch<{ waiting: CustomJobRequest[]; decided: CustomJobRequest[] }>("/custom-jobs");
/** As asked, or with the job form's own values. */
export const approveCustomJob = (id: number, data?: WorkJobInput) => apiFetch<WorkJob>(`/custom-jobs/${id}/approve`, { method: "POST", data: data ?? {} });
export const rejectCustomJob = (id: number, reason: string, send_back = false) => apiFetch<CustomJobRequest>(`/custom-jobs/${id}/reject`, { method: "POST", data: { reason, send_back } });
export const fetchMyCustomJobs = () => apiFetch<{ requests: CustomJobRequest[] }>("/my/custom-jobs");
export const fetchMyAreas = () => apiFetch<{ areas: string[] }>("/my/areas");
export const requestCustomJob = (data: { name: string; area_name: string; work_details: string | null; work_date: string; return_id?: number }) =>
  apiFetch<CustomJobRequest>("/my/custom-jobs", { method: "POST", data });

export const setWorkJobStatus = (id: number, status: WorkJobStatus, reason?: string) =>
  apiFetch<WorkJob>(`/work-jobs/${id}/status`, { method: "PUT", data: { status, reason } });
export const fetchOrderOptions = (q: string) =>
  apiFetch<{ orders: OrderOption[] }>(`/work-jobs/order-options${qs({ q })}`);
export const fetchDailyBoard = (date?: string) =>
  apiFetch<DailyBoard>(`/work-jobs/board${qs({ date })}`);
export const fetchWeeklyGrid = (from?: string, days = 7) =>
  apiFetch<WeeklyGrid>(`/work-jobs/grid${qs({ from, days: String(days) })}`);
/** A CSM to pick. `branch_code` is set for one outside the main branch. */
export interface CsmOption {
  id: number;
  name: string;
  branch_id: number;
  branch_code: string | null;
}
export const csmLabel = (c: { name: string; branch_code?: string | null }) => (c.branch_code ? `${c.name} (${c.branch_code})` : c.name);
export const fetchCsmOptions = () =>
  apiFetch<{ csms: CsmOption[] }>("/work-jobs/csm-options");
export const fetchJobDetails = (id: number) => apiFetch<JobDetails>(`/work-jobs/${id}/details`);
/** A CSM's own jobs: the ones they are the CSM for. */
export const fetchCsmJobs = () => apiFetch<{ jobs: WorkJob[] }>("/csm-jobs");
/** A CSM starts and completes a sub vendor's job: the vendor has no login. */
export const setVendorJobStatus = (id: number, status: "STARTED" | "COMPLETED") =>
  apiFetch<WorkJob>(`/csm-jobs/${id}/status`, { method: "PUT", data: { status } });
/** A CSM reads every job on the grid and board; `mine` marks the ones he may update. */
export const fetchCsmWeeklyGrid = (from?: string, days = 7) =>
  apiFetch<WeeklyGrid>(`/csm-jobs/grid${qs({ from, days: String(days) })}`);
export const fetchCsmDailyBoard = (date?: string) =>
  apiFetch<DailyBoard>(`/csm-jobs/board${qs({ date })}`);
export const fetchCsmJobDetails = (id: number) =>
  apiFetch<JobDetails>(`/csm-jobs/${id}/details`);
export const fetchCsmOrderOptions = (q: string) =>
  apiFetch<{ orders: { id: number; order_no: string; client_name: string }[] }>(
    `/csm-jobs/order-options${qs({ q })}`,
  );
export const updateCsmJob = (id: number, data: { work_details?: string | null; order_id?: number }) =>
  apiFetch<WorkJob>(`/csm-jobs/${id}`, { method: "PATCH", data });
export const fetchMyJobs = () => apiFetch<{ today: string; jobs: MyJob[] }>("/my/work-jobs");
/** Every job this person has completed, the newest first. */
export const fetchMyCompletedJobs = () => apiFetch<{ today: string; jobs: MyJob[] }>("/my/work-jobs?done=1");
/** Field staff: their own row of the Weekly Grid, with no one else's name. */
export const fetchMyWeeklyGrid = (from?: string, days = 7) =>
  apiFetch<WeeklyGrid>(`/my/work-jobs/grid${qs({ from, days: String(days) })}`);
/** Field staff: mark their own job started, or completed with an optional note. */
export const setMyJobStatus = (id: number, status: "STARTED" | "COMPLETED" | FieldJobFlag, note?: string) =>
  apiFetch<WorkJob>(`/my/work-jobs/${id}/status`, { method: "PUT", data: { status, note } });
/** Send the team back to a completed job: the CSM on his own jobs, or a manager on any. */
export const sendBackJob = (id: number, data: { reason: string; date?: string }, asCsm: boolean) =>
  apiFetch<WorkJob>(`/${asCsm ? "csm-jobs" : "work-jobs"}/${id}/send-back`, { method: "POST", data });

/** Today in India as YYYY-MM-DD, matching the API's todayIST(). */
export function todayIST(): string {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Where a job is, in words: its area, else Hyderabad or Non-local, else null. */
export function jobPlace(job: Pick<WorkJob, "area" | "locality">): string | null {
  if (job.area) return job.area.name;
  return job.locality ? PLACE_LABELS[job.locality] : null;
}

export const PLACE_LABELS: Record<AreaLocality, string> = {
  LOCAL: "Base City",
  NON_LOCAL: "Out of Base City",
};

/** "21 Oct" or "21 – 23 Oct" for a job's dates; the year is added outside the current year. */
export function formatJobDates(start: string, end: string): string {
  const thisYear = todayIST().slice(0, 4);
  const fmt = (d: string, month = true) =>
    new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", {
      day: "numeric",
      month: month ? "short" : undefined,
      year: month && d.slice(0, 4) !== thisYear ? "numeric" : undefined,
      timeZone: "UTC",
    });
  if (start === end) return fmt(start);
  return start.slice(0, 7) === end.slice(0, 7)
    ? `${fmt(start, false)} – ${fmt(end)}`
    : `${fmt(start)} – ${fmt(end)}`;
}

// --- Leave -----------------------------------------------------------------

export type LeaveStatus = "PENDING" | "APPROVED" | "REJECTED";
/** Approved leave is UPCOMING / CURRENT / PAST; otherwise PENDING, REJECTED or CANCELLED. */
export type LeaveState = "PENDING" | "REJECTED" | "UPCOMING" | "CURRENT" | "PAST" | "CANCELLED";

export interface LeaveRecord {
  id: number;
  /** Rejected to be corrected and sent again. */
  sent_back?: boolean;
  user: {
    id: number;
    name: string;
    role: FieldRole;
    phone: string | null;
    emp_code: string | null;
  };
  from_date: string;
  to_date: string;
  days: number;
  reason: string | null;
  status: LeaveStatus;
  state: LeaveState;
  /** Asked for by the person themself, not recorded by a manager. */
  requested: boolean;
  creator: { id: number; name: string } | null;
  created_at: string;
  decider: { id: number; name: string } | null;
  decided_at: string | null;
  reject_reason: string | null;
  cancelled_at: string | null;
  canceller: { id: number; name: string } | null;
  cancel_reason: string | null;
}

export interface LeaveInput {
  user_id: number;
  from_date: string;
  to_date?: string | null;
  reason?: string | null;
  acknowledge_jobs?: boolean;
}

/** A job the person is already on, returned when leave would overlap it. */
export interface LeaveJobClash {
  job_id: number;
  order_no: string | null;
  work_details: string | null;
  status: WorkJobStatus;
  start_date: string;
  end_date: string;
}

export interface LeaveClash {
  user_id: number;
  name: string;
  leave_id: number;
  from_date: string;
  to_date: string;
  reason: string | null;
}

export const fetchLeave = (filters: {
  from?: string;
  to?: string;
  user_id?: string;
  status?: LeaveStatus;
  include_cancelled?: boolean;
}) =>
  apiFetch<{ from: string; to: string; leave: LeaveRecord[] }>(
    `/leave${qs({ from: filters.from, to: filters.to, user_id: filters.user_id, status: filters.status, include_cancelled: filters.include_cancelled ? "1" : undefined })}`,
  );
export const decideLeave = (
  id: number,
  data: { status: "APPROVED" | "REJECTED"; reason?: string; acknowledge_jobs?: boolean; send_back?: boolean },
) => apiFetch<LeaveRecord>(`/leave/${id}/decision`, { method: "PUT", data });
export const createLeave = (data: LeaveInput) =>
  apiFetch<LeaveRecord>("/leave", { method: "POST", data });
export const updateLeave = (id: number, data: LeaveInput) =>
  apiFetch<LeaveRecord>(`/leave/${id}`, { method: "PUT", data });
export const cancelLeave = (id: number, reason: string) =>
  apiFetch<LeaveRecord>(`/leave/${id}/cancel`, { method: "PUT", data: { reason } });
export const fetchMyLeave = () =>
  apiFetch<{
    today: string;
    leave: Pick<
      LeaveRecord,
      "id" | "from_date" | "to_date" | "days" | "reason" | "status" | "state" | "reject_reason" | "sent_back"
    >[];
  }>("/my/leave");
export const requestMyLeave = (data: { from_date: string; to_date?: string | null; reason: string; return_id?: number }) =>
  apiFetch<LeaveRecord>("/my/leave", { method: "POST", data });
export const withdrawMyLeave = (id: number) =>
  apiFetch<LeaveRecord>(`/my/leave/${id}/withdraw`, { method: "PUT" });

// --- Overtime --------------------------------------------------------------

export type OvertimeStatus = "PENDING" | "APPROVED" | "REJECTED";

export const OT_STATUS_LABELS: Record<OvertimeStatus, string> = {
  PENDING: "Pending",
  APPROVED: "Approved",
  REJECTED: "Rejected",
};

export interface OvertimeEntry {
  id: number;
  /** Rejected to be corrected and sent again. */
  sent_back?: boolean;
  /** Someone without a CRM account has no id and no role, only the job in the office's list. */
  user: { id: number | null; name: string; role: UserRole | null; emp_code: string | null; job: string | null };
  /** Worked out from the office machine after the day was over. */
  from_punches: boolean;
  work_date: string;
  start_time: string;
  end_time: string;
  minutes: number;
  hours: number;
  duration: string;
  past_midnight: boolean;
  work_job: { id: number; work_details: string | null; order: { order_no: string } | null } | null;
  csm_code: { id: number; code: string } | null;
  remarks: string | null;
  /** The real login and logout. Null on an entry a manager typed in before 2026-12-27. */
  login:
    | (Pick<AttendanceEntry, "id" | "status" | "in_at" | "in_lat" | "in_lng" | "in_address" | "in_details" | "in_photo" | "out_at" | "out_lat" | "out_lng" | "out_address" | "out_details" | "out_photo" | "out_corrected"> & {
        day_off: boolean;
        /** The phone sent its location during it. */
        tracked: boolean;
      })
    | null;
  missed_logout: boolean;
  editor: { id: number; name: string } | null;
  edited_at: string | null;
  edit_reason: string | null;
  status: OvertimeStatus;
  creator: { id: number; name: string } | null;
  decider: { id: number; name: string } | null;
  decided_at: string | null;
  reject_reason: string | null;
  created_at: string;
}

export interface MyOvertimeEntry {
  id: number;
  /** Rejected to be corrected and sent again. */
  sent_back?: boolean;
  work_date: string;
  start_time: string;
  end_time: string;
  minutes: number;
  duration: string;
  past_midnight: boolean;
  order_no: string | null;
  remarks: string | null;
  status: OvertimeStatus;
  reject_reason: string | null;
  missed_logout: boolean;
  edit_reason: string | null;
}

export const fetchOvertime = (filters: {
  from?: string;
  to?: string;
  user_id?: string;
  status?: string;
}) =>
  apiFetch<{
    from: string;
    to: string;
    totals: { entries: number; pending: number; approved_minutes: number; pending_minutes: number };
    entries: OvertimeEntry[];
  }>(`/overtime${qs(filters)}`);
/** The real logout of a missed one, or (Admin) the hours that count. */
export const editOvertime = (id: number, data: { out_at?: string; minutes?: number; reason: string }) =>
  apiFetch<OvertimeEntry>(`/overtime/${id}`, { method: "PUT", data });
export const decideOvertime = (ids: number[], status: "APPROVED" | "REJECTED", reason?: string, send_back = false) =>
  apiFetch<{ entries: OvertimeEntry[] }>("/overtime/decision", {
    method: "PUT",
    data: { ids, status, reason, send_back },
  });
export const fetchMyOvertime = () =>
  apiFetch<{
    month: string;
    month_approved_minutes: number;
    month_pending_minutes: number;
    entries: MyOvertimeEntry[];
  }>("/my/overtime");

/** 390 → "6h 30m". */
export function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const mm = minutes % 60;
  return mm ? `${h}h ${mm}m` : `${h}h`;
}
