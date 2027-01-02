import { slash } from "./registers";
import { bracketOf, type Book, type BookName, type ClientContact, type Col, type Group, type Row, type View } from "./books";
import { AMBER, BLUE, DEEP_ORANGE, fromPlain, GREEN, letter, LIGHT_ORANGE, MONEY_TEXT, ORANGE, PALE_BLUE, PALE_ORANGE, place, RED, reportWorkbook, S, sheetNamer, XSheet, type Style, type XCell } from "./report-xlsx";
import { paperSheets, reviewSheets, taxInvoiceSheets } from "./owner-sheets-xlsx";
import type { Sheet } from "./styled-xlsx";
import { round2 } from "../utils/report-range";

/**
 * The Excel files of the owner's reports (owner, 2026-12-30): both views in every file, the owner's
 * own sheets around them, and every calculation of the old files as a live formula, so ageing, totals
 * and dashboards go on working in the saved file. The macros became links and formulas.
 */

const TOP = 4;
const line: Style = { border: true };
const money: Style = { ...line, align: "right", fmt: "money" };
const count: Style = { ...line, align: "right", fmt: "int" };
const total = (s: Style): Style => ({ ...s, bold: true, fill: LIGHT_ORANGE });
export const styleOf = (c: Pick<Col, "kind">, parts = false): Style =>
  c.kind === "num" && parts ? { ...count, fmt: "num" } : c.kind === "pct" ? { ...line, align: "center", fmt: "pct", bold: true } : c.kind === "money" ? { ...money, fill: PALE_ORANGE } : c.kind === "num" ? count : c.kind === "day" ? { ...line, align: "center", fmt: "day" } : c.kind === "age" ? { ...line, align: "center", fmt: "int", bold: true } : { ...line, wrap: true };
/** Whether a column has figures with decimals, such as square feet. */
const inParts = (view: View, key: string) => view.rows.some((r) => typeof r[key] === "number" && !Number.isInteger(r[key]));

/** Where a view was written: its columns by key, and its first and last row. */
interface Placed {
  sheet: XSheet;
  at: (key: string) => string;
  first: number;
  last: number;
  /** A whole column of the rows, as another sheet writes it. */
  col: (key: string) => string;
}

/** Title, the dates, the way back, headings, rows and a total that follows Excel's own filter. */
export function viewSheet(name: string, title: string, note: string, view: View, home?: string): Placed {
  const x = new XSheet(name);
  const n = view.cols.length;
  const last = TOP - 1 + Math.max(1, view.rows.length);
  const pos = new Map(view.cols.map((c, i) => [c.key, letter(i + 1)]));
  const at = (key: string) => pos.get(key)!;
  const styles = new Map(view.cols.map((c) => [c.key, styleOf(c, c.kind === "num" && inParts(view, c.key))]));
  x.columns = view.cols.map((c) => ({ width: c.w }));
  x.across(1, 1, n, { v: title, s: S.title }, 30);
  if (home) {
    x.across(2, 1, 3, { v: "← Back", s: { ...S.link, fill: PALE_BLUE }, link: place(home, "A1") }).across(2, 4, n, { v: note, s: S.note }, 20);
  } else x.across(2, 1, n, { v: note, s: S.note }, 20);
  view.cols.forEach((c, i) => x.set(3, i + 1, { v: c.head, s: S.head }));
  x.heights.set(3, 34);
  if (!view.rows.length) x.across(TOP, 1, n, { v: view.empty, s: { align: "center" } });
  view.rows.forEach((r, k) => {
    const row = TOP + k;
    view.cols.forEach((c, i) => {
      const f = c.f?.(r, (key) => `${at(key)}${row}`);
      x.set(row, i + 1, { v: r[c.key] ?? null, f, s: styles.get(c.key)! });
    });
  });
  if (view.rows.length) {
    const end = last + 1;
    view.cols.forEach((c, i) =>
      x.set(end, i + 1, {
        ...(i === 0 ? { v: "Grand Total" } : c.sum ? { f: `SUBTOTAL(109,${letter(i + 1)}${TOP}:${letter(i + 1)}${last})`, v: round2(view.rows.reduce((s, r) => s + Number(r[c.key] ?? 0), 0)) } : {}),
        s: total(c.sum ? styles.get(c.key)! : line),
      }),
    );
    x.heights.set(end, 22);
    x.filter = `A3:${letter(n)}${last}`;
    const age = view.cols.find((c) => c.kind === "age");
    if (age && view.bands.length) ageColours(x, at(age.key), last, view.bands);
    if (pos.has("audit")) x.rules.push({ ref: `${at("audit")}${TOP}:${at("audit")}${last}`, when: `${at("audit")}${TOP}="OK"`, fill: GREEN }, { ref: `${at("audit")}${TOP}:${at("audit")}${last}`, when: `${at("audit")}${TOP}="Not Audited"`, fill: AMBER });
    if (pos.has("billing")) x.rules.push({ ref: `${at("billing")}${TOP}:${at("billing")}${last}`, when: `${at("billing")}${TOP}="Done"`, fill: GREEN });
    if (pos.has("tag")) x.rules.push({ ref: `${at("tag")}${TOP}:${at("tag")}${last}`, when: `${at("tag")}${TOP}="Fully Free"`, fill: DEEP_ORANGE });
  }
  x.freeze = { rows: 3, cols: Math.min(2, n) };
  x.headRow = 3;
  return { sheet: x, at, first: TOP, last, col: (key) => place(name, `$${at(key)}$${TOP}:$${at(key)}$${last}`) };
}

/** The owner's three colours. A pending order starts green; the register leaves young orders plain. */
function ageColours(x: XSheet, col: string, last: number, bands: number[], first = TOP) {
  const ref = `${col}${first}:${col}${last}`;
  const cell = `${col}${first}`;
  const [a, b, c] = bands as [number, number, number];
  const fills = a === 0 ? [GREEN, AMBER, RED] : [AMBER, DEEP_ORANGE, RED];
  x.rules.push({ ref, when: `AND(ISNUMBER(${cell}),${cell}>=${c})`, fill: fills[2]!, bold: true }, { ref, when: `AND(ISNUMBER(${cell}),${cell}>=${b})`, fill: fills[1]!, bold: true }, { ref, when: `AND(ISNUMBER(${cell}),${cell}>=${a})`, fill: fills[0]!, bold: true });
}

/** In a name these mean "anything" to SUMIFS, so such a name is matched exactly instead. */
const WILD = /[*?~]|^[=<>]/;
const sumFor = (name: string, cell: string, by: string, of: string) => (WILD.test(name) ? `SUMPRODUCT((${by}=${cell})*${of})` : `SUMIFS(${of},${by},${cell})`);
const countFor = (name: string, cell: string, by: string) => (WILD.test(name) ? `SUMPRODUCT(--(${by}=${cell}))` : `COUNTIFS(${by},${cell})`);

/** Totals under each name, worked out live from the detailed sheet. */
export function groupSheet(name: string, title: string, note: string, g: Group, view: View, from: Placed, home: string, each: string): XSheet {
  const x = new XSheet(name);
  const key = view.cols.find((c) => c.key === g.key);
  const sums = g.cols ?? g.sums.map((s) => view.cols.find((c) => c.key === s)!);
  const look = sums.map((c) => styleOf(c, inParts(view, c.key)));
  const cols = 3 + sums.length;
  x.columns = [{ width: 8 }, { width: 36 }, { width: 12 }, ...sums.map(() => ({ width: 20 }))];
  x.across(1, 1, cols, { v: `${title} - ${g.title}`, s: S.title }, 30);
  x.across(2, 1, 2, { v: "← Back", s: { ...S.link, fill: PALE_BLUE }, link: place(home, "A1") }).across(2, 3, cols, { v: note, s: S.note }, 20);
  ["S.No", g.head, g.each ?? each, ...sums.map((c) => c.head)].forEach((h, i) => x.set(3, i + 1, { v: h, s: S.head }));
  x.heights.set(3, 30);
  g.rows.forEach((r, k) => {
    const row = TOP + k;
    x.set(row, 1, { v: k + 1, s: count }).set(row, 2, { v: r.name, s: key ? { ...styleOf(key), align: "left" } : line });
    x.set(row, 3, { v: r.lines, f: g.key ? countFor(r.name, `$B${row}`, from.col(g.key)) : undefined, s: count });
    sums.forEach((c, i) => x.set(row, 4 + i, { v: r.sums[i]!, f: g.key ? sumFor(r.name, `$B${row}`, from.col(g.key), from.col(c.key)) : undefined, s: look[i]! }));
  });
  const last = TOP - 1 + g.rows.length;
  if (g.rows.length) {
    x.set(last + 1, 1, { v: "Grand Total", s: total(line) }).set(last + 1, 2, { s: total(line) });
    for (let c = 3; c <= cols; c++) x.set(last + 1, c, { f: `SUM(${letter(c)}${TOP}:${letter(c)}${last})`, v: round2(g.rows.reduce((s, r) => s + (c === 3 ? r.lines : r.sums[c - 4]!), 0)), s: total(c === 3 ? count : look[c - 4]!) });
    x.bars.push({ ref: `D${TOP}:D${last}`, color: ORANGE });
  }
  x.freeze = { rows: 3, cols: 2 };
  x.headRow = 3;
  return x;
}

/** The first sheet of most files: the figures, and a link to every other sheet. */
function frontSheet(name: string, title: string, note: string, book: Book, links: { to: string; about: string }[]): XSheet {
  const x = new XSheet(name);
  x.tab = ORANGE;
  x.columns = [{ width: 34 }, { width: 24 }, { width: 52 }];
  x.across(1, 1, 3, { v: title, s: S.title }, 30).across(2, 1, 3, { v: note, s: S.note }, 20);
  let row = 4;
  if (book.figures.length) {
    ["Figure", "Value", "Note"].forEach((h, i) => x.set(row, i + 1, { v: h, s: S.head }));
    for (const f of book.figures) {
      row++;
      x.set(row, 1, { v: f.label, s: line }).set(row, 2, { v: f.value, s: { ...(f.kind === "money" ? money : f.kind === "pct" ? { ...count, fmt: "pct" as const } : { ...count, fmt: Number.isInteger(f.value) ? "int" : "num" }), bold: true } }).set(row, 3, { v: f.note ?? "", s: line });
    }
    row += 2;
  }
  x.set(row, 1, { v: "Open A Sheet", s: S.head }).across(row, 2, 3, { v: "What It Has", s: S.head });
  for (const l of links) {
    row++;
    x.set(row, 1, { v: l.to, s: { ...S.link, border: true }, link: place(l.to, "A1") }).across(row, 2, 3, { v: l.about, s: line });
  }
  return x;
}

// ---------------------------------------------------------------------------------------

/** The old Pending Order file: the CSM table, the client table, and a sheet for each CSM behind its counts. */
function pendingSheets(book: Book, note: string, naming: (n: string) => string): XSheet[] {
  const title = "Sai Balaji Digitals - Pending Orders";
  const home = naming("Report");
  const details = viewSheet(naming("Simple View"), `${title} - Simple View`, note, book.simple, home);
  const lines = viewSheet(naming("Detailed View"), `${title} - Detailed View`, note, book.detailed, home);
  tieSimple(details, lines, book.simple.rows);
  const rows = book.simple.rows;
  const sum = (xs: Row[]) => round2(xs.reduce((s, r) => s + Number(r.amount), 0));
  const late = (xs: Row[]) => xs.filter((r) => Number(r.age) > 30);
  const csms = [...new Map(rows.map((r) => [String(r.csm).toLowerCase(), String(r.csm)])).values()]
    .map((csm) => ({ csm, rows: rows.filter((r) => String(r.csm).toLowerCase() === csm.toLowerCase()) }))
    .sort((a, b) => a.rows.length - b.rows.length || a.csm.localeCompare(b.csm));
  const own = csms.map((c) => ({
    all: viewSheet(naming(c.csm), `${title} - ${c.csm}`, `${note}    Oldest first`, { ...book.simple, rows: c.rows.map((r, i) => ({ ...r, sno: i + 1 })) }, home).sheet,
    late: late(c.rows).length ? viewSheet(naming(`${c.csm.slice(0, 20)} Above 30`), `${title} - ${c.csm}, Above 30 Days`, `${note}    As On The Day Of The Download`, { ...book.simple, rows: late(c.rows).map((r, i) => ({ ...r, sno: i + 1 })) }, home).sheet : null,
  }));

  const x = new XSheet(home);
  x.tab = ORANGE;
  const C = details.col("csm"), A = details.col("amount"), G = details.col("age"), K = details.col("client");
  const wide = 9 + csms.length;
  x.columns = [{ width: 8 }, { width: 24 }, { width: 13 }, { width: 19 }, { width: 13 }, { width: 19 }, { width: 4 }, { width: 36 }, ...csms.map(() => ({ width: 17 })), { width: 19 }];
  x.across(1, 1, wide, { v: title, s: S.title }, 30).across(2, 1, wide, { v: `${note}    Press a number of orders to open them`, s: S.note }, 20);
  x.across(3, 1, 4, { v: "All Pending Orders", s: S.section }).across(3, 5, 6, { v: "Above 30 Days", s: S.section }).across(3, 8, wide, { v: "Company And CSM Wise Pending Amount", s: S.section });
  ["S.No", "CSM Name", "No Of Orders", "Pending Amount", "No Of Orders", "Pending Amount"].forEach((h, i) => x.set(4, i + 1, { v: h, s: S.head }));
  x.heights.set(4, 30);
  const end = 4 + csms.length;
  csms.forEach((c, i) => {
    const r = 5 + i;
    const over = late(c.rows);
    const pressed: Style = { ...count, color: BLUE, underline: true, bold: true };
    x.set(r, 1, { v: i + 1, s: count }).set(r, 2, { v: c.csm, s: { ...S.link, border: true }, link: place(own[i]!.all.name, "A1") });
    x.set(r, 3, { v: c.rows.length, f: countFor(c.csm, `$B${r}`, C), s: pressed, link: place(own[i]!.all.name, "A1") });
    x.set(r, 4, { v: sum(c.rows), f: sumFor(c.csm, `$B${r}`, C, A), s: { ...money, fill: PALE_ORANGE } });
    x.set(r, 5, { v: over.length, f: `SUMPRODUCT((${C}=$B${r})*(${G}>30))`, s: own[i]!.late ? pressed : count, link: own[i]!.late ? place(own[i]!.late!.name, "A1") : undefined });
    x.set(r, 6, { v: sum(over), f: `SUMPRODUCT((${C}=$B${r})*(${G}>30)*${A})`, s: { ...money, fill: PALE_ORANGE } });
  });
  const foot = (row: number, from: number, to: number, first: number, values: number[], amounts: (c: number) => boolean) => {
    for (let c = from; c <= to; c++) x.set(row, c, { f: `SUM(${letter(c)}${first}:${letter(c)}${row - 1})`, v: values[c - from]!, s: total(amounts(c) ? money : count) });
  };
  if (csms.length) {
    x.set(end + 1, 1, { s: total(line) }).set(end + 1, 2, { v: "Grand Total", s: total(line) });
    foot(end + 1, 3, 6, 5, [rows.length, sum(rows), late(rows).length, sum(late(rows))], (c) => c === 4 || c === 6);
    x.bars.push({ ref: `D5:D${end}`, color: BLUE }, { ref: `F5:F${end}`, color: ORANGE });
  }

  /** Each client against each CSM, on this sheet and again for the orders above 30 days. */
  const matrix = (s: XSheet, headRow: number, col: number, only: Row[], over30: boolean) => {
    const clients = [...new Map(only.map((r) => [String(r.client).toLowerCase(), String(r.client)])).values()].map((name) => ({ name, rows: only.filter((r) => String(r.client).toLowerCase() === name.toLowerCase()) })).sort((a, b) => sum(b.rows) - sum(a.rows));
    [`Company Name`, ...csms.map((c) => c.csm), "Grand Total"].forEach((h, i) => s.set(headRow, col + i, { v: h, s: S.head }));
    const totals = csms.map(() => 0);
    clients.forEach((c, k) => {
      const r = headRow + 1 + k;
      s.set(r, col, { v: c.name, s: { ...line, wrap: true } });
      csms.forEach((m, i) => {
        const v = sum(c.rows.filter((x) => String(x.csm).toLowerCase() === m.csm.toLowerCase()));
        totals[i] = round2(totals[i]! + v);
        const cond = `(${K}=$${letter(col)}${r})*(${C}=${letter(col + 1 + i)}$${headRow})${over30 ? `*(${G}>30)` : ""}`;
        s.set(r, col + 1 + i, { v, f: `SUMPRODUCT(${cond}*${A})`, s: v ? money : { ...money, color: "9AA5B1" } });
      });
      s.set(r, col + 1 + csms.length, { v: sum(c.rows), f: `SUM(${letter(col + 1)}${r}:${letter(col + csms.length)}${r})`, s: { ...money, bold: true, fill: PALE_ORANGE } });
    });
    const bottom = headRow + 1 + clients.length;
    if (!clients.length) return;
    s.set(bottom, col, { v: "Grand Total", s: total(line) });
    [...totals, sum(only)].forEach((v, i) => s.set(bottom, col + 1 + i, { v, f: `SUM(${letter(col + 1 + i)}${headRow + 1}:${letter(col + 1 + i)}${bottom - 1})`, s: total(money) }));
  };
  matrix(x, 4, 8, rows, false);

  const old = new XSheet(naming("Companies Above 30 Days"));
  old.columns = [{ width: 36 }, ...csms.map(() => ({ width: 17 })), { width: 19 }];
  old.across(1, 1, 2 + csms.length, { v: `${title} - Company And CSM Wise, Above 30 Days`, s: S.title }, 30).set(2, 1, { v: "← Back", s: { ...S.link, fill: PALE_BLUE }, link: place(home, "A1") }).across(2, 2, 2 + csms.length, { v: note, s: S.note }, 20);
  matrix(old, 3, 1, late(rows), true);
  old.freeze = { rows: 3, cols: 1 };
  old.headRow = 3;
  return [x, details.sheet, lines.sheet, old, ...own.flatMap((o) => (o.late ? [o.all, o.late] : [o.all]))];
}

/** The simple view's amounts add up the detailed view's lines, so the two always agree. */
function tieSimple(simple: Placed, detailed: Placed, rows: Row[]) {
  const amount = columnOf(simple.at("amount"));
  rows.forEach((_, i) => {
    const row = simple.first + i;
    simple.sheet.rows.get(row)!.get(amount)!.f = `SUMIFS(${detailed.col("amount")},${detailed.col("order_no")},${simple.at("order_no")}${row})`;
  });
}
const columnOf = (letters: string) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);

// ---------------------------------------------------------------------------------------

const inrText = (n: number) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Math.round(n));

/** The old Outstanding Dash Board, sheet for sheet, on the app's own bills. */
function outstandingSheets(book: Book, note: string, naming: (n: string) => string): { sheets: XSheet[]; names: Record<string, string> } {
  const title = "Sai Balaji Digitals - Outstanding";
  const N = { read: naming("Read Me"), dash: naming("Client Dashboard"), details: naming("Outstanding Details"), over: naming("Overdue 60+"), page: naming("Customer Page"), bills: naming("Detailed View"), simple: naming("Simple View"), lists: naming("Lists") };
  const rows = book.detailed.rows;
  const contacts = book.extra!.clients as ClientContact[];
  const num = (r: Row, k: string) => Number(r[k] ?? 0);
  const sum = (xs: Row[]) => round2(xs.reduce((s, r) => s + num(r, "amount"), 0));
  const clients = contacts
    .map((c) => {
      const mine = rows.filter((r) => r.client === c.name);
      const over = mine.filter((r) => num(r, "age") > 60);
      return { ...c, rows: mine, total: sum(mine), b1: sum(mine.filter((r) => num(r, "age") <= 30)), b2: sum(mine.filter((r) => num(r, "age") > 30 && num(r, "age") <= 60)), b3: sum(over), oldest: Math.max(0, ...mine.map((r) => num(r, "age"))), csm: [...new Set(mine.map((r) => String(r.csm)))].join(", ") };
    })
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const all = sum(rows);
  const share = (n: number) => (all ? n / all : 0);
  const csms = [...new Set(rows.map((r) => String(r.csm)))].sort((a, b) => a.localeCompare(b));

  const bills = viewSheet(N.bills, `${title} - Detailed View`, note, book.detailed, N.read);
  const simple = viewSheet(N.simple, `${title} - Simple View`, note, book.simple, N.read);
  const B = { client: bills.col("client"), csm: bills.col("csm"), due: bills.col("amount"), age: bills.col("age"), no: bills.col("bill_no"), date: bills.col("date"), bracket: bills.col("bracket"), order: bills.col("order_no") };
  // Working columns to the right of the bills, hidden: which bills the pickers let through, oldest highest.
  const helpAt = book.detailed.cols.length + 1;
  const key1 = letter(helpAt), key2 = letter(helpAt + 1);
  bills.sheet.columns.push({ width: 12, hidden: true }, { width: 12, hidden: true });
  bills.sheet.set(3, helpAt, { v: "Dashboard Order", s: S.head }).set(3, helpAt + 1, { v: "Customer Order", s: S.head });
  const biggest = clients[0]?.name ?? "";
  const rank = (r: Row, row: number) => num(r, "age") + 1 - row / 100_000;
  rows.forEach((r, i) => {
    const row = TOP + i;
    const [cl, cs, ag] = [`${bills.at("client")}${row}`, `${bills.at("csm")}${row}`, `${bills.at("age")}${row}`];
    bills.sheet.set(row, helpAt, { v: rank(r, row), f: `IF(IF(PickClient<>"All",${cl}=PickClient,OR(PickCsm="All",${cs}=PickCsm)),${ag}+1-ROW()/100000,"")` });
    bills.sheet.set(row, helpAt + 1, { v: r.client === biggest ? rank(r, row) : "", f: `IF(${cl}=PageClient,${ag}+1-ROW()/100000,"")` });
  });
  const K1 = place(N.bills, `$${key1}$${TOP}:$${key1}$${bills.last}`), K2 = place(N.bills, `$${key2}$${TOP}:$${key2}$${bills.last}`);

  const lists = new XSheet(N.lists);
  lists.hidden = true;
  lists.columns = [{ width: 30 }, { width: 50 }, { width: 20 }, { width: 20 }];
  ["All", ...csms].forEach((v, i) => lists.set(i + 1, 1, { v }));
  const byName = [...clients].map((c) => c.name).sort((a, b) => a.localeCompare(b));
  ["All", ...byName].forEach((v, i) => lists.set(i + 1, 2, { v }));
  ["Amount", "Ageing", "Name"].forEach((v, i) => lists.set(i + 1, 3, { v }));
  const nameRank = new Map(byName.map((n, i) => [n, i + 1]));
  const names: Record<string, string> = {
    PickCsm: place(N.dash, "$C$4"), PickClient: place(N.dash, "$F$4"), PageClient: place(N.page, "$C$4"), SortBy: place(N.over, "$C$4"),
  };

  // --- Outstanding Details
  const D = new XSheet(N.details);
  const head = (x: XSheet, cols: number, sub: string) => {
    x.across(1, 1, cols, { v: `${title} - ${sub}`, s: S.title }, 30).across(2, 1, 2, { v: "← Read Me", s: { ...S.link, fill: PALE_BLUE }, link: place(N.read, "A1") }).across(2, 3, cols, { v: note, s: S.note }, 20);
  };
  const card = (x: XSheet, row: number, col: number, label: string, cell: XCell, kind: "money" | "int" | "num" | "pct" = "money", span = 1) => {
    x.across(row, col, col + span - 1, { v: label, s: { bold: true, color: "FFFFFF", fill: BLUE, align: "center", border: true, wrap: true } }).across(row + 1, col, col + span - 1, { ...cell, s: { bold: true, size: 13, align: "center", border: true, fill: PALE_ORANGE, fmt: kind } }, 26);
  };
  D.columns = [8, 36, 17, 18, 17, 17, 17, 10, 11, 20, 30].map((width) => ({ width }));
  D.columns.push({ width: 14, hidden: true }, { width: 14, hidden: true });
  head(D, 11, "Outstanding Details");
  const dTop = 9, dLast = Math.max(dTop, dTop + clients.length - 1);
  const brackets = [["<=30", "0–30"], ["mid", "31–60"], [">60", "Above 60"]] as const;
  const inBand = (band: string) => (band === "mid" ? `${B.age},">30",${B.age},"<=60"` : `${B.age},"${band}"`);
  card(D, 4, 2, "Total Outstanding", { f: `SUM(${B.due})`, v: all });
  const sums = [sum(rows.filter((r) => num(r, "age") <= 30)), sum(rows.filter((r) => num(r, "age") > 30 && num(r, "age") <= 60)), sum(rows.filter((r) => num(r, "age") > 60))];
  brackets.forEach(([band, label], i) => {
    card(D, 4, 4 + i, `${label} Days`, { f: `SUMIFS(${B.due},${inBand(band)})`, v: sums[i]! });
    D.set(6, 4 + i, { f: `IF($B$5=0,0,${letter(4 + i)}5/$B$5)`, v: share(sums[i]!), s: { align: "center", fmt: "pct", border: true } });
  });
  const eldest = Math.max(0, ...rows.map((r) => num(r, "age")));
  card(D, 4, 7, "Max Ageing (Days)", { f: `MAX(${B.age})`, v: eldest }, "int");
  D.set(6, 2, { v: "Share Of The Total →", s: { align: "center", border: true } });
  ["S.No", "Client Name", "Mobile No", "Total Outstanding", "0–30 Days", "31–60 Days", "Above 60 Days", "% Of Total", "Max Ageing", "CSM Name", "Client Email"].forEach((h, i) => D.set(8, i + 1, { v: h, s: S.head }));
  D.heights.set(8, 32);
  clients.forEach((c, i) => {
    const r = dTop + i;
    const client = `$B${r}`;
    D.set(r, 1, { v: i + 1, s: count }).set(r, 2, { v: c.name, s: { ...line, wrap: true } }).set(r, 3, { v: c.phone, s: line });
    D.set(r, 4, { v: c.total, f: sumFor(c.name, client, B.client, B.due), s: { ...money, bold: true, fill: PALE_ORANGE } });
    ([[5, c.b1, `(${B.age}<=30)`], [6, c.b2, `(${B.age}>30)*(${B.age}<=60)`], [7, c.b3, `(${B.age}>60)`]] as const).forEach(([col, v, cond]) => D.set(r, col, { v, f: `SUMPRODUCT((${B.client}=${client})*${cond}*${B.due})`, s: money }));
    D.set(r, 8, { v: share(c.total), f: `IF($B$5=0,0,D${r}/$B$5)`, s: { ...line, align: "center", fmt: "pct" } }).set(r, 9, { v: c.oldest, f: `SUMPRODUCT(MAX((${B.client}=${client})*${B.age}))`, s: { ...count, align: "center" } });
    D.set(r, 10, { v: c.csm, s: { ...line, wrap: true } }).set(r, 11, { v: c.email, s: line });
    // Hidden: this client's amount under the dashboard's pickers, and its place in Overdue 60+.
    const picked = `IF(PickClient<>"All",IF(B${r}=PickClient,D${r},0),IF(PickCsm="All",D${r},SUMPRODUCT((${B.client}=${client})*(${B.csm}=PickCsm)*${B.due})))`;
    D.set(r, 12, { v: c.total + r / 1e6, f: `IF(${picked}>0,${picked}+ROW()/1000000,"")` });
    D.set(r, 13, { v: c.b3 > 0 ? c.b3 + r / 1e6 : "", f: `IF(G${r}>0,IF(SortBy="Ageing",I${r}+1-ROW()/100000,IF(SortBy="Name",100000-${nameRank.get(c.name)},G${r}+ROW()/1000000)),"")` });
  });
  if (clients.length) {
    D.set(dLast + 1, 1, { v: "Grand Total", s: total(line) });
    for (let c = 2; c <= 11; c++) D.set(dLast + 1, c, c >= 4 && c <= 7 ? { f: `SUBTOTAL(109,${letter(c)}${dTop}:${letter(c)}${dLast})`, v: [all, ...sums][c - 4]!, s: total(money) } : { s: total(line) });
    D.filter = `A8:K${dLast}`;
    ageColours(D, "I", dLast, [0, 31, 61], dTop);
    D.bars.push({ ref: `D${dTop}:D${dLast}`, color: ORANGE });
  }
  D.freeze = { rows: 8, cols: 2 };
  D.headRow = 8;
  const dcol = (c: string) => place(N.details, `$${c}$${dTop}:$${c}$${dLast}`);
  /** The k-th name down a working column, and a figure from its row. */
  const pick = (from: string, key: string, k: string) => `IFERROR(INDEX(${from},MATCH(LARGE(${key},${k}),${key},0)),"")`;

  // --- Overdue 60+
  const O = new XSheet(N.over);
  O.columns = [8, 26, 38, 24, 18, 19, 22, 13].map((width) => ({ width }));
  head(O, 8, "Overdue 60+");
  O.across(4, 1, 2, { v: "Sort By (Pick Here) →", s: { bold: true, align: "right" } }).set(4, 3, { v: "Amount", s: { bold: true, fill: AMBER, border: true, align: "center" } });
  O.lists.push({ ref: "C4", from: place(N.lists, "$C$1:$C$3") });
  const late = clients.filter((c) => c.b3 > 0).sort((a, b) => b.b3 - a.b3);
  card(O, 4, 5, "Outstanding (60+)", { f: `SUMIFS(${B.due},${B.age},">60")`, v: sums[2]! });
  card(O, 4, 6, "Clients", { f: `COUNTIF(${dcol("G")},">0")`, v: late.length }, "int");
  card(O, 4, 7, "Average Per Client", { f: `IF(F5=0,0,E5/F5)`, v: late.length ? round2(sums[2]! / late.length) : 0 });
  card(O, 4, 8, "Max Ageing", { f: `MAX(${B.age})`, v: eldest }, "int");
  ["S.No", "Client Name", "Customer Name", "Contact Person", "Contact Phone", "Outstanding (60+)", "CSM Name", "Max Ageing"].forEach((h, i) => O.set(7, i + 1, { v: h, s: S.head }));
  O.heights.set(7, 30);
  // The short name and contact person sit beside the picker lists, in the order of Outstanding Details.
  clients.forEach((c, i) => lists.set(i + 1, 4, { v: c.short }).set(i + 1, 5, { v: c.person }));
  const lcol = (c: string) => place(N.lists, `$${c}$1:$${c}$${Math.max(1, clients.length)}`);
  clients.forEach((_, i) => {
    const r = 8 + i;
    const c = late[i];
    const k = `ROW()-7`;
    const key = dcol("M");
    O.set(r, 1, { v: c ? i + 1 : "", f: `IF(C${r}="","",${k})`, s: count });
    ([[2, lcol("D"), c?.short, line], [3, dcol("B"), c?.name, line], [4, lcol("E"), c?.person, line], [5, dcol("C"), c?.phone, line], [6, dcol("G"), c?.b3, { ...money, bold: true }], [7, dcol("J"), c?.csm, line], [8, dcol("I"), c?.oldest, { ...count, align: "center" }]] as [number, string, string | number | undefined, Style][]).forEach(([col, from, v, s]) =>
      O.set(r, col, { v: v ?? "", f: col === 6 || col === 8 ? pick(from, key, k) : `${pick(from, key, k)}&""`, s }));
  });
  if (clients.length) ageColours(O, "H", 7 + clients.length, [0, 31, 61], 8);
  O.freeze = { rows: 7, cols: 2 };
  O.headRow = 7;

  // --- Customer Page
  const P = new XSheet(N.page);
  P.columns = [8, 22, 22, 16, 20, 18, 16].map((width) => ({ width }));
  head(P, 7, "Customer Page");
  P.across(4, 1, 2, { v: "Client (Pick Here) →", s: { bold: true, align: "right" } }).across(4, 3, 7, { v: biggest, s: { bold: true, size: 13, fill: AMBER, border: true } }, 24);
  P.lists.push({ ref: "C4", from: place(N.lists, `$B$2:$B$${Math.max(2, byName.length + 1)}`) });
  const mine = clients[0];
  const forPage = (cond: string) => `SUMPRODUCT((${B.client}=PageClient)*${cond}${B.due})`;
  card(P, 6, 2, "Total Outstanding", { f: forPage(""), v: mine?.total ?? 0 });
  card(P, 6, 3, "Invoices", { f: `SUMPRODUCT(--(${B.client}=PageClient))`, v: mine?.rows.length ?? 0 }, "int");
  card(P, 6, 4, "0–30 Days", { f: forPage(`(${B.age}<=30)*`), v: mine?.b1 ?? 0 });
  card(P, 6, 5, "31–60 Days", { f: forPage(`(${B.age}>30)*(${B.age}<=60)*`), v: mine?.b2 ?? 0 });
  card(P, 6, 6, "Above 60 Days", { f: forPage(`(${B.age}>60)*`), v: mine?.b3 ?? 0 });
  card(P, 6, 7, "Max Ageing", { f: `SUMPRODUCT(MAX((${B.client}=PageClient)*${B.age}))`, v: mine?.oldest ?? 0 }, "int");
  ["S.No", "Invoice No", "Invoice Date", "Order No", "Amount", "Days Outstanding", "Age Bracket"].forEach((h, i) => P.set(9, i + 1, { v: h, s: S.head }));
  P.heights.set(9, 30);
  const most = Math.max(0, ...clients.map((c) => c.rows.length));
  const aged = [...(mine?.rows ?? [])].sort((a, b) => num(b, "age") - num(a, "age") || num(a, "sno") - num(b, "sno"));
  const billRow = (x: XSheet, r: number, k: string, key: string, row: Row | undefined, cols: [number, string, string, Style][]) => {
    for (const [c, from, field, s] of cols) x.set(r, c, { v: row?.[field] ?? "", f: `${pick(from, key, k)}${s.fmt ? "" : '&""'}`, s });
  };
  const dayStyle: Style = { ...line, align: "center", fmt: "day" };
  const ageStyle: Style = { ...count, align: "center", bold: true };
  for (let i = 0; i < most; i++) {
    const r = 10 + i;
    P.set(r, 1, { v: aged[i] ? i + 1 : "", f: `IF(B${r}="","",ROW()-9)`, s: count });
    billRow(P, r, "ROW()-9", K2, aged[i], [[2, B.no, "bill_no", line], [3, B.date, "date", dayStyle], [4, B.order, "order_no", line], [5, B.due, "amount", { ...money, fill: PALE_ORANGE }], [6, B.age, "age", ageStyle], [7, B.bracket, "bracket", { ...line, align: "center" }]]);
  }
  if (most) ageColours(P, "F", 9 + most, [0, 31, 61], 10);
  P.freeze = { rows: 9, cols: 0 };
  P.headRow = 9;

  // --- Client Dashboard
  const X = new XSheet(N.dash);
  X.tab = ORANGE;
  X.columns = [6, 34, 22, 18, 18, 26, 18, 18].map((width) => ({ width }));
  head(X, 8, "Client Dashboard");
  const picker: Style = { bold: true, size: 12, fill: AMBER, border: true, align: "center" };
  X.across(4, 1, 2, { v: "CSM (Pick Here) →", s: { bold: true, align: "right" } }).set(4, 3, { v: "All", s: picker }).across(4, 4, 5, { v: "Or A Client (Comes First) →", s: { bold: true, align: "right" } }).across(4, 6, 8, { v: "All", s: picker }, 24);
  X.lists.push({ ref: "C4", from: place(N.lists, `$A$1:$A$${csms.length + 1}`) }, { ref: "F4", from: place(N.lists, `$B$1:$B$${byName.length + 1}`) });
  /** The bills the pickers let through. */
  const on = `ISNUMBER(${K1})`;
  const weighted = all ? round2(rows.reduce((s, r) => s + num(r, "amount") * num(r, "age"), 0) / all) : 0;
  card(X, 6, 2, "Total Outstanding", { f: `SUMPRODUCT(${on}*${B.due})`, v: all });
  card(X, 6, 3, "Invoices", { f: `COUNT(${K1})`, v: rows.length }, "int");
  card(X, 6, 4, "Customers", { f: `COUNT(${dcol("L")})`, v: clients.length }, "int");
  card(X, 6, 5, "Max Ageing (Days)", { f: `IF(C7=0,0,SUMPRODUCT(MAX(${on}*${B.age})))`, v: eldest }, "int");
  card(X, 6, 6, "Average Ageing By Amount (Days)", { f: `IF(B7=0,0,ROUND(SUMPRODUCT(${on}*${B.due}*${B.age})/B7,1))`, v: Math.round(weighted * 10) / 10 }, "num");
  card(X, 6, 7, "Above 60 Days", { f: `SUMPRODUCT(${on}*(${B.age}>60)*${B.due})`, v: sums[2]! });
  card(X, 6, 8, "Above 60, Share", { f: "IF(B7=0,0,G7/B7)", v: share(sums[2]!) }, "pct");

  X.across(9, 1, 8, { v: "Ageing Mix", s: S.section });
  ["", "Age Bracket", "Amount", "Invoices", "Share"].forEach((h, i) => X.set(10, i + 1, { v: h, s: S.head }));
  X.across(10, 6, 8, { v: "Chart", s: S.head });
  const conds = [`(${B.age}<=30)`, `(${B.age}>30)*(${B.age}<=60)`, `(${B.age}>60)`];
  const shades = ["1D6FF2", "FFB066", "FF7A00"];
  brackets.forEach(([, label], i) => {
    const r = 11 + i;
    const n = rows.filter((x) => bracketOf(num(x, "age")) === label).length;
    X.set(r, 1, { v: i + 1, s: count }).set(r, 2, { v: `${label} Days`, s: line }).set(r, 3, { f: `SUMPRODUCT(${on}*${conds[i]}*${B.due})`, v: sums[i]!, s: money }).set(r, 4, { f: `SUMPRODUCT(${on}*${conds[i]})`, v: n, s: count }).set(r, 5, { f: `IF($B$7=0,0,C${r}/$B$7)`, v: share(sums[i]!), s: { ...line, fmt: "pct", align: "center" } });
    X.across(r, 6, 8, { f: `REPT("█",ROUND(E${r}*40,0))`, v: "█".repeat(Math.round(share(sums[i]!) * 40)), s: { color: shades[i], border: true } });
  });

  X.across(15, 1, 8, { v: "Smart Insights", s: S.section });
  const best = clients[0];
  const five = round2(clients.slice(0, 5).reduce((s, c) => s + c.total, 0));
  const oldest = [...rows].sort((a, b) => num(b, "age") - num(a, "age") || num(a, "sno") - num(b, "sno"));
  const pctText = (n: number) => `${Math.round(n * 100)}%`;
  // Where the two lists below begin; the insights read their first rows. The CSM list may be the longer one.
  const tTop = 24, bTop = tTop + Math.max(10, csms.length) + 3;
  const say: [string, string][] = [
    [`IF(B7=0,"Nothing is outstanding.","Largest Client: "&B${tTop}&" holds "&TEXT(C${tTop}/B7,"0%")&" of the outstanding.")`, best ? `Largest Client: ${best.name} holds ${pctText(share(best.total))} of the outstanding.` : "Nothing is outstanding."],
    [`"Above 60 Days: ₹"&TEXT(G7,${MONEY_TEXT})&", "&TEXT(H7,"0%")&" of the total. Follow these up first."`, `Above 60 Days: ₹${inrText(sums[2]!)}, ${pctText(share(sums[2]!))} of the total. Follow these up first.`],
    [`IF(C7=0,"","Oldest Bill: "&C${bTop}&" of "&B${bTop}&", "&F${bTop}&" days.")`, oldest[0] ? `Oldest Bill: ${oldest[0].bill_no} of ${oldest[0].client}, ${oldest[0].age} days.` : ""],
    [`IF(B7=0,"","The top 5 clients hold "&TEXT(SUM(C${tTop}:C${tTop + 4})/B7,"0%")&" of the outstanding.")`, all ? `The top 5 clients hold ${pctText(share(five))} of the outstanding.` : ""],
  ];
  say.forEach(([f, v], i) => X.across(16 + i, 1, 8, { f, v, s: { border: true, fill: i % 2 ? PALE_BLUE : PALE_ORANGE } }, 21));

  X.across(tTop - 2, 1, 4, { v: "Top 10 Clients", s: S.section }).across(tTop - 2, 6, 8, { v: "CSM Wise Outstanding", s: S.section });
  ["S.No", "Client Name", "Outstanding", "Share"].forEach((h, i) => X.set(tTop - 1, i + 1, { v: h, s: S.head }));
  ["CSM Name", "Outstanding", "Above 60 Days"].forEach((h, i) => X.set(tTop - 1, 6 + i, { v: h, s: S.head }));
  for (let i = 0; i < 10; i++) {
    const r = tTop + i;
    const c = clients[i];
    X.set(r, 1, { v: i + 1, s: count }).set(r, 2, { f: `${pick(dcol("B"), dcol("L"), String(i + 1))}&""`, v: c?.name ?? "", s: line });
    X.set(r, 3, { f: `IFERROR(ROUND(LARGE(${dcol("L")},${i + 1}),2),"")`, v: c?.total ?? "", s: { ...money, fill: PALE_ORANGE } }).set(r, 4, { f: `IF(OR(C${r}="",$B$7=0),"",C${r}/$B$7)`, v: c ? share(c.total) : "", s: { ...line, fmt: "pct", align: "center" } });
  }
  X.bars.push({ ref: `C${tTop}:C${tTop + 9}`, color: ORANGE });

  X.across(bTop - 2, 1, 6, { v: "Oldest 15 Invoices", s: S.section });
  csms.map((csm) => ({ csm, rows: rows.filter((r) => r.csm === csm) })).sort((a, b) => sum(b.rows) - sum(a.rows)).forEach((c, i) => {
    const r = tTop + i;
    const by = `${on}*(${B.csm}=F${r})`;
    X.set(r, 6, { v: c.csm, s: line }).set(r, 7, { f: `SUMPRODUCT(${by}*${B.due})`, v: sum(c.rows), s: money }).set(r, 8, { f: `SUMPRODUCT(${by}*(${B.age}>60)*${B.due})`, v: sum(c.rows.filter((x) => num(x, "age") > 60)), s: money });
  });
  ["S.No", "Client Name", "Invoice No", "Invoice Date", "Amount", "Days Outstanding"].forEach((h, i) => X.set(bTop - 1, i + 1, { v: h, s: S.head }));
  for (let i = 0; i < 15; i++) {
    const r = bTop + i;
    X.set(r, 1, { v: i + 1, s: count });
    billRow(X, r, String(i + 1), K1, oldest[i], [[2, B.client, "client", line], [3, B.no, "bill_no", line], [4, B.date, "date", dayStyle], [5, B.due, "amount", { ...money, fill: PALE_ORANGE }], [6, B.age, "age", ageStyle]]);
  }
  ageColours(X, "F", bTop + 14, [0, 31, 61], bTop);

  // --- Read Me
  const R = new XSheet(N.read);
  R.columns = [{ width: 28 }, { width: 100 }];
  R.across(1, 1, 2, { v: title, s: S.title }, 30).across(2, 1, 2, { v: note, s: S.note }, 20);
  R.set(4, 1, { v: "Open A Sheet", s: S.head }).set(4, 2, { v: "What It Has", s: S.head });
  ([
    [N.dash, "Pick a CSM, or a client, in the yellow boxes: totals, ageing mix, insights, top 10 clients, CSM wise outstanding and the oldest 15 invoices all follow. A client comes before a CSM."],
    [N.details, "Every client with its outstanding by age bracket, mobile number, CSM and email. The highest first."],
    [N.over, "Clients with money above 60 days, with whom to call. Sort by amount, ageing or name in the yellow box."],
    [N.page, "Pick a client in the yellow box to see each of its unpaid invoices, the oldest first."],
    [N.simple, "One row for each invoice: date, client, order, amount, CSM and ageing."],
    [N.bills, "Every unpaid invoice with what was billed and received. All the other sheets are worked out from this one."],
  ] as const).forEach(([to, about], i) => R.set(5 + i, 1, { v: to, s: { ...S.link, border: true }, link: place(to, "A1") }).set(5 + i, 2, { v: about, s: { ...line, wrap: true } }));
  ["Ageing counts from the invoice date to today, and moves on by itself each day you open the file.", "Outstanding is the bill with tax, less what was received on it.", "The brackets are 0 to 30, 31 to 60 and above 60 days."].forEach((t, i) => R.across(13 + i, 1, 2, { v: `• ${t}` }));
  return { sheets: [R, X, D, O, P, simple.sheet, bills.sheet, lists], names };
}

// ---------------------------------------------------------------------------------------

const FILE_TITLE: Record<BookName, string> = { orders: "Order Register", unbilled: "Pending Orders", receivables: "Outstanding", closed: "Closed Orders", loss: "Loss Orders", expenses: "Expenses", printing: "Printing", targets: "CSM Targets", review: "CSM Monthly Review", taxinvoices: "Tax Invoice", papers: "Pending 2nd Invoice & GRN" };

export async function bookFile(name: BookName, book: Book, note: string, others: { name: string; sheet: Sheet }[] = []): Promise<Buffer> {
  const naming = sheetNamer();
  if (name === "receivables") {
    const made = outstandingSheets(book, note, naming);
    return reportWorkbook([...made.sheets.slice(0, -1), ...others.map((o) => fromPlain(o.sheet, naming(o.name))), made.sheets.at(-1)!], made.names);
  }
  if (name === "taxinvoices") return reportWorkbook(taxInvoiceSheets(book, note, naming));
  if (name === "papers") return reportWorkbook(paperSheets(book, note, naming));
  if (name === "review") return reportWorkbook(reviewSheets(book, note, naming));
  if (name === "unbilled") return reportWorkbook([...pendingSheets(book, note, naming), ...others.map((o) => fromPlain(o.sheet, naming(o.name)))]);

  const title = `Sai Balaji Digitals - ${FILE_TITLE[name]}`;
  const home = naming("Summary");
  const simple = viewSheet(naming("Simple View"), `${title} - Simple View`, note, book.simple, home);
  const detailed = viewSheet(naming("Detailed View"), `${title} - Detailed View`, note, book.detailed, home);
  if (name === "orders" || name === "closed" || name === "loss") tieSimple(simple, detailed, book.simple.rows);
  const sheets: { sheet: XSheet; about: string }[] = [
    { sheet: simple.sheet, about: name === "targets" ? "One row for each CSM" : name === "printing" ? "One row for each order printed on a day" : name === "expenses" ? "One row for each payment, with only the main columns" : "One row for each order" },
    { sheet: detailed.sheet, about: name === "targets" ? "Each CSM's target, billing and incentive, month by month" : "Every line and every column, with live totals that follow the filters" },
  ];
  if (name === "expenses") {
    const left = book.detailed.rows.filter((r) => r.audit !== "OK").map((r, i) => ({ ...r, sno: i + 1 }));
    sheets.push({ sheet: viewSheet(naming("Not Audited"), `${title} - Not Audited Yet`, note, { ...book.detailed, rows: left, empty: "Every payment is audited." }, home).sheet, about: "Payments the Super Admin has not ticked yet" });
    if (book.extra?.banks) sheets.push({ sheet: bankSheet(naming("Bank Balance"), title, book, home), about: "What is in each bank account" });
  }
  // The two order groups count orders, so they stand on the simple view; the rest on the lines.
  for (const g of book.groups) {
    const onSimple = name === "orders" || name === "closed";
    sheets.push({ sheet: groupSheet(naming(g.title), title, note, g, onSimple ? book.simple : book.detailed, onSimple ? simple : detailed, home, onSimple ? "Orders" : name === "expenses" ? "Payments" : "Lines"), about: g.cols ? (g.title === "Top 10 Clients" ? "The clients billed most, with the same time a year before" : "What each CSM achieved in the quarter") : `Totals ${g.title.replace(/^By /, "by ").toLowerCase()}` });
  }
  for (const o of others) sheets.push({ sheet: fromPlain(o.sheet, naming(o.name)), about: o.sheet.title.replace(/^Sai Balaji Digitals - /, "") });
  const front = frontSheet(home, title, note, book, sheets.map((s) => ({ to: s.sheet.name, about: s.about })));
  return reportWorkbook([front, ...sheets.map((s) => s.sheet)]);
}

function bankSheet(name: string, title: string, book: Book, home: string): XSheet {
  const banks = book.extra!.banks as { sno: number; name: string; account: string; bank: string; as_of: string | null; balance: number | null }[];
  const view: View = {
    cols: [
      { key: "sno", head: "S.No", kind: "num", w: 8 }, { key: "name", head: "Name", kind: "text", w: 26 }, { key: "account", head: "Account Name", kind: "text", w: 30 }, { key: "bank", head: "Bank Name", kind: "text", w: 26 },
      { key: "today", head: "Date", kind: "day", w: 14, f: () => "TODAY()" }, { key: "as_of", head: "Balance Entered On", kind: "day", w: 16 }, { key: "balance", head: "Bank Balance", kind: "money", w: 20, sum: true },
    ],
    rows: banks.map((b) => ({ ...b, today: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10) })), stack: [], bands: [], empty: "No bank account yet.",
  };
  return viewSheet(name, `${title} - Bank Balance`, `As on ${slash(new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10))}`, view, home).sheet;
}
