import { letter, LIGHT_ORANGE, reportWorkbook, XSheet, type Style, type XCell } from "./report-xlsx";
import { MODE_NAME, type Book } from "./petty-cash";
import { titleCase } from "../utils/title-case";

/**
 * Petty cash in the owner's two Excel formats (owner, 2027-01-02): Payments, with the yellow Cash
 * In Counter under it, and Received. The simple file has the owner's columns and no others; the
 * detailed one adds its own after them.
 */

const HEAD_BLUE = "0066FF", ORANGE = "FF7A00", YELLOW = "FFFF00", RED = "FF0000";
const HEAD: Style = { bold: true, color: "FFFFFF", fill: HEAD_BLUE, align: "center", wrap: true, border: true };
const TEXT: Style = { align: "left", wrap: true, border: true };
const MID: Style = { align: "center", border: true };
const DAY: Style = { align: "center", fmt: "day", border: true };
const SNO: Style = { bold: true, align: "center", border: true };
const ORDER: Style = { bold: true, color: HEAD_BLUE, align: "center", border: true };
const EXTRA: Style = { bold: true, color: ORANGE, align: "center", border: true };
const RS: Style = { align: "right", fmt: "money", border: true };
const TOTAL: Style = { bold: true, fill: LIGHT_ORANGE, border: true };
const COUNTER: Style = { bold: true, color: RED, fill: YELLOW, border: true, size: 12 };

interface Col<T> {
  head: string;
  width: number;
  style: Style;
  of: (row: T, i: number) => XCell["v"];
  /** What the column comes to, for the last row. */
  total?: number;
}

export interface PettyFile {
  name: string;
  from: string;
  to: string;
  person?: string;
  detailed: boolean;
  book: Book;
}

const dmy = (day: string) => day.split("-").reverse().join("-");

function sheet<T>(name: string, f: PettyFile, cols: Col<T>[], rows: T[], after: [label: string, amount: number][]): XSheet {
  const x = new XSheet(name);
  const n = cols.length;
  x.columns = cols.map((c) => ({ width: c.width }));
  const title = `Petty Cash ${name}: ${f.name}, ${dmy(f.from)} To ${dmy(f.to)}${f.person ? `, ${f.person}` : ""}`;
  x.across(1, 1, n, { v: title, s: { ...HEAD, size: 14, wrap: false } }, 28);
  cols.forEach((c, i) => x.set(2, i + 1, { v: c.head, s: HEAD }));
  x.heights.set(2, 32);
  rows.forEach((r, k) => cols.forEach((c, i) => x.set(3 + k, i + 1, { v: c.of(r, k), s: c.style })));
  let at = 3 + rows.length;
  if (!rows.length) x.across(at++, 1, n, { v: "Nothing In These Dates", s: { align: "center" } });
  else {
    const last = at - 1;
    x.filter = `A2:${letter(n)}${last}`;
    cols.forEach((c, i) =>
      x.set(at, i + 1, c.total === undefined ? { v: i === 1 ? "Total" : "", s: TOTAL } : { v: c.total, f: `SUBTOTAL(109,${letter(i + 1)}3:${letter(i + 1)}${last})`, s: { ...TOTAL, align: "right", fmt: "money" } }),
    );
    at++;
  }
  // Under the amounts, the words before them.
  const money = cols.findIndex((c) => c.head === "Amount") + 1;
  for (const [label, amount] of after) {
    x.across(at, 1, money - 1, { v: label, s: { ...COUNTER, align: "right" } }, 22).set(at, money, { v: amount, s: { ...COUNTER, align: "right", fmt: "money" } });
    at++;
  }
  x.freeze = { rows: 2, cols: 0 };
  x.headRow = 2;
  return x;
}

export function paymentsSheet(f: PettyFile): XSheet {
  const { book } = f;
  type Row = Book["payments"][number];
  const cols: Col<Row>[] = [
    { head: "S.No", width: 7, style: SNO, of: (_, i) => i + 1 },
    { head: "Date", width: 13, style: DAY, of: (r) => r.day },
    { head: "Person Name", width: 24, style: TEXT, of: (r) => r.person_name },
    { head: "Extra", width: 8, style: EXTRA, of: (r) => r.extra_people || "" },
    { head: "Order Number", width: 16, style: ORDER, of: (r) => r.order?.order_no ?? "" },
    { head: "Particulars / Details", width: 42, style: TEXT, of: (r) => titleCase(r.particulars) },
    { head: "Amount", width: 15, style: RS, of: (r) => r.amount, total: book.totals.payments },
    { head: "NSD", width: 18, style: MID, of: (r) => r.paid_by ?? "" },
    { head: "Remarks", width: 30, style: TEXT, of: (r) => r.remarks ?? "" },
  ];
  if (f.detailed)
    cols.push(
      { head: "Client", width: 28, style: TEXT, of: (r) => r.order?.client_name ?? "" },
      { head: "Paid In", width: 12, style: MID, of: (r) => r.modes },
      { head: "Given", width: 15, style: RS, of: (r) => r.given, total: book.totals.given },
      { head: "Extra Paid", width: 15, style: RS, of: (r) => r.extra || null, total: book.totals.extra },
      { head: "Returned", width: 15, style: RS, of: (r) => r.returned || null, total: book.totals.returned },
      { head: "Spent", width: 15, style: RS, of: (r) => r.spent, total: book.totals.spent },
      { head: "Status", width: 14, style: MID, of: (r) => (r.settled ? "Settled" : "Not Settled") },
    );
  return sheet("Payments", f, cols, book.payments, [["Cash In Counter", book.closing.cash], ...(f.detailed ? ([["UPI And Bank", book.closing.bank]] as [string, number][]) : [])]);
}

export function receivedSheet(f: PettyFile): XSheet {
  const { book } = f;
  type Row = Book["received"][number];
  const cols: Col<Row>[] = [
    { head: "S.No", width: 7, style: SNO, of: (_, i) => i + 1 },
    { head: "Date", width: 13, style: DAY, of: (r) => r.day },
    { head: "Payment Received From", width: 34, style: TEXT, of: (r) => titleCase(r.from) },
    { head: "Order Number", width: 16, style: ORDER, of: (r) => r.order?.order_no ?? "" },
    { head: "Amount", width: 15, style: RS, of: (r) => r.amount, total: book.totals.received },
  ];
  if (f.detailed)
    cols.push(
      { head: "Client", width: 28, style: TEXT, of: (r) => r.order?.client_name ?? "" },
      { head: "Received In", width: 13, style: MID, of: (r) => MODE_NAME[r.mode] },
      { head: "Reference", width: 22, style: TEXT, of: (r) => r.reference ?? "" },
      { head: "Note", width: 30, style: TEXT, of: (r) => r.note ?? "" },
    );
  return sheet("Received", f, cols, book.received, []);
}

export const pettyWorkbook = (f: PettyFile, kind: "payments" | "received" | "both") =>
  reportWorkbook([...(kind !== "received" ? [paymentsSheet(f)] : []), ...(kind !== "payments" ? [receivedSheet(f)] : [])]);
