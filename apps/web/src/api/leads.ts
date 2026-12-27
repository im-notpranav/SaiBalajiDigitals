import { apiFetch } from "./client";
import type { QuotationStatus } from "./quotations";

/**
 * Leads (owner, 2026-12-27). A Telecaller adds an enquiry and gives it to a CSM, who follows it
 * up, sends a Recce or a quotation and makes the order. Numbered SBDL0001.
 */

export type LeadStatus = "NEW" | "ASSIGNED" | "FOLLOW_UP" | "RECCE" | "QUOTED" | "CONVERTED" | "LOST";
export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  NEW: "Not assigned",
  ASSIGNED: "Assigned",
  FOLLOW_UP: "Following up",
  RECCE: "Recce",
  QUOTED: "Quotation sent",
  CONVERTED: "Converted",
  LOST: "Lost",
};

export type FollowUpMethod = "CALL" | "WHATSAPP" | "VISIT" | "EMAIL";
export const METHOD_LABELS: Record<FollowUpMethod, string> = { CALL: "Call", WHATSAPP: "WhatsApp", VISIT: "Visit", EMAIL: "Email" };

export interface LeadDetails {
  company_name: string;
  contact_name: string;
  mobile: string;
  email: string | null;
  area_name: string;
  source: string;
  requirements: string;
  remarks: string | null;
}

interface Person {
  id: number;
  name: string;
}

export interface LeadRow extends LeadDetails {
  id: number;
  lead_no: string;
  status: LeadStatus;
  creator: Person;
  csm: Person | null;
  created_at: string;
  round: number;
  follow_ups: number;
  next_follow_up: string | null;
  follow_up_due: boolean;
  order_no: string | null;
  closed_at: string | null;
  lost_reason: string | null;
  lost_remark: string | null;
  age_hours: number | null;
  /** The stages it is past the limit in now. */
  late: string[];
}

export interface LeadStage {
  key: "assign" | "follow_up" | "proposal" | "order";
  label: string;
  state: "waiting" | "running" | "done" | "skipped";
  started_at: string | null;
  ended_at: string | null;
  hours: number | null;
  limit_hours: number;
  late: boolean;
}

export interface Lead extends LeadRow {
  assigned_by: string | null;
  assigned_at: string | null;
  order_id: number | null;
  stages: LeadStage[];
  history: { id: number; kind: string; text: string; by: string | null; at: string }[];
  follow_up_list: { id: number; seq: number; round: number; method: FollowUpMethod; notes: string; next_date: string; by: string | null; at: string }[];
  messages: { id: number; author_id: number | null; author_name: string; author_role: string; body: string; at: string }[];
  /** No amount for a Telecaller. */
  quotations: { id: number; quote_no: string; revision: number; status: QuotationStatus; sent_at: string | null; grand_total?: number }[];
  recces: { id: number; recce_no: string | null; status: "DRAFT" | "SUBMITTED"; store_name: string; by: string; submitted_at: string | null }[];
  can: Record<"edit" | "assign" | "follow_up" | "recce" | "quote" | "order" | "lose" | "reopen" | "message", boolean>;
}

export interface LeadLimits {
  assign_hours: number;
  follow_up_hours: number;
  proposal_days: number;
  order_days: number;
}

export interface LeadOptions {
  sources: string[];
  limits: LeadLimits;
  csms: Person[];
  areas: string[];
  lost_reasons: { value: string; label: string }[];
  surveyors: (Person & { username: string })[];
}

interface Tally {
  total: number;
  open: number;
  late: number;
  converted: number;
  lost: number;
}
export interface LeadSummary {
  total: number;
  by_status: Record<LeadStatus, number>;
  late: number;
  follow_ups_due: number;
  stages: { key: LeadStage["key"]; label: string; average_hours: number | null; done: number; done_late: number; limit_hours: number }[];
  csms: (Person & Tally)[];
  sources: ({ source: string } & Tally)[];
}

export interface LeadFilters {
  q?: string;
  status?: LeadStatus | "OPEN" | "";
  csm?: number;
  source?: string;
  late?: "1";
  due?: "1";
  page?: number;
}

export interface MobileMatch {
  kind: "client" | "lead";
  lead_no: string | null;
  company_name: string;
  csm: string | null;
  status: LeadStatus | null;
}

export const fetchLeads = (f: LeadFilters) =>
  apiFetch<{ total: number; page: number; page_size: number; leads: LeadRow[] }>("/leads", {
    params: Object.fromEntries(Object.entries(f).filter(([, v]) => v !== "" && v != null)),
  });
export const fetchLead = (id: number) => apiFetch<Lead>(`/leads/${id}`);
export const fetchLeadSummary = () => apiFetch<LeadSummary>("/leads/summary");
export const fetchLeadOptions = () => apiFetch<LeadOptions>("/leads/options");
export const checkLeadMobile = (mobile: string, except?: number) =>
  apiFetch<{ matches: MobileMatch[] }>("/leads/check-mobile", { params: { mobile, ...(except ? { except } : {}) } });

const post = (path: string, data: unknown) => apiFetch<Lead>(`/leads${path}`, { method: "POST", data });
export const createLead = (body: LeadDetails & { csm_user_id: number | null }) => post("", body);
export const updateLead = (id: number, body: LeadDetails) => apiFetch<Lead>(`/leads/${id}`, { method: "PUT", data: body });
export const assignLead = (id: number, csm_user_id: number) => post(`/${id}/assign`, { csm_user_id });
export const addLeadFollowUp = (id: number, body: { method: FollowUpMethod; notes: string; next_date: string }) => post(`/${id}/follow-ups`, body);
export interface LeadRecceInput {
  paster_id: number;
  store_name: string;
  area_name: string;
  address: string;
  manager_name: string;
  manager_phone: string;
  notes: string;
}
export const requestLeadRecce = (id: number, body: LeadRecceInput) => post(`/${id}/recce`, body);
export const loseLead = (id: number, body: { reason: string; remark: string }) => post(`/${id}/lost`, body);
export const reopenLead = (id: number, body: { reason: string; csm_user_id: number | null }) => post(`/${id}/reopen`, body);
export const sendLeadMessage = (id: number, body: string) => post(`/${id}/messages`, { body });

export interface LeadSettings {
  limits: LeadLimits;
  sources: string[];
}
export const fetchLeadSettings = () => apiFetch<LeadSettings>("/leads/settings");
export const saveLeadSettings = (body: Partial<LeadSettings>) => apiFetch<LeadSettings>("/leads/settings", { method: "PUT", data: body });
