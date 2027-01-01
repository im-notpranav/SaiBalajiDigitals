import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { RowProblem } from "@/components/uploads/FixThis";
import { apiClient, apiDownload, apiFetch } from "./client";

/** REPLACED: retired by a newer uploaded card; kept as history. */
export type RateCardStatus = "PENDING" | "ACTIVE" | "REJECTED" | "REPLACED";

export interface RateCard {
  id: number;
  client: { id: number; name: string; code: string | null };
  media: { id: number; name: string };
  rate: number;
  effective_from: string;
  status: RateCardStatus;
  note: string | null;
  creator: { id: number; name: string } | null;
  decider: { id: number; name: string } | null;
  decided_at: string | null;
  decision_note: string | null;
  /** Set on rows that came in with an uploaded card; a CSM's batch is approved whole. */
  batch: string | null;
  replaced_at: string | null;
  created_at: string;
  /** The entry that prices orders today for its client and line item. */
  in_force?: boolean;
}

export interface RateImportResult {
  applied: boolean;
  /** A CSM's upload: saved, waiting for the admin. */
  waiting: boolean;
  rows: { row: number; client: string; media: string; rate: number; effective_from: string }[];
  row_count: number;
  /** Rows left out because the card already has that rate. */
  unchanged: number;
  /** Per client: its rates, and how many of them update one the card already has. */
  clients: { client: string; rows: number; replaces: number; waits: number }[];
  /** Rates the admin has to approve: those below the standard rate. */
  wait_count: number;
  /** Clients whose card waits as a draft for a name to be approved. */
  held: { client: string; rows: number; missing: { kind: "CLIENT" | "MEDIA"; name: string }[] }[];
  drafts: number[];
  /** Rows left out because their rate varies by job. */
  skipped: { row: number; message: string }[];
  errors: RowProblem[];
  error_count: number;
  wrong_rows: number;
  /** Clients with a wrong row: their card waits, the others are saved (2026-12-25). */
  blocked_clients: string[];
  /** A wrong row names no client, so every card waits. */
  blocks_all: boolean;
  client_col: number;
  added: number;
  replaced: number;
}

/** A client this user may pick on the rate card page. */
export interface RateCardClient {
  id: number;
  name: string;
  code: string | null;
  is_house: boolean;
  csm: { id: number; name: string } | null;
  /** Rates in force today. */
  rates: number;
  /** Rates waiting for approval. */
  waiting: number;
}

const BASE = "/rate-cards";

export const fetchRateCards = (params: { client?: string; status?: RateCardStatus | "" } = {}) => {
  const q = new URLSearchParams();
  if (params.client) q.set("client", params.client);
  if (params.status) q.set("status", params.status);
  const s = q.toString();
  return apiFetch<{ rates: RateCard[] }>(`${BASE}${s ? `?${s}` : ""}`);
};

export const fetchRateCardClients = () =>
  apiFetch<{ clients: RateCardClient[] }>(`${BASE}/clients`);

export const approveRateBatch = (batch: string) =>
  apiFetch<{ ok: true; rates: number; replaced: number }>(
    `${BASE}/batches/${encodeURIComponent(batch)}/approve`,
    { method: "POST", data: {} },
  );

export const rejectRateBatch = (batch: string, note: string) =>
  apiFetch<{ ok: true; rates: number }>(`${BASE}/batches/${encodeURIComponent(batch)}/reject`, {
    method: "POST",
    data: { note },
  });

/** The minimum rate per line item (its figure for the Super Admin only), and the items charged job by job. */
export const fetchRateStandards = () =>
  apiFetch<{ items: { media: string; standard: number | null; has_standard: boolean; varies: boolean; per_piece?: boolean }[] }>(`${BASE}/standards`);

/** The pick-list for a client's new rate: what it bought before, what all orders use most, then the rest A to Z. */
export const fetchRateLineItems = (client: string) => apiFetch<{ bought: string[]; most: string[]; rest: string[] }>(`${BASE}/line-items`, { params: { client } });

/** How each line item is charged: by the piece or the square foot. */
export function useLineRules(enabled = true) {
  const { data } = useQuery({ queryKey: ["rate-standards"], queryFn: fetchRateStandards, staleTime: 5 * 60_000, enabled });
  return useMemo(() => {
    const by = new Map((data?.items ?? []).map((i) => [i.media.trim().toLowerCase(), i]));
    const of = (media: string) => by.get(media.trim().toLowerCase());
    return {
      perPiece: (media: string) => !!of(media)?.per_piece,
    };
  }, [data]);
}

/** An order with rates below the allowed rate, waiting for approval (2026-12-28). */
export interface LowRateOrder {
  order: { id: number; order_no: string; client_name: string };
  by: { id: number; name: string }[];
  since: string;
  /** What the CSM wrote. */
  reason: string | null;
  lines: {
    id: number;
    store: string;
    s_no: number;
    media: string;
    width: number;
    height: number;
    qty: number;
    total_sft: number;
    per_piece: boolean;
    rate: number;
    amount: number;
    /** The minimum rate: only the Super Admin gets it. */
    standard: number | null;
    card: number | null;
  }[];
}
export const fetchLowRates = () => apiFetch<{ orders: LowRateOrder[] }>(`${BASE}/low-rates`);
export const decideLowRates = (orderId: number, data: { rates: { id: number; rate: number }[]; note?: string | null }) =>
  apiFetch<{ approved: number; changed: number }>(`${BASE}/low-rates/${orderId}/approve`, { method: "POST", data });
/** Every waiting line takes the allowed rate, for good or until the CSM corrects it and asks again. */
export const rejectLowRates = (orderId: number, note: string, send_back: boolean) =>
  apiFetch<unknown>(`${BASE}/low-rates/${orderId}/reject`, { method: "POST", data: { note, send_back } });

export const fetchRateCardCount = () => apiFetch<{ pending: number }>(`${BASE}/count`);

/** The rates an order line takes for this client on this day. `orderId`: the order being edited. */
export const lookupRates = (client: string, date?: string, orderId?: number) =>
  apiFetch<{ rates: { media: string; rate: number; effective_from: string }[] }>(
    `${BASE}/lookup?client=${encodeURIComponent(client)}${date ? `&date=${date}` : ""}${orderId ? `&order_id=${orderId}` : ""}`,
  );

export const createRateCard = (data: {
  client_name: string;
  media: string;
  rate: number;
  effective_from?: string;
  note?: string | null;
}) =>
  /** live: false when it joined the client's card waiting for the admin. */
  apiFetch<{ rate: RateCard; live?: boolean; standard?: number | null }>(BASE, { method: "POST", data });

export const updateRateCard = (
  id: number,
  data: { rate?: number; effective_from?: string; note?: string | null },
) => apiFetch<{ rate: RateCard }>(`${BASE}/${id}`, { method: "PATCH", data });

export const deleteRateCard = (id: number) =>
  apiFetch<{ ok: true }>(`${BASE}/${id}`, { method: "DELETE" });

export const approveRateCard = (id: number, data: { rate?: number; note?: string | null } = {}) =>
  apiFetch<{ rate: RateCard }>(`${BASE}/${id}/approve`, { method: "POST", data });

export const rejectRateCard = (id: number, note: string) =>
  apiFetch<{ rate: RateCard }>(`${BASE}/${id}/reject`, { method: "POST", data: { note } });

/** One client's sheet: every line item with its rate today, the most used first. Blank: the bulk sheet. */
export const downloadRateTemplate = (client?: string) =>
  apiDownload(`${BASE}/template${client ? `?client=${encodeURIComponent(client)}` : ""}`);
export const downloadRateExport = (client?: string) =>
  apiDownload(`${BASE}/export${client ? `?client=${encodeURIComponent(client)}` : ""}`);

/**
 * A client with a name not in Master Library is kept whole as a draft (2026-12-22). `client`: the
 * sheet may hold this client only.
 */
export const importRateCards = async (file: File, preview: boolean, auto = true, client?: string) =>
  (
    await apiClient.post<RateImportResult>(`${BASE}/import`, file, {
      params: { drafts: 1, partial: 1, auto: auto ? 1 : 0, name: file.name, ...(preview && { preview: 1 }), ...(client && { client }) },
      headers: { "Content-Type": "application/octet-stream" },
    })
  ).data;

/** One client's card waiting for the admin, approved or rejected as one item (2026-12-20). */
export interface WaitingCard {
  client: {
    id: number;
    name: string;
    short_name: string | null;
    csm: { id: number; name: string } | null;
  };
  /** The client already has a live card; false for its first one. */
  replaces_live: boolean;
  is_upload: boolean;
  by: { id: number; name: string }[];
  since: string;
  rates: {
    id: number;
    media: string;
    rate: number;
    current: number | null;
    /** The minimum rate: only the Super Admin gets it. The others know only whether there is one. */
    standard: number | null;
    has_standard: boolean;
    change_pct: number | null;
    effective_from: string;
    note: string | null;
    by: string | null;
  }[];
}

/** A CSM's rate change that went live without approval; the admin may undo it. */
export interface LiveChange {
  id: number;
  client: { id: number; name: string };
  media: string;
  rate: number;
  was: number | null;
  effective_from: string;
  by: string | null;
  at: string;
  note: string | null;
  undone: boolean;
}

export const fetchWaitingCards = () => apiFetch<{ cards: WaitingCard[] }>(`${BASE}/waiting`);

export const approveWaitingCard = (
  clientId: number,
  data: { leave_out?: number[]; rates?: { id: number; rate: number }[]; note?: string | null },
) =>
  apiFetch<{ approved: number; left_out: number; changed: number }>(
    `${BASE}/clients/${clientId}/approve`,
    { method: "POST", data },
  );

export const rejectWaitingCard = (clientId: number, note: string, send_back = false) =>
  apiFetch<{ rejected: number }>(`${BASE}/clients/${clientId}/reject`, {
    method: "POST",
    data: { note, send_back },
  });

export const fetchLiveChanges = (days = 7) =>
  apiFetch<{ changes: LiveChange[] }>(`${BASE}/changes?days=${days}`);

export const undoLiveChange = (id: number) =>
  apiFetch<{ rate: RateCard }>(`${BASE}/${id}/undo`, { method: "POST", data: {} });
