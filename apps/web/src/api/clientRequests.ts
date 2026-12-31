import { apiClient, apiFetch } from "./client";
import type { QuotationStatus } from "./quotations";

/**
 * What clients send from their own login (owner, 2026-12-27): requests go to their CSM, complaints
 * to the Super Admin alone. Each side has its own address and its own view of the same record.
 */

export type TicketType = "request" | "complaint";
export type TicketKind = "RECCE" | "ESTIMATION" | "REPAIR" | "BRANDING" | "NEW_SIGNAGE" | "COMPLAINT";
export type TicketStatus = "OPEN" | "IN_PROGRESS" | "RESOLVED" | "DECLINED" | "CANCELLED";
export type TicketSide = "mine" | "office";
export const MAX_TICKET_PHOTOS = 5;

const ROOT: Record<TicketSide, string> = { mine: "/client-portal/requests", office: "/client-requests" };

export interface TicketRow {
  id: number;
  ticket_no: string;
  kind: TicketKind;
  kind_label: string;
  complaint_label: string | null;
  status: TicketStatus;
  store_name: string | null;
  area_name: string | null;
  description: string;
  order_no: string | null;
  chargeable: boolean | null;
  created_at: string;
  closed_at: string | null;
}
export interface OfficeRow extends TicketRow {
  client: { id: number; name: string };
  csm: string | null;
  late: boolean;
  decline_asked: boolean;
}

interface TicketBase {
  id: number;
  ticket_no: string;
  kind: TicketKind;
  kind_label: string;
  complaint_label: string | null;
  status: TicketStatus;
  order: { id: number; order_no: string } | null;
  store_name: string | null;
  area_name: string | null;
  address: string | null;
  /** The map point the client shared. */
  lat: number | null;
  lng: number | null;
  contact_name: string | null;
  contact_phone: string | null;
  description: string;
  /** Repairs only, once accepted. */
  chargeable: boolean | null;
  created_at: string;
  closed_at: string | null;
  close_note: string | null;
  photos: number[];
  orders: { id: number; order_no: string; stage: string }[];
  messages: { id: number; mine: boolean; author: string; body: string; at: string }[];
}
export interface MyTicket extends TicketBase {
  history: { id: number; text: string; at: string }[];
  visits: { id: number; store_name: string; done: boolean }[];
  quotations: { id: number; quote_no: string; revision: number }[];
  can: Record<"message" | "add_photo" | "cancel" | "reopen", boolean>;
}
export interface OfficeTicket extends TicketBase {
  client: { id: number; name: string };
  sent_by: { name: string; phone: string | null };
  csms: string[];
  late: boolean;
  limit_hours: number;
  decline_ask: { at: string; reason: string } | null;
  history: { id: number; text: string; at: string; by: string | null; for_client: boolean }[];
  recces: { id: number; recce_no: string | null; status: "DRAFT" | "SUBMITTED"; store_name: string; by: string }[];
  quotations: { id: number; quote_no: string; revision: number; status: QuotationStatus }[];
  can: Record<"message" | "edit" | "accept" | "resolve" | "ask_decline" | "decline" | "keep" | "assign" | "recce" | "quote" | "order", boolean>;
}

export interface TicketFilters {
  type: TicketType;
  state: "open" | "closed" | "all";
  q: string;
  page: number;
}
interface Page<T> {
  total: number;
  page: number;
  pages: number;
  tickets: T[];
}
export const fetchMyTickets = (f: TicketFilters) => apiFetch<Page<TicketRow>>(ROOT.mine, { params: f });
export const fetchOfficeTickets = (f: TicketFilters) => apiFetch<Page<OfficeRow>>(ROOT.office, { params: f });
export const fetchMyTicket = (id: number) => apiFetch<MyTicket>(`${ROOT.mine}/${id}`);
export const fetchOfficeTicket = (id: number) => apiFetch<OfficeTicket>(`${ROOT.office}/${id}`);
export const fetchTicketCounts = () => apiFetch<{ requests: number; complaints: number }>(`${ROOT.office}/counts`);
export const ticketPhotoUrl = (side: TicketSide, id: number, photoId: number) => `${apiClient.defaults.baseURL ?? "/api"}${ROOT[side]}/${id}/photos/${photoId}`;

export interface MyTicketOptions {
  orders: { id: number; order_no: string; date: string; stores: { store_name: string; location: string }[] }[];
  /** The areas in Locations. */
  areas: string[];
  complaint_types: { value: string; label: string }[];
}
export const fetchMyTicketOptions = () => apiFetch<MyTicketOptions>(`${ROOT.mine}/options`);
export interface OfficeTicketOptions {
  csms: { id: number; name: string }[];
  areas: string[];
  surveyors: { id: number; name: string; username: string }[];
}
export const fetchOfficeTicketOptions = () => apiFetch<OfficeTicketOptions>(`${ROOT.office}/options`);

export interface NewTicket {
  kind: TicketKind;
  complaint_type?: string;
  order_id: number | null;
  store_name: string;
  area_name?: string;
  address: string;
  lat?: number | null;
  lng?: number | null;
  contact_name: string;
  contact_phone: string;
  description: string;
}
export const createTicket = (data: NewTicket) => apiFetch<MyTicket>(ROOT.mine, { method: "POST", data });
export const addTicketPhoto = (id: number, jpeg: Blob) =>
  apiClient.post<MyTicket>(`${ROOT.mine}/${id}/photos`, jpeg, { headers: { "Content-Type": "image/jpeg" } }).then((r) => r.data);
export const myTicketStep = (id: number, step: "messages" | "cancel" | "reopen", data: object = {}) => apiFetch<MyTicket>(`${ROOT.mine}/${id}/${step}`, { method: "POST", data });

export type OfficeStep = "messages" | "edit" | "accept" | "resolve" | "ask-decline" | "decline" | "keep" | "assign" | "recce";
export const officeTicketStep = (id: number, step: OfficeStep, data: object = {}) => apiFetch<OfficeTicket>(`${ROOT.office}/${id}/${step}`, { method: "POST", data });

export interface TicketLimits {
  request_hours: number;
  complaint_hours: number;
}
export const fetchTicketLimits = () => apiFetch<TicketLimits>(`${ROOT.office}/settings`);
export const saveTicketLimits = (data: TicketLimits) => apiFetch<TicketLimits>(`${ROOT.office}/settings`, { method: "PUT", data });
