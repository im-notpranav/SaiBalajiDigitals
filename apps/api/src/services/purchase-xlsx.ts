import type { ShownBill } from "../controllers/purchases.controller";
import { fyStartOf } from "../utils/report-range";
import { titleCase } from "../utils/title-case";
import { letter, reportWorkbook, XSheet, type Style, type XCell } from "./report-xlsx";

/**
 * The purchase register as the owner keeps it in Excel (owner, 2027-01-02): a blue band with the
 * name of the file, yellow headings in red, and a pale red behind order numbers and behind bill
 * numbers that were entered twice.
 */

const BAND = "0066FF", YELLOW = "FFFF00", RED = "FF0000", PALE_RED = "FFC7CE", BRANCH_BLUE = "0066FF";
const HEAD: Style = { bold: true, color: RED, fill: YELLOW, align: "center", wrap: true, border: true };
const TEXT: Style = { align: "left", wrap: true, border: true };
const MID: Style = { align: "center", wrap: true, border: true };
const DAY: Style = { align: "center", fmt: "day", border: true };
const MONEY: Style = { align: "right", fmt: "num", border: true };
const TOTAL: Style = { bold: true, fill: YELLOW, border: true };

const dmy = (day: string) => day.split("-").reverse().join("-");
/** "2026-27", or the first and the last of them when the dates cross an April. */
const yearOf = (day: string) => {
  const y = Number(fyStartOf(day).slice(0, 4));
  return `${y}-${String(y + 1).slice(-2)}`;
};

const COLS: { head: string; width: number; cell: (b: ShownBill, i: number) => XCell }[] = [
  { head: "S.No", width: 7, cell: (_, i) => ({ v: i + 1, s: MID }) },
  { head: "Date", width: 13, cell: (b) => ({ v: b.bill_date, s: DAY }) },
  { head: "Supplier Name", width: 32, cell: (b) => ({ v: titleCase(b.supplier.name), s: TEXT }) },
  { head: "In. No", width: 18, cell: (b) => ({ v: b.bill_no, s: b.repeated ? { ...MID, fill: PALE_RED, bold: true } : MID }) },
  { head: "IW No", width: 12, cell: (b) => ({ v: b.inward_no ?? "", s: MID }) },
  { head: "Order No", width: 14, cell: (b) => ({ v: b.order?.order_no ?? "", s: b.order ? { ...MID, fill: PALE_RED } : MID }) },
  { head: "Branch", width: 14, cell: (b) => ({ v: titleCase(b.branch ?? ""), s: { ...MID, bold: true, color: BRANCH_BLUE } }) },
  { head: "Amount", width: 15, cell: (b) => ({ v: b.amount, s: MONEY }) },
  { head: "Payment", width: 26, cell: (b) => ({ v: b.paid_on ? [dmy(b.paid_on), b.paid_mode, b.paid_ref].filter(Boolean).join(", ") : "Not Paid", s: b.paid_on ? TEXT : { ...TEXT, color: RED } }) },
  { head: "Remarks", width: 28, cell: (b) => ({ v: b.remarks ?? "", s: TEXT }) },
  { head: "Admin", width: 18, cell: (b) => ({ v: titleCase(b.bought_by_name ?? ""), s: TEXT }) },
  { head: "Paid By", width: 18, cell: (b) => ({ v: titleCase(b.paid_by_name ?? ""), s: TEXT }) },
  { head: "GST2", width: 9, cell: (b) => ({ v: b.gst2b_ok ? "Yes" : "No", s: MID }) },
];

export function purchaseWorkbook(bills: ShownBill[], from: string, to: string): Promise<Buffer> {
  const x = new XSheet("Purchase File");
  const n = COLS.length;
  x.columns = COLS.map((c) => ({ width: c.width }));
  const years = [...new Set([yearOf(from), yearOf(to)])].join(" To ");
  x.across(1, 1, n, { v: `Sai Balaji Digitals Pvt Ltd ( ${years} ) Purchase File`, s: { bold: true, size: 16, color: "FFFFFF", fill: BAND, align: "center" } }, 30);
  COLS.forEach((c, i) => x.set(2, i + 1, { v: c.head, s: HEAD }));
  x.heights.set(2, 24);
  bills.forEach((b, k) => COLS.forEach((c, i) => x.set(3 + k, i + 1, c.cell(b, k))));
  const last = 2 + bills.length;
  if (!bills.length) x.across(3, 1, n, { v: "No Purchase Bills In These Dates", s: { align: "center" } });
  else {
    const at = COLS.findIndex((c) => c.head === "Amount") + 1;
    COLS.forEach((_, i) => x.set(last + 1, i + 1, { v: i === 2 ? "Total" : "", s: TOTAL }));
    x.set(last + 1, at, { v: Math.round(bills.reduce((s, b) => s + b.amount, 0) * 100) / 100, f: `SUBTOTAL(109,${letter(at)}3:${letter(at)}${last})`, s: { ...TOTAL, align: "right", fmt: "num" } });
    x.filter = `A2:${letter(n)}${last}`;
  }
  x.freeze = { rows: 2, cols: 0 };
  x.headRow = 2;
  return reportWorkbook([x]);
}
