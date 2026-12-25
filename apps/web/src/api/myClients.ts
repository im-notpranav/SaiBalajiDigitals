import { apiFetch } from "./client";

/** A CSM's own client, with what is still open on it. */
export interface MyClient {
  id: number;
  code: string | null;
  name: string;
  short_name: string | null;
  contact_person: string | null;
  contact_number: string | null;
  is_active: boolean;
  open_orders: number;
  unpaid_bills: number;
}

export const fetchMyClients = () => apiFetch<{ clients: MyClient[] }>("/clients/mine");
export const setClientArchived = (id: number, archived: boolean) => apiFetch<{ ok: true }>(`/clients/${id}/archived`, { method: "PUT", data: { archived } });
