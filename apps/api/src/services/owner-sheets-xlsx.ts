import type { Book, Row } from "./books";
import { groupSheet, styleOf, viewSheet } from "./books-xlsx";
import { PAPER_DAYS, PAPERS } from "./invoice-books";
import { BLUE, letter, LIGHT_ORANGE, ORANGE, PALE_BLUE, PALE_ORANGE, place, S, XSheet, type Style } from "./report-xlsx";
import { round2 } from "../utils/report-range";

/**
 * The three files that look exactly as the owner's own sheets do (owner, 2027-01-02): Tax Invoice,
 * Pending 2nd Invoice & GRN, and the CSM Monthly Review of the admin meeting. Their own sheet comes
 * first; the sheets behind it are written as in every other report.
 */
const YELLOW = "FFFF00", RED_TEXT = "FF0000", PALE_RED = "FFD6D6", DARK_GREEN = "1E8E4E";
const line: Style = { border: true };
const money: Style = { ...line, align: "right", fmt: "money" };
const count: Style = { ...line, align: "center", fmt: "int" };
const total: Style = { bold: true, fill: LIGHT_ORANGE };
type Naming = (wanted: string) => string;
const sumOf = (rows: Row[], key: string) => round2(rows.reduce((s, r) => s + Number(r[key] ?? 0), 0));

/** Yellow headings in red, and a quotation number standing in for a PO on a pale red cell. */
export function taxInvoiceSheets(book: Book, note: string, naming: Naming): XSheet[] {
  const title = "Sai Balaji Digitals - Tax Invoice";
  const home = naming("Tax Invoice");
  const view = book.detailed;
  const bills = viewSheet(home, title, note, view);
  const x = bills.sheet;
  x.tab = ORANGE;
  for (const cell of x.rows.get(3)!.values()) cell.s = { ...S.head, color: RED_TEXT, fill: YELLOW };
  const po = view.cols.findIndex((c) => c.key === "po") + 1;
  view.rows.forEach((r, i) => {
    const cell = r.quoted ? x.rows.get(bills.first + i)?.get(po) : undefined;
    if (cell) cell.s = { ...cell.s, fill: PALE_RED };
  });
  return [x, ...book.groups.map((g) => groupSheet(naming(g.title), title, note, g, view, bills, home, "Bills"))];
}

/** Each CSM's bills that wait for a paper, in the owner's three colours, worked out live from the bills behind it. */
export function paperSheets(book: Book, note: string, naming: Naming): XSheet[] {
  const title = String(book.extra!.heading);
  const home = naming("Pending 2nd Invoice & GRN");
  const bills = viewSheet(naming("Bills"), "Sai Balaji Digitals - Bills Behind The Report", note, book.detailed, home);
  const x = new XSheet(home);
  x.tab = ORANGE;
  const { cols, rows } = book.simple;
  x.columns = cols.map((c) => ({ width: c.w }));
  x.across(1, 1, cols.length, { v: title, s: S.title }, 30).across(2, 1, cols.length, { v: `${note}    Press a CSM's name for the bills`, s: S.note }, 20);
  const paperOf = new Map(PAPERS.map((p) => [p.key, p]));
  cols.forEach((c, i) => x.set(3, i + 1, { v: c.head, s: { ...S.head, fill: i < 2 ? BLUE : paperOf.get(c.key)!.paper === "copy" ? ORANGE : DARK_GREEN } }));
  x.heights.set(3, 48);
  if (!rows.length) x.across(4, 1, cols.length, { v: book.simple.empty, s: { align: "center" } });
  rows.forEach((r, n) => {
    const row = 4 + n;
    const first = book.detailed.rows.findIndex((b) => b.csm === r.csm);
    x.set(row, 1, { v: n + 1, s: count }).set(row, 2, { v: r.csm, s: { ...S.link, border: true }, link: place(bills.sheet.name, `A${bills.first + first}`) });
    PAPERS.forEach((p, i) => {
      const v = Number(r[p.key]);
      const picked = `SUMPRODUCT((${bills.col("csm")}=$B${row})*(${bills.col(p.paper)}="Pending")*(${bills.col("age")}${p.late ? ">" : "<="}${PAPER_DAYS})${p.what === "amount" ? `*${bills.col("amount")}` : ""})`;
      const look: Style = p.what === "amount" ? money : count;
      x.set(row, 3 + i, { v: v || "-", f: `IF(${picked}=0,"-",${picked})`, s: { ...look, align: v ? look.align : "center", ...(p.late && v ? { color: RED_TEXT, bold: true } : {}), ...(p.what === "amount" ? { fill: p.paper === "copy" ? PALE_ORANGE : "EAF7EE" } : {}) } });
    });
  });
  if (rows.length) {
    const end = 4 + rows.length;
    x.set(end, 1, { s: { ...line, ...total } }).set(end, 2, { v: "Grand Total", s: { ...line, ...total } });
    PAPERS.forEach((p, i) => x.set(end, 3 + i, { v: sumOf(rows, p.key), f: `SUM(${letter(3 + i)}4:${letter(3 + i)}${end - 1})`, s: { ...(p.what === "amount" ? money : count), ...total, ...(p.late ? { color: RED_TEXT } : {}) } }));
    x.heights.set(end, 24);
    x.filter = `A3:${letter(cols.length)}${end - 1}`;
  }
  x.freeze = { rows: 3, cols: 2 };
  x.headRow = 3;
  return [x, bills.sheet];
}

/** The meeting's sheet: 13 columns, the totals, then the points to discuss and what to print. */
export function reviewSheets(book: Book, note: string, naming: Naming): XSheet[] {
  const { heading, points, printouts } = book.extra as { heading: string; points: string[]; printouts: string[] };
  const { cols, rows } = book.simple;
  const month = String(rows[0]?.month ?? "Review");
  const home = naming(month);
  const x = new XSheet(home);
  x.tab = ORANGE;
  const n = cols.length;
  const at = (key: string) => letter(cols.findIndex((c) => c.key === key) + 1);
  x.columns = cols.map((c) => ({ width: c.w }));
  x.across(1, 1, n, { v: heading, s: { ...S.title, align: "center" } }, 32);
  cols.forEach((c, i) => x.set(2, i + 1, { v: c.head, s: S.head }));
  x.heights.set(2, 78);
  if (!rows.length) x.across(3, 1, n, { v: book.simple.empty, s: { align: "center" } });
  rows.forEach((r, k) => {
    const row = 3 + k;
    x.heights.set(row, 34);
    cols.forEach((c, i) => {
      const v = r[c.key] ?? null;
      const look = styleOf(c, c.key === "wastage");
      // Nothing is a dash, as the owner writes it, but a count of bills keeps its nought.
      const none = c.kind !== "text" && c.key !== "copies" && v === 0;
      const f = none ? undefined : c.f?.(r, (key) => `${at(key)}${row}`);
      x.set(row, i + 1, { v: none ? "-" : v, f, s: none ? { ...look, align: "center" } : c.kind === "text" && c.key !== "csm" ? { ...look, align: "center" } : c.key === "csm" ? { ...look, bold: true } : look });
    });
  });
  if (rows.length) {
    const end = 3 + rows.length;
    cols.forEach((c, i) => x.set(end, i + 1, { ...(c.key === "csm" ? { v: "Grand Total" } : c.key === "grn_text" ? { v: "-" } : c.sum ? { v: sumOf(rows, c.key), f: `SUM(${letter(i + 1)}3:${letter(i + 1)}${end - 1})` } : {}), s: { ...(c.sum ? styleOf(c, c.key === "wastage") : { ...line, align: "center" as const }), ...total } }));
    x.heights.set(end, 26);
  }
  // The owner's list stands in two columns of six, with room for points written by hand.
  const top = 6 + rows.length;
  const each = Math.max(6, Math.ceil(points.length / 2));
  const head: Style = { ...S.head, head: false, align: "left" };
  x.set(top, 1, { v: "S.No", s: { ...head, align: "center" } }).across(top, 2, 4, { v: `Particulars / ${month}`, s: head }).set(top, 5, { v: "S.No", s: { ...head, align: "center" } }).across(top, 6, 8, { v: `Particulars / ${month}`, s: head }).across(top, 11, 13, { v: "Take Printout", s: { ...head, fill: ORANGE } });
  for (let i = 0; i < each; i++) {
    const row = top + 1 + i;
    x.heights.set(row, 22);
    for (const [no, from, to] of [[i, 2, 4], [i + each, 6, 8]] as const) x.set(row, from - 1, { v: no + 1, s: { ...count, bold: true } }).across(row, from, to, { v: points[no] ?? "", s: line });
    if (printouts[i]) x.across(row, 11, 13, { v: printouts[i], s: { ...line, fill: PALE_BLUE } });
  }
  x.freeze = { rows: 2, cols: 2 };
  x.headRow = 2;
  const title = "Sai Balaji Digitals - CSM Monthly Review";
  const detailed = viewSheet(naming("Detailed View"), `${title} - Detailed View`, note, book.detailed, home);
  return [x, detailed.sheet, ...book.groups.map((g) => groupSheet(naming(g.title), title, note, g, book.detailed, detailed, home, "Rows"))];
}
