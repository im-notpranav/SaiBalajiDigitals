import { apiClient, apiDownload, apiFetch } from "./client";

/**
 * Client for the Master Library: the admin's official client, media and location names.
 * The order forms pick from these lists; anyone who fills in orders can ask for a missing name
 * with requestMasterName().
 */

export type MasterKind = "CLIENT" | "MEDIA" | "LOCATION";
export type Locality = "LOCAL" | "NON_LOCAL";
export type RequestStatus = "PENDING" | "APPROVED" | "REJECTED";

export const localityText = (e: { locality?: Locality; base_code?: string | null }) =>
  e.locality ? `${LOCALITY_LABELS[e.locality]}${e.locality === "LOCAL" && e.base_code ? ` (${e.base_code})` : ""}` : "";

/** Path segment of each kind's list. */
export const KIND_PATH: Record<MasterKind, "clients" | "media" | "locations"> = {
  CLIENT: "clients",
  MEDIA: "media",
  LOCATION: "locations",
};

export const KIND_LABELS: Record<MasterKind, string> = {
  CLIENT: "Client",
  MEDIA: "Media",
  LOCATION: "Location",
};

export const LOCALITY_LABELS: Record<Locality, string> = {
  LOCAL: "Base City",
  NON_LOCAL: "Out of Base City",
};

/** Who looks after a client in one branch. */
export interface BranchCsm {
  branch_id: number;
  branch_name: string;
  csm_user_id: number | null;
  backup_csm_user_id: number | null;
  backup_finance: boolean;
  backup_conversion: boolean;
  csm: { id: number; name: string } | null;
  backup: { id: number; name: string } | null;
}

export interface MasterEntry {
  id: number;
  name: string;
  is_active: boolean;
  updated_at: string;
  /** Clients only. */
  code?: string | null;
  short_name?: string | null;
  address?: string | null;
  gstin?: string | null;
  /** A Sai Balaji Digitals company: no CSM of its own, and the admin keeps its rate card. */
  is_house?: boolean;
  /** A cash customer: billed on the CASH series when installed. Those with a client of their own came before 2026-12-29. */
  is_cash?: boolean;
  /** No Bill: no GSTIN, and its orders go straight to Payments. */
  no_bill?: boolean;
  /** Its orders take a PO on each line item. */
  line_po?: boolean;
  /** Clients only: new-client fields still empty (older clients came from the sheet without them). */
  details_missing?: string[];
  /** Clients only: no CSM and not a house company, so the admin should assign one. */
  needs_csm?: boolean;
  contact_person?: string | null;
  contact_number?: string | null;
  email?: string | null;
  csm_name?: string | null;
  /** The CSM who owns the client and the backup CSM; null: open to every CSM. */
  csm_user_id?: number | null;
  backup_csm_user_id?: number | null;
  backup_finance?: boolean;
  backup_conversion?: boolean;
  /** Its CSMs in every branch, as a list shows them: "Ravi, Sita (VJA)". */
  csm_shown?: string | null;
  branch_csms?: BranchCsm[];
  csmUser?: { id: number; name: string } | null;
  backupCsm?: { id: number; name: string } | null;
  block_orders?: boolean;
  pending_block_days?: number;
  payment_block_days?: number;
  /** Days after billing a bill falls due (D15). */
  credit_days?: number;
  /** Media only: the machines new lines of it queue on, the main one first. */
  default_machine_ids?: number[];
  /** Media only: charged by the piece, not by the square foot. */
  per_piece?: boolean;
  /** Media only: the transportation line of orders out of the base city. */
  is_transport?: boolean;
  /** Media only: eight digits, six for a service, or none. */
  hsn_code?: string | null;
  /** Media only: a client's rate below it needs the admin's approval. */
  standard_rate?: number | null;
  /** Media only: charged job by job, so never on a rate card. */
  rate_varies?: boolean;
  /** Media only: payment requests on an order with it are never flagged over the order value. */
  payment_no_limit?: boolean;
  /** Media only: active rate cards for it. */
  rate_cards?: number;
  /** Clients only: new orders are stopped right now (open order or unpaid bill too old). */
  on_hold?: boolean;
  created_at?: string;
  /** Clients and locations. */
  state?: string | null;
  locality?: Locality;
  /** Whose Base City it is. The code is set for a branch other than the main one. */
  base_branch_id?: number | null;
  base_code?: string | null;
  district?: string | null;
  needs_confirmation?: boolean;
  /** Records carrying this name: orders (clients), items (media), stores + jobs (locations). */
  usage: number;
  uses: Partial<Record<"orders" | "items" | "stores" | "jobs", number>>;
}

export interface MasterEntryInput {
  name?: string;
  code?: string | null;
  locality?: Locality;
  base_branch_id?: number | null;
  branch_csms?: Omit<BranchCsm, "branch_name" | "csm" | "backup">[];
  district?: string | null;
  is_active?: boolean;
  short_name?: string | null;
  address?: string | null;
  gstin?: string | null;
  is_house?: boolean;
  is_cash?: boolean;
  no_bill?: boolean;
  line_po?: boolean;
  contact_person?: string | null;
  contact_number?: string | null;
  email?: string | null;
  csm_name?: string | null;
  csm_user_id?: number | null;
  backup_csm_user_id?: number | null;
  backup_finance?: boolean;
  backup_conversion?: boolean;
  credit_days?: number;
  default_machine_ids?: number[];
  hsn_code?: string | null;
  standard_rate?: number | null;
  /** Only on approving a new line item, and only from the Super Admin. */
  production_rate?: number | null;
  rate_varies?: boolean;
  payment_no_limit?: boolean;
  per_piece?: boolean;
  state?: string | null;
  /** Approving a request for a client already in the list: that client, and the details to take. */
  same_as_id?: number;
  take?: string[];
}

export interface NameRequest {
  id: number;
  kind: MasterKind;
  name: string;
  note: string | null;
  status: RequestStatus;
  requested_by: number | null;
  requester: { id: number; name: string } | null;
  decided_by: number | null;
  decider: { id: number; name: string } | null;
  decided_at: string | null;
  reject_reason: string | null;
  final_name: string | null;
  /** Rejected to be corrected and sent again. */
  sent_back?: boolean;
  /** The client already in the list that this request is about: the admin compares the two. */
  same_as_id?: number | null;
  /** A cash customer that is added by itself once this area request is approved. */
  waits_for_id?: number | null;
  /** On an area request: the cash customers that wait for it. */
  customers?: string[];
  /** What the asker filled in beside the name: contact, machine, locality, state. */
  details?: Record<string, unknown> | null;
  created_at: string;
}

export interface DuplicateGroup {
  kind: MasterKind;
  signature: string;
  members: MasterEntry[];
}

export interface ImportSheetSummary {
  kind: MasterKind;
  sheet: string;
  found: boolean;
  problem: string | null;
  add: number;
  update: number;
  unchanged: number;
  error_count: number;
  errors: { row: number; message: string; col?: number }[];
  /** The sheet's own name in the file, and the row its headings are on. */
  tab: string | null;
  header_row: number;
  changes: { row: number; name: string; action: "add" | "update"; detail: string }[];
  more_changes: number;
}

const BASE = "/master-library";

// --- Lists -----------------------------------------------------------------

/** Every entry of a kind, archived ones too; the page filters on screen. */
export const fetchMasterEntries = (kind: MasterKind) =>
  apiFetch<{ entries: MasterEntry[] }>(`${BASE}/${KIND_PATH[kind]}`, { params: { status: "all" } });

/** One cash customer: a person on the shared client's orders, or one saved as a client before 2026-12-29. */
export interface CashCustomer {
  key: string;
  name: string;
  phone: string | null;
  area: string | null;
  orders: number;
  last_order: { id: number; order_no: string; date: string } | null;
  csms: string[];
  /** Set for one saved as a client of its own. */
  client_id: number | null;
  is_active: boolean;
}
export const fetchCashCustomers = () => apiFetch<{ customers: CashCustomer[] }>(`${BASE}/cash-customers`);
/** Changes who the customer is on every order they have; `orderId` is any one of those. */
export const updateCashCustomer = (orderId: number, data: { name: string; phone: string; area: string }) =>
  apiFetch<{ orders: number }>(`${BASE}/cash-customers/${orderId}`, { method: "PATCH", data });
/** Moves the customer, with every order they have, to a client. */
export const moveCashCustomer = (orderId: number, client_id: number) =>
  apiFetch<{ client: string; orders: number }>(`${BASE}/cash-customers/${orderId}/move`, { method: "POST", data: { client_id } });

export const createMasterEntry = (kind: MasterKind, data: MasterEntryInput) =>
  apiFetch<{ entry: MasterEntry }>(`${BASE}/${KIND_PATH[kind]}`, { method: "POST", data });

/** A rename also rewrites the name on every order that carries it; `moved` says how many rows. */
export const updateMasterEntry = (kind: MasterKind, id: number, data: MasterEntryInput) =>
  apiFetch<{ entry: MasterEntry; moved: number }>(`${BASE}/${KIND_PATH[kind]}/${id}`, { method: "PATCH", data });

/** Deletes a line item or a client for good; a client's rate cards go too. Refused (409) while anything uses it. */
export const deleteMasterEntry = (kind: "MEDIA" | "CLIENT", id: number) =>
  apiFetch<{ deleted: string; rate_cards?: number }>(`${BASE}/${KIND_PATH[kind]}/${id}`, { method: "DELETE" });

export type MissingRate = "standard" | "production";
/** Active line items without a minimum rate, or without a production cost. The Super Admin's alone. */
export const fetchMissingRates = (missing: MissingRate) => apiFetch<{ entries: MasterEntry[] }>(`${BASE}/media`, { params: { missing } });

export interface MediaUsage {
  name: string;
  lines: number;
  orders: number;
  page: number;
  pages: number;
  rows: { order_id: number; order_no: string; client: string; date: string; status: string; lines: number; qty: number }[];
}
/** The orders with a line item, newest first, a page at a time. */
export const fetchMediaUsage = (id: number, page: number) => apiFetch<MediaUsage>(`${BASE}/media/${id}/usage`, { params: { page } });

/** Every order with this line item takes the right one; amounts stay, and the wrong one is archived. */
export const reassignMediaEntry = (id: number, to_id: number) =>
  apiFetch<{ from: string; to: string; items: number; quotes: number }>(`${BASE}/${KIND_PATH.MEDIA}/${id}/reassign`, { method: "POST", data: { to_id } });

/** Link every client still without a CSM to one, by the CSM name the client sheet gave. */
export const linkClientCsms = () =>
  apiFetch<{ linked: number; open: number; unmatched: { name: string; clients: number }[] }>(`${BASE}/clients/link-csms`, { method: "POST" });

// --- Duplicates ------------------------------------------------------------

export const fetchDuplicates = () => apiFetch<{ groups: DuplicateGroup[] }>(`${BASE}/duplicates`);

export const mergeMasterEntries = (data: { kind: MasterKind; keep_id: number; merge_ids: number[] }) =>
  apiFetch<{ kept: MasterEntry; merged: number; moved: MasterEntry["uses"] }>(`${BASE}/merge`, { method: "POST", data });

export const markNotSame = (data: { kind: MasterKind; ids: number[] }) =>
  apiFetch<{ ok: true }>(`${BASE}/duplicates/not-same`, { method: "POST", data });

// --- Files -----------------------------------------------------------------

export const downloadMasterTemplate = () => apiDownload(`${BASE}/template`);
export const downloadMasterExport = () => apiDownload(`${BASE}/export`);

const sendFile = async (url: string, file: File) =>
  (
    await apiClient.post<{ sheets: ImportSheetSummary[]; applied?: boolean }>(url, file, {
      headers: { "Content-Type": "application/octet-stream" },
    })
  ).data;

/** Reads the file and saves nothing. */
export const previewMasterImport = (file: File) => sendFile(`${BASE}/import/preview`, file);
/** The same file again, saved. Refused while a row has a problem. */
export const applyMasterImport = (file: File) => sendFile(`${BASE}/import`, file);

// --- Name requests ---------------------------------------------------------

/**
 * Ask the admin to add a missing name. A 409 means the name is already in the list
 * (`existing` holds its spelling) or has already been asked for (`existing_request`).
 */
export const requestMasterName = (data: { kind: MasterKind; name: string; note?: string | null; details?: Record<string, unknown> }) =>
  apiFetch<{ request: NameRequest }>(`${BASE}/requests`, { method: "POST", data });

/** The Admin gets every request; anyone else gets their own. */
export const fetchNameRequests = (status?: RequestStatus) =>
  apiFetch<{ requests: NameRequest[]; pending: number }>(`${BASE}/requests`, { params: status ? { status } : {} });

export const approveNameRequest = (
  id: number,
  data: { name?: string; code?: string | null; locality?: Locality; district?: string | null } & Record<string, unknown>,
) => apiFetch<{ request: NameRequest; entry: Omit<MasterEntry, "usage" | "uses">; existed: boolean; customers?: { name: string; added: string | null }[] }>(`${BASE}/requests/${id}/approve`, { method: "POST", data });

export const rejectNameRequest = (id: number, reason: string, send_back = false) =>
  apiFetch<{ request: NameRequest }>(`${BASE}/requests/${id}/reject`, { method: "POST", data: { reason, send_back } });

/** React Query keys, so the page and the order forms refresh together. */
export const masterKeys = {
  all: ["master-library"] as const,
  entries: (kind: MasterKind) => ["master-library", "entries", kind] as const,
  usage: (id: number) => ["master-library", "usage", id] as const,
  missing: (which: MissingRate) => ["master-library", "missing", which] as const,
  duplicates: ["master-library", "duplicates"] as const,
  requests: ["master-library", "requests"] as const,
  cash: ["master-library", "cash-customers"] as const,
};

/** Confirms many flagged locations at once (Approvals inbox, 2026-12-20). */
export const confirmLocations = (data: { ids: number[]; locality: Locality; base_branch_id?: number | null; district?: string | null; state?: string | null }) =>
  apiFetch<{ confirmed: number }>(`${BASE}/locations/confirm`, { method: "POST", data });
