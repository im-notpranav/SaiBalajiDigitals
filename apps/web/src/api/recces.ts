import { apiClient, apiDownload, apiFetch } from "./client";

/**
 * Recces (store surveys), owner 2026-12-12. Pasters fill them in and submit; the PDF or PPT is
 * made on the server when someone taps for it. Photos stay 60 days after submit, then only the
 * details (and Excel) are left.
 */

export type RecceStatus = "DRAFT" | "SUBMITTED";
export type ReportKind = "pdf" | "pptx";
export type PhotoSlot = "outside" | "inside1" | "inside2" | `work-${number}`;

export interface PhotoRef {
  id: number;
  width: number;
  height: number;
}

export interface RecceWork {
  id: number;
  seq: number;
  media_id: number | null;
  media_name: string;
  placement: string;
  width_in: number;
  height_in: number;
  qty: number;
  sft: number;
  photo: PhotoRef | null;
  /** The installed work's photo; one sent back stays here until the new one comes in. */
  after: PhotoRef | null;
  /** When the after photo in force came in; null while still to install or sent back. */
  after_at: string | null;
  after_by: string | null;
  /** Why the office sent the after photo back. */
  redo_reason: string | null;
}

/** An installation asked for on a submitted recce (owner, 2026-12-27). */
export interface RecceInstall {
  requested_by: { id: number; name: string; phone: string | null };
  people: { id: number; name: string; phone: string | null }[];
  /** YYYY-MM-DD */
  due_date: string | null;
  notes: string | null;
  created_at: string;
  /** Every measurement has its after photo. */
  finished_at: string | null;
}

/** Closed without an order (owner, 2027-01-02): it waits for none any more, until it is opened again. */
export interface RecceClosed {
  at: string;
  by: string | null;
  reason: string;
}
/** The reasons the owner named; the server takes only these. */
export const RECCE_CLOSE_REASONS = ["Client Not Interested", "Not Required", "Done Elsewhere", "Other"] as const;
export type RecceCloseReason = (typeof RECCE_CLOSE_REASONS)[number];

export interface RecceChange {
  field: string;
  label: string;
  from: string;
  to: string;
}

export interface Recce {
  id: number;
  recce_no: string | null;
  status: RecceStatus;
  client_id: number | null;
  client_name: string;
  /** Short name, or the whole name when it has none (owner, 2026-12-14). */
  client_label: string;
  client_csm: { id: number; name: string } | null;
  store_name: string;
  area_name: string;
  address: string | null;
  manager_name: string | null;
  manager_phone: string | null;
  lat: number | null;
  lng: number | null;
  accuracy_m: number | null;
  located_at: string | null;
  notes: string | null;
  order: { id: number; order_no: string } | null;
  creator: { id: number; name: string };
  /** The CSM or Admin who gave it out, and their number for the paster to call. */
  assigned_by: string | null;
  assigned_by_phone: string | null;
  /** The day the office wants it done by, YYYY-MM-DD. */
  due_date: string | null;
  /** Media the office asked to have measured. */
  planned_media: string[];
  /** What the paster corrected in the details given. */
  changes: RecceChange[];
  created_at: string;
  submitted_at: string | null;
  /** When the clean-up deleted the photos (60 days after submit). */
  purged_at: string | null;
  /** When the photos will be deleted; null before submit and once cleared. */
  clears_at: string | null;
  /** The PDF/PPT can still be made (submitted, photos not cleared yet). */
  can_make: boolean;
  /** The area is not in the Locations list yet; linking an order needs the Admin's approval. */
  area_is_new: boolean;
  /** Asked for on a lead: it has the lead's company name and no client yet. */
  lead: { id: number; lead_no: string } | null;
  photos: { outside: PhotoRef | null; inside1: PhotoRef | null; inside2: PhotoRef | null };
  works: RecceWork[];
  total_sft: number;
  total_qty: number;
  /** Sizes of files already made today; null = not made yet (made on the first tap). */
  files: { pdf: number | null; pptx: number | null };
  file_name: string;
  install: RecceInstall | null;
  closed: RecceClosed | null;
  /** This person may close it and open it again: the client's CSM or the Admin. */
  may_close: boolean;
  can_edit: boolean;
  missing: string[];
}

export interface RecceRow {
  id: number;
  recce_no: string | null;
  status: RecceStatus;
  client_name: string;
  /** Short name, or the whole name when it has none (owner, 2026-12-14). */
  client_label: string;
  store_name: string;
  area_name: string;
  address: string | null;
  manager_name: string | null;
  manager_phone: string | null;
  lat: number | null;
  lng: number | null;
  notes: string | null;
  creator: { id: number; name: string };
  /** The CSM or Admin who gave it out, and their number for the paster to call. */
  assigned_by: string | null;
  assigned_by_phone: string | null;
  /** The day the office wants it done by, YYYY-MM-DD. */
  due_date: string | null;
  /** Media the office asked to have measured. */
  planned_media: string[];
  /** What the paster corrected in the details given. */
  changes: RecceChange[];
  order: { id: number; order_no: string } | null;
  /** Its installation: asked for, finished, or null when nobody asked. */
  install: "OPEN" | "DONE" | null;
  closed: RecceClosed | null;
  may_close: boolean;
  created_at: string;
  updated_at: string;
  submitted_at: string | null;
  works: number;
  total_sft: number;
  can_make: boolean;
  purged_at: string | null;
  clears_at: string | null;
  area_is_new: boolean;
  file_name: string;
}

export interface RecceList {
  total: number;
  page: number;
  page_size: number;
  recces: RecceRow[];
}

export interface RecceOptions {
  clients: { id: number; name: string; short_name: string | null }[];
  media: { id: number; name: string }[];
  areas: string[];
}

export interface RecceHeader {
  client_id?: number | null;
  store_name?: string;
  area_name?: string;
  address?: string | null;
  manager_name?: string | null;
  manager_phone?: string | null;
  lat?: number | null;
  lng?: number | null;
  accuracy_m?: number | null;
  notes?: string | null;
}

export interface WorkInput {
  media_id: number;
  placement: string;
  width_in: number;
  height_in: number;
  qty: number;
}

export interface RecceFilters {
  status?: RecceStatus | "";
  files?: "available" | "cleared" | "";
  /** No order from it yet, or closed without one. */
  order?: "waiting" | "closed" | "";
  /** Given out from the office and not submitted yet. */
  assigned?: "1";
  /** Submitted, photos still there, no installation asked for. */
  install?: "none";
  q?: string;
  from?: string;
  to?: string;
  page?: number;
  page_size?: number;
}

const clean = (f: RecceFilters) =>
  Object.fromEntries(Object.entries(f).filter(([, v]) => v !== "" && v != null));

export const fetchRecces = (f: RecceFilters = {}) =>
  apiFetch<RecceList>("/recces", { params: clean(f) });
export const fetchRecce = (id: number) => apiFetch<Recce>(`/recces/${id}`);
export const fetchRecceOptions = () => apiFetch<RecceOptions>("/recces/options");

export const createRecce = (body: RecceHeader) =>
  apiFetch<Recce>("/recces", { method: "POST", data: body });
export const updateRecce = (id: number, body: RecceHeader) =>
  apiFetch<Recce>(`/recces/${id}`, { method: "PUT", data: body });
export const deleteRecce = (id: number) =>
  apiFetch<{ ok: true }>(`/recces/${id}`, { method: "DELETE" });

export const addWork = (id: number, body: WorkInput) =>
  apiFetch<{ work_id: number; recce: Recce }>(`/recces/${id}/works`, {
    method: "POST",
    data: body,
  });
export const updateWork = (id: number, workId: number, body: Partial<WorkInput>) =>
  apiFetch<Recce>(`/recces/${id}/works/${workId}`, { method: "PUT", data: body });
export const removeWork = (id: number, workId: number) =>
  apiFetch<Recce>(`/recces/${id}/works/${workId}`, { method: "DELETE" });

export const uploadReccePhoto = (
  id: number,
  slot: PhotoSlot,
  jpeg: Blob,
  onProgress?: (pct: number) => void,
) =>
  apiClient
    .put<Recce>(`/recces/${id}/photos/${slot}`, jpeg, {
      headers: { "Content-Type": "image/jpeg" },
      onUploadProgress: (e) => onProgress?.(e.total ? Math.round((e.loaded / e.total) * 100) : 0),
    })
    .then((r) => r.data);

/** Where a photo can be shown while it still exists (60 days after submit). */
export const reccePhotoUrl = (id: number, photoId: number) =>
  `${apiClient.defaults.baseURL ?? "/api"}/recces/${id}/photos/${photoId}`;

/**
 * The street address for a location, from Google Maps on the server. Null when nothing is
 * found; throws when the lookup is not set up (503) or fails (502).
 */
export const findRecceAddress = (lat: number, lng: number) =>
  apiFetch<{ address: string | null; area: string | null }>("/recces/address", {
    params: { lat, lng },
  });

/** One of Google's address suggestions for what the paster typed. */
export interface PlaceHit {
  id: string;
  main: string;
  secondary: string;
}
export interface PlacePicked {
  address: string;
  area: string | null;
  lat: number;
  lng: number;
}
/** Suggestions while typing; one session token per address, so Google bills it as one search. */
export const searchRecceAddress = (
  q: string,
  session: string,
  near?: { lat: number; lng: number } | null,
) =>
  apiFetch<{ places: PlaceHit[] }>("/recces/places", {
    params: { q, session, ...(near ? { lat: near.lat, lng: near.lng } : {}) },
  });
export const pickRecceAddress = (placeId: string, session: string) =>
  apiFetch<PlacePicked>(`/recces/places/${encodeURIComponent(placeId)}`, { params: { session } });

export const submitRecce = (id: number) =>
  apiFetch<Recce>(`/recces/${id}/submit`, { method: "POST" });
export const linkRecceOrder = (id: number, order_no: string | null) =>
  apiFetch<Recce>(`/recces/${id}/order`, { method: "PUT", data: { order_no } });

export const closeRecce = (id: number, body: { reason: RecceCloseReason; note?: string }) =>
  apiFetch<Recce>(`/recces/${id}/close`, { method: "POST", data: body });
export const reopenRecce = (id: number) =>
  apiFetch<Recce>(`/recces/${id}/reopen`, { method: "POST" });

/** The file name from Content-Disposition: the UTF-8 filename* when given, else the plain one. */
export function nameFromHeader(cd: string): string | null {
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd)?.[1];
  if (star) {
    try {
      return decodeURIComponent(star);
    } catch {
      /* fall through to the plain name */
    }
  }
  return /filename="?([^";]+)"?/.exec(cd)?.[1] ?? null;
}

const fileName = (cd: unknown, fallback: string) => nameFromHeader(String(cd ?? "")) ?? fallback;

const MIME: Record<string, string> = {
  pdf: "application/pdf",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

/**
 * A link that downloads the Recce's PDF or PPT without signing in, until its photos are cleared
 * (owner, 2026-12-14). Phones will not share a .pptx file from a web page, so the PPT is shared
 * as this link.
 */
export async function recceShareLink(
  id: number,
  kind: ReportKind,
): Promise<{ url: string; expires_at: string }> {
  const res = await apiClient.post<{ url: string; expires_at: string }>(
    `/recces/${id}/share-link/${kind}`,
  );
  return res.data;
}

/** "RCE260042-01": a measurement's own number, its Recce number and place (owner, 2026-12-14). */
export const measurementNo = (recceNo: string | null | undefined, index: number) =>
  `${recceNo || "DRAFT"}-${String(index + 1).padStart(2, "0")}`;

/**
 * The recce's PDF or PPT as a file, made on the server on the first tap of the day (a few
 * seconds), then kept until midnight; after that it is made again from the photos (60 days).
 * A File, so it can go to the phone's share sheet.
 */
export async function fetchRecceFile(id: number, kind: ReportKind): Promise<File> {
  const res = await apiClient.get<Blob>(`/recces/${id}/files/${kind}`, {
    responseType: "blob",
    timeout: 120_000,
  });
  return new File([res.data], fileName(res.headers["content-disposition"], `recce-${id}.${kind}`), {
    type: MIME[kind],
  });
}

/** The picked recces as one PDF; `skipped` = recces whose photos were cleared after 60 days. */
export async function exportReccesPdf(ids: number[]): Promise<{ file: File; skipped: number }> {
  const res = await apiClient.post<Blob>(
    "/recces/export/pdf",
    { ids },
    { responseType: "blob", timeout: 300_000 },
  );
  return {
    file: new File([res.data], fileName(res.headers["content-disposition"], "recce-export.pdf"), {
      type: MIME.pdf,
    }),
    skipped: Number(res.headers["x-recce-skipped"] ?? 0),
  };
}

/** The picked Recces' reports as one PPT (owner, 2026-12-13). */
export async function exportReccesPptx(ids: number[]): Promise<{ file: File; skipped: number }> {
  const res = await apiClient.post<Blob>(
    "/recces/export/pptx",
    { ids },
    { responseType: "blob", timeout: 300_000 },
  );
  return {
    file: new File([res.data], fileName(res.headers["content-disposition"], "recce-export.pptx"), {
      type: MIME.pptx,
    }),
    skipped: Number(res.headers["x-recce-skipped"] ?? 0),
  };
}

export async function exportReccesXlsx(ids: number[]): Promise<File> {
  const res = await apiClient.post<Blob>("/recces/export/xlsx", { ids }, { responseType: "blob" });
  return new File([res.data], fileName(res.headers["content-disposition"], "recce-export.xlsx"), {
    type: MIME.xlsx,
  });
}

/** The company's contact details on the last page of every recce PDF and PPT. */
export interface RecceContacts {
  company: string;
  phone: string;
  email: string;
  website: string;
  address: string;
}
/** The company's social pages: linked icons on the reports' last page; empty leaves one out. */
export interface RecceSocial {
  instagram: string;
  x: string;
  linkedin: string;
  youtube: string;
  facebook: string;
}
export interface RecceSettings {
  copy_email: string;
  contacts: RecceContacts;
  social: RecceSocial;
  /** The Admin standing in for the CSM on clients with none of their own; 0 = nobody. */
  house_admin_id: number;
  admins: { id: number; name: string }[];
}
export const fetchRecceSettings = () => apiFetch<RecceSettings>("/recces/settings");
export const saveRecceSettings = (copy_email: string) =>
  apiFetch<RecceSettings>("/recces/settings", { method: "PUT", data: { copy_email } });
export const saveRecceContacts = (contacts: RecceContacts, social: RecceSocial) =>
  apiFetch<RecceSettings>("/recces/settings", { method: "PUT", data: { contacts, social } });
export const saveRecceHouseAdmin = (house_admin_id: number) =>
  apiFetch<RecceSettings>("/recces/settings", { method: "PUT", data: { house_admin_id } });

/* Recce tasks from Excel (2026-12-16): read for the client picked, corrected
   on the screen, then given to the Paster or Helper of each row (2026-12-25). */
/** The sheet for one client: its name filled in, with pick-lists (2026-12-27). */
export const downloadRecceTasksTemplate = (clientId: number) =>
  apiDownload(`/recces/tasks-template?client_id=${clientId}`);
export interface RecceTaskOptions {
  /** The CSM's clients, A to Z by the name shown. */
  clients: { id: number; label: string }[];
  areas: string[];
  people: { id: number; name: string; username: string }[];
  media: string[];
}
export interface RecceTaskRow {
  store_name: string;
  area_name: string;
  address: string;
  manager_name: string;
  manager_phone: string;
  paster_id: number | null;
  notes: string;
  /** YYYY-MM-DD, empty for none, or what the sheet had when it is not a date. */
  due_date: string;
  planned_media: string[];
}
/** One of the client's stores from earlier Recces. */
export type RecceClientStore = Pick<
  RecceTaskRow,
  "store_name" | "area_name" | "address" | "manager_name" | "manager_phone"
>;
/** A row as read from the sheet; `paster` is the name written there. */
export type RecceTaskPreviewRow = RecceTaskRow & { row: number; paster: string };
export const fetchRecceTaskOptions = () => apiFetch<RecceTaskOptions>("/recces/task-options");
export async function previewRecceTasks(clientId: number, file: File) {
  const res = await apiClient.post<{ rows: RecceTaskPreviewRow[] }>(
    `/recces/tasks/preview?client_id=${clientId}`,
    file,
    { headers: { "Content-Type": "application/octet-stream" } },
  );
  return res.data.rows;
}
export const fetchClientStores = (clientId: number) =>
  apiFetch<{ stores: RecceClientStore[] }>("/recces/tasks/stores", {
    params: { client_id: clientId },
  });
/** Corrects one given out, or gives it to someone else, until it is submitted (2026-12-27). */
export const changeRecceTask = (id: number, row: RecceTaskRow) =>
  apiFetch<{ ok: true }>(`/recces/tasks/${id}`, { method: "PUT", data: row });
export const cancelRecceTask = (id: number) =>
  apiFetch<{ ok: true }>(`/recces/tasks/${id}`, { method: "DELETE" });
export const assignRecceTasks = (client_id: number, rows: RecceTaskRow[]) =>
  apiFetch<{ created: number; pasters: { name: string; count: number }[] }>("/recces/tasks/assign", {
    method: "POST",
    data: { client_id, rows },
  });

/* Installations (owner, 2026-12-27): the CSM or Admin picks Pasters or Helpers on a submitted
   Recce, who send an after photo for each measurement; it fills the After box of the PDF and PPT. */
export interface InstallRow {
  /** The recce's id. */
  id: number;
  recce_no: string | null;
  client_label: string;
  store_name: string;
  area_name: string;
  address: string | null;
  manager_name: string | null;
  manager_phone: string | null;
  lat: number | null;
  lng: number | null;
  works: number;
  /** Measurements with their after photo in. */
  done: number;
  /** Measurements sent back and not done again yet. */
  redo: number;
  can_make: boolean;
  clears_at: string | null;
  install: RecceInstall;
}
export interface InstallList {
  total: number;
  page: number;
  page_size: number;
  installs: InstallRow[];
}
export const fetchInstalls = (f: { state: "open" | "done"; q?: string; page?: number; page_size?: number }) =>
  apiFetch<InstallList>("/recces/installs", { params: { ...f, q: f.q || undefined } });
export const fetchInstallPeople = () =>
  apiFetch<{ id: number; name: string; username: string }[]>("/recces/install-people");
export const askInstall = (id: number, body: { user_ids: number[]; due_date: string | null; notes: string | null }) =>
  apiFetch<Recce>(`/recces/${id}/install`, { method: "PUT", data: body });
export const cancelInstall = (id: number) => apiFetch<Recce>(`/recces/${id}/install`, { method: "DELETE" });
export const redoInstallWork = (id: number, workId: number, reason: string) =>
  apiFetch<Recce>(`/recces/${id}/works/${workId}/redo`, { method: "POST", data: { reason } });
export const uploadAfterPhoto = (id: number, workId: number, jpeg: Blob, onProgress?: (pct: number) => void) =>
  apiClient
    .put<Recce>(`/recces/${id}/works/${workId}/after`, jpeg, {
      headers: { "Content-Type": "image/jpeg" },
      onUploadProgress: (e) => onProgress?.(e.total ? Math.round((e.loaded / e.total) * 100) : 0),
    })
    .then((r) => r.data);
