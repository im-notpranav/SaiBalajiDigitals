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
import { billTotal } from "../utils/order-billing";
import { ADMIN_EMAIL, EMAIL_READY } from "../utils/config";
import { bumpResponseCache } from "../utils/response-cache";
import { sendFyArchiveEmail } from "./email.service";

/**
 * Financial-year archive (owner, 2026-12-12): the software keeps the current FY and the one
 * before it. When a new FY starts on 1 April, every FY older than that is written to one Excel
 * workbook and mailed to the admin address. The super admin then removes that year from the
 * software in Settings, after checking the mail. Orders still open are never removed.
 *
 * What is removed for an FY (and what the workbook holds):
 *  - its closed orders (Payment received / Completed) with no payment request still moving,
 *    with their stores, lines, bills, adjustments, notes, change and close requests, field
 *    jobs and payment requests;
 *  - field jobs with no order, leave, overtime and day-sheet rows dated up to 31 March of it;
 *  - notifications and sent WhatsApp messages from before 1 April after it (not in the file:
 *    they only repeat what the rows above say).
 * The audit log is kept.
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
}
type ArchiveState = Record<string, FyArchiveRecord>;

export class ArchiveError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function readArchiveState(): Promise<ArchiveState> {
  const row = await prisma.appSetting.findUnique({ where: { key: STATE_KEY } });
  return row?.value && typeof row.value === "object" && !Array.isArray(row.value) ? (row.value as ArchiveState) : {};
}

async function saveRecord(year: number, patch: Partial<FyArchiveRecord>, userId: number | null = null) {
  const state = await readArchiveState();
  const next: ArchiveState = { ...state, [year]: { ...state[year], ...patch } };
  for (const [k, v] of Object.entries(next[year])) if (v === undefined) delete (next[year] as Record<string, unknown>)[k];
  await prisma.appSetting.upsert({
    where: { key: STATE_KEY },
    create: { key: STATE_KEY, value: next as unknown as Prisma.InputJsonValue, updated_by: userId },
    update: { value: next as unknown as Prisma.InputJsonValue, updated_by: userId },
  });
  if (patch.purged_at) purgedYears.add(year);
}

/** Years already removed, so the FY picker stops offering them. Loaded once at start. */
const purgedYears = new Set<number>();
export async function loadPurgedYears() {
  const state = await readArchiveState();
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

/** The orders removed: closed, with no payment request still moving. */
export const removedOrders = (fy: Fy): Prisma.OrderWhereInput => ({
  AND: [
    fyOrders(fy),
    { status: { in: CLOSED_STATUSES } },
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

/** How much each part of the removal would take away, for the Settings card and the record. */
export async function previewRemoval(fy: Fy) {
  const [orders, removed, jobs, payments, leave, overtime, daySheets] = await Promise.all([
    prisma.order.count({ where: fyOrders(fy) }),
    prisma.order.count({ where: removedOrders(fy) }),
    prisma.workJob.count({ where: removedJobs(fy) }),
    prisma.paymentRequest.count({ where: { order: removedOrders(fy) } }),
    prisma.leaveRecord.count({ where: { to_date: { lte: lastDay(fy) } } }),
    prisma.overtimeEntry.count({ where: { work_date: { lte: lastDay(fy) } } }),
    prisma.daySheetEntry.count({ where: { day: { lte: lastDay(fy) } } }),
  ]);
  return {
    orders,
    orders_removed: removed,
    orders_kept: orders - removed,
    field_jobs: jobs,
    payment_requests: payments,
    leave,
    overtime,
    day_sheets: daySheets,
  };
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
  const orderWhere = fyOrders(fy);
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
          orderStore: { select: { s_no: true, store_name: true, location: true } },
        },
        orderBy: [{ orderStore: { s_no: "asc" } }, { s_no: "asc" }],
      },
      invoices: {
        select: { invoice_no: true, bill_amount: true, tax_amount: true, billing_date: true, amount_received: true, payment_received_at: true },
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
      select: { work_date: true, start_time: true, end_time: true, minutes: true, status: true, remarks: true, user: { select: { name: true } } },
      orderBy: { work_date: "asc" },
    }),
    prisma.daySheetEntry.findMany({
      where: { day: { gte: firstDay(fy), lte: lastDay(fy) } },
      select: { day: true, activity: true, client_name: true, area: true, note: true, remarks: true, time: true, completed_at: true, user: { select: { name: true } } },
      orderBy: { day: "asc" },
    }),
  ]);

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
      Status: o.status,
      Stores: o.stores.length,
      Lines: o.items.length,
      "Billed Amount": o.items.reduce((n, i) => n + itemBillable(i), 0),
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
        Remark: i.remarks ? `${i.remarks}${i.remarks_confirmed ? "" : " (proposed)"}` : "",
        Reason: i.remarks_other_text ?? "",
        "Billed Amount": itemBillable(i),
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
        "Billing Date": istDay(b.billing_date),
        "Amount Received": num(b.amount_received),
        "Received On": istDay(b.payment_received_at),
      })),
    ),
    ["Order No", "Invoice No", "Bill Amount", "Tax", "Total", "Billing Date", "Amount Received", "Received On"],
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
      Person: o.user.name,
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

  const buffer: Buffer = xlsx.write(wb, { type: "buffer", bookType: "xlsx", compression: true });
  return { buffer, counts, filename: `SBD-CRM-${fy.label.replace(/\s+/g, "-")}.xlsx` };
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
      throw new Error(`The file is ${(buffer.length / 1048576).toFixed(1)} MB, too large to mail. Download it from Settings instead.`);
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

/** The workbook for a download from Settings. Records who took it. */
export async function downloadFyArchive(year: number, by: { id: number; name: string }) {
  const fy = archivableFy(year);
  if ((await readArchiveState())[year]?.purged_at) throw new ArchiveError(409, `${fy.label} was already removed.`);
  const file = await buildFyWorkbook(fy);
  await saveRecord(year, { downloaded_at: new Date().toISOString(), downloaded_by: by.name }, by.id);
  return file;
}

/**
 * Removes the FY from the software. Only after its workbook was mailed or downloaded, and only
 * when the super admin types the year's name ("FY 2025-26") to confirm. One transaction: it
 * all goes, or nothing does. The audit trigger is switched off for these rows (a copy of every
 * deleted row would fill the log); one summary row is written instead.
 */
export async function purgeFy(year: number, by: { id: number; name: string }, confirm: string) {
  const fy = archivableFy(year);
  const record = (await readArchiveState())[year] ?? {};
  if (record.purged_at) throw new ArchiveError(409, `${fy.label} was already removed.`);
  if (!record.mailed_at && !record.downloaded_at) {
    throw new ArchiveError(400, `Mail or download the ${fy.label} Excel file first, so a copy is kept.`);
  }
  if (confirm.trim().toUpperCase() !== fy.label.toUpperCase()) {
    throw new ArchiveError(400, `Type ${fy.label} to confirm.`);
  }

  const done = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.skip_audit', 'on', true)`;
      const gone = removedOrders(fy);
      const payment_requests = (await tx.paymentRequest.deleteMany({ where: { order: gone } })).count;
      const field_jobs = (await tx.workJob.deleteMany({ where: removedJobs(fy) })).count;
      await tx.orderChangeLog.deleteMany({ where: { order: gone } });
      const orders = (await tx.order.deleteMany({ where: gone })).count;
      await tx.routePlan.deleteMany({ where: { jobs: { none: {} } } });
      const leave = (await tx.leaveRecord.deleteMany({ where: { to_date: { lte: lastDay(fy) } } })).count;
      const overtime = (await tx.overtimeEntry.deleteMany({ where: { work_date: { lte: lastDay(fy) } } })).count;
      const day_sheets = (await tx.daySheetEntry.deleteMany({ where: { day: { lte: lastDay(fy) } } })).count;
      const notifications = (await tx.notification.deleteMany({ where: { created_at: { lt: fy.end } } })).count;
      const whatsapp = (
        await tx.whatsAppMessage.deleteMany({ where: { created_at: { lt: fy.end }, status: { not: "QUEUED" } } })
      ).count;
      const counts = { orders, field_jobs, payment_requests, leave, overtime, day_sheets, notifications, whatsapp };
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
      return counts;
    },
    { timeout: 10 * 60_000, maxWait: 10_000 },
  );

  await saveRecord(year, { purged_at: new Date().toISOString(), purged_by: by.name, purged: done }, by.id);
  bumpResponseCache();
  console.info(`[fy-archive] removed ${fy.label} by ${by.name}:`, JSON.stringify(done));
  return done;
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
