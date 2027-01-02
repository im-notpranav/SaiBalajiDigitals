import { nameCashCustomers } from "../utils/cash-customer";
import { billPayable, billTotal, CREDIT_FIELDS, EPSILON } from "../utils/order-billing";
import { prisma } from "../utils/prisma";
import { istDay, round2, todayIst, type ReportRange } from "../utils/report-range";
import { daysFrom, groupBy, type Book, type Col, type Row, type View } from "./books";
import { add, orderWhere, type RegisterFilters } from "./registers";

/**
 * The two reports about bills (owner, 2027-01-02): Tax Invoice, one row for each bill, and Pending
 * 2nd Invoice & GRN, how long each CSM's bills wait for their signed copy and goods receipt note.
 * Like the other formats in books.ts, the page and the Excel file are both made from what is here.
 */
const BILL = {
  id: true, invoice_no: true, bill_amount: true, tax_amount: true, ...CREDIT_FIELDS, billing_date: true, created_at: true, amount_received: true, payment_received_at: true, is_cash: true,
  second_copy_on: true, grn_needed: true, grn_no: true, grn_received_on: true, promo_name: true, made_by_name: true,
  order: {
    select: {
      id: true, order_no: true, client_name: true, creator_name: true, created_by: true, po_number: true, work_details: true, status: true,
      stores: { orderBy: { s_no: "asc" }, select: { store_name: true, location: true, po_number: true, invoice_id: true, items: { select: { po_number: true } } } },
    },
  },
} as const;

const text = (key: string, head: string, w: number): Col => ({ key, head, kind: "text", w });
const money = (key: string, head: string, w: number): Col => ({ key, head, kind: "money", w, sum: true });
const joined = (xs: (string | null | undefined)[]) => [...new Set(xs.map((x) => x?.trim()).filter(Boolean))].join(", ");
const rupees = (n: number) => `₹${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(n)}`;
const shown = (d: Date) => istDay(d).split("-").reverse().join("-");
/** Aged from the date on the bill, as every other report does it. */
const dateOf = (b: { billing_date: Date | null; created_at: Date }) => istDay(b.billing_date ?? b.created_at);

type Bill = Awaited<ReturnType<typeof billsOf>>[number];
async function billsOf(where: object, f: RegisterFilters) {
  // A combined order's bills are on the order it went into.
  const bills = await prisma.invoice.findMany({ where: { ...where, order: { merged_into_id: null, ...orderWhere(f) } }, select: BILL });
  await nameCashCustomers(bills, (b) => b.order, (b) => b.order.stores);
  return bills.sort((a, b) => dateOf(a).localeCompare(dateOf(b)) || a.id - b.id);
}
/** The stores a bill names, or all of the order's when it names none. */
const storesOf = (b: Bill) => {
  const own = b.order.stores.filter((s) => s.invoice_id === b.id);
  return own.length ? own : b.order.stores;
};
/** The order's own PO, or else those of the bill's stores and their lines. */
const poOf = (b: Bill) => b.order.po_number?.trim() || joined(storesOf(b).flatMap((s) => [s.po_number, ...s.items.map((i) => i.po_number)]));

/** The quotation each order was made from, for an order whose client gave no PO. */
async function quotesOf(orders: number[]): Promise<Map<number, string>> {
  if (!orders.length) return new Map();
  const items = await prisma.quotationItem.findMany({ where: { order_id: { in: orders } }, select: { order_id: true, quotation: { select: { quote_no: true } } } });
  const by = new Map<number, string>();
  for (const i of items) by.set(i.order_id!, joined([...(by.get(i.order_id!)?.split(", ") ?? []), i.quotation.quote_no]));
  return by;
}

// ---------------------------------------------------------------------------------------

/** Every bill dated in these days, cash ones too, in the owner's columns. Billed is after credit notes. */
export async function taxInvoiceBook(r: ReportRange, f: RegisterFilters): Promise<Book> {
  const inside = { gte: r.start, lt: r.end };
  const today = todayIst();
  const bills = await billsOf({ OR: [{ billing_date: inside }, { billing_date: null, created_at: inside }] }, f);
  const quotes = await quotesOf([...new Set(bills.filter((b) => !poOf(b)).map((b) => b.order.id))]);
  const rows: Row[] = bills.map((b, n) => {
    const date = dateOf(b);
    const billed = billPayable(b);
    const received = round2(Number(b.amount_received ?? 0));
    // An order closed by hand has its balance written off: nobody waits for it, and Outstanding leaves it out too.
    const off = b.order.status === "Completed" && billed - received >= EPSILON;
    const pending = off ? 0 : round2(Math.max(0, billed - received));
    const po = poOf(b);
    const quote = po ? "" : (quotes.get(b.order.id) ?? "");
    return {
      order_id: b.order.id, invoice_id: b.id, closed: null, sno: n + 1, bill_no: b.is_cash ? `${b.invoice_no} (Cash)` : b.invoice_no, date, client: b.order.client_name, total: billTotal(b),
      payment: joined([received >= EPSILON ? `${rupees(received)}${b.payment_received_at ? ` On ${shown(b.payment_received_at)}` : ""}` : billed < EPSILON ? "Credited In Full" : off ? null : "Pending", off ? "Balance Written Off" : null]),
      accountant: b.made_by_name ?? "", order_no: b.order.order_no, copy: b.is_cash ? "N/A" : b.second_copy_on ? "Yes" : "", po: po || (quote && `Quote No : ${quote}`), quoted: quote ? "Yes" : null,
      grn_no: b.grn_no ?? "", grn: !b.grn_needed ? "N/A" : b.grn_received_on ? "Yes" : "", promo: b.promo_name?.trim() || b.order.work_details?.trim() || "", store: joined(storesOf(b).map((s) => s.store_name)), csm: b.order.creator_name,
      billed, received, pending, age: pending >= EPSILON ? daysFrom(date, today) : null,
    };
  });
  const cols: Col[] = [
    { key: "sno", head: "S.No", kind: "num", w: 7 }, text("bill_no", "In. No", 17), { key: "date", head: "Date", kind: "day", w: 12 }, text("client", "Customer Name", 32), money("total", "Total Value", 17), text("payment", "Payment Details", 24), text("accountant", "Accountant", 18),
    text("order_no", "Order No", 14), text("copy", "2nd Invoice", 9), text("po", "PO Number", 20), text("grn_no", "GRN No", 14), text("grn", "GRN", 8), text("promo", "Promo Name", 26), text("store", "Store Name", 30), text("csm", "CSM", 18),
    money("billed", "Billed", 17), money("received", "Received", 17),
    { ...money("pending", "Pending", 17), f: (x, at) => (round2(Number(x.billed) - Number(x.received)) === x.pending ? `ROUND(${at("billed")}-${at("received")},2)` : undefined) },
    { key: "age", head: "Payment Pending Days", kind: "age", w: 11, f: (x, at) => (x.age === null ? undefined : `TODAY()-${at("date")}`) },
  ];
  const view: View = {
    cols, rows, bands: [0, 31, 61], empty: "No bill was made in these dates.",
    stack: [{ keys: ["bill_no", "date", "sno"], w: 13 }, { keys: ["client", "store", "csm"], w: 17 }, { keys: ["order_no", "po"], w: 13 }, { keys: ["total", "accountant"], w: 13 }, { keys: ["payment"], w: 12 }, { keys: ["billed", "received"], w: 13 }, { keys: ["pending", "age"], w: 13 }, { keys: ["copy", "grn", "grn_no"], w: 10 }, { keys: ["promo"], w: 12 }],
  };
  const sum = (key: string) => add(rows, (x) => Number(x[key] ?? 0));
  const waiting = rows.filter((x) => Number(x.pending) >= EPSILON);
  return {
    title: "Tax Invoice", simple: view, detailed: view,
    figures: [
      { label: "Bills", value: rows.length, kind: "num", note: rows.length ? `${bills.filter((b) => b.is_cash).length} cash` : undefined },
      { label: "Total Value", value: sum("total"), kind: "money", note: "with tax" },
      { label: "Billed", value: sum("billed"), kind: "money", note: "after credit notes" },
      { label: "Received", value: sum("received"), kind: "money" },
      { label: "Pending", value: sum("pending"), kind: "money", note: `${waiting.length} bills` },
    ],
    groups: [groupBy("By CSM", "CSM", view, "csm", ["billed", "received", "pending"]), groupBy("By Customer", "Customer Name", view, "client", ["billed", "received", "pending"]), groupBy("By Accountant", "Accountant", view, "accountant", ["billed", "received", "pending"])],
  };
}

// ---------------------------------------------------------------------------------------

/** A paper is late after this many days. */
export const PAPER_DAYS = 15;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "01-Jan-2027", as the owner's heading has it. */
export const papersTitle = (today: string) => `Pending 2nd Invoice & GRN Report - as on ${today.slice(8)}-${MONTHS[Number(today.slice(5, 7)) - 1]}-${today.slice(0, 4)} (Ageing limit: ${PAPER_DAYS} days)`;

/** The eight figures, each a count or an amount of the bills that wait for one paper, young or late. */
export const PAPERS = (["copy", "grn"] as const).flatMap((paper) =>
  ([false, true] as const).flatMap((late) =>
    (["count", "amount"] as const).map((what) => ({ key: `${paper}${late ? 2 : 1}${what === "count" ? "" : "_amount"}`, paper, late, what, head: what === "amount" ? `Amount (${late ? "Above 15 Days" : "0-15 Days"})` : `${paper === "copy" ? "2nd Invoice" : "GRN"} ${late ? "Above 15 Days" : "0-15 Days"}` })),
  ),
);

/** One row for each CSM, and behind them every bill with a paper missing. Cash bills have none. */
export async function papersBook(f: RegisterFilters): Promise<Book> {
  const today = todayIst();
  const bills = (await billsOf({ is_cash: false, OR: [{ second_copy_on: null }, { grn_needed: true, grn_received_on: null }] }, f))
    // A bill cancelled by its credit notes waits for nothing, as in the monthly review.
    .filter((b) => billPayable(b) >= EPSILON);
  // A CSM's name may have been corrected since: one person is one row, under the name in use now.
  const names = new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(bills.flatMap((b) => b.order.created_by ?? []))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const lines: Row[] = bills
    .map((b): Row => {
      const date = dateOf(b);
      return {
        order_id: b.order.id, invoice_id: b.id, closed: null, csm: (b.order.created_by && names.get(b.order.created_by)) || b.order.creator_name, bill_no: b.invoice_no, date, client: b.order.client_name, order_no: b.order.order_no,
        store: joined(storesOf(b).map((s) => s.store_name)), po: poOf(b), amount: billPayable(b), copy: b.second_copy_on ? "Received" : "Pending", grn: !b.grn_needed ? "N/A" : b.grn_received_on ? "Received" : "Pending", age: daysFrom(date, today),
      };
    })
    .sort((a, b) => String(a.csm).localeCompare(String(b.csm)) || Number(b.age) - Number(a.age))
    .map((r, n) => ({ sno: n + 1, ...r }));
  const bands = [0, PAPER_DAYS + 1, PAPER_DAYS * 2 + 1];
  const detailed: View = {
    cols: [
      { key: "sno", head: "S.No", kind: "num", w: 7 }, text("csm", "CSM Name", 20), text("bill_no", "Invoice No", 17), { key: "date", head: "Invoice Date", kind: "day", w: 13 }, text("client", "Client Name", 32), text("order_no", "Order No", 14), text("store", "Store Name", 30), text("po", "PO Number", 18),
      money("amount", "Amount", 17), text("copy", "2nd Invoice", 12), text("grn", "GRN", 12), { key: "age", head: "Ageing Days", kind: "age", w: 10, f: (_, at) => `TODAY()-${at("date")}` },
    ],
    rows: lines, bands, empty: "Every 2nd invoice and GRN is received.",
    stack: [{ keys: ["bill_no", "date", "sno"], w: 14 }, { keys: ["client", "csm"], w: 18 }, { keys: ["order_no", "po"], w: 14 }, { keys: ["store"], w: 16 }, { keys: ["amount"], w: 14 }, { keys: ["copy", "grn"], w: 12 }, { keys: ["age"], w: 12 }],
  };
  const people = [...new Set(lines.map((r) => String(r.csm)))];
  const rows: Row[] = people.map((csm, n) => {
    const mine = lines.filter((r) => r.csm === csm);
    const of = (p: (typeof PAPERS)[number]) => mine.filter((r) => r[p.paper] === "Pending" && Number(r.age) > PAPER_DAYS === p.late);
    return { closed: null, sno: n + 1, csm, ...Object.fromEntries(PAPERS.map((p) => [p.key, p.what === "count" ? of(p).length : add(of(p), (r) => Number(r.amount))])) };
  });
  const cols: Col[] = [{ key: "sno", head: "S.No", kind: "num", w: 7 }, text("csm", "CSM Name", 24), ...PAPERS.map((p): Col => ({ key: p.key, head: p.head, kind: p.what === "count" ? "num" : "money", w: p.what === "count" ? 13 : 18, sum: true }))];
  const simple: View = { cols, rows, bands: [], empty: detailed.empty, stack: cols.map((c) => ({ keys: [c.key], w: c.key === "csm" ? 16 : c.key === "sno" ? 6 : c.kind === "money" ? 11 : 8.5 })) };
  const total = (key: string) => add(rows, (r) => Number(r[key]));
  return {
    title: "Pending 2nd Invoice & GRN", simple, detailed,
    figures: [
      { label: "2nd Invoice Pending", value: total("copy1") + total("copy2"), kind: "num", note: "bills" },
      { label: "2nd Invoice Above 15 Days", value: total("copy2_amount"), kind: "money", note: `${total("copy2")} bills` },
      { label: "GRN Pending", value: total("grn1") + total("grn2"), kind: "num", note: "bills" },
      { label: "GRN Above 15 Days", value: total("grn2_amount"), kind: "money", note: `${total("grn2")} bills` },
    ],
    groups: [], extra: { heading: papersTitle(today), bills: detailed },
  };
}
