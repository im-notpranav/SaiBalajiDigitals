import type { Prisma } from "@prisma/client";
import { outstandingReport, lineWaits, PENDING_STAGES } from "../controllers/reports-open";
import { nameCashCustomers } from "../utils/cash-customer";
import { shortNames } from "../utils/client-short-names";
import { billingFigures, EPSILON, installedLeftToBill } from "../utils/order-billing";
import { closedAt, currentStage } from "../utils/order-stage";
import { CLOSED_STATUSES, OPEN_STATUSES } from "../utils/order-status";
import { isConfirmedLoss, itemBillable, LOSS_REMARKS, ratesWaiting } from "../utils/order-totals";
import { countedLines, isPrintable, redoUnbilled, storeLines } from "../utils/redo";
import { REDO_LABEL } from "../utils/order-redo";
import { currentBranch } from "../utils/branch-scope";
import { manyBranches } from "../utils/branch-tags";
import { prisma } from "../utils/prisma";
import { ageBucket, bucketLabels, calendarDays, istDay, mean1, monthLabel, monthsOf, pct, round2, type ReportRange } from "../utils/report-range";
import { ROLE_LABEL } from "../utils/roles";
import { addDays, dayKey } from "../utils/work-allocation";
import { DAY_STATUS_FILL } from "./attendance-daily";
import { monthSpan } from "../utils/attendance-month";
import { staffDays, totalsOf, type DayStatus } from "./staff-days";
import type { Cell, Fill, Sheet } from "./styled-xlsx";
import type { TargetFilter } from "./csm-targets";

/**
 * The registers under Reports (owner, 2026-12-28): Order Register, Unbilled Work, Receivables,
 * Closed Register and Attendance Register. Each gives the page its figures and the Excel file its
 * sheets from the same rows. Profit & Loss is in profit.ts.
 */
export interface RegisterFilters {
  csm?: number;
  client?: string;
  /** The orders of one cash customer, by their mobile number. */
  phone?: string;
  /** What the file calls the client. */
  label?: string;
  /** CSM Targets alone: what its page is narrowed by. */
  target?: TargetFilter;
}
export interface Register {
  data: Record<string, unknown>;
  sheets: Sheet[];
  /** The orders behind the rows, for the owner's own formats in books.ts. Never sent to the page. */
  orders?: RegisterOrder[];
}

export const REGISTER_INCLUDE = {
  items: { orderBy: [{ order_store_id: "asc" }, { s_no: "asc" }], include: { assignments: { select: { assigned_at: true } } } },
  stores: { orderBy: { s_no: "asc" }, include: { invoice: { select: { created_at: true } } } },
  adjustments: { where: { status: "Approved" } },
  invoices: true,
  payments: { select: { amount: true, paid_on: true } },
  billRequests: { where: { status: { in: ["REQUESTED", "SUBMITTED", "RETURNED"] } }, select: { status: true } },
  branch: { select: { name: true } },
} satisfies Prisma.OrderInclude;
export type RegisterOrder = Prisma.OrderGetPayload<{ include: typeof REGISTER_INCLUDE }>;
/** Orders of the registers as read, with their cash customers named. */
export async function named(orders: RegisterOrder[]): Promise<RegisterOrder[]> {
  await nameCashCustomers(orders, (o) => o, (o) => o.stores);
  return orders;
}

export const orderWhere = (f: RegisterFilters) => ({ ...(f.csm ? { created_by: f.csm } : {}), ...(f.client ? { client_name: { equals: f.client, mode: "insensitive" as const } } : {}), ...(f.phone ? { cashCustomer: { is: { phone: f.phone } } } : {}) });
export const add = <T>(xs: T[], of: (x: T) => number) => round2(xs.reduce((s, x) => s + of(x), 0));

/** Why a line, or a whole order, is not billed. */
export const FREE_LABEL: Record<string, string> = {
  FreeOfCost: "Free of cost",
  UnderWarranty: "Under warranty",
  Reprint: "Reprint",
  Sample: "Sample",
  Recce: "Recce",
  Other: "Other, not billed",
};
export const NORMAL = "Normal";

/** A line made again is fitted by itself, even when its store was installed before. */
const lineFitted = (i: RegisterOrder["items"][number], s: { installed_at: Date | null }) => !!(i.installed_at || (!i.redo_state && s.installed_at));

/** The kind of work one line is, for the reports. */
const lineKind = (i: RegisterOrder["items"][number]) =>
  redoUnbilled(i) ? `${REDO_LABEL[i.redo_kind!]}, ${i.redo_state === "PENDING" ? "waiting for approval" : "rejected"}` : isConfirmedLoss(i) ? FREE_LABEL[i.remarks!]! : i.is_transport ? "Transportation" : NORMAL;

/** The kinds of work in an order: billed, free for one reason or another, or both. */
export function casesOf(o: Pick<RegisterOrder, "items" | "remarks" | "merged_into_id" | "is_lump_sum" | "cancelled_at">): string[] {
  if (o.cancelled_at) return ["Cancelled"];
  const free = new Set(o.items.filter(isConfirmedLoss).map((i) => FREE_LABEL[i.remarks!]!));
  // An order closed with a remark of its own. A merged order carries one the system wrote.
  if (o.remarks && LOSS_REMARKS.has(o.remarks) && !o.merged_into_id) free.add(FREE_LABEL[o.remarks]!);
  const billed = !o.items.length || o.items.some((i) => !isConfirmedLoss(i) && !redoUnbilled(i));
  return [...(o.is_lump_sum ? ["Lump sum"] : billed ? [NORMAL] : []), ...free];
}

export const STAGES = ["Not started", "In production", "To be installed", "To be billed", "Part billed or paid", "Waiting for payment", "Closed"] as const;
export type Stage = (typeof STAGES)[number];
const STAGE_OF: Record<string, Stage> = {
  "Unassigned / ready to bill": "Not started",
  "In production": "In production",
  "Awaiting installation": "To be installed",
  "Awaiting billing": "To be billed",
  "Pending (billing / payment)": "Part billed or paid",
  "Awaiting payment": "Waiting for payment",
};
export const STAGE_FILL: Record<Stage, Fill> = {
  "Not started": "grey", "In production": "blue", "To be installed": "purple", "To be billed": "amber", "Part billed or paid": "amber", "Waiting for payment": "red", Closed: "green",
};
export function stageOf(o: RegisterOrder): { stage: Stage; days: number | null } {
  const at = currentStage(o);
  return at ? { stage: STAGE_OF[at.stage]!, days: calendarDays(at.since) } : { stage: "Closed", days: null };
}

export const CLOSE_KINDS = ["Paid in full", "Closed by admin", "Nothing to bill", "Merged", "Cancelled"] as const;
export const closeKind = (o: Pick<RegisterOrder, "status" | "merged_into_id" | "closed_auto" | "cancelled_at">): (typeof CLOSE_KINDS)[number] =>
  o.cancelled_at ? "Cancelled" : o.merged_into_id ? "Merged" : o.status === "PaymentReceived" ? "Paid in full" : o.closed_auto ? "Nothing to bill" : "Closed by admin";
/** When a closed order closed: the moment kept on it, or its last payment. */
export const closedOn = (o: RegisterOrder): Date => o.closed_at ?? closedAt(o);

/** What every order row shows. */
export function baseRow(o: RegisterOrder, short: (n: string) => string) {
  const m = billingFigures(o);
  return {
    order_id: o.id,
    order_no: o.order_no,
    order_date: istDay(o.date),
    client: o.client_name,
    client_short: short(o.client_name),
    csm: o.creator_name,
    po_number: o.po_number ?? "",
    stores: [...new Set(o.stores.map((s) => (s.location && s.location !== s.store_name ? `${s.store_name} (${s.location})` : s.store_name)))].join(", "),
    store_count: o.stores.length,
    media: [...new Set(o.items.map((i) => i.media))].join(", "),
    lines: countedLines(o.items).length,
    // What the client ordered: work made again is not counted twice.
    sft: add(storeLines(o.items), (i) => Number(i.total_sft)),
    cases: casesOf(o),
    // A cancelled order is no sale (owner, 2027-01-01).
    value: o.cancelled_at ? 0 : m.value,
    billed: m.billed,
    tax: m.tax,
    received: m.received,
    to_collect: o.status === "Completed" ? 0 : m.outstanding,
    left_to_bill: o.cancelled_at ? 0 : m.left_to_bill,
  };
}
type Base = ReturnType<typeof baseRow>;

export const inr = (n: number): Cell => ({ inr: n });
export const day = (d: string | null | undefined): Cell => (d ? { day: d } : "");
export const slash = (d: string) => d.split("-").reverse().join("-");
/** "01-04-2026 to 28-12-2026, CSM Ravi, client Samsung". */
export async function noteOf(f: RegisterFilters, r?: ReportRange): Promise<string> {
  const csm = f.csm ? await prisma.user.findUnique({ where: { id: f.csm }, select: { name: true } }) : null;
  const at = currentBranch();
  const branch = at !== null && (await manyBranches()) ? await prisma.branch.findUnique({ where: { id: at }, select: { name: true } }) : null;
  return [r ? `${slash(r.from)} to ${slash(r.to)}` : `As on ${slash(istDay(new Date()))}`, branch && `Branch: ${branch.name}`, csm && `CSM: ${csm.name}`, (f.label ?? f.client) && `Client: ${f.label ?? f.client}`].filter(Boolean).join("    ");
}
export const summary = (title: string, note: string, rows: [string, Cell][]): Sheet => ({ name: "Summary", title, note, head: ["Figure", "Value"], widths: [44, 24], left: [0], rows, empty: "", report: true });
/** A detail sheet. The total row adds up the columns named in `sum`. */
export function table(name: string, title: string, note: string, cols: [head: string, width: number, left?: boolean][], rows: Cell[][], sum: number[] = [], freeze = 1, counted: Cell[][] = rows): Sheet {
  const value = (c: Cell | undefined) => (typeof c === "number" ? c : typeof c === "object" && "inr" in c ? c.inr : 0);
  const money = (n: number) => rows.some((r) => typeof r[n] === "object" && "inr" in (r[n] as object));
  return {
    name, title, note,
    head: cols.map((c) => c[0]),
    widths: cols.map((c) => c[1]),
    left: cols.flatMap((c, i) => (c[2] ? [i] : [])),
    rows, empty: "Nothing here for these filters.", freeze, report: true,
    total: cols.map((_, i): Cell => (i === 0 ? "Total" : sum.includes(i) ? (money(i) ? inr(add(counted, (r) => value(r[i]))) : add(counted, (r) => value(r[i]))) : "")),
  };
}

/** Rows gathered under a name, the biggest first. */
function group<T>(rows: T[], by: (r: T) => string, amount: (r: T) => number) {
  const m = new Map<string, T[]>();
  for (const r of rows) m.set(by(r), [...(m.get(by(r)) ?? []), r]);
  return [...m].map(([name, xs]) => ({ name, orders: xs.length, amount: add(xs, amount) })).sort((a, b) => b.amount - a.amount || b.orders - a.orders);
}
const caseCounts = (rows: { cases: string[] }[]) =>
  [NORMAL, "Lump sum", ...Object.values(FREE_LABEL)].map((name) => ({ name, orders: rows.filter((r) => r.cases.includes(name)).length })).filter((c) => c.orders > 0);

const ID_COLS: [string, number, boolean?][] = [["Order No", 14], ["Order date", 13], ["Client", 30, true], ["CSM", 18, true], ["PO No", 16]];
const idCells = (r: Base): Cell[] => [r.order_no, day(r.order_date), r.client, r.csm, r.po_number];

// ---------------------------------------------------------------------------------------

/** Every order made in the dates, open or closed, billed or free. */
export async function orderRegister(r: ReportRange, f: RegisterFilters, forExcel: boolean): Promise<Register> {
  const [orders, short] = await Promise.all([
    prisma.order.findMany({ where: { ...orderWhere(f), date: { gte: r.start, lt: r.end } }, include: REGISTER_INCLUDE, orderBy: [{ date: "desc" }, { id: "desc" }] }).then(named),
    shortNames(),
  ]);
  const rows = orders.map((o) => {
    const { stage, days } = stageOf(o);
    return {
      ...baseRow(o, short),
      stage,
      /** What the status reads as: a closed order says how it closed. */
      status: stage === "Closed" ? (o.merged_into_id ? `Merged into ${o.merged_into_no}` : closeKind(o)) : stage,
      stage_days: days,
      closed_on: stage === "Closed" ? istDay(closedOn(o)) : null,
    };
  });
  const open = rows.filter((x) => x.stage !== "Closed");
  const totals = {
    orders: rows.length,
    value: add(rows, (x) => x.value),
    open: open.length,
    open_value: add(open, (x) => x.value),
    closed: rows.length - open.length,
    billed: add(rows, (x) => x.billed),
    received: add(rows, (x) => x.received),
    free: rows.filter((x) => x.cases.some((c) => Object.values(FREE_LABEL).includes(c))).length,
  };
  const stages = STAGES.map((stage) => {
    const xs = rows.filter((x) => x.stage === stage);
    return { stage, orders: xs.length, value: add(xs, (x) => x.value) };
  });
  const by_month = monthsOf(r).map((m) => {
    const xs = rows.filter((x) => x.order_date.startsWith(m));
    return { label: monthLabel(m), orders: xs.length, value: add(xs, (x) => x.value) };
  });
  const by_csm = group(rows, (x) => x.csm, (x) => x.value);
  const data = { totals, stages, cases: caseCounts(rows), by_month, by_csm, rows };
  if (!forExcel) return { data, sheets: [], orders };

  const note = await noteOf(f, r);
  const t = "Sai Balaji Digitals - Order Register";
  const storeOf = new Map(orders.flatMap((o) => o.stores.map((s) => [s.id, s] as const)));
  return {
    data,
    orders,
    sheets: [
      summary(t, note, [
        ["Orders made", totals.orders], ["Value of those orders", inr(totals.value)], ["Open now", totals.open], ["Value still open", inr(totals.open_value)], ["Closed", totals.closed],
        ["Billed, before tax", inr(totals.billed)], ["Received", inr(totals.received)], ["Orders with free work", totals.free],
        ...stages.map((s): [string, Cell] => [`Status: ${s.stage}`, s.orders]),
        ...data.cases.map((c): [string, Cell] => [`Kind of work: ${c.name}`, c.orders]),
      ]),
      table("Orders", t, note, [...ID_COLS, ["Status", 22], ["Days in status", 11], ["Kind of work", 22, true], ["Stores", 9], ["Store names", 40, true], ["Lines", 8], ["SFT", 12], ["Order value", 17], ["Billed", 17], ["Tax", 14], ["Received", 17], ["To collect", 17], ["Closed on", 13]],
        rows.map((x) => [...idCells(x), { text: x.status, fill: STAGE_FILL[x.stage] }, x.stage_days ?? "", x.cases.join(", "), x.store_count, x.stores, x.lines, x.sft, inr(x.value), inr(x.billed), inr(x.tax), inr(x.received), inr(x.to_collect), day(x.closed_on)]),
        [8, 10, 11, 12, 13, 14, 15, 16]),
      table("Line items", t, note, [["Order No", 14], ["Order date", 13], ["Client", 30, true], ["Store", 30, true], ["Location", 18, true], ["Line item", 30, true], ["Width (in)", 10], ["Height (in)", 10], ["Qty", 8], ["SFT", 11], ["Charged by", 11], ["Rate", 13], ["Billable amount", 17], ["Kind of work", 18], ["Printed", 9], ["Installed", 10]],
        orders.flatMap((o) => o.items.map((i): Cell[] => {
          const s = storeOf.get(i.order_store_id)!;
          return [o.order_no, day(istDay(o.date)), o.client_name, s.store_name, s.location, i.media, Number(i.width_inches), Number(i.height_inches), Number(i.qty), Number(i.total_sft), i.per_piece ? "Piece" : "Sq ft", inr(Number(i.rate)), inr(o.cancelled_at ? 0 : itemBillable(i)), o.cancelled_at ? "Cancelled" : lineKind(i), i.is_transport ? "" : i.production_completed ? "Yes" : "No", i.is_transport ? "" : lineFitted(i, s) ? "Yes" : "No"];
        })), [8, 9, 12]),
      table("By CSM", t, note, [["CSM", 26, true], ["Orders", 10], ["Order value", 18]], by_csm.map((c) => [c.name, c.orders, inr(c.amount)]), [1, 2]),
      table("By month", t, note, [["Month", 14], ["Orders", 10], ["Order value", 18]], by_month.map((m) => [m.label, m.orders, inr(m.value)]), [1, 2]),
    ],
  };
}

/** One order's stores, lines and bills, for the row that opens. */
export async function orderLines(id: number) {
  const o = await prisma.order.findUnique({ where: { id }, include: REGISTER_INCLUDE });
  if (!o || o.is_general) return null;
  await named([o]);
  return {
    lines: o.items.map((i) => {
      const s = o.stores.find((x) => x.id === i.order_store_id)!;
      return {
        id: i.id, store: s.store_name, location: s.location, media: i.media, width: Number(i.width_inches), height: Number(i.height_inches), qty: Number(i.qty), sft: Number(i.total_sft), per_piece: i.per_piece,
        rate: Number(i.rate), amount: itemBillable(i), kind: lineKind(i),
        state: i.is_transport ? "Not printed" : !isPrintable(i) ? (i.redo_state === "PENDING" ? "Waiting for approval" : "Wasted") : lineFitted(i, s) ? "Installed" : i.production_completed ? "Printed" : i.started_at ? "Printing" : "Waiting",
      };
    }),
    bills: o.invoices.map((b) => ({ id: b.id, no: b.invoice_no, date: b.billing_date ? istDay(b.billing_date) : null, amount: Number(b.bill_amount), tax: Number(b.tax_amount), credit: add([b], (x) => Number(x.credit_amount) + Number(x.credit_tax)), received: Number(b.amount_received ?? 0) })),
  };
}

// ---------------------------------------------------------------------------------------

const WAIT_EDGES = [7, 15, 30, 60];

/** Orders with a number whose work is not on a bill yet, or not all of it. */
export async function unbilledWork(f: RegisterFilters): Promise<Register> {
  const now = new Date();
  const [orders, short] = await Promise.all([
    prisma.order.findMany({ where: { ...orderWhere(f), status: { in: OPEN_STATUSES }, merged_into_id: null }, include: REGISTER_INCLUDE, orderBy: [{ date: "asc" }, { id: "asc" }] }).then(named),
    shortNames(),
  ]);
  const flow = new Map(PENDING_STAGES.map((s) => [s, { orders: 0, amount: 0 }]));
  const rows = orders.flatMap((o) => {
    const b = baseRow(o, short);
    if (o.invoices.length && b.left_to_bill < EPSILON) return [];
    const ready = Math.min(b.left_to_bill, installedLeftToBill(o));
    const storeOf = new Map(o.stores.map((s) => [s.id, s]));
    const at = countedLines(o.items).flatMap((i) => {
      const w = lineWaits(i, storeOf.get(i.order_store_id)!, o.created_at);
      return w && (w.stage !== "Billing" || ready >= EPSILON) ? [{ ...w, amount: itemBillable(i) }] : [];
    });
    // Work not ready yet is shared over its stages by their lines, so the stages add up to what is left.
    const running = at.filter((w) => w.stage !== "Billing");
    const runningSum = add(running, (w) => w.amount);
    const rest = round2(b.left_to_bill - ready);
    for (const stage of PENDING_STAGES) {
      const xs = at.filter((w) => w.stage === stage);
      if (!xs.length && !(stage === "Billing" && ready >= EPSILON)) continue;
      const s = flow.get(stage)!;
      s.orders += 1;
      s.amount += stage === "Billing" ? ready : runningSum > 0 ? (rest * add(xs, (w) => w.amount)) / runningSum : 0;
    }
    const stages = PENDING_STAGES.filter((s) => at.some((w) => w.stage === s));
    const ask = o.billRequests[0]?.status;
    const next =
      !o.items.length ? "CSM to add line items"
      : ratesWaiting(o.items) ? "Low rate waits for approval"
      : ask === "SUBMITTED" ? "Bill with Accounts to confirm"
      : ask ? "Bill asked from the CSM"
      : ready >= EPSILON ? "Ready: ask for the bill"
      : stages.includes("Not started") ? "Give it to a machine"
      : stages.includes("Production") ? "Finish printing"
      : stages.includes("Installation") ? "Finish installing"
      : "Nothing to bill: close the order";
    const days = calendarDays(o.date, now);
    return [{ ...b, stages, next, ready: round2(ready), rest, days, bucket: ageBucket(days, WAIT_EDGES) }];
  });
  const totals = { orders: rows.length, left: add(rows, (x) => x.left_to_bill), ready: add(rows, (x) => x.ready), ready_orders: rows.filter((x) => x.ready >= EPSILON).length, rest: add(rows, (x) => x.rest), part_billed: rows.filter((x) => x.billed > 0).length, oldest: Math.max(0, ...rows.map((x) => x.days)) };
  const stages = PENDING_STAGES.map((stage) => ({ stage, orders: flow.get(stage)!.orders, amount: round2(flow.get(stage)!.amount) }));
  const by_age = bucketLabels(WAIT_EDGES).map((label) => {
    const xs = rows.filter((x) => x.bucket === label);
    return { label, orders: xs.length, amount: add(xs, (x) => x.left_to_bill) };
  });
  const by_csm = group(rows, (x) => x.csm, (x) => x.left_to_bill);
  const by_client = group(rows, (x) => x.client, (x) => x.left_to_bill).map((c) => ({ ...c, short: short(c.name) }));
  const note = await noteOf(f);
  const t = "Sai Balaji Digitals - Unbilled Work";
  return {
    orders,
    data: { totals, stages, by_age, by_csm, by_client, rows },
    sheets: [
      summary(t, note, [
        ["Orders not fully billed", totals.orders], ["Left to bill, before tax", inr(totals.left)], ["Installed and ready to bill", inr(totals.ready)], ["Still being made or installed", inr(totals.rest)], ["Orders billed in part", totals.part_billed], ["Oldest order (days)", totals.oldest],
        ...stages.map((s): [string, Cell] => [`At ${s.stage}`, inr(s.amount)]),
        ...by_age.map((a): [string, Cell] => [`${a.label} days old`, inr(a.amount)]),
      ]),
      table("Unbilled orders", t, note, [...ID_COLS, ["Days old", 10], ["Where the work is", 26, true], ["Next step", 28, true], ["Store names", 40, true], ["Lines", 8], ["SFT", 12], ["Order value", 17], ["Billed so far", 17], ["Ready to bill", 17], ["Not ready yet", 17], ["Left to bill", 17], ["Kind of work", 20, true]],
        rows.map((x) => [...idCells(x), x.days, x.stages.join(", "), x.next, x.stores, x.lines, x.sft, inr(x.value), inr(x.billed), inr(x.ready), inr(x.rest), inr(x.left_to_bill), x.cases.join(", ")]), [9, 10, 11, 12, 13, 14, 15]),
      table("By client", t, note, [["Client", 34, true], ["Orders", 10], ["Left to bill", 18]], by_client.map((c) => [c.name, c.orders, inr(c.amount)]), [1, 2]),
      table("By CSM", t, note, [["CSM", 26, true], ["Orders", 10], ["Left to bill", 18]], by_csm.map((c) => [c.name, c.orders, inr(c.amount)]), [1, 2]),
    ],
  };
}

// ---------------------------------------------------------------------------------------

interface Owed {
  order_id: number; order_no: string; order_date: string; client: string; client_short: string; contact: string; csm: string; po_number: string; stores: string;
  invoice_no: string; invoice_date: string; bill_amount: number; tax_amount: number; invoice_amount: number; advance_received: number; to_receive: number;
  days: number; bucket: string; credit_days: number; overdue_days: number; last_paid: string | null;
}

/** Bills not paid in full. The rows are the Outstanding report's own, so the two always agree. */
export async function receivables(f: RegisterFilters): Promise<Register> {
  const [built, short] = await Promise.all([outstandingReport(f), shortNames()]);
  const rows = (built.data.rows as Owed[])
    .map((x) => ({ ...x, due_on: addDays(x.invoice_date, x.credit_days), state: x.overdue_days > 0 ? "Overdue" : x.credit_days - x.days <= 7 ? "Due in 7 days" : "Not due yet" }))
    .sort((a, b) => b.overdue_days - a.overdue_days || b.days - a.days);
  const late = rows.filter((x) => x.overdue_days > 0);
  const soon = rows.filter((x) => x.state === "Due in 7 days");
  const totals = {
    bills: rows.length, orders: new Set(rows.map((x) => x.order_id)).size, billed: add(rows, (x) => x.invoice_amount), received: add(rows, (x) => x.advance_received), to_receive: add(rows, (x) => x.to_receive),
    overdue: add(late, (x) => x.to_receive), overdue_bills: late.length, soon: add(soon, (x) => x.to_receive), soon_bills: soon.length,
  };
  const by_age = built.data.by_age as { label: string; invoices: number; to_receive: number }[];
  const by_client = group(rows, (x) => x.client, (x) => x.to_receive).map((c) => ({ name: c.name, short: short(c.name), bills: c.orders, amount: c.amount, overdue: add(late.filter((x) => x.client === c.name), (x) => x.to_receive) }));
  const by_csm = group(rows, (x) => x.csm, (x) => x.to_receive).map((c) => ({ name: c.name, bills: c.orders, amount: c.amount }));
  const note = await noteOf(f);
  const t = "Sai Balaji Digitals - Receivables";
  return {
    data: { totals, by_age, by_client, by_csm, rows },
    sheets: [
      summary(t, note, [
        ["To collect, with tax", inr(totals.to_receive)], ["Bills not paid in full", totals.bills], ["Orders", totals.orders], ["Billed on them, with tax", inr(totals.billed)], ["Received on them", inr(totals.received)],
        ["Overdue", inr(totals.overdue)], ["Bills overdue", totals.overdue_bills], ["Falling due in 7 days", inr(totals.soon)],
        ...by_age.map((a): [string, Cell] => [`${a.label} days since the bill`, inr(a.to_receive)]),
      ]),
      table("Bills to collect", t, note, [["Order No", 14], ["Bill No", 16], ["Bill date", 13], ["Client", 30, true], ["Contact", 28, true], ["CSM", 18, true], ["PO No", 16], ["Before tax", 16], ["Tax", 14], ["Bill total", 17], ["Received", 17], ["To collect", 17], ["Days since bill", 10], ["Credit days", 9], ["Due on", 13], ["Overdue days", 10], ["State", 15], ["Last payment", 13], ["Store names", 40, true]],
        rows.map((x) => [x.order_no, x.invoice_no, day(x.invoice_date), x.client, x.contact, x.csm, x.po_number, inr(x.bill_amount), inr(x.tax_amount), inr(x.invoice_amount), inr(x.advance_received), inr(x.to_receive), x.days, x.credit_days, day(x.due_on), x.overdue_days || "", { text: x.state, fill: x.state === "Overdue" ? "red" : x.state === "Due in 7 days" ? "amber" : "green" }, day(x.last_paid), x.stores]), [7, 8, 9, 10, 11], 2),
      table("By client", t, note, [["Client", 34, true], ["Bills", 10], ["To collect", 18], ["Overdue", 18]], by_client.map((c) => [c.name, c.bills, inr(c.amount), inr(c.overdue)]), [1, 2, 3]),
      table("By CSM", t, note, [["CSM", 26, true], ["Bills", 10], ["To collect", 18]], by_csm.map((c) => [c.name, c.bills, inr(c.amount)]), [1, 2]),
    ],
  };
}

// ---------------------------------------------------------------------------------------

/** Closed orders in the dates, by the day they closed. */
export async function closedOrders(r: ReportRange, f: RegisterFilters) {
  // An order is never closed after its last change, which is a column the database can search.
  const orders = await named(await prisma.order.findMany({ where: { ...orderWhere(f), status: { in: CLOSED_STATUSES }, updated_at: { gte: r.start } }, include: REGISTER_INCLUDE }));
  return orders
    .map((o) => ({ o, on: closedOn(o) }))
    .filter(({ on }) => on >= r.start && on < r.end)
    .sort((a, b) => b.on.getTime() - a.on.getTime() || b.o.id - a.o.id);
}

export async function closedRegister(r: ReportRange, f: RegisterFilters): Promise<Register> {
  const [closed, short] = await Promise.all([closedOrders(r, f), shortNames()]);
  const rows = closed.map(({ o, on }) => ({
    ...baseRow(o, short),
    closed_on: istDay(on),
    how: closeKind(o),
    merged_into: o.merged_into_no,
    note: o.merged_into_id ? "" : (o.remarks_other_text ?? ""),
    written_off: round2(Number(o.write_off_amount ?? 0)),
    days: calendarDays(o.date, on),
  }));
  const own = rows.filter((x) => x.how !== "Merged" && x.how !== "Cancelled");
  const totals = { orders: rows.length, value: add(rows, (x) => x.value), received: add(rows, (x) => x.received), written_off: add(rows, (x) => x.written_off), written_off_orders: rows.filter((x) => x.written_off > 0).length, avg_days: mean1(own.map((x) => x.days)), free: own.filter((x) => !x.cases.includes(NORMAL) && !x.cases.includes("Lump sum")).length };
  const by_how = CLOSE_KINDS.map((how) => {
    const xs = rows.filter((x) => x.how === how);
    return { how, orders: xs.length, value: add(xs, (x) => x.value), share: pct(xs.length, rows.length) };
  });
  const by_month = monthsOf(r).map((m) => {
    const xs = rows.filter((x) => x.closed_on.startsWith(m));
    return { label: monthLabel(m), orders: xs.length, value: add(xs, (x) => x.value) };
  });
  const SPEED: [string, number][] = [["Within a week", 7], ["8 to 15 days", 15], ["16 to 30 days", 30], ["31 to 60 days", 60], ["Over 60 days", Infinity]];
  const speed = SPEED.map(([label, to], i) => ({ label, orders: own.filter((x) => x.days <= to && x.days > (i ? SPEED[i - 1]![1] : -1)).length }));
  const cases = caseCounts(own);
  const note = await noteOf(f, r);
  const t = "Sai Balaji Digitals - Closed Register";
  return {
    orders: closed.map((c) => c.o),
    data: { totals, by_how, by_month, speed, cases, rows },
    sheets: [
      summary(t, note, [
        ["Orders closed", totals.orders], ["Their value", inr(totals.value)], ["Received", inr(totals.received)], ["Written off", inr(totals.written_off)], ["Orders with only free work", totals.free], ["Average days from order to close", totals.avg_days ?? ""],
        ...by_how.map((h): [string, Cell] => [h.how, h.orders]), ...cases.map((c): [string, Cell] => [`Kind of work: ${c.name}`, c.orders]), ...speed.map((s): [string, Cell] => [s.label, s.orders]),
      ]),
      table("Closed orders", t, note, [...ID_COLS, ["Closed on", 13], ["How it closed", 18], ["Merged into", 14], ["Days taken", 9], ["Kind of work", 24, true], ["Remark", 34, true], ["Store names", 40, true], ["SFT", 12], ["Order value", 17], ["Billed", 17], ["Tax", 14], ["Received", 17], ["Written off", 17]],
        rows.map((x) => [...idCells(x), day(x.closed_on), { text: x.how, fill: x.how === "Paid in full" ? "green" : x.how === "Merged" ? "grey" : x.how === "Nothing to bill" ? "blue" : "amber" }, x.merged_into ?? "", x.days, x.cases.join(", "), x.note, x.stores, x.sft, inr(x.value), inr(x.billed), inr(x.tax), inr(x.received), inr(x.written_off)]), [12, 13, 14, 15, 16, 17]),
      table("By month", t, note, [["Month", 14], ["Orders closed", 12], ["Order value", 18]], by_month.map((m) => [m.label, m.orders, inr(m.value)]), [1, 2]),
    ],
  };
}

// ---------------------------------------------------------------------------------------

const MARK: Record<DayStatus, string> = { PRESENT: "P", HALF_DAY: "H", ABSENT: "A", ON_LEAVE: "L", DAY_OFF: "–", OVERTIME: "OT" };

/** An attendance month: everyone's days, and how each day went. */
export async function attendanceRegister(month: string): Promise<Register> {
  const { from, to } = monthSpan(month);
  const people = await staffDays(from, to, { openToday: true, csms: true });
  const rows = people.map((p) => {
    const t = totalsOf(p);
    const due = t.full_days + t.half_days + t.absent + t.leave;
    return { ...t, role: ROLE_LABEL[p.role] ?? p.role, rate: pct(t.days, due), marks: p.days.map((d) => ({ day: d.day, status: d.status, off: d.day_off, minutes: d.minutes, overtime: d.overtime_minutes })) };
  });
  const dates = Array.from({ length: Math.round((to.getTime() - from.getTime()) / 86_400_000) }, (_, i) => addDays(dayKey(from), i));
  const daily = dates.map((d, i) => {
    const on = (...s: DayStatus[]) => people.filter((p) => p.days[i]?.status && s.includes(p.days[i]!.status!)).length;
    return { day: d, off: people[0]?.days[i]?.day_off ?? null, present: on("PRESENT"), half: on("HALF_DAY"), absent: on("ABSENT"), leave: on("ON_LEAVE"), overtime: on("OVERTIME") };
  });
  const due = add(rows, (x) => x.full_days + x.half_days + x.absent + x.leave);
  const totals = { people: rows.length, rate: pct(add(rows, (x) => x.days), due), days: add(rows, (x) => x.days), half: add(rows, (x) => x.half_days), absent: add(rows, (x) => x.absent), leave: add(rows, (x) => x.leave), minutes: add(rows, (x) => x.minutes), overtime_minutes: add(rows, (x) => x.overtime_minutes) };
  const t = "Sai Balaji Digitals - Attendance Register";
  const note = `${monthLabel(month)}    P present, H half day, A absent, L leave, OT overtime only, – Sunday or holiday`;
  return {
    data: { month, totals, daily, rows },
    sheets: [
      summary(t, note, [["People", totals.people], ["Attendance", totals.rate == null ? "" : `${totals.rate}%`], ["Days worked", totals.days], ["Half days", totals.half], ["Days absent", totals.absent], ["Days on leave", totals.leave], ["Duty hours", { min: totals.minutes }], ["Approved overtime hours", { min: totals.overtime_minutes }]]),
      { ...table("Totals per person", t, note, [["Name", 28, true], ["Code", 10], ["Role", 12], ["Full days", 10], ["Half days", 10], ["Days worked", 10], ["Absent", 10], ["On leave", 10], ["Attendance", 11], ["Duty hours", 12], ["Overtime hours", 12]],
        rows.map((x) => [x.name, x.emp_code, x.role, x.full_days, x.half_days, x.days, x.absent, x.leave, x.rate == null ? "" : `${x.rate}%`, { min: x.minutes }, { min: x.overtime_minutes }]), [3, 4, 5, 6, 7]) },
      { ...table("Day by day", t, note, [["Name", 28, true], ["Role", 11], ...dates.map((d): [string, number] => [String(Number(d.slice(8))), 5])], rows.map((x) => [x.name, x.role, ...x.marks.map((m): Cell => (m.status ? { text: MARK[m.status], fill: DAY_STATUS_FILL[m.status] } : ""))])), total: undefined },
      table("Each date", t, note, [["Date", 13], ["Present", 10], ["Half day", 10], ["Absent", 10], ["On leave", 10], ["Overtime only", 12], ["Holiday", 22, true]], daily.map((d) => [day(d.day), d.present, d.half, d.absent, d.leave, d.overtime, d.off ?? ""]), [1, 2, 3, 4, 5]),
    ],
  };
}

export const isMonth = (s: unknown): s is string => typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
