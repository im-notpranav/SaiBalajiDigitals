import { REDO_LABEL } from "../utils/order-redo";
import { redoUnbilled } from "../utils/redo";
import { writeBook } from "../utils/title-book";
import { listedPeople } from "./attendance-people";
import { shortNames } from "../utils/client-short-names";
import { payeeName } from "../utils/payment-payees";
import { expenseLabel } from "../utils/expense-labels";
import * as xlsx from "xlsx";
import type { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { CLOSED_STATUSES } from "../utils/order-status";
import { OPEN_PAYMENT_STATUSES } from "../utils/payment-workflow";
import { FIRST_FY, currentFyStartYear, fyOf, fyOrderWhere, type Fy } from "../utils/fy";
import { itemBillable } from "../utils/order-totals";
import { billPayable, billTotal, CREDIT_FIELDS } from "../utils/order-billing";
import { ADMIN_EMAIL, EMAIL_READY } from "../utils/config";
import { bumpResponseCache } from "../utils/response-cache";
import { objectStore } from "../utils/object-store";
import { sendFyArchiveEmail } from "./email.service";
import { ArchiveError, deleteRows, findRows, keysInUse, storedFiles, type Roots } from "./fy-archive-data";

export { ArchiveError };

/**
 * Financial-year archive (owner, 2026-12-12): the software keeps the current FY and the one
 * before it. When a new FY starts on 1 April, every FY older than that is written to one Excel
 * workbook and mailed to the admin address, to read. The super admin removes the year in Settings
 * after making its full backup: one ZIP with every record, bill and photo, which can be put back
 * later (owner, 2026-12-27; see fy-backup.ts). Something still open is never removed.
 *
 * What is removed for an FY, dated up to 31 March of it (readRoots has the exact rules):
 *  - its closed orders (Payment received / Completed) with no payment request still moving,
 *    with everything on them: stores, lines, bills, notes, requests, field jobs, payments;
 *  - general expenses, field jobs with no order, custom jobs, leave, overtime, day sheets and
 *    attendance with its photos and tracking;
 *  - finished recces, quotations, leads and client requests, and fuel fills;
 *  - notifications and sent WhatsApp messages.
 * Bank accounts, their entries and the audit log are kept.
 */

const STATE_KEY = "fy_archive";
const IST_MS = 330 * 60_000;
/** Brevo refuses large mails; past this the file is downloaded from Settings instead. */
const MAX_MAIL_BYTES = 9 * 1024 * 1024;

export interface FyArchiveRecord {
  mailed_at?: string;
  mailed_to?: string;
  /** Why the last mail failed; cleared once one goes out. */
  mail_error?: string;
  mail_tried_at?: string;
  downloaded_at?: string;
  downloaded_by?: string;
  purged_at?: string;
  purged_by?: string;
  purged?: Record<string, number>;
  /** The full backups made, newest first. Only their digests are kept, never the files. */
  backups?: FyBackupRecord[];
  /** The rows as they were when removed: only a backup of exactly these may be put back. */
  purged_fingerprint?: string;
  restored_at?: string;
  restored_by?: string;
}

export interface FyBackupRecord {
  /** Of the ZIP itself (see fileDigest in fy-backup.ts). */
  digest: string;
  /** Of the rows inside, to tell whether anything changed since. */
  fingerprint: string;
  size: number;
  made_at: string;
  made_by: string;
  records: number;
  files: number;
  /** Files the software had on record but could not find in storage. */
  missing: number;
}
type ArchiveState = Record<string, FyArchiveRecord>;

export async function readArchiveState(db: Prisma.TransactionClient = prisma): Promise<ArchiveState> {
  const row = await db.appSetting.findUnique({ where: { key: STATE_KEY } });
  return row?.value && typeof row.value === "object" && !Array.isArray(row.value) ? (row.value as ArchiveState) : {};
}

export async function saveRecord(
  year: number,
  patch: Partial<FyArchiveRecord>,
  userId: number | null = null,
  db: Prisma.TransactionClient = prisma,
) {
  const state = await readArchiveState(db);
  const next: ArchiveState = { ...state, [year]: { ...state[year], ...patch } };
  for (const [k, v] of Object.entries(next[year])) if (v === undefined) delete (next[year] as Record<string, unknown>)[k];
  await db.appSetting.upsert({
    where: { key: STATE_KEY },
    create: { key: STATE_KEY, value: next as unknown as Prisma.InputJsonValue, updated_by: userId },
    update: { value: next as unknown as Prisma.InputJsonValue, updated_by: userId },
  });
}

/** Years already removed, so the FY picker stops offering them. Loaded once at start. */
const purgedYears = new Set<number>();
export async function loadPurgedYears() {
  const state = await readArchiveState();
  purgedYears.clear();
  for (const [y, r] of Object.entries(state)) if (r.purged_at) purgedYears.add(Number(y));
}
export const purgedYearList = () => [...purgedYears].sort((a, b) => a - b);

/** The FYs that have left the window: older than the previous FY, newest first. */
export function archivableYears(now: Date = new Date()): number[] {
  const out: number[] = [];
  for (let y = currentFyStartYear(now) - 2; y >= FIRST_FY; y--) out.push(y);
  return out;
}

/** An archivable FY, or an ArchiveError a person can act on. */
export function archivableFy(year: number, now: Date = new Date()): Fy {
  if (!archivableYears(now).includes(year)) {
    throw new ArchiveError(400, "Only a year older than the previous financial year can be archived.");
  }
  return fyOf(year, now);
}

// ---------------------------------------------------------------------------
// Which rows belong to the FY
// ---------------------------------------------------------------------------

/** 31 March of the FY, as the @db.Date columns store it. */
const lastDay = (fy: Fy) => new Date(`${fy.to}T00:00:00Z`);
const firstDay = (fy: Fy) => new Date(`${fy.from}T00:00:00Z`);

/** The FY's own orders (by order number, else date); an archivable FY is never current. */
const fyOrders = (fy: Fy): Prisma.OrderWhereInput => fyOrderWhere(fy);

/**
 * The orders removed: closed, with no payment request still moving. The general expense numbers
 * are never closed, so they go by their payment requests alone.
 */
export const removedOrders = (fy: Fy): Prisma.OrderWhereInput => ({
  AND: [
    fyOrders(fy),
    { OR: [{ status: { in: CLOSED_STATUSES } }, { is_general: true }] },
    { paymentRequests: { none: { status: { in: OPEN_PAYMENT_STATUSES } } } },
  ],
});

const DONE_JOB = ["COMPLETED", "CANCELLED"] as const;

/** Field jobs removed: every job on a removed order, and finished jobs with no order. */
const removedJobs = (fy: Fy): Prisma.WorkJobWhereInput => ({
  OR: [
    { order: { is: removedOrders(fy) } },
    { order_id: null, end_date: { lte: lastDay(fy) }, status: { in: [...DONE_JOB] } },
  ],
});

const ROOT_TABLES = [
  "Order", "PaymentRequest", "OrderChangeLog", "LumpSumRequest", "UploadDraft", "WorkJob", "RoutePlan", "CustomJobRequest",
  "LeaveRecord", "OvertimeEntry", "DaySheetEntry", "Attendance", "Recce", "Quotation", "Lead", "ClientTicket", "FuelFill",
  "Notification", "WhatsAppMessage", "EmailMessage",
] as const;

/** Every row the removal starts from. What hangs on them (lines, photos, notes…) follows by itself. */
export async function readRoots(db: Prisma.TransactionClient, fy: Fy): Promise<Record<(typeof ROOT_TABLES)[number], number[]>> {
  const gone = removedOrders(fy);
  const upTo = { lte: lastDay(fy) };
  const before = { lt: fy.end };
  /** Not tied to an order that stays. */
  const noOpenOrder = { OR: [{ order_id: null }, { order: { is: gone } }] };
  const ids = async (rows: Promise<{ id: number }[]>) => (await rows).map((r) => r.id);
  const id = { id: true } as const;

  const Order = await ids(db.order.findMany({ where: gone, select: id }));
  const WorkJob = await ids(db.workJob.findMany({ where: removedJobs(fy), select: id }));

  const jobsLeaving = new Set(WorkJob);
  const plans = await db.routePlan.findMany({ where: { day: upTo }, select: { id: true, jobs: { select: id } } });

  // A quotation names its orders on its lines, without a database link.
  const quotes = await db.quotation.findMany({
    where: { quote_date: upTo, status: { in: ["LOST", "CONVERTED"] } },
    select: { id: true, items: { select: { order_id: true } } },
  });
  const named = [...new Set(quotes.flatMap((x) => x.items.flatMap((i) => i.order_id ?? [])))];
  const leaving = new Set(Order);
  const staying = new Set((await ids(db.order.findMany({ where: { id: { in: named }, OR: [{ is_general: true }, { is_general: false }] }, select: id }))).filter((x) => !leaving.has(x)));

  return {
    Order,
    PaymentRequest: await ids(db.paymentRequest.findMany({ where: { order: gone }, select: id })),
    OrderChangeLog: await ids(db.orderChangeLog.findMany({ where: { order: gone }, select: id })),
    LumpSumRequest: await ids(db.lumpSumRequest.findMany({ where: { order: { is: gone } }, select: id })),
    UploadDraft: await ids(db.uploadDraft.findMany({ where: { order: { is: gone } }, select: id })),
    WorkJob,
    RoutePlan: plans.filter((p) => p.jobs.every((j) => jobsLeaving.has(j.id))).map((p) => p.id),
    CustomJobRequest: await ids(db.customJobRequest.findMany({ where: { work_date: upTo, status: { not: "PENDING" } }, select: id })),
    LeaveRecord: await ids(db.leaveRecord.findMany({ where: { to_date: upTo }, select: id })),
    OvertimeEntry: await ids(db.overtimeEntry.findMany({ where: { work_date: upTo }, select: id })),
    DaySheetEntry: await ids(db.daySheetEntry.findMany({ where: { day: upTo }, select: id })),
    Attendance: await ids(db.attendance.findMany({ where: { day: upTo, status: { not: "OPEN" } }, select: id })),
    Recce: await ids(
      db.recce.findMany({
        where: { AND: [{ status: "SUBMITTED", submitted_at: before }, noOpenOrder, { OR: [{ install: null }, { install: { finished_at: { not: null } } }] }] },
        select: id,
      }),
    ),
    Quotation: quotes.filter((x) => !x.items.some((i) => i.order_id != null && staying.has(i.order_id))).map((x) => x.id),
    Lead: await ids(db.lead.findMany({ where: { AND: [{ status: { in: ["CONVERTED", "LOST"] }, closed_at: before }, noOpenOrder] }, select: id })),
    ClientTicket: await ids(
      db.clientTicket.findMany({
        where: {
          status: { in: ["RESOLVED", "DECLINED", "CANCELLED"] },
          closed_at: before,
          orders: { none: { NOT: gone } },
          OR: [{ about_order_id: null }, { aboutOrder: { is: gone } }],
        },
        select: id,
      }),
    ),
    FuelFill: await oldFills(db, fy),
    Notification: await ids(db.notification.findMany({ where: { created_at: before }, select: id })),
    WhatsAppMessage: await ids(db.whatsAppMessage.findMany({ where: { created_at: before, status: { not: "QUEUED" } }, select: id })),
    EmailMessage: await ids(db.emailMessage.findMany({ where: { created_at: before, status: { not: "QUEUED" } }, select: id })),
  };
}

/**
 * Fuel fills up to 31 March, less each vehicle's last full tank and what came after it: the first
 * mileage of the next year is counted from that reading.
 */
async function oldFills(db: Prisma.TransactionClient, fy: Fy): Promise<number[]> {
  const fills = await db.fuelFill.findMany({
    where: { filled_on: { lte: lastDay(fy) } },
    select: { id: true, vehicle_id: true, odometer_km: true, full_tank: true },
    orderBy: [{ vehicle_id: "asc" }, { odometer_km: "desc" }, { id: "desc" }],
  });
  const reached = new Set<number>();
  const newest = new Set<number>();
  const hasFull = new Set(fills.filter((f) => f.full_tank).map((f) => f.vehicle_id));
  return fills
    .filter((f) => {
      if (reached.has(f.vehicle_id)) return true;
      if (f.full_tank || (!hasFull.has(f.vehicle_id) && !newest.has(f.vehicle_id))) reached.add(f.vehicle_id);
      newest.add(f.vehicle_id);
      return false;
    })
    .map((f) => f.id);
}

/** Every row of the FY that goes, found inside `tx`. */
export const findYear = (tx: Prisma.TransactionClient, fy: Fy, lock = false) =>
  findRows(tx, [...ROOT_TABLES], (): Promise<Roots> => readRoots(tx, fy), lock);

const partCounts = (r: Awaited<ReturnType<typeof readRoots>>) => ({
  field_jobs: r.WorkJob.length,
  payment_requests: r.PaymentRequest.length,
  leave: r.LeaveRecord.length,
  overtime: r.OvertimeEntry.length,
  day_sheets: r.DaySheetEntry.length,
  attendance: r.Attendance.length,
  recces: r.Recce.length,
  quotations: r.Quotation.length,
  leads: r.Lead.length,
  client_requests: r.ClientTicket.length,
  fuel_fills: r.FuelFill.length,
});

/** How much each part of the removal would take away, for the Settings card and the record. */
export async function previewRemoval(fy: Fy) {
  // General expense numbers are not client orders, so they are left out of the order counts.
  const [orders, removed, roots] = await Promise.all([
    prisma.order.count({ where: { AND: [fyOrders(fy), { is_general: false }] } }),
    prisma.order.count({ where: { AND: [removedOrders(fy), { is_general: false }] } }),
    readRoots(prisma, fy),
  ]);
  return { orders, orders_removed: removed, orders_kept: orders - removed, ...partCounts(roots) };
}

// ---------------------------------------------------------------------------
// The workbook
// ---------------------------------------------------------------------------

/** A @db.Date (UTC midnight) as 31-03-2026. */
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10).split("-").reverse().join("-") : "");
/** An instant as its India date: 31-03-2026. */
const istDay = (d: Date | null | undefined) => (d ? day(new Date(d.getTime() + IST_MS)) : "");
/** An instant as its India date and time: 31-03-2026 18:05. */
const istWhen = (d: Date) => `${istDay(d)} ${new Date(d.getTime() + IST_MS).toISOString().slice(11, 16)}`;
const num = (v: unknown) => (v == null ? "" : Number(v));

function sheet(wb: xlsx.WorkBook, name: string, rows: Record<string, unknown>[], header: string[]) {
  const ws = xlsx.utils.json_to_sheet(rows, { header });
  ws["!cols"] = header.map((h) => ({ wch: Math.max(10, Math.min(40, h.length + 4)) }));
  xlsx.utils.book_append_sheet(wb, ws, name);
}

/** Every row of the FY in one workbook, a sheet per kind, with a summary first. */
export async function buildFyWorkbook(fy: Fy) {
  // A general expense number is listed only when something was paid on it.
  const orderWhere: Prisma.OrderWhereInput = { AND: [fyOrders(fy), { OR: [{ is_general: false }, { paymentRequests: { some: {} } }] }] };
  const removedIds = new Set((await prisma.order.findMany({ where: removedOrders(fy), select: { id: true } })).map((o) => o.id));

  const orders = await prisma.order.findMany({
    where: orderWhere,
    select: {
      id: true,
      order_no: true,
      date: true,
      client_name: true,
      creator_name: true,
      po_number: true,
      status: true,
      cancelled_at: true,
      closed_at: true,
      is_lump_sum: true,
      stores: {
        select: { s_no: true, store_name: true, location: true, installed_at: true },
        orderBy: { s_no: "asc" },
      },
      items: {
        select: {
          s_no: true,
          media: true,
          po_number: true,
          width_inches: true,
          height_inches: true,
          qty: true,
          total_sft: true,
          rate: true,
          amount: true,
          remarks: true,
          remarks_confirmed: true,
          remarks_other_text: true,
          adjustment_amount: true,
          original_amount: true,
          production_completed: true,
          redo_kind: true,
          redo_state: true,
          orderStore: { select: { s_no: true, store_name: true, location: true } },
        },
        orderBy: [{ orderStore: { s_no: "asc" } }, { s_no: "asc" }],
      },
      invoices: {
        select: { invoice_no: true, bill_amount: true, tax_amount: true, ...CREDIT_FIELDS, billing_date: true, amount_received: true, payment_received_at: true },
        orderBy: { id: "asc" },
      },
      payments: {
        select: { amount: true, paid_on: true, method: true, reference: true, note: true },
        orderBy: [{ paid_on: "asc" }, { id: "asc" }],
      },
    },
    orderBy: { order_no: "asc" },
  });
  const orderIds = orders.map((o) => o.id);
  const orderNo = new Map(orders.map((o) => [o.id, o.order_no]));

  const [jobs, payments, leave, overtime, daySheets] = await Promise.all([
    prisma.workJob.findMany({
      where: {
        OR: [
          { order_id: { in: orderIds } },
          { order_id: null, end_date: { gte: firstDay(fy), lte: lastDay(fy) } },
        ],
      },
      select: {
        order_id: true,
        start_date: true,
        end_date: true,
        status: true,
        locality: true,
        work_details: true,
        area: { select: { name: true } },
        csmUser: { select: { name: true } },
        members: { select: { user: { select: { name: true } } } },
      },
      orderBy: { start_date: "asc" },
    }),
    prisma.paymentRequest.findMany({
      where: { order_id: { in: orderIds } },
      select: {
        request_no: true,
        order_id: true,
        amount: true,
        purpose: true,
        category: true,
        status: true,
        paid_amount: true,
        paid_at: true,
        created_at: true,
        requester: { select: { name: true } },
        payee: { select: { name: true } },
        payee_name: true,
      },
      orderBy: { created_at: "asc" },
    }),
    prisma.leaveRecord.findMany({
      where: { to_date: { gte: firstDay(fy), lte: lastDay(fy) } },
      select: { from_date: true, to_date: true, status: true, reason: true, user: { select: { name: true } } },
      orderBy: { from_date: "asc" },
    }),
    prisma.overtimeEntry.findMany({
      where: { work_date: { gte: firstDay(fy), lte: lastDay(fy) } },
      select: { work_date: true, start_time: true, end_time: true, minutes: true, status: true, remarks: true, number: true, user: { select: { name: true } } },
      orderBy: { work_date: "asc" },
    }),
    prisma.daySheetEntry.findMany({
      where: { day: { gte: firstDay(fy), lte: lastDay(fy) } },
      select: { day: true, activity: true, client_name: true, area: true, note: true, remarks: true, time: true, completed_at: true, user: { select: { name: true } } },
      orderBy: { day: "asc" },
    }),
  ]);

  const listed = await listedPeople(overtime);
  const short = await shortNames();
  const wb = xlsx.utils.book_new();
  const counts = {
    orders: orders.length,
    orders_kept: orders.filter((o) => !removedIds.has(o.id)).length,
    line_items: orders.reduce((n, o) => n + o.items.length, 0),
    stores: orders.reduce((n, o) => n + o.stores.length, 0),
    invoices: orders.reduce((n, o) => n + o.invoices.length, 0),
    field_jobs: jobs.length,
    payment_requests: payments.length,
    leave: leave.length,
    overtime: overtime.length,
    day_sheets: daySheets.length,
  };

  sheet(
    wb,
    "Summary",
    [
      { Item: "Financial year", Value: fy.label },
      { Item: "Period", Value: `${day(firstDay(fy))} to ${day(lastDay(fy))}` },
      { Item: "Made on", Value: istWhen(new Date()) },
      { Item: "Orders", Value: counts.orders },
      { Item: "Orders still open (kept in the software)", Value: counts.orders_kept },
      { Item: "Stores", Value: counts.stores },
      { Item: "Line items", Value: counts.line_items },
      { Item: "Bills", Value: counts.invoices },
      { Item: "Field jobs", Value: counts.field_jobs },
      { Item: "Payment requests", Value: counts.payment_requests },
      { Item: "Leave", Value: counts.leave },
      { Item: "Overtime", Value: counts.overtime },
      { Item: "Day sheet rows", Value: counts.day_sheets },
    ],
    ["Item", "Value"],
  );

  sheet(
    wb,
    "Orders",
    orders.map((o) => ({
      "Order No": o.order_no,
      Date: istDay(o.date),
      Client: short(o.client_name),
      CSM: o.creator_name,
      "PO No": o.po_number ?? "",
      Status: o.cancelled_at ? "Cancelled" : o.status,
      Stores: o.stores.length,
      Lines: o.items.length,
      "Billed Amount": o.cancelled_at ? 0 : o.items.reduce((n, i) => n + itemBillable(i), 0),
      "Closed On": istDay(o.closed_at),
      "Lump Sum": o.is_lump_sum ? "Yes" : "",
      "In Software": removedIds.has(o.id) ? "Removed with this year" : "Kept (still open)",
    })),
    ["Order No", "Date", "Client", "CSM", "PO No", "Status", "Stores", "Lines", "Billed Amount", "Closed On", "Lump Sum", "In Software"],
  );

  sheet(
    wb,
    "Line items",
    orders.flatMap((o) =>
      o.items.map((i) => ({
        "Order No": o.order_no,
        Client: short(o.client_name),
        Store: i.orderStore ? `${i.orderStore.s_no}. ${i.orderStore.store_name}` : "",
        Location: i.orderStore?.location ?? "",
        "S.No": i.s_no,
        Media: i.media,
        "Line PO": i.po_number ?? "",
        "W (in)": num(i.width_inches),
        "H (in)": num(i.height_inches),
        Qty: num(i.qty),
        SFT: num(i.total_sft),
        Rate: num(i.rate),
        Amount: num(i.amount),
        Remark: redoUnbilled(i) ? `${REDO_LABEL[i.redo_kind!]} (${i.redo_state === "PENDING" ? "waiting" : "rejected"})` : i.remarks ? `${i.remarks}${i.remarks_confirmed ? "" : " (proposed)"}` : "",
        Reason: i.remarks_other_text ?? "",
        "Billed Amount": o.cancelled_at ? 0 : itemBillable(i),
        Printed: i.production_completed ? "Yes" : "No",
      })),
    ),
    ["Order No", "Client", "Store", "Location", "S.No", "Media", "Line PO", "W (in)", "H (in)", "Qty", "SFT", "Rate", "Amount", "Remark", "Reason", "Billed Amount", "Printed"],
  );

  sheet(
    wb,
    "Stores",
    orders.flatMap((o) =>
      o.stores.map((s) => ({
        "Order No": o.order_no,
        "S.No": s.s_no,
        Store: s.store_name,
        Location: s.location,
        "Installed On": istDay(s.installed_at),
      })),
    ),
    ["Order No", "S.No", "Store", "Location", "Installed On"],
  );

  sheet(
    wb,
    "Bills",
    orders.flatMap((o) =>
      o.invoices.map((b) => ({
        "Order No": o.order_no,
        "Invoice No": b.invoice_no,
        "Bill Amount": num(b.bill_amount),
        Tax: num(b.tax_amount),
        Total: billTotal(b),
        "Credit Notes": Math.round((billTotal(b) - billPayable(b)) * 100) / 100,
        "Billing Date": istDay(b.billing_date),
        "Amount Received": num(b.amount_received),
        "Received On": istDay(b.payment_received_at),
      })),
    ),
    ["Order No", "Invoice No", "Bill Amount", "Tax", "Total", "Credit Notes", "Billing Date", "Amount Received", "Received On"],
  );

  // The payment ledger goes with its orders when the year is cleared, so it is kept here.
  sheet(
    wb,
    "Payments received",
    orders.flatMap((o) =>
      o.payments.map((p) => ({
        "Order No": o.order_no,
        "Paid On": istDay(p.paid_on),
        Amount: num(p.amount),
        Method: p.method ?? "",
        Reference: p.reference ?? "",
        Note: p.note ?? "",
      })),
    ),
    ["Order No", "Paid On", "Amount", "Method", "Reference", "Note"],
  );

  sheet(
    wb,
    "Field jobs",
    jobs.map((j) => ({
      "Order No": j.order_id ? (orderNo.get(j.order_id) ?? "") : "",
      From: day(j.start_date),
      To: day(j.end_date),
      Area: j.area?.name ?? "",
      "Base City / Out of Base City": j.locality === "LOCAL" ? "Base City" : j.locality === "NON_LOCAL" ? "Out of Base City" : "",
      Status: j.status,
      Team: j.members.map((m) => m.user.name).join(", "),
      CSM: j.csmUser?.name ?? "",
      "Work Details": j.work_details ?? "",
    })),
    ["Order No", "From", "To", "Area", "Base City / Out of Base City", "Status", "Team", "CSM", "Work Details"],
  );

  sheet(
    wb,
    "Payment requests",
    payments.map((p) => ({
      "Request No": p.request_no ?? "",
      "Order No": orderNo.get(p.order_id) ?? "",
      "Paid To": payeeName(p),
      "Asked By": p.requester.name,
      Amount: num(p.amount),
      Purpose: p.purpose,
      "Details for Expenses": expenseLabel(p.category),
      Status: p.status,
      "Paid Amount": num(p.paid_amount),
      "Paid On": istDay(p.paid_at),
      "Asked On": istDay(p.created_at),
    })),
    ["Request No", "Order No", "Paid To", "Asked By", "Amount", "Purpose", "Category", "Status", "Paid Amount", "Paid On", "Asked On"],
  );

  sheet(
    wb,
    "Leave",
    leave.map((l) => ({ Person: l.user.name, From: day(l.from_date), To: day(l.to_date), Status: l.status, Reason: l.reason ?? "" })),
    ["Person", "From", "To", "Status", "Reason"],
  );

  sheet(
    wb,
    "Overtime",
    overtime.map((o) => ({
      Person: o.user?.name ?? listed.get(o.number!)?.name ?? o.number!,
      Date: day(o.work_date),
      Start: o.start_time,
      End: o.end_time,
      Minutes: o.minutes,
      Status: o.status,
      Remarks: o.remarks ?? "",
    })),
    ["Person", "Date", "Start", "End", "Minutes", "Status", "Remarks"],
  );

  sheet(
    wb,
    "Day sheets",
    daySheets.map((d) => ({
      Person: d.user.name,
      Day: day(d.day),
      Activity: d.activity,
      Client: short(d.client_name ?? ""),
      Area: d.area ?? "",
      Note: d.note,
      Remarks: d.remarks ?? "",
      Time: d.time ?? "",
      "Completed On": istDay(d.completed_at),
    })),
    ["Person", "Day", "Activity", "Client", "Area", "Note", "Remarks", "Time", "Completed On"],
  );

  const buffer: Buffer = writeBook(wb, true);
  return { buffer, counts, filename: `SBD-BMS-${fy.label.replace(/\s+/g, "-")}.xlsx` };
}

// ---------------------------------------------------------------------------
// Mail, download, removal
// ---------------------------------------------------------------------------

/** Builds the FY's workbook and mails it to the admin address. Records the outcome. */
export async function mailFyArchive(year: number, by: { id: number; name: string } | null = null) {
  const fy = archivableFy(year);
  if ((await readArchiveState())[year]?.purged_at) throw new ArchiveError(409, `${fy.label} was already removed.`);
  const tried = new Date().toISOString();
  try {
    if (!EMAIL_READY || !ADMIN_EMAIL) throw new Error("Email is not set up on the server (SMTP_HOST or BREVO_API_KEY, and ADMIN_EMAIL).");
    const { buffer, counts, filename } = await buildFyWorkbook(fy);
    if (buffer.length > MAX_MAIL_BYTES) {
      throw new Error(`The file is ${(buffer.length / 1048576).toFixed(1)} MB, too large to mail. Make the full backup in Settings instead: the Excel file is inside it.`);
    }
    await sendFyArchiveEmail(ADMIN_EMAIL, fy.label, buffer, filename, counts, by?.name ?? "the system on 1 April");
    await saveRecord(year, { mailed_at: tried, mailed_to: ADMIN_EMAIL, mail_tried_at: tried, mail_error: undefined }, by?.id ?? null);
    console.info(`[fy-archive] mailed ${fy.label} to ${ADMIN_EMAIL} (${counts.orders} orders)`);
    return { mailed_to: ADMIN_EMAIL, counts };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await saveRecord(year, { mail_tried_at: tried, mail_error: message.slice(0, 300) }, by?.id ?? null);
    console.error(`[fy-archive] could not mail ${fy.label}:`, message);
    throw new ArchiveError(502, message);
  }
}

/** Cloud files of a removed year still being deleted. A restore waits for them. */
let clearing: Promise<void> | null = null;
export const filesClearing = () => clearing;

/** Deletes a removed year's cloud files, but for any that a row still points at. */
async function clearStoredFiles(keys: string[], label: string) {
  const used = await keysInUse(prisma, keys);
  const left = keys.filter((k) => !used.has(k));
  let failed = 0;
  const worker = async () => {
    for (let k = left.pop(); k; k = left.pop()) {
      await objectStore!.remove(k).catch((err) => {
        failed++;
        console.error(`[fy-archive] could not delete ${k}:`, err?.message ?? err);
      });
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  console.info(`[fy-archive] ${label}: ${keys.length - failed} stored files cleared, ${failed} failed`);
}

/**
 * Removes the FY from the software. Only when the super admin shows the full backup they saved
 * (`digest`, worked out in their browser from the file itself), nothing changed since it was made,
 * and the year's name ("FY 2025-26") is typed. One transaction: it all goes, or nothing does. The
 * audit trigger is switched off for these rows (a copy of every deleted row would fill the log);
 * one summary row is written instead.
 */
export async function purgeFy(year: number, by: { id: number; name: string }, confirm: string, digest: string) {
  const fy = archivableFy(year);
  const record = (await readArchiveState())[year] ?? {};
  if (record.purged_at) throw new ArchiveError(409, `${fy.label} was already removed.`);
  if (!record.backups?.length) throw new ArchiveError(400, `Make and download the ${fy.label} full backup first, so a copy is kept.`);
  const backup = record.backups.find((b) => b.digest === digest);
  if (!backup) {
    throw new ArchiveError(400, `That is not the ${fy.label} backup made here, or the file is damaged. Pick the ZIP you downloaded, or download it again.`);
  }
  if (confirm.trim().toUpperCase() !== fy.label.toUpperCase()) {
    throw new ArchiveError(400, `Type ${fy.label} to confirm.`);
  }

  const { done, keys } = await prisma
    .$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.skip_audit', 'on', true)`;
        const rows = await findYear(tx, fy, true);
        // Again under the lock: a second click must not remove the year twice.
        if ((await readArchiveState(tx))[year]?.purged_at) throw new ArchiveError(409, `${fy.label} was already removed.`);
        if (rows.fingerprint !== backup.fingerprint) {
          throw new ArchiveError(409, `Something in ${fy.label} changed after this backup was made. Make and download a new backup, then remove the year.`);
        }
        const roots = await readRoots(tx, fy);
        const orders = await tx.order.count({ where: { AND: [removedOrders(fy), { is_general: false }] } });
        const files = await storedFiles(tx, rows);
        await deleteRows(tx, rows);
        const counts = { orders, ...partCounts(roots), records: rows.tables.reduce((n, t) => n + t.count, 0), files: files.length };
        await tx.auditLog.create({
          data: {
            table_name: "FinancialYear",
            record_id: year,
            action: "ARCHIVE_REMOVE",
            changed_by: by.id,
            user_name: by.name,
            new_data: { fy: fy.label, ...counts },
          },
        });
        await saveRecord(
          year,
          { purged_at: new Date().toISOString(), purged_by: by.name, purged: counts, purged_fingerprint: rows.fingerprint, restored_at: undefined, restored_by: undefined },
          by.id,
          tx,
        );
        return { done: counts, keys: files.flatMap((f) => f.storage_key ?? []) };
      },
      { timeout: 10 * 60_000, maxWait: 10_000 },
    )
    .catch(plainDbError);

  purgedYears.add(year);
  bumpResponseCache();
  console.info(`[fy-archive] removed ${fy.label} by ${by.name}:`, JSON.stringify(done));
  if (keys.length && objectStore) {
    clearing = clearStoredFiles(keys, fy.label)
      .catch((err) => console.error("[fy-archive] stored files were not cleared:", err?.message ?? err))
      .finally(() => (clearing = null));
  }
  return done;
}

/** Says what a refused statement means, for the cases a person can act on. */
export function plainDbError(err: unknown): never {
  const text = String((err as { meta?: { code?: string; message?: string } })?.meta?.code ?? "") + " " + String((err as Error)?.message ?? err);
  if (/\b55P03\b|lock timeout/.test(text)) throw new ArchiveError(409, "The software is busy with these records. Try again in a minute. Nothing was changed.");
  if (/\b23505\b/.test(text)) throw new ArchiveError(409, "Some of these records are already in the software, so nothing was put back.");
  if (/\b23503\b/.test(text)) throw new ArchiveError(409, "Another record still needs something in this year, so nothing was changed.");
  throw err;
}

// ---------------------------------------------------------------------------
// The April mailer
// ---------------------------------------------------------------------------

/** Mails every FY that left the window and has no mail yet. Runs only in April, India time. */
export async function mailDueArchives(now: Date = new Date()) {
  if (new Date(now.getTime() + IST_MS).getUTCMonth() !== 3) return [];
  const state = await readArchiveState();
  const sent: number[] = [];
  for (const year of archivableYears(now)) {
    const r = state[year];
    if (r?.mailed_at || r?.purged_at) continue;
    try {
      await mailFyArchive(year);
      sent.push(year);
    } catch {
      // Recorded on the year; the Settings card shows it and the next tick tries again.
    }
  }
  return sent;
}

let timer: NodeJS.Timeout | null = null;

/** Checks every six hours; a failed mail is tried again on the next check. */
export function startFyArchive() {
  if (timer) return;
  loadPurgedYears().catch((err) => console.error("fy-archive: could not read the archive state:", err?.message ?? err));
  const tick = () => {
    mailDueArchives().catch((err) => console.error("fy-archive: April mail failed:", err?.message ?? err));
  };
  timer = setInterval(tick, 6 * 3_600_000);
  timer.unref();
  setTimeout(tick, 60_000).unref();
}
