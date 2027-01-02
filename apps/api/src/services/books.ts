import { printingLines } from "../controllers/reports-extra";
import { isSharedCash, nameCashCustomers, SHARED_CASH_NAME } from "../utils/cash-customer";
import { shortNames } from "../utils/client-short-names";
import { expenseLabel } from "../utils/expense-labels";
import { REDO_LABEL } from "../utils/order-redo";
import { billingFigures, billPayable, EPSILON } from "../utils/order-billing";
import { CLOSED_STATUSES } from "../utils/order-status";
import { isConfirmedLoss, itemBillable, LOSS_REMARKS } from "../utils/order-totals";
import { lineStories, NO_STORY } from "../utils/line-story";
import { payeeName } from "../utils/payment-payees";
import { prisma } from "../utils/prisma";
import { redoUnbilled } from "../utils/redo";
import { titleCase } from "../utils/title-case";
import { istDay, round2, todayIst, type ReportRange } from "../utils/report-range";
import { reviewBook, targetsBook } from "./csm-books";
import { papersBook, taxInvoiceBook } from "./invoice-books";
import { lineCosts } from "./profit";
import { add, closedOn, closedOrders, closeKind, FREE_LABEL, type Register, type RegisterFilters, type RegisterOrder } from "./registers";

/**
 * The owner's own Excel formats, as reports of the app (owner, 2026-12-30): Order Register, Pending
 * Orders, Outstanding, Closed Orders, Loss Orders, Expenses and Printing. Each has a detailed view,
 * column for column as the owner's file, and a simple view. The page and the Excel file are both made
 * from what is here, so they cannot differ; books-xlsx.ts turns it into the file.
 *
 * Improved on the files: a bill's amount stands once, on its first line, so the column can be added up;
 * free work counts as nothing; and the ageing of a closed order stops on the day it closed.
 */
export const BOOKS = ["orders", "unbilled", "receivables", "closed", "loss", "expenses", "printing", "targets", "review", "taxinvoices", "papers"] as const;
export type BookName = (typeof BOOKS)[number];
export const isBook = (name: string): name is BookName => (BOOKS as readonly string[]).includes(name);

export type Value = string | number | null;
export type Row = Record<string, Value>;
/** A "pct" is kept as Excel keeps it: 0.5 is 50%. */
export type Kind = "text" | "day" | "num" | "money" | "age" | "pct";
export interface Col {
  key: string;
  head: string;
  kind: Kind;
  /** Width in the Excel file. */
  w: number;
  sum?: boolean;
  /** The live formula, or nothing where the figure was not worked out that way. `at` gives a cell of the row. */
  f?: (row: Row, at: (key: string) => string) => string | undefined;
}
export interface View {
  cols: Col[];
  rows: Row[];
  /** The columns that share a column on the page, top line first, so that it needs no sideways scroll. */
  stack: { keys: string[]; w: number }[];
  /** Days from which an ageing turns amber, orange and red. */
  bands: number[];
  empty: string;
}
export interface Group {
  title: string;
  head: string;
  /** The column of the detailed view it gathers by, or null where a line counts under several names. */
  key: string | null;
  sums: string[];
  rows: { name: string; lines: number; sums: number[] }[];
  /** The columns of `sums`, where the detailed view has none like them. */
  cols?: Col[];
  /** What `lines` counts, when it is not the lines of the detailed view. */
  each?: string;
}
export interface Figure {
  label: string;
  value: number;
  kind: "money" | "num" | "age" | "pct";
  note?: string;
}
export interface Book {
  title: string;
  simple: View;
  detailed: View;
  figures: Figure[];
  groups: Group[];
  extra?: Record<string, unknown>;
}

const DAY_MS = 86_400_000;
/** Whole days between two dates, as Excel takes one from the other. */
export const daysFrom = (from: string, to: string) => Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS));
const REGISTER_BANDS = [31, 61, 91];
const PENDING_BANDS = [0, 30, 60];
const OUTSTANDING_BANDS = [0, 31, 61];
const joined = (xs: (string | null | undefined)[]) => [...new Set(xs.map((x) => x?.trim()).filter(Boolean))].join(", ");

/** Rows gathered under a name. Excel tells names apart without their case, so this does too. */
export function groupBy(title: string, head: string, view: View, key: string, sums: string[], by: "amount" | "name" = "amount"): Group {
  const m = new Map<string, { name: string; lines: number; sums: number[] }>();
  for (const r of view.rows) {
    const name = String(r[key] ?? "");
    if (!name) continue;
    const g = m.get(name.toLowerCase()) ?? { name, lines: 0, sums: sums.map(() => 0) };
    g.lines++;
    sums.forEach((s, i) => (g.sums[i] = round2(g.sums[i]! + Number(r[s] ?? 0))));
    m.set(name.toLowerCase(), g);
  }
  const rows = [...m.values()].sort((a, b) => (by === "name" ? a.name.localeCompare(b.name) : b.sums[0]! - a.sums[0]! || b.lines - a.lines));
  return { title, head, key, sums, rows };
}

// ---------------------------------------------------------------------------------------
// The lines of orders, as the owner's register keeps them

const LINE_COLS: Col[] = [
  { key: "sno", head: "S.No", kind: "num", w: 7 },
  { key: "date", head: "Date", kind: "day", w: 12 },
  { key: "client", head: "Client Name", kind: "text", w: 28 },
  { key: "store", head: "Store Name", kind: "text", w: 26 },
  { key: "location", head: "Location", kind: "text", w: 18 },
  { key: "order_no", head: "Order No", kind: "text", w: 14 },
  { key: "media", head: "Media", kind: "text", w: 28 },
  { key: "width", head: "Size (W) Inches", kind: "num", w: 10 },
  { key: "height", head: "Size (H) Inches", kind: "num", w: 10 },
  { key: "qty", head: "Qty", kind: "num", w: 8, sum: true },
  {
    key: "sft", head: "Total SFT", kind: "num", w: 12, sum: true,
    f: (r, at) => (Number(r.sft) > 0 && round2((Number(r.width) * Number(r.height) * Number(r.qty)) / 144) === r.sft ? `ROUND(${at("width")}*${at("height")}*${at("qty")}/144,2)` : undefined),
  },
  { key: "rate", head: "Rate", kind: "money", w: 12 },
  {
    key: "amount", head: "Amount (Without Tax)", kind: "money", w: 17, sum: true,
    f: (r, at) => {
      if (!Number(r.amount)) return undefined;
      const unit = r.per === "Piece" ? "qty" : "sft";
      return round2(Number(r[unit]) * Number(r.rate)) === r.amount ? `ROUND(${at(unit)}*${at("rate")},2)` : undefined;
    },
  },
  { key: "po", head: "PO Number", kind: "text", w: 16 },
  { key: "bill_no", head: "Invoice No", kind: "text", w: 16 },
  { key: "bill_amount", head: "Invoice Amount", kind: "money", w: 17, sum: true },
  { key: "billing", head: "Billing Status", kind: "text", w: 12 },
  { key: "csm", head: "CSM Name", kind: "text", w: 17 },
  { key: "remark", head: "Remarks", kind: "text", w: 22 },
  { key: "remark2", head: "Remarks 2", kind: "text", w: 26 },
  { key: "asof", head: "Today", kind: "day", w: 12, f: (r) => (r.closed ? undefined : "TODAY()") },
  { key: "age", head: "Order Ageing", kind: "age", w: 9, f: (_, at) => `${at("asof")}-${at("date")}` },
];
const LINE_STACK: View["stack"] = [
  { keys: ["order_no", "date", "sno"], w: 15 },
  { keys: ["client", "csm"], w: 13 },
  { keys: ["store", "location"], w: 13 },
  { keys: ["media", "po"], w: 13 },
  { keys: ["width", "height", "qty"], w: 9 },
  { keys: ["amount", "sft", "rate"], w: 13 },
  { keys: ["bill_no", "bill_amount"], w: 11 },
  { keys: ["billing", "remark", "remark2"], w: 12 },
  { keys: ["age", "asof"], w: 11 },
];
const heads = (cols: Col[], over: Record<string, string>) => cols.map((c) => (over[c.key] ? { ...c, head: over[c.key]! } : c));

const isClosed = (o: RegisterOrder) => CLOSED_STATUSES.includes(o.status as never) || !!o.merged_into_id;
const endOf = (o: RegisterOrder) => (isClosed(o) ? istDay(closedOn(o)) : null);

/** Why a line is on no bill, or nothing when it is ordinary work. An order closed free as a whole frees all its lines. */
function freeKind(o: RegisterOrder, i: RegisterOrder["items"][number]): string | null {
  if (i.redo_state === "REJECTED") return "Wasted Reprint";
  if (i.redo_state === "PENDING") return null;
  if (isConfirmedLoss(i)) return titleCase(FREE_LABEL[i.remarks!]!);
  return o.remarks && LOSS_REMARKS.has(o.remarks) && !o.merged_into_id && !o.invoices.length && isClosed(o) ? titleCase(FREE_LABEL[o.remarks]!) : null;
}

/** Every order's lines. With `pending`, only what is not on a bill yet, adding up to what is left to bill. */
function linesOf(orders: RegisterOrder[], pending = false): Row[] {
  const today = todayIst();
  const out: Row[] = [];
  for (const o of orders) {
    const figures = billingFigures(o);
    // A cancelled order is no sale (owner, 2027-01-01).
    const m = o.cancelled_at ? { ...figures, value: 0, left_to_bill: 0 } : figures;
    const closed = endOf(o);
    const billed = !!closed || (o.invoices.length > 0 && m.left_to_bill < EPSILON);
    const date = istDay(o.date);
    const asof = closed ?? today;
    const base: Row = { order_id: o.id, closed, date, client: o.client_name, order_no: o.order_no, csm: o.creator_name, asof, age: daysFrom(date, asof) };
    const whole = o.cancelled_at ? "Cancelled" : o.merged_into_no ? `Merged Into ${o.merged_into_no}` : o.stores.length > 0 && o.stores.every((s) => isSharedCash(s.store_name)) ? SHARED_CASH_NAME : null;
    const mine: Row[] = [];
    const shown = new Set<number>();
    for (const s of o.stores) {
      for (const i of o.items.filter((x) => x.order_store_id === s.id)) {
        if (pending && s.invoice_id) continue;
        if (s.invoice_id) shown.add(s.invoice_id);
        const free = freeKind(o, i);
        const redo = redoUnbilled(i) ? `${REDO_LABEL[i.redo_kind!]}, ${i.redo_state === "PENDING" ? "Waiting For Approval" : "Rejected"}` : null;
        mine.push({
          ...base, line_id: i.id, bill_id: s.invoice_id, store: s.store_name, location: s.location, media: i.media,
          width: Number(i.width_inches) || null, height: Number(i.height_inches) || null, qty: Number(i.qty), sft: Number(i.total_sft), rate: Number(i.rate), per: i.per_piece ? "Piece" : "Sq Ft",
          amount: o.cancelled_at ? 0 : itemBillable(i), po: i.po_number || o.po_number || "", bill_no: "", bill_amount: null,
          billing: o.cancelled_at ? "Cancelled" : billed || s.invoice_id ? "Done" : o.invoices.length ? "Part Billed" : "Pending",
          remark: joined([redo ?? free, whole]),
          remark2: joined([i.remarks_other_text, o.merged_into_id ? null : o.remarks_other_text, i.per_piece ? "Rate Per Piece" : null]),
        });
      }
    }
    // Amounts added to or taken off the whole order, and in Pending Orders the part billed already.
    const rest = round2((pending ? m.left_to_bill : m.value) - add(mine, (r) => Number(r.amount)));
    if (!mine.length || Math.abs(rest) >= EPSILON)
      mine.push({
        ...base, line_id: null, bill_id: null, store: mine.length ? "" : joined(o.stores.map((s) => s.store_name)), location: "", media: "", width: null, height: null, qty: null, sft: null, rate: null, per: "",
        amount: rest, po: o.po_number ?? "", bill_no: "", bill_amount: null, billing: o.cancelled_at ? "Cancelled" : billed ? "Done" : o.invoices.length ? "Part Billed" : "Pending",
        remark: joined([!o.items.length ? "No Line Items Yet" : pending && m.billed > 0 ? "Billed Already / Extra Or Less" : "Extra Or Less Amount", whole]), remark2: "",
      });
    // Each bill stands on its lines by number, and its amount only on the first of them.
    const loose = o.invoices.filter((b) => !shown.has(b.id));
    const priced = new Set<number>();
    mine.forEach((r, n) => {
      const own = o.invoices.filter((b) => b.id === r.bill_id);
      const bills = n === 0 ? [...own, ...loose] : own.length ? own : loose;
      const first = bills.filter((b) => !priced.has(b.id));
      first.forEach((b) => priced.add(b.id));
      r.bill_no = joined(bills.map((b) => b.invoice_no));
      r.bill_amount = first.length ? add(first, billPayable) : null;
    });
    out.push(...mine);
  }
  return out.map((r, n) => ({ sno: n + 1, ...r }));
}

const SIMPLE_COLS: Col[] = [
  { key: "sno", head: "S.No", kind: "num", w: 8 },
  { key: "date", head: "Date", kind: "day", w: 13 },
  { key: "client", head: "Client Company Name", kind: "text", w: 38 },
  { key: "order_no", head: "Order No", kind: "text", w: 16 },
  { key: "amount", head: "Total Amount", kind: "money", w: 19, sum: true },
  { key: "csm", head: "CSM Name", kind: "text", w: 22 },
  { key: "age", head: "Ageing", kind: "age", w: 11, f: (r, at) => (r.closed ? undefined : `TODAY()-${at("date")}`) },
];
/** One fact a column; only a tag stands under the fact it belongs to, so that the dates keep to one line. */
const UNDER: Record<string, string> = { tag: "kind", status: "audit" };
export const flat = (cols: Col[]): View["stack"] =>
  cols.filter((c) => !UNDER[c.key]).map((c) => ({
    keys: [c.key, ...cols.filter((x) => UNDER[x.key] === c.key).map((x) => x.key)],
    w: c.key === "sno" ? 9 : c.key === "client" ? (cols.length > 7 ? 17 : 26) : c.kind === "day" ? 13.5 : c.kind === "text" ? 14 : c.kind === "money" ? 13 : 11,
  }));

/** One row for each order, its amount the sum of its lines in the detailed view. */
function simpleOf(lines: Row[], more?: (order_id: number) => Row): Row[] {
  const by = new Map<Value, Row>();
  for (const l of lines) {
    const r = by.get(l.order_id!);
    if (r) r.amount = round2(Number(r.amount) + Number(l.amount));
    else by.set(l.order_id!, { order_id: l.order_id!, closed: l.closed ?? null, date: l.date!, client: l.client!, order_no: l.order_no!, amount: Number(l.amount), csm: l.csm!, age: l.age ?? null, ...more?.(Number(l.order_id)) });
  }
  return [...by.values()].map((r, n) => ({ sno: n + 1, ...r }));
}
const oldestFirst = (orders: RegisterOrder[]) => [...orders].sort((a, b) => a.date.getTime() - b.date.getTime() || a.id - b.id);
const orderCount = (rows: Row[]): Figure => ({ label: "Orders", value: rows.length, kind: "num" });

function lineBook(title: string, orders: RegisterOrder[], bands: number[], empty: string, over: { cols?: Record<string, string>; pending?: boolean; extra?: Col[]; more?: (id: number) => Row; order?: (o: RegisterOrder[]) => RegisterOrder[] } = {}): Book {
  const rows = linesOf((over.order ?? oldestFirst)(orders), over.pending);
  const extra = over.extra ?? [];
  const detailed: View = { cols: [...heads(LINE_COLS, over.cols ?? {}), ...extra], rows: over.more ? rows.map((r) => ({ ...r, ...over.more!(Number(r.order_id)) })) : rows, stack: LINE_STACK.map((s) => (s.keys[0] === "billing" ? { ...s, keys: ["billing", ...extra.map((c) => c.key), ...s.keys.slice(1)] } : s)), bands, empty };
  const simpleCols = [...SIMPLE_COLS, ...extra];
  const simple: View = { cols: simpleCols, rows: simpleOf(rows, over.more), stack: flat(simpleCols), bands, empty };
  return { title, simple, detailed, figures: [], groups: [groupBy("By CSM", "CSM Name", simple, "csm", ["amount"]), groupBy("By Client", "Client Name", simple, "client", ["amount"])] };
}

// ---------------------------------------------------------------------------------------

async function ordersBook(made: Register): Promise<Book> {
  const b = lineBook("Order Register", made.orders!, REGISTER_BANDS, "No order was made in these dates.", { cols: { asof: "Today / Closed On" } });
  const open = b.simple.rows.filter((r) => !r.closed);
  b.figures = [
    orderCount(b.simple.rows),
    { label: "Total Amount", value: add(b.simple.rows, (r) => Number(r.amount)), kind: "money", note: "without tax" },
    { label: "Billed", value: add(b.detailed.rows, (r) => Number(r.bill_amount ?? 0)), kind: "money", note: "with tax" },
    { label: "Open Over 90 Days", value: open.filter((r) => Number(r.age) > 90).length, kind: "num", note: "orders" },
  ];
  return b;
}

async function pendingBook(made: Register): Promise<Book> {
  const rows = made.data.rows as { order_id: number }[];
  const wanted = new Set(rows.map((r) => r.order_id));
  const b = lineBook("Pending Orders", made.orders!.filter((o) => wanted.has(o.id)), PENDING_BANDS, "Every order is billed.", {
    pending: true, cols: { client: "Company Name", store: "Store Name / Customer Name", location: "Area Name" },
  });
  const late = b.simple.rows.filter((r) => Number(r.age) > 30);
  b.figures = [
    { ...orderCount(b.simple.rows), label: "Pending Orders" },
    { label: "Pending Amount", value: add(b.simple.rows, (r) => Number(r.amount)), kind: "money", note: "without tax" },
    { label: "Above 30 Days", value: late.length, kind: "num", note: "orders" },
    { label: "Amount Above 30 Days", value: add(late, (r) => Number(r.amount)), kind: "money" },
  ];
  return b;
}

async function closedBook(made: Register): Promise<Book> {
  const orders = made.orders!;
  const info = new Map(orders.map((o) => {
    const m = billingFigures(o);
    return [o.id, { closed_as: o.items.length && !o.cancelled_at && o.items.every((i) => freeKind(o, i)) && !o.merged_into_id ? "Free Of Cost Work" : titleCase(closeKind(o)), received: m.received } as Row];
  }));
  const b = lineBook("Closed Orders", orders, REGISTER_BANDS, "No order closed in these dates.", {
    cols: { asof: "Closed On", age: "Days To Close" },
    extra: [{ key: "closed_as", head: "Closed As", kind: "text", w: 20 }],
    more: (id) => ({ closed_as: info.get(id)!.closed_as! }),
  });
  const as = groupBy("How They Closed", "Closed As", b.simple, "closed_as", ["amount"]);
  b.groups.unshift(as);
  const paid = as.rows.find((r) => r.name === "Paid In Full");
  b.figures = [
    { ...orderCount(b.simple.rows), label: "Closed Orders" },
    { label: "Total Amount", value: add(b.simple.rows, (r) => Number(r.amount)), kind: "money", note: "without tax" },
    { label: "Payment Completed", value: paid?.lines ?? 0, kind: "num", note: "orders" },
    { label: "Free Of Cost Work", value: as.rows.find((r) => r.name === "Free Of Cost Work")?.lines ?? 0, kind: "num", note: "orders" },
  ];
  return b;
}

// ---------------------------------------------------------------------------------------

/** Closed orders with work nobody paid for: free of cost, reprint, warranty, sample and the rest. No ageing. */
async function lossBook(r: ReportRange, f: RegisterFilters, full: boolean): Promise<Book> {
  const orders = oldestFirst((await closedOrders(r, f)).map((c) => c.o)).filter((o) => !o.cancelled_at && o.items.some((i) => freeKind(o, i)));
  const costs = full ? await lineCosts(orders) : null;
  const rows: Row[] = [];
  for (const o of orders) {
    const billed = o.items.some((i) => i.redo_state !== "PENDING" && !freeKind(o, i));
    for (const s of o.stores)
      for (const i of o.items.filter((x) => x.order_store_id === s.id)) {
        const kind = freeKind(o, i);
        if (!kind) continue;
        rows.push({
          order_id: o.id, line_id: i.id, closed: endOf(o), sno: rows.length + 1, date: istDay(o.date), closed_on: endOf(o), client: o.client_name, store: s.store_name, location: s.location, order_no: o.order_no, media: i.media,
          width: Number(i.width_inches) || null, height: Number(i.height_inches) || null, qty: Number(i.qty), sft: Number(i.total_sft), rate: Number(i.rate), per: i.per_piece ? "Piece" : "Sq Ft", amount: Number(i.amount),
          kind, tag: billed ? "Part Free" : "Fully Free", csm: o.creator_name, remark: joined([i.remarks_other_text, i.redo_reason, o.remarks_other_text]),
          ...(costs ? { cost: costs.get(i.id) ?? null } : {}),
        });
      }
  }
  // The line as first ordered, and who chose the reason (owner, 2027-01-02).
  const stories = await lineStories(rows.map((x) => Number(x.line_id)));
  rows.forEach((x) => Object.assign(x, stories.get(Number(x.line_id)) ?? NO_STORY));
  const said = (key: string, head: string, w: number): Col => ({ key, head, kind: "text", w });
  const line = new Map(LINE_COLS.map((c) => [c.key, c]));
  const pick = (key: string, over: Partial<Col> = {}): Col => ({ ...line.get(key)!, ...over });
  const cost: Col[] = full ? [{ key: "cost", head: "Production Cost", kind: "money", w: 17, sum: true }] : [];
  const cols: Col[] = [
    pick("sno"), pick("date"), { key: "closed_on", head: "Closed On", kind: "day", w: 12 }, pick("client"), pick("store"), pick("location"), pick("order_no"), pick("media"), pick("width"), pick("height"), pick("qty"), pick("sft"), pick("rate"),
    pick("amount", { head: "Loss Amount" }), ...cost, { key: "kind", head: "Reason", kind: "text", w: 20 }, { key: "tag", head: "Free Work", kind: "text", w: 13 }, pick("csm"), pick("remark", { w: 32 }),
    said("original", "Original Line", 34), said("again", "Printed Again As", 34), said("chosen_by", "Chosen By", 18), said("approved_by", "Approved By", 18),
  ];
  const empty = "No free work on an order closed in these dates.";
  const detailed: View = {
    cols, rows, bands: [], empty,
    stack: [{ keys: ["order_no", "date", "sno"], w: 15 }, { keys: ["client", "csm"], w: 13 }, { keys: ["store", "location"], w: 12 }, { keys: ["media", "original", "again"], w: 15 }, { keys: ["width", "height", "qty"], w: 9 }, { keys: ["amount", "sft", "rate"], w: 13 }, ...(full ? [{ keys: ["cost"], w: 15 }] : []), { keys: ["kind", "tag", "remark"], w: 13 }, { keys: ["chosen_by", "approved_by", "closed_on"], w: 14 }],
  };
  const reasons = new Map<number, Row>();
  for (const o of orders) {
    const mine = rows.filter((x) => x.order_id === o.id);
    // An order with a line whose cost is not known shows none, rather than too little.
    reasons.set(o.id, { kind: joined(mine.map((x) => String(x.kind))), tag: mine[0]!.tag!, age: null, ...(full ? { cost: mine.some((x) => x.cost == null) ? null : add(mine, (x) => Number(x.cost)) } : {}) });
  }
  const simpleCols: Col[] = [...SIMPLE_COLS.filter((c) => c.key !== "age").map((c) => (c.key === "amount" ? { ...c, head: "Total Loss Amount" } : c)), ...cost, { key: "kind", head: "Reason", kind: "text", w: 28 }, { key: "tag", head: "Free Work", kind: "text", w: 13 }];
  const simple: View = { cols: simpleCols, rows: simpleOf(rows, (id) => reasons.get(id)!), stack: flat(simpleCols), bands: [], empty };
  const fully = simple.rows.filter((x) => x.tag === "Fully Free");
  const missing = rows.filter((x) => full && x.cost == null).length;
  return {
    title: "Loss Orders", simple, detailed,
    figures: [
      { ...orderCount(simple.rows), label: "Orders With Free Work" },
      { label: "Loss Amount", value: add(rows, (x) => Number(x.amount)), kind: "money", note: "what the free work would sell for" },
      { label: "Fully Free", value: fully.length, kind: "num", note: "orders" },
      { label: "Part Free", value: simple.rows.length - fully.length, kind: "num", note: "orders" },
      ...(full ? [{ label: "Production Cost", value: add(rows, (x) => Number(x.cost ?? 0)), kind: "money" as const, note: missing ? `${missing} lines have no cost typed` : "only you see this" }] : []),
    ],
    groups: [groupBy("By Reason", "Reason", detailed, "kind", ["amount", "sft", ...(full ? ["cost"] : [])]), groupBy("By CSM", "CSM Name", detailed, "csm", ["amount"]), groupBy("By Media", "Media", detailed, "media", ["amount", "sft"]), groupBy("By Client", "Client Name", detailed, "client", ["amount"])],
  };
}

// ---------------------------------------------------------------------------------------

interface Owed {
  order_id: number; order_no: string; client: string; client_short: string; csm: string; po_number: string; stores: string; invoice_no: string; invoice_date: string;
  bill_amount: number; tax_amount: number; invoice_amount: number; advance_received: number; to_receive: number; credit_days: number; due_on: string; last_paid: string | null;
  /** A cash customer's mobile number. */
  cash_phone: string | null;
}
export const bracketOf = (days: number) => (days <= 30 ? "0–30" : days <= 60 ? "31–60" : "Above 60");
export interface ClientContact {
  name: string;
  short: string;
  person: string;
  phone: string;
  email: string;
}

/** Bills not paid in full, from the app's own bills. The dashboards are worked out from these rows. */
async function outstandingBook(made: Register): Promise<Book> {
  const today = todayIst();
  const bills = [...(made.data.rows as Owed[])].sort((a, b) => a.invoice_date.localeCompare(b.invoice_date) || a.order_id - b.order_id);
  const rows: Row[] = bills.map((x, n) => {
    const age = daysFrom(x.invoice_date, today);
    return {
      order_id: x.order_id, closed: null, sno: n + 1, bill_no: x.invoice_no, date: x.invoice_date, client: x.client, order_no: x.order_no, po: x.po_number, store: x.stores, csm: x.csm, bill_amount: x.invoice_amount, received: x.advance_received, amount: x.to_receive,
      age, bracket: bracketOf(age), due_on: x.due_on, last_paid: x.last_paid,
    };
  });
  const cols: Col[] = [
    { key: "sno", head: "S.No", kind: "num", w: 7 },
    { key: "bill_no", head: "Invoice No", kind: "text", w: 17 },
    { key: "date", head: "Invoice Date", kind: "day", w: 13 },
    { key: "client", head: "Client Name", kind: "text", w: 34 },
    { key: "order_no", head: "Order No", kind: "text", w: 14 },
    { key: "csm", head: "CSM Name", kind: "text", w: 18 },
    { key: "bill_amount", head: "Bill Amount (With Tax)", kind: "money", w: 17, sum: true },
    { key: "received", head: "Received", kind: "money", w: 17, sum: true },
    { key: "amount", head: "Outstanding", kind: "money", w: 17, sum: true, f: (r, at) => (round2(Number(r.bill_amount) - Number(r.received)) === r.amount ? `ROUND(${at("bill_amount")}-${at("received")},2)` : undefined) },
    { key: "age", head: "Days Outstanding", kind: "age", w: 12, f: (_, at) => `TODAY()-${at("date")}` },
    { key: "bracket", head: "Age Bracket", kind: "text", w: 12, f: (_, at) => `IF(${at("age")}<=30,"0–30",IF(${at("age")}<=60,"31–60","Above 60"))` },
    { key: "due_on", head: "Due On", kind: "day", w: 13 },
    { key: "last_paid", head: "Last Payment", kind: "day", w: 13 },
    { key: "po", head: "PO Number", kind: "text", w: 16 },
    { key: "store", head: "Store Name", kind: "text", w: 36 },
  ];
  const empty = "Every bill is paid.";
  const detailed: View = {
    cols, rows, bands: OUTSTANDING_BANDS, empty,
    stack: [{ keys: ["bill_no", "date", "sno"], w: 14 }, { keys: ["client", "csm"], w: 18 }, { keys: ["order_no", "po"], w: 13 }, { keys: ["store"], w: 14 }, { keys: ["bill_amount", "received"], w: 14 }, { keys: ["amount"], w: 16 }, { keys: ["age", "bracket"], w: 14 }, { keys: ["due_on", "last_paid"], w: 13 }],
  };
  const simple: View = { cols: SIMPLE_COLS.map((c) => (c.key === "date" ? { ...c, head: "Invoice Date" } : c.key === "amount" ? { ...c, head: "Total Outstanding" } : c)), rows, stack: flat(SIMPLE_COLS), bands: OUTSTANDING_BANDS, empty };
  const [short, all] = await Promise.all([shortNames(), prisma.client.findMany({ select: { name: true, contact_person: true, contact_number: true, email: true } })]);
  const contact = new Map(all.map((c) => [c.name.trim().toLowerCase(), c]));
  const clients: ClientContact[] = [...new Set(bills.map((b) => b.client))].map((name) => {
    const cash = bills.find((b) => b.client === name && b.cash_phone !== null);
    if (cash) return { name, short: name, person: name, phone: cash.cash_phone!, email: "" };
    const c = contact.get(name.trim().toLowerCase());
    return { name, short: short(name), person: c?.contact_person ?? "", phone: c?.contact_number ?? "", email: c?.email ?? "" };
  });
  return { title: "Outstanding", simple, detailed, figures: [], groups: [], extra: { clients } };
}

// ---------------------------------------------------------------------------------------

/** Money paid out on payment requests, by the day it was paid. */
async function expensesBook(r: ReportRange, f: RegisterFilters, withBanks: boolean): Promise<Book> {
  const today = todayIst();
  const [paid, banks] = await Promise.all([
    prisma.paymentRequest.findMany({
      where: { status: { in: ["PAID", "CLOSED"] }, paid_at: { gte: r.start, lt: r.end }, ...(f.csm || f.client ? { order: { ...(f.csm ? { created_by: f.csm } : {}), ...(f.client ? { client_name: f.client } : {}) } } : {}) },
      include: {
        order: { select: { id: true, order_no: true, client_name: true, creator_name: true, is_general: true, stores: { select: { store_name: true }, orderBy: { s_no: "asc" } } } },
        workJob: { select: { stores: { select: { orderStore: { select: { store_name: true } } } } } },
        requester: { select: { name: true } }, payee: { select: { name: true } }, payer: { select: { name: true } }, auditor: { select: { name: true } }, bank: { select: { short_name: true } },
        events: { where: { action: "APPROVE" }, orderBy: { id: "desc" }, take: 1, select: { actor: { select: { name: true } } } },
      },
      orderBy: [{ paid_at: "asc" }, { id: "asc" }],
    }),
    withBanks ? prisma.bankAccount.findMany({ where: { status: "ACTIVE" }, select: { short_name: true, account_name: true, bank_name: true, balance: true, balance_set_at: true }, orderBy: { short_name: "asc" } }) : null,
  ]);
  await nameCashCustomers(paid, (p) => p.order, (p) => [...p.order.stores, ...(p.workJob?.stores ?? []).map((s) => s.orderStore)]);
  const rows: Row[] = paid.map((p, n) => {
    const amount = Number(p.paid_amount ?? p.amount);
    const spent = p.expense_amount == null ? null : Number(p.expense_amount);
    const date = istDay(p.paid_at!);
    const closed = p.status === "CLOSED" ? istDay(p.closed_at ?? p.status_changed_at) : null;
    const audited = p.audited_at ? istDay(p.audited_at) : null;
    return {
      // An office expense hangs on a number of its own, not on an order that can be opened.
      order_id: p.order.is_general ? null : p.order.id, request_id: p.id, closed, sno: n + 1, date, person: payeeName(p), client: p.order.client_name,
      store: p.order.is_general ? "" : joined(p.workJob?.stores.length ? p.workJob.stores.map((s) => s.orderStore?.store_name) : p.order.stores.map((s) => s.store_name)),
      work: joined([expenseLabel(p.category), p.purpose]), order_no: p.order.order_no, through: p.bank?.short_name ?? "", amount, upi: p.upi_id ?? (p.upi_method === "QR" ? "QR" : ""), csm: p.order.creator_name, accepted: p.events[0]?.actor?.name ?? "",
      spent, balance: round2(amount - (spent ?? 0)), required: p.bill_details_required ? "Yes" : "No", status: closed ? "Closed" : "Pending", ccm: p.payer?.name ?? "",
      audit: audited ? "OK" : "Not Audited", audit_by: audited ? joined([p.auditor?.name, audited.split("-").reverse().join("-")]) : "", remark: p.remarks ?? "", other: joined([p.balance_note, p.expense_note]),
      age: daysFrom(date, closed ?? today),
    };
  });
  const text = (key: string, head: string, w: number): Col => ({ key, head, kind: "text", w });
  const cols: Col[] = [
    { key: "sno", head: "S.No", kind: "num", w: 7 }, { key: "date", head: "Date", kind: "day", w: 12 }, text("person", "Person Name", 22), text("client", "Company Name", 26), text("store", "Store Name", 26), text("work", "Work Details", 34), text("order_no", "Order Number", 14), text("through", "Through", 13),
    { key: "amount", head: "Amount", kind: "money", w: 15, sum: true }, text("upi", "UPI Number", 20), text("csm", "CSM", 16), text("accepted", "Accepted", 16),
    { key: "spent", head: "Expenses", kind: "money", w: 15, sum: true },
    { key: "balance", head: "Balance", kind: "money", w: 15, sum: true, f: (_, at) => `ROUND(${at("amount")}-${at("spent")},2)` },
    text("required", "Require Details", 10), text("status", "Status", 11), text("ccm", "CCM Name", 16), text("audit", "Audit", 12), text("audit_by", "Audited By", 24), text("remark", "Remarks", 28), text("other", "Other / Remarks", 28),
  ];
  const empty = "Nothing was paid in these dates.";
  const detailed: View = {
    cols, rows, bands: [], empty,
    stack: [{ keys: ["order_no", "date", "sno"], w: 14 }, { keys: ["person", "upi", "through"], w: 15 }, { keys: ["client", "store"], w: 14 }, { keys: ["work", "remark", "other"], w: 15 }, { keys: ["csm", "accepted", "ccm"], w: 13 }, { keys: ["amount", "spent", "balance"], w: 15 }, { keys: ["status", "required"], w: 11 }, { keys: ["audit", "audit_by"], w: 14 }],
  };
  const simpleCols: Col[] = [...SIMPLE_COLS.slice(0, 2), text("person", "Person Name", 24), ...SIMPLE_COLS.slice(2).map((c) => (c.key === "age" ? { ...c, head: "Ageing Till Closed" } : c)), text("status", "Status", 11), text("audit", "Audit", 13)];
  const simple: View = { cols: simpleCols, rows, stack: flat(simpleCols), bands: PENDING_BANDS, empty };
  const open = rows.filter((x) => x.status === "Pending");
  const unchecked = rows.filter((x) => x.audit !== "OK");
  return {
    title: "Expenses", simple, detailed,
    figures: [
      { label: "Paid", value: add(rows, (x) => Number(x.amount)), kind: "money", note: `${rows.length} payments` },
      { label: "Expenses", value: add(rows, (x) => Number(x.spent ?? 0)), kind: "money" },
      { label: "Balance", value: add(rows, (x) => Number(x.balance)), kind: "money", note: "paid, less expenses" },
      { label: "Pending", value: open.length, kind: "num", note: "not closed yet" },
      { label: "Not Audited", value: unchecked.length, kind: "num", note: "payments" },
      ...(banks ? [{ label: "Bank Balance", value: add(banks, (b) => Number(b.balance ?? 0)), kind: "money" as const, note: "in all banks now" }] : []),
    ],
    groups: [["By Person", "Person Name", "person"], ["By Bank", "Through", "through"], ["By CSM", "CSM", "csm"], ["By Company", "Company Name", "client"]].map(([title, head, key]) => groupBy(title!, head!, detailed, key!, ["amount", "spent", "balance"])),
    extra: banks ? { banks: banks.map((b, n) => ({ sno: n + 1, name: b.short_name, account: b.account_name, bank: b.bank_name, as_of: b.balance_set_at ? istDay(b.balance_set_at) : null, balance: b.balance == null ? null : Number(b.balance) })) } : undefined,
  };
}

// ---------------------------------------------------------------------------------------

/** What was printed, as the owner's printing sheet, with the totals it did not have. */
async function printingBook(r: ReportRange, f: RegisterFilters, viewer: { id: number; role: string }): Promise<Book> {
  const { rows: lines } = await printingLines(r, f, viewer);
  // A line begun in these dates and finished after them belongs to the later report.
  const mine = lines.filter((l) => l.date && l.date >= r.from && l.date <= r.to).sort((a, b) => a.date!.localeCompare(b.date!) || a.line_id - b.line_id);
  const rows: Row[] = mine.map((l, n) => ({
    order_id: l.order_id, line_id: l.line_id, closed: null, sno: n + 1, date: l.date, client: l.client, order_no: l.order_no, media: l.line_item, width: l.width || null, height: l.height || null, qty: l.qty, sft: l.sft,
    machine: l.machine ?? "Not Recorded", operators: l.operators || "Not Recorded", kind: l.redo ? REDO_LABEL[l.redo] : "New Work", state: l.done ? "Printed" : "Printing", csm: l.csm, store: l.store,
  }));
  const cols: Col[] = [
    { key: "sno", head: "S.No", kind: "num", w: 7 }, { key: "date", head: "Date", kind: "day", w: 13 }, { key: "client", head: "Customer Name", kind: "text", w: 30 }, { key: "order_no", head: "Order No", kind: "text", w: 14 }, { key: "media", head: "Media Name", kind: "text", w: 28 },
    { key: "width", head: "Size (W)", kind: "num", w: 10 }, { key: "height", head: "Size (H)", kind: "num", w: 10 }, { key: "qty", head: "Qty", kind: "num", w: 9, sum: true },
    { ...LINE_COLS.find((c) => c.key === "sft")!, head: "SFT" },
    { key: "machine", head: "Print", kind: "text", w: 20 }, { key: "operators", head: "Printed By", kind: "text", w: 24 }, { key: "kind", head: "Kind Of Print", kind: "text", w: 16 }, { key: "state", head: "Status", kind: "text", w: 11 },
  ];
  const empty = "Nothing was printed in these dates.";
  const detailed: View = {
    cols, rows, bands: [], empty,
    stack: [{ keys: ["order_no", "date", "sno"], w: 14 }, { keys: ["client"], w: 18 }, { keys: ["media"], w: 17 }, { keys: ["width", "height", "qty"], w: 10 }, { keys: ["sft"], w: 9 }, { keys: ["machine", "operators"], w: 16 }, { keys: ["kind", "state"], w: 12 }],
  };
  const by = new Map<string, Row>();
  for (const x of rows) {
    const key = `${x.date}|${x.order_id}`;
    const s = by.get(key) ?? { order_id: x.order_id!, closed: null, date: x.date!, client: x.client!, order_no: x.order_no!, lines: 0, qty: 0, sft: 0, csm: x.csm! };
    by.set(key, { ...s, lines: Number(s.lines) + 1, qty: round2(Number(s.qty) + Number(x.qty)), sft: round2(Number(s.sft) + Number(x.sft)) });
  }
  const num = (key: string, head: string, w: number): Col => ({ key, head, kind: "num", w, sum: true });
  const simpleCols: Col[] = [...SIMPLE_COLS.slice(0, 4), num("lines", "Lines", 9), num("qty", "Qty", 10), num("sft", "Total SFT", 14), SIMPLE_COLS[5]!];
  const simple: View = { cols: simpleCols, rows: [...by.values()].map((x, n) => ({ sno: n + 1, ...x })), stack: flat(simpleCols), bands: [], empty };
  // A line two people printed counts under both, as in their own totals.
  const people = new Map<string, { name: string; lines: number; sums: number[] }>();
  for (const l of mine)
    for (const [, name] of l.worker_entries.length ? l.worker_entries : [[0, "Not Recorded"] as [number, string]]) {
      const p = people.get(name) ?? { name, lines: 0, sums: [0] };
      people.set(name, { name, lines: p.lines + 1, sums: [round2(p.sums[0]! + l.sft)] });
    }
  const again = rows.filter((x) => x.kind !== "New Work");
  return {
    title: "Printing", simple, detailed,
    figures: [
      { label: "SFT Printed", value: add(rows, (x) => Number(x.sft)), kind: "num" },
      { label: "Lines", value: rows.length, kind: "num" },
      { label: "Orders", value: new Set(rows.map((x) => x.order_id)).size, kind: "num" },
      { label: "SFT Printed Again", value: add(again, (x) => Number(x.sft)), kind: "num", note: "reprint and warranty" },
    ],
    groups: [
      groupBy("Daily Totals", "Date", detailed, "date", ["sft", "qty"], "name"),
      { title: "By Operator", head: "Printed By", key: null, sums: ["sft"], rows: [...people.values()].sort((a, b) => b.sums[0]! - a.sums[0]!) },
      groupBy("By Machine", "Print", detailed, "machine", ["sft", "qty"]),
      groupBy("By Media", "Media Name", detailed, "media", ["sft", "qty"]),
      groupBy("New And Reprint", "Kind Of Print", detailed, "kind", ["sft", "qty"]),
    ],
  };
}

// ---------------------------------------------------------------------------------------

/** `month` is for the monthly review alone. `made` is the register the first four reports stand on. `sees` says who gets the production cost and the banks. */
export function buildBook(name: BookName, made: Register | null, r: ReportRange | null, f: RegisterFilters, viewer: { id: number; role: string }, sees: { cost: boolean; banks: boolean }, month = ""): Promise<Book> {
  if (name === "targets") return targetsBook(r!, f);
  if (name === "review") return reviewBook(month, f);
  if (name === "taxinvoices") return taxInvoiceBook(r!, f);
  if (name === "papers") return papersBook(f);
  if (name === "orders") return ordersBook(made!);
  if (name === "unbilled") return pendingBook(made!);
  if (name === "receivables") return outstandingBook(made!);
  if (name === "closed") return closedBook(made!);
  if (name === "loss") return lossBook(r!, f, sees.cost);
  if (name === "expenses") return expensesBook(r!, f, sees.banks);
  return printingBook(r!, f, viewer);
}
