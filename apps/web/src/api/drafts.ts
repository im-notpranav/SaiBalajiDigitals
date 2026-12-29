import type { CreateOrderInput } from "@sb-oms/shared-types";
import { apiFetch } from "./client";
import type { MissingName } from "./nameRequests";
import type { BulkOrder } from "./orders";

/** Uploads kept while a name in them waits for the admin (change list 2026-12-22). */

export interface DraftGap extends MissingName {
  /** NEW: nobody asked the admin yet. ASKED: waits for the admin. REJECTED: another name is needed. */
  state: "NEW" | "ASKED" | "REJECTED";
  reason?: string | null;
}

export interface UploadDraft {
  id: number;
  kind: "ORDER" | "RATE_CARD";
  status: "WAITING" | "READY" | "NEEDS_FIX" | "CREATED" | "CANCELLED";
  title: string;
  missing: DraftGap[];
  auto_create: boolean;
  owner: { id: number; name: string };
  file_name: string | null;
  /** Why it could not be created. */
  problem: string | null;
  order: { id: number; order_no: string } | null;
  counts: { stores?: number; items?: number; amount?: number; rates?: number };
  created_at: string;
  updated_at: string;
}

export interface FullDraft extends UploadDraft {
  stores: { store_name?: string; location: string; items: { media: string; width_inches: number | string; height_inches: number | string; qty: number | string; rate: number | string }[] }[];
  /** A rate card's rows, headings first. */
  rates?: unknown[][];
}

export type DraftView = "open" | "done";

export const fetchDrafts = (view: DraftView) =>
  apiFetch<{ drafts: UploadDraft[]; counts: { open: number; done: number } }>("/drafts", { params: { view } });
export const fetchDraft = (id: number) => apiFetch<{ draft: FullDraft }>(`/drafts/${id}`);

const sheetOrder = (o: BulkOrder & { csm_user_id?: number }) => ({
  client_name: o.client_name,
  date: o.date,
  csm_user_id: o.csm_user_id,
  ...(o.transport && { transport: o.transport }),
  stores: o.stores.map((s) => ({
    store_name: s.store_name,
    location: s.location,
    items: s.items.map(({ media, width_inches, height_inches, qty, rate, remarks, remarks_other_text }) => ({
      media,
      width_inches,
      height_inches,
      qty,
      rate,
      ...(remarks ? { remarks, remarks_other_text: remarks_other_text ?? null } : {}),
    })),
  })),
});

export const saveSheetDrafts = (orders: (BulkOrder & { csm_user_id?: number })[], auto_create: boolean, file_name?: string) =>
  apiFetch<{ drafts: UploadDraft[] }>("/drafts", { method: "POST", data: { orders: orders.map(sheetOrder), auto_create, file_name } });
export const saveFormDraft = (form: CreateOrderInput, auto_create: boolean) =>
  apiFetch<{ drafts: UploadDraft[] }>("/drafts", { method: "POST", data: { form, auto_create } });
export const changeDraft = (id: number, data: { auto_create?: boolean; replace?: { kind: DraftGap["kind"]; from: string; to: string } }) =>
  apiFetch<{ draft: UploadDraft }>(`/drafts/${id}`, { method: "PATCH", data });
export const createDraft = (id: number) => apiFetch<{ draft: UploadDraft }>(`/drafts/${id}/create`, { method: "POST" });
export const cancelDraft = (id: number) => apiFetch<{ ok: true }>(`/drafts/${id}`, { method: "DELETE" });
