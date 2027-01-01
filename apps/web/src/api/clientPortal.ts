import { apiDownload, apiFetch } from "./client";

/** The client portal (2026-12-16): a CLIENT login's own orders, without rates; with the order's value since 2026-12-31. */
export interface ClientLine {
  id: number;
  s_no: number;
  media: string;
  po_number: string | null;
  width_in: number;
  height_in: number;
  qty: number;
  total_sft: number;
  stage: string;
}
export interface ClientPhoto {
  id: number;
  kind: "BEFORE" | "AFTER";
}
export interface ClientStore {
  id: number;
  s_no: number;
  store_name: string;
  location: string;
  po_number: string | null;
  installed_at: string | null;
  /** Photos our team took here, once checked. */
  photos: ClientPhoto[];
  items: ClientLine[];
}
export interface ClientOrder {
  id: number;
  order_no: string;
  date: string;
  po_number: string | null;
  /** What the work is, in the CSM's words. */
  work_details: string | null;
  stage: string;
  store_count: number;
  stores_installed: number;
  line_count: number;
  total_sft: number;
  /** Our news on the order, the newest first (2026-12-30). */
  updates: { id: number; body: string; created_at: string }[];
  feedback: { rating: number; comment: string | null; updated_at: string; reply: string | null; replied_at: string | null } | null;
  /** Every store is installed, and we have not replied to a rating yet. */
  can_rate: boolean;
  recce_photos: { id: number; store_name: string; photos: ClientPhoto[] }[];
  stores: ClientStore[];
}
export interface ClientOrders {
  page:number; pages:number;
  client: { id: number; name: string } | null;
  orders: ClientOrder[];
  summary: { orders: number; in_progress: number; installed: number; stores: number; billing: number; payments: number; due: number };
}
export const fetchClientOrders = (page:number, q:string, show:string) => apiFetch<ClientOrders>("/client-portal/orders",{params:{page,q,show}});

/** Where an order is and for how long (owner, 2026-12-31). Days are working days, Sundays left out. */
export type ClientState = "received" | "production" | "installation" | "billing" | "payment" | "completed" | "cancelled";
export interface ClientOrderStatus {
  state: ClientState;
  state_since: string;
  /** Null once completed or cancelled. */
  state_days: number | null;
  order_days: number;
  /** Before GST; null while the order has no lines yet. */
  order_amount: number | null;
  order_qty: number;
}
export const fetchClientOrder = (id: number) => apiFetch<ClientOrder & ClientOrderStatus>(`/client-portal/orders/${id}`);

export interface ClientFigure {
  orders: number;
  amount: number;
  qty: number;
}
export interface ClientFigures {
  total: ClientFigure;
  states: Record<ClientState, ClientFigure>;
}
/** Orders, value and pieces of the orders dated in the range (YYYY-MM-DD, both days counted). */
export const fetchClientFigures = (from: string, to: string) => apiFetch<ClientFigures>("/client-portal/orders/figures", { params: { from, to } });

export interface ClientStatusRow extends ClientOrderStatus {
  id: number;
  order_no: string;
  date: string;
  po_number: string | null;
  stores: { store_name: string; location: string }[];
}
export interface ClientStatusFilters {
  from: string;
  to: string;
  state?: ClientState;
  q?: string;
  page: number;
}
export const fetchClientStatus = (params: ClientStatusFilters) =>
  apiFetch<{
    linked: boolean;
    figures: ClientFigures;
    /** Open orders dated before the range, and the oldest one's day. */
    older_open: { orders: number; from: string | null };
    total: number;
    page: number;
    pages: number;
    orders: ClientStatusRow[];
  }>("/client-portal/orders/status", { params });

/** 1 to 5 stars on finished work. */
export const rateOrder = (id: number, rating: number, comment: string | null) =>
  apiFetch<ClientOrder>(`/client-portal/orders/${id}/feedback`, { method: "POST", data: { rating, comment } });

/** A store being worked on today: "Fitting now", "Fitting today" or "Printing now". */
export interface ClientNowStore {
  id: number;
  s_no: number;
  store_name: string;
  location: string;
  order_id: number;
  order_no: string;
  work: string;
}
export const fetchHappeningNow = () => apiFetch<{ stores: ClientNowStore[] }>("/client-portal/orders/now");

/** An order with installed work not billed yet (2026-12-25). */
export interface ClientBillingOrder {
  id: number;
  order_no: string;
  date: string;
  po_number: string | null;
  store_count: number;
  line_count: number;
  lines_installed: number;
  /** ready: may ask. asked: the CSM has been told. preparing: Accounts is making the bill. */
  state: "ready" | "asked" | "preparing";
  asked_at: string | null;
  can_ask: boolean;
}
export const fetchClientBilling = () => apiFetch<{ orders: ClientBillingOrder[] }>("/client-portal/orders/billing");
export const askForBill = (id: number, note: string | null) =>
  apiFetch<{ ok: true }>(`/client-portal/orders/${id}/request-bill`, { method: "POST", data: { note } });

/** One of the client's own bills: total with tax, what is paid and what is due. */
export interface ClientBill {
  id: number;
  invoice_no: string;
  order_id: number;
  order_no: string;
  po_number: string | null;
  billing_date: string;
  /** The bill date and the client's credit days, YYYY-MM-DD. */
  due_on: string;
  /** Days past it with something still to pay; 0 when it is not late. */
  overdue_days: number;
  amount: number;
  paid: number;
  due: number;
  paid_on: string | null;
  state: "paid" | "part_paid" | "due";
}
export const fetchClientPayments = () =>
  apiFetch<{ bills: ClientBill[]; totals: { amount: number; paid: number; due: number; pending: number } }>("/client-portal/orders/payments");

/** Every unpaid bill as a file (2026-12-30). */
export const downloadStatement = (format: "pdf" | "xlsx") => apiDownload("/client-portal/orders/statement", { params: { format } });

export interface ClientLogin {
  id: number;
  name: string;
  username: string;
  phone: string | null;
  email: string | null;
  is_active: boolean;
  last_login_at: string | null;
  client: { id: number; name: string; code: string | null } | null;
}
export interface ClientLoginInput {
  client_id: number;
  name: string;
  username: string;
  password?: string;
  phone?: string | null;
  email?: string | null;
  is_active?: boolean;
}
export const fetchClientLogins = () => apiFetch<{ logins: ClientLogin[]; privileged:boolean }>("/client-portal/logins");
export const saveClientLogin = (id: number | null, body: ClientLoginInput) =>
  apiFetch<{ ok: true }>(id ? `/client-portal/logins/${id}` : "/client-portal/logins", {
    method: id ? "PUT" : "POST",
    data: body,
  });
