import { apiFetch } from "./client";

/** The client dashboard (2026-12-16): a CLIENT login's own orders, without money. */
export interface ClientLine {
  id: number;
  s_no: number;
  media: string;
  width_in: number;
  height_in: number;
  qty: number;
  total_sft: number;
  stage: string;
}
export interface ClientStore {
  id: number;
  s_no: number;
  store_name: string;
  location: string;
  po_number: string | null;
  installed_at: string | null;
  items: ClientLine[];
}
export interface ClientOrder {
  id: number;
  order_no: string;
  date: string;
  po_number: string | null;
  stage: string;
  store_count: number;
  stores_installed: number;
  line_count: number;
  total_sft: number;
  stores: ClientStore[];
}
export interface ClientOrders {
  page:number; pages:number;
  client: { id: number; name: string } | null;
  orders: ClientOrder[];
  summary: { orders: number; in_progress: number; installed: number; stores: number };
}
export const fetchClientOrders = (page:number, q:string, show:string) => apiFetch<ClientOrders>("/client-portal/orders",{params:{page,q,show}});

export interface ClientLogin {
  id: number;
  name: string;
  username: string;
  phone: string | null;
  email: string | null;
  is_active: boolean;
  last_login_at: string | null;
  client: { id: number; name: string } | null;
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
