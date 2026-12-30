import { apiClient, apiFetch } from "./client";

/** Before and after photos, news for the client and their rating, on one order (2026-12-30). */
export type PhotoKind = "BEFORE" | "AFTER";
export type PhotoState = "WAITING" | "SHOWN" | "RETAKE";

export interface OrderPhoto {
  id: number;
  kind: PhotoKind;
  state: PhotoState;
  retake_reason: string | null;
  taken_name: string;
  created_at: string;
  by_office: boolean;
}
export interface OrderClientSide {
  can_edit: boolean;
  /** The client has a login that can sign in, so somebody will see this. */
  has_login: boolean;
  updates: { id: number; body: string; author_name: string; created_at: string }[];
  feedback: { rating: number; comment: string | null; given_name: string; updated_at: string; reply: string | null; reply_name: string | null; replied_at: string | null } | null;
  stores: { id: number; s_no: number; store_name: string; location: string; photos: OrderPhoto[] }[];
  recces: { id: number; recce_no: string | null; store_name: string; area_name: string; shown: boolean; photos: { id: number; kind: string }[] }[];
}

const base = () => apiClient.defaults.baseURL ?? "/api";
const root = (id: number) => `/orders/${id}/client`;
const post = (url: string, method: "POST" | "PUT" | "DELETE", data?: object) => apiFetch<OrderClientSide>(url, { method, data });
const upload = <T>(url: string, store: number, kind: PhotoKind, jpeg: Blob) =>
  apiClient.post<T>(url, jpeg, { params: { store, kind }, headers: { "Content-Type": "image/jpeg" } }).then((r) => r.data);

export const fetchOrderClientSide = (id: number) => apiFetch<OrderClientSide>(root(id));
export const addOrderUpdate = (id: number, body: string) => post(`${root(id)}/updates`, "POST", { body });
export const removeOrderUpdate = (id: number, update: number) => post(`${root(id)}/updates/${update}`, "DELETE");
export const replyToFeedback = (id: number, reply: string) => post(`${root(id)}/reply`, "PUT", { reply });
export const showOrderPhotos = (id: number, ids: number[]) => post(`${root(id)}/photos`, "PUT", { ids });
export const retakeOrderPhoto = (id: number, photo: number, reason: string) => post(`${root(id)}/photos/${photo}/retake`, "POST", { reason });
export const removeOrderPhoto = (id: number, photo: number) => post(`${root(id)}/photos/${photo}`, "DELETE");
export const showReccePhotos = (id: number, recce: number, show: boolean) => post(`${root(id)}/recces/${recce}`, "PUT", { show });
export const addOrderPhoto = (id: number, store: number, kind: PhotoKind, jpeg: Blob) => upload<OrderClientSide>(`${root(id)}/photos`, store, kind, jpeg);
export const orderPhotoUrl = (id: number, photo: number) => `${base()}${root(id)}/photos/${photo}`;

/** The field team's side: the photos of the stores on one of their own jobs. */
export interface JobPhotos {
  can_add: boolean;
  stores: { id: number; s_no: number; store_name: string; location: string; photos: { id: number; kind: PhotoKind; state: PhotoState; retake_reason: string | null; can_remove: boolean }[] }[];
}
const job = (id: number) => `/my/work-jobs/${id}/photos`;
export const fetchJobPhotos = (id: number) => apiFetch<JobPhotos>(job(id));
export const addJobPhoto = (id: number, store: number, kind: PhotoKind, jpeg: Blob) => upload<JobPhotos>(job(id), store, kind, jpeg);
export const removeJobPhoto = (id: number, photo: number) => apiFetch<JobPhotos>(`${job(id)}/${photo}`, { method: "DELETE" });
export const jobPhotoUrl = (id: number, photo: number) => `${base()}${job(id)}/${photo}`;

/** The client's own. */
export const clientPhotoUrl = (order: number, photo: number, recce = false) => `${base()}/client-portal/orders/${order}/${recce ? "recce-photos" : "photos"}/${photo}`;
