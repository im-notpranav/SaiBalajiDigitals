import { apiClient, apiFetch } from "./client";

/** Client for payment requests: money the company pays out to a requester by UPI. */

export type PaymentStatus =
  | "ADMIN_REVIEW"
  | "CCM_REVIEW"
  | "INFO_REQUESTED"
  | "PAYMENT_PENDING"
  | "PAID"
  | "CLOSED"
  | "REJECTED"
  | "CANCELLED";
export type PaymentRoute = "ADMIN_THEN_CCM" | "CCM_ONLY";
export type PaymentCategory = 
  | "GENERAL" | "SCAFFOLDING" | "TRANSPORTATION" | "TRAVELING" | "SALARY_ADVANCE" | "SALARY_AMOUNT" | "OTHER"
  // On older requests only.
  | "TRAVEL" | "MATERIAL" | "LABOUR" | "FOOD" | "ADVANCE";
export type PaymentActionName =
  "APPROVE" | "REJECT" | "RETURN" | "RESUBMIT" | "CANCEL" | "MARK_PAID" | "CLOSE";

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  ADMIN_REVIEW: "Admin review",
  CCM_REVIEW: "Cost Control review",
  INFO_REQUESTED: "Sent back",
  PAYMENT_PENDING: "Payment pending",
  PAID: "Paid",
  CLOSED: "Closed",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled",
};

export const CATEGORY_LABELS: Record<PaymentCategory, string> = {
  TRAVEL: "Travel",
  MATERIAL: "Material",
  LABOUR: "Labour",
  FOOD: "Food",
  ADVANCE: "Advance",
  GENERAL: "General Expenses",
  SCAFFOLDING: "Scaffolding",
  TRANSPORTATION: "Transportation",
  TRAVELING: "Traveling Expenses",
  SALARY_ADVANCE: "Salary Advance",
  SALARY_AMOUNT: "Salary Amount",
  OTHER: "Others",
};

/** "Details for Expenses" on a new request, in the owner's order (2026-12-22). */
export const EXPENSE_OPTIONS: PaymentCategory[] = [
  "GENERAL",
  "SCAFFOLDING",
  "TRANSPORTATION",
  "TRAVELING",
  "SALARY_ADVANCE",
  "SALARY_AMOUNT",
  "OTHER",
];

/** What a request is for: the remarks typed for Others, else its expense name. */
export const expenseText = (r: { category: PaymentCategory | null; purpose: string }) =>
  r.category && CATEGORY_LABELS[r.category] !== r.purpose ? `${CATEGORY_LABELS[r.category]} · ${r.purpose}` : r.purpose;

/** Who the money is for: the person asked for, else the one who asked. */
export const payeeName = (r: { payee?: { name: string } | null; requester: { name: string } }) => r.payee?.name ?? r.requester.name;

export const OPEN_PAYMENT_STATUSES: PaymentStatus[] = [
  "ADMIN_REVIEW",
  "CCM_REVIEW",
  "INFO_REQUESTED",
  "PAYMENT_PENDING",
  "PAID",
];

export interface OrderMoney {
  order_value: number;
  requested: number;
  paid: number;
  requests: number;
  over_value: boolean;
  /** An item on it has no order value limit (Master Library). */
  no_limit: boolean;
}

/** Where the money goes: a UPI-linked mobile number or a QR. UPI_ID is on older requests only. */
export type UpiMethod = "UPI_ID" | "MOBILE" | "QR";

/** A UPI QR money is sent to. `url` is relative to the API base; see fileUrl(). */
export interface PayQr {
  id: number;
  url: string;
  updated_at: string;
  updated_by: { id: number; name: string } | null;
}

/** A request has no number of its own; it goes by its order's number. */
export interface PaymentRequest {
  id: number;
  /** is_general: an office expense (ORD{YY}0001 to 0020), its name in client_name. */
  order: { id: number; order_no: string; client_name: string; status: string; is_general: boolean; created_by?: number | null; creator_name?: string };
  work_job: { id: number; work_details: string | null; start_date: string } | null;
  requester: {
    id: number;
    name: string;
    role: string;
    phone: string | null;
    emp_code: string | null;
  };
  /** Who is paid when a CSM asked for someone else; id is null for a name typed in. */
  payee: { id: number | null; name: string; role: string | null; phone: string | null } | null;
  amount: number;
  upi_method: UpiMethod;
  /** The UPI ID or the 10-digit mobile number, per upi_method. Null with a QR, or until Cost Control enters it. */
  upi_id: string | null;
  /** The person's saved UPI number when this request names another. Cost Control and the Admin only. */
  saved_upi_number?: string | null;
  /** The QR to pay on, or the one it was paid on. `changed`: replaced after the request was made. */
  qr: (PayQr & { changed: boolean }) | null;
  /** The QR the person paid has saved now. */
  saved_qr: PayQr | null;
  category: PaymentCategory | null;
  purpose: string;
  remarks: string | null;
  bill_details_required: boolean;
  route: PaymentRoute;
  status: PaymentStatus;
  returned_from: PaymentStatus | null;
  status_changed_at: string;
  paid_amount: number | null;
  paid_at: string | null;
  payment_reference: string | null;
  payer: { id: number; name: string } | null;
  closed_at: string | null;
  closer: { id: number; name: string } | null;
  created_at: string;
  /** The stores of the field job, or of the order when no job is named. */
  store_names: string[];
  /** The field job's route or area, or where the stores are. */
  work_area: string | null;
  /** The account it is paid from, by short name. Reviewers only. */
  bank?: { id: number; short_name: string } | null;
  /** Who approved it for payment. */
  approved_by: { id: number; name: string } | null;
  /** The Admin who gave the first approval (owner, 2027-01-02). */
  admin_approved_by?: { id: number; name: string } | null;
  expense: {
    amount: number | null;
    note: string | null;
    sent_at: string | null;
    accepted_at: string | null;
    accepted_by: { id: number; name: string } | null;
    /** Paid less spent. */
    balance: number | null;
    balance_note: string | null;
    can_send: boolean;
    can_check: boolean;
  };
  /** Money sent after the first payment, or sent back. `paid_amount` already counts both. */
  money: {
    first_paid: number | null;
    extra: number;
    returned: number;
    can_record: boolean;
    moves: {
      id: number;
      kind: "EXTRA" | "RETURN";
      amount: number;
      reference: string | null;
      note: string | null;
      created_at: string;
      by: { id: number; name: string } | null;
      bank?: { id: number; short_name: string };
    }[];
  };
  is_mine: boolean;
  fallback_reason_required?: boolean;
  actions: PaymentActionName[];
  /** Actions you may take but that are held up for now, with the reason (e.g. no bill yet). */
  blocked_actions?: Partial<Record<PaymentActionName, string>>;
  /** Live files on the request, by kind. */
  attachment_counts: Record<AttachmentKind, number>;
  /** Raised with bill details but no bill attached: it cannot be closed yet. */
  bill_missing: boolean;
  /** Once paid and still without its bill: the last day for it. */
  bill_due_by: string | null;
  /** The kinds of file you may add now. */
  attach_kinds: AttachmentKind[];
  /** What it is waiting on and for how many working days. */
  timers: PaymentTimer[];
  /** A timer has run past the overdue limit: shown red and bold until it is resolved. */
  overdue: boolean;
  /** Reviewers only. */
  order_money?: OrderMoney;
}

export type TimerKind = "ADMIN_REVIEW" | "CCM_REVIEW" | "REPLY" | "PAYMENT" | "CLOSE" | "BILL";
export type TimerOwner = "ADMIN" | "COST_CONTROL_MANAGER" | "REQUESTER";

/** One condition a request is waiting on, counted in working days (Sundays off, India time). */
export interface PaymentTimer {
  kind: TimerKind;
  owner: TimerOwner;
  /** e.g. "Waiting for Cost Control review". */
  label: string;
  /** e.g. "Cost Control review". */
  short: string;
  since: string;
  days: number;
  overdue: boolean;
}

export const TIMER_OWNER_LABELS: Record<TimerOwner, string> = {
  ADMIN: "Admin",
  COST_CONTROL_MANAGER: "Cost Control",
  REQUESTER: "Requester",
};

export type AttachmentKind = "BILL" | "PHOTO" | "RECEIPT";

export const ATTACHMENT_KIND_LABELS: Record<AttachmentKind, string> = {
  BILL: "Bill",
  PHOTO: "Photo",
  RECEIPT: "Payment receipt",
};

export interface PaymentAttachment {
  id: number;
  kind: AttachmentKind;
  name: string;
  mime: string;
  size_bytes: number;
  uploader: { id: number; name: string } | null;
  uploaded_at: string;
  /** Relative to the API base; see fileUrl(). */
  url: string;
  can_remove: boolean;
  /** Removing it means removing someone else's file, which needs a reason. */
  remove_needs_note?: boolean;
}

export interface PaymentEvent {
  id: number;
  action: "SUBMIT" | "ATTACH" | "DETACH" | "EXPENSE_SENT" | "EXPENSE_ACCEPTED" | "EXPENSE_RETURNED" | "EXTRA_PAID" | "MONEY_RETURNED" | PaymentActionName;
  from_status: PaymentStatus | null;
  to_status: PaymentStatus;
  actor: { id: number; name: string } | null;
  actor_role: string;
  note: string | null;
  created_at: string;
}

/** Where someone is paid, filled in for the form. */
export interface PayTo {
  upi_method: "MOBILE";
  upi_id: string;
}

/** A paster, helper or driver on the order, whom its CSM may ask for. */
export interface PaymentPerson {
  id: number;
  name: string;
  slot_role: string;
  /** The job they are on for this order; none for someone not assigned to it. */
  work_job_id?: number;
  pay_to: PayTo | null;
  /** The QR they or an Admin saved. */
  qr: PayQr | null;
  /** Why they cannot be paid yet: bills missing on earlier payments. */
  held?: string | null;
}

export interface PaymentOrderOption {
  people: PaymentPerson[];
  id: number;
  order_no: string;
  client_name: string;
  status: string;
  /** An office expense: found only by searching, and no bill is needed. */
  is_general?: boolean;
  eligibility: { eligible: boolean; reason: string };
  jobs: { id: number; work_details: string | null; start_date: string; status: string }[];
}

export interface PaymentList {
  requests: PaymentRequest[];
  counts: Record<PaymentStatus, number>;
  amounts: Record<PaymentStatus, number>;
  queue_statuses: PaymentStatus[];
  /** Rows in this list with an overdue timer (before the overdue-only filter). */
  overdue_count: number;
  /** Working days after which a timer turns red. */
  threshold: number;
  /** The Admin is standing in for Cost Control, as none is active. */
  acting_for_ccm?: boolean;
}

export const fetchPaymentRequests = (
  params: { scope?: "queue"; status?: string; q?: string; overdue?: "1"; order_id?: string; paid?: "month"; general?: "1" } = {},
) => apiFetch<PaymentList>("/payment-requests", { params });

export type WaitingStatus = "ADMIN_REVIEW" | "CCM_REVIEW" | "INFO_REQUESTED" | "PAYMENT_PENDING" | "PAID";
export const WAITING_STATUSES: WaitingStatus[] = [
  "ADMIN_REVIEW",
  "CCM_REVIEW",
  "INFO_REQUESTED",
  "PAYMENT_PENDING",
  "PAID",
];

export interface OverdueItem {
  id: number;
  amount: number;
  status: PaymentStatus;
  requester: { id: number; name: string; role: string };
  payee_name: string | null;
  order: { id: number; order_no: string; client_name: string; created_by?: number | null; creator_name?: string };
  timer: PaymentTimer;
}

interface MoneyCount {
  amount: number;
  count: number;
}

/** The Admin's and Cost Control's overview: where requests wait, what is overdue, money paid. */
export interface PaymentDashboardData {
  threshold: number;
  stages: Record<WaitingStatus, { count: number; amount: number; oldest_days: number; overdue: number }>;
  waiting_on_you: { owner: TimerOwner | null; count: number; overdue: number; amount: number };
  overdue: { total: number; by_kind: Partial<Record<TimerKind, number>>; items: OverdueItem[] };
  /** Turned down, among the requests raised in the financial year shown. */
  rejected: MoneyCount;
  bills_missing: number;
  money: {
    paid_this_month: MoneyCount;
    paid_last_month: MoneyCount;
    asked_this_month: MoneyCount;
    pending_payout: number;
    by_category: { category: PaymentCategory | null; amount: number; count: number }[];
  };
}

export const fetchPaymentDashboard = () =>
  apiFetch<PaymentDashboardData>("/payment-requests/dashboard");

export interface PaymentSettings {
  payment_overdue_days: number;
  /** Requests above this go to the Admin first, bill or not. */
  payment_admin_threshold: number;
}

export const fetchPaymentSettings = () => apiFetch<PaymentSettings>("/admin/payment-settings");

export const updatePaymentSettings = (data: Partial<PaymentSettings>) =>
  apiFetch<PaymentSettings>("/admin/payment-settings", {
    method: "PUT",
    data,
  });

export interface PaymentRequestDetail {
  request: PaymentRequest;
  attachments: PaymentAttachment[];
  events: PaymentEvent[];
  /** The saved bank account of the person paid, for those who keep everyone's. */
  payee_bank: { account_name: string; account_number: string; bank_name: string; ifsc: string } | null;
}

export const fetchPaymentRequest = (id: number) => apiFetch<PaymentRequestDetail>(`/payment-requests/${id}`);

/** One of the 20 office expense numbers (ORD{YY}0001 to 0020). `name` is blank until the Admin names it. */
export interface GeneralExpense {
  id: number;
  order_no: string;
  name: string;
  requests: number;
  asked: number;
  paid: number;
}

export const fetchGeneralExpenses = () => apiFetch<{ expenses: GeneralExpense[] }>("/admin/general-expenses");

export const nameGeneralExpense = (id: number, name: string) =>
  apiFetch<{ ok: true }>(`/admin/general-expenses/${id}`, { method: "PUT", data: { name } });

export const fetchPaymentOrderOptions = (q: string) =>
  apiFetch<{ orders: PaymentOrderOption[]; my_pay_to: PayTo | null; my_qr: PayQr | null; field_people: PaymentPerson[] }>("/payment-requests/order-options", { params: { q } });

export interface PaymentRequestInput {
  amount: number;
  upi_method: UpiMethod;
  upi_id: string | null;
  category: PaymentCategory | null;
  purpose: string;
  remarks: string | null;
}

export const createPaymentRequest = (
  data: PaymentRequestInput & {
    order_id: number;
    work_job_id: number | null;
    bill_details_required: boolean;
    payee_id: number | null;
    payee_name: string | null;
    /** With "No need to submit details" the bill goes in the same call. */
    bill: { name: string; data: string } | null;
    /** The QR photo of someone given by name. */
    qr: { data: string } | null;
    idempotency_key: string;
  },
) =>
  apiFetch<{ request: PaymentRequest; warning?: string | null; duplicate?: boolean }>(
    "/payment-requests",
    {
      method: "POST",
      data,
    },
  );

const ACTION_PATHS: Record<PaymentActionName, string> = {
  APPROVE: "approve",
  REJECT: "reject",
  RETURN: "return",
  RESUBMIT: "resubmit",
  CANCEL: "cancel",
  MARK_PAID: "mark-paid",
  CLOSE: "close",
};

export const paymentAction = (
  id: number,
  action: PaymentActionName,
  data: Record<string, unknown> = {},
) =>
  apiFetch<{ request: PaymentRequest }>(`/payment-requests/${id}/${ACTION_PATHS[action]}`, {
    method: "POST",
    data,
  });

/** Cost Control's approval and the payment in one go: both are saved, or neither (owner, 2027-01-02). */
export const approveAndPay = (id: number, data: Record<string, unknown>) =>
  apiFetch<{ request: PaymentRequest }>(`/payment-requests/${id}/approve-and-pay`, { method: "POST", data });

const EXPENSE_PATHS = { send: "expense", accept: "expense/accept", return: "expense/return" } as const;

export const paymentExpense = (id: number, step: keyof typeof EXPENSE_PATHS, data: Record<string, unknown>) =>
  apiFetch<{ request: PaymentRequest }>(`/payment-requests/${id}/${EXPENSE_PATHS[step]}`, { method: "POST", data });

/** More money on a paid request, or money the person sent back. Cost Control records both. */
export const recordMoney = (
  id: number,
  kind: "extra" | "returned",
  data: { amount: number; bank_id: number; note: string | null; payment_reference: string | null; idempotency_key: string },
) => apiFetch<{ request: PaymentRequest }>(`/payment-requests/${id}/${kind}`, { method: "POST", data });

export const formatRupees = (n: number | null | undefined) =>
  n == null
    ? "—"
    : `${n < 0 ? "-" : ""}₹${Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

export const formatWhen = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", {
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
      })
    : "—";

/** Who acts next, in plain words, for a requester reading their own list. */
export function nextStepFor(r: Pick<PaymentRequest, "status" | "route"> & { is_mine?: boolean; order?: { is_general?: boolean } }): string {
  switch (r.status) {
    case "ADMIN_REVIEW":
      return r.order?.is_general ? "Waiting for the Admin or the Production Manager to approve" : "Waiting for the Admin to approve";
    case "CCM_REVIEW":
      return "Waiting for Cost Control to approve";
    case "INFO_REQUESTED":
      return r.is_mine === false ? "Sent back to the requester to correct" : "Sent back to you: correct it and send it again";
    case "PAYMENT_PENDING":
      return "Approved, waiting to be paid";
    case "PAID":
      return "Paid, waiting to be closed";
    case "CLOSED":
      return "Done";
    case "REJECTED":
      return r.is_mine ? "Rejected: correct it and send it again" : "Rejected";
    case "CANCELLED":
      return "Cancelled";
  }
}

const ROLE_LABELS: Record<string, string> = {
  CSM: "CSM",
  PASTER: "Paster",
  HELPER: "Helper",
  DRIVER: "Driver",
};

/** A requester's role as people say it. */
export const roleLabel = (role: string) =>
  ROLE_LABELS[role] ?? role.replace(/_/g, " ").toLowerCase();

/* ------------------------------------------------------------------ files */

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const FILE_ACCEPT =
  "image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif,application/pdf";

/** The full address of a file, for an <img> or a link; the session cookie authorises it. */
export const fileUrl = (path: string, download = false) =>
  `${apiClient.defaults.baseURL ?? "/api"}${path}${download ? "?download=1" : ""}`;

/**
 * Phone photos are often 3–8 MB. Large JPEG, PNG and WEBP images are scaled to 1600 px on
 * the long side and re-saved as JPEG before upload, so they stay well under the limit and
 * small in the database. PDFs, HEIC (most browsers cannot draw it) and small images go as they are.
 */
export async function prepareUpload(file: File): Promise<{ data: Blob; name: string }> {
  const asIs = { data: file as Blob, name: file.name };
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 700_000) return asIs;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return asIs;
    ctx.fillStyle = "#fff"; // PNG transparency would turn black in a JPEG
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.82),
    );
    if (!blob || blob.size >= file.size) return asIs;
    return { data: blob, name: file.name.replace(/\.[^.]+$/, "") + ".jpg" };
  } catch {
    return asIs;
  }
}

/** A bill to send inside a new request, as base64. */
export async function billForRequest(file: File): Promise<{ name: string; data: string }> {
  const { data, name } = await prepareUpload(file);
  if (data.size > MAX_FILE_BYTES) throw new Error(`${file.name} is over 5 MB.`);
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(data);
  });
  return { name, data: url.slice(url.indexOf(",") + 1) };
}

export const MAX_QR_BYTES = 2 * 1024 * 1024;
export const QR_ACCEPT = "image/jpeg,image/png,image/webp";

async function prepareQr(file: File): Promise<Blob> {
  if (!QR_ACCEPT.split(",").includes(file.type)) throw new Error("Add the QR as a JPG, PNG or WEBP photo.");
  const { data } = await prepareUpload(file);
  if (data.size > MAX_QR_BYTES) throw new Error("The QR photo can be up to 2 MB.");
  return data;
}

/** The QR photo of someone given by name, to send inside their request. */
export async function qrForRequest(file: File): Promise<{ data: string }> {
  const data = await prepareQr(file);
  return { data: (await billForRequest(new File([data], file.name, { type: data.type }))).data };
}

/** One's own saved QR, or a field person's for an Admin. */
export const fetchSavedQr = (userId?: number) => apiFetch<{ qr: PayQr | null }>(userId ? `/pay-qr/user/${userId}` : "/pay-qr/me");

export async function saveQr(file: File, userId?: number) {
  const data = await prepareQr(file);
  return apiFetch<{ qr: PayQr }>(userId ? `/pay-qr/user/${userId}` : "/pay-qr/me", {
    method: "POST",
    data,
    headers: { "Content-Type": data.type || "application/octet-stream" },
  });
}

/** Upload one file to a request. The body is the file itself. */
export async function uploadPaymentFile(requestId: number, kind: AttachmentKind, file: File) {
  const { data, name } = await prepareUpload(file);
  if (data.size > MAX_FILE_BYTES) throw new Error(`${file.name} is over 5 MB.`);
  return apiFetch<{ attachment: PaymentAttachment }>(`/payment-requests/${requestId}/attachments`, {
    method: "POST",
    params: { kind, name },
    data,
    headers: { "Content-Type": data.type || "application/octet-stream" },
  });
}

export const removePaymentFile = (requestId: number, fileId: number, note?: string) =>
  apiFetch<{ ok: true }>(`/payment-requests/${requestId}/attachments/${fileId}`, {
    method: "DELETE",
    data: note ? { note } : undefined,
  });

export const formatBytes = (n: number) =>
  n < 1024 * 1024
    ? `${Math.max(1, Math.round(n / 1024))} KB`
    : `${(n / 1024 / 1024).toFixed(1)} MB`;
