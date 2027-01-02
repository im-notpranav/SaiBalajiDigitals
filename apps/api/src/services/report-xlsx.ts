import JSZip from "jszip";
import type { Cell, Sheet } from "./styled-xlsx";
import { isCentred } from "../utils/centred";
import { titleCase } from "../utils/title-case";

/**
 * Excel writer for the owner's own report formats (owner, 2026-12-30). Beside values it writes live
 * formulas, links between sheets, drop-down lists and colours that follow the figures, which the
 * plain writer in styled-xlsx.ts cannot. Each formula carries its worked-out value too, so a phone
 * preview that cannot calculate still shows the figures; Excel works them out again on opening.
 */

/** Bright blue, orange and light orange, for the owner. */
export const BLUE = "1D6FF2", ORANGE = "FF7A00", LIGHT_ORANGE = "FFD9A8", PALE_ORANGE = "FFF3E6", PALE_BLUE = "EAF2FF", GREEN = "B7E4C7", AMBER = "FFE3A3", DEEP_ORANGE = "FFB066", RED = "F7A8A8", WHITE = "FFFFFF";

/** `int` has no decimals and `num` has two: Excel cannot leave them out only where they are nil. */
export type Format = "money" | "int" | "num" | "day" | "pct";
export interface Style {
  bold?: boolean;
  size?: number;
  color?: string;
  fill?: string;
  align?: "left" | "center" | "right";
  wrap?: boolean;
  fmt?: Format;
  border?: boolean;
  underline?: boolean;
  /** A heading of a table: what stands under it follows the rule of utils/centred.ts. */
  head?: boolean;
}
export interface XCell {
  /** The value, or what the formula comes to now. A day is YYYY-MM-DD with the "day" format. */
  v?: string | number | null;
  /** Without the leading "=". Text from people is never put in one: a formula points at its cell. */
  f?: string;
  s?: Style;
  /** A place in this file, as `place()` writes it. */
  link?: string;
}
export interface Rule {
  ref: string;
  /** A formula for the first cell of `ref`, true where the colour applies. */
  when: string;
  fill: string;
  bold?: boolean;
}
interface Column {
  width: number;
  hidden?: boolean;
}

/** 1 is A, 27 is AA. */
export const letter = (n: number): string => (n > 26 ? letter(Math.floor((n - 1) / 26)) : "") + String.fromCharCode(65 + ((n - 1) % 26));
const quoted = (name: string) => `'${name.replace(/'/g, "''")}'`;
/** A cell or range on another sheet. */
export const place = (sheet: string, ref: string) => `${quoted(sheet)}!${ref}`;

/** Sheet names may hold 31 characters, none of []:*?/\, and are told apart without their case. */
export function sheetNamer() {
  const used = new Set<string>();
  return (wanted: string): string => {
    const clean = wanted.replace(/[[\]:*?/\\]/g, " ").replace(/^'+|'+$/g, "").replace(/\s+/g, " ").trim() || "Sheet";
    for (let n = 1; ; n++) {
      const tail = n > 1 ? ` ${n}` : "";
      const name = clean.slice(0, 31 - tail.length).trim() + tail;
      if (!used.has(name.toLowerCase())) {
        used.add(name.toLowerCase());
        return name;
      }
    }
  };
}

export class XSheet {
  readonly rows = new Map<number, Map<number, XCell>>();
  readonly heights = new Map<number, number>();
  readonly merges: string[] = [];
  readonly rules: Rule[] = [];
  readonly lists: { ref: string; from: string }[] = [];
  readonly bars: { ref: string; color: string }[] = [];
  columns: Column[] = [];
  freeze?: { rows: number; cols: number };
  filter?: string;
  tab?: string;
  hidden?: boolean;
  /** The row of headings, printed at the top of every page. */
  headRow?: number;
  constructor(readonly name: string) {}

  set(row: number, col: number, cell: XCell) {
    const r = this.rows.get(row) ?? new Map<number, XCell>();
    r.set(col, cell);
    this.rows.set(row, r);
    return this;
  }
  /** Text across several columns, as one cell. */
  across(row: number, from: number, to: number, cell: XCell, height?: number) {
    for (let c = from; c <= to; c++) this.set(row, c, c === from ? cell : { s: cell.s });
    if (to > from) this.merges.push(`${letter(from)}${row}:${letter(to)}${row}`);
    if (height) this.heights.set(row, height);
    return this;
  }
}

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const esc = (v: string) =>
  v.replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Rupees in lakhs and crores. A format takes two conditions, so a large minus is grouped in thousands. */
const FMT: Record<Format, [id: number, code: string]> = {
  money: [164, '[>=10000000]"₹"##\\,##\\,##\\,##0.00;[>=100000]"₹"##\\,##\\,##0.00;"₹"#,##0.00'],
  int: [3, ""],
  num: [4, ""],
  day: [166, "dd\\-mm\\-yyyy"],
  pct: [9, ""],
};
/** The same lakhs and crores inside a text formula. */
export const MONEY_TEXT = '"[>=10000000]##\\,##\\,##\\,##0;[>=100000]##\\,##\\,##0;#,##0"';

const serial = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000) + 25_569;

class Styles {
  private fonts = [`<font><sz val="11"/><name val="Calibri"/></font>`];
  private fills = [`<fill><patternFill patternType="none"/></fill>`, `<fill><patternFill patternType="gray125"/></fill>`];
  private xfs = [`<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`];
  private dxfs: string[] = [];
  private seen = new Map<string, number>();
  private put(list: string[], x: string) {
    const at = list.indexOf(x);
    return at >= 0 ? at : list.push(x) - 1;
  }
  of(s: Style | undefined): number {
    if (!s) return 0;
    const key = JSON.stringify([s.bold, s.size, s.color, s.fill, s.align, s.wrap, s.fmt, s.border, s.underline]);
    const known = this.seen.get(key);
    if (known != null) return known;
    const font = this.put(this.fonts, `<font>${s.bold ? "<b/>" : ""}${s.underline ? "<u/>" : ""}<sz val="${s.size ?? 11}"/>${s.color ? `<color rgb="FF${s.color}"/>` : ""}<name val="Calibri"/></font>`);
    const fill = s.fill ? this.put(this.fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${s.fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const id = this.put(
      this.xfs,
      `<xf numFmtId="${s.fmt ? FMT[s.fmt][0] : 0}" fontId="${font}" fillId="${fill}" borderId="${s.border === false ? 0 : s.border ? 1 : 0}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${s.align ?? "left"}" vertical="center"${s.wrap ? ' wrapText="1"' : ""}/></xf>`,
    );
    this.seen.set(key, id);
    return id;
  }
  rule(r: Rule) {
    return this.put(this.dxfs, `<dxf><font>${r.bold ? "<b/>" : ""}<color rgb="FF000000"/></font><fill><patternFill patternType="solid"><fgColor rgb="FF${r.fill}"/><bgColor rgb="FF${r.fill}"/></patternFill></fill></dxf>`);
  }
  xml() {
    const side = (n: string) => `<${n} style="thin"><color rgb="FFC9D6E8"/></${n}>`;
    const formats = Object.values(FMT).filter(([, code]) => code);
    return (
      `${XML}<styleSheet xmlns="${MAIN}"><numFmts count="${formats.length}">${formats.map(([id, code]) => `<numFmt numFmtId="${id}" formatCode="${esc(code)}"/>`).join("")}</numFmts>` +
      `<fonts count="${this.fonts.length}">${this.fonts.join("")}</fonts><fills count="${this.fills.length}">${this.fills.join("")}</fills>` +
      `<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${["left", "right", "top", "bottom"].map(side).join("")}<diagonal/></border></borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${this.xfs.length}">${this.xfs.join("")}</cellXfs>` +
      `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="${this.dxfs.length}">${this.dxfs.join("")}</dxfs></styleSheet>`
    );
  }
}

function cellXml(ref: string, c: XCell, styles: Styles): string {
  const s = styles.of(c.s);
  const f = c.f ? `<f>${esc(c.f)}</f>` : "";
  const v = c.v != null && c.s?.fmt === "day" && typeof c.v === "string" && c.v ? serial(c.v) : c.v;
  if (v == null || v === "") return f ? `<c r="${ref}" s="${s}" t="str">${f}<v></v></c>` : `<c r="${ref}" s="${s}"/>`;
  if (typeof v === "number") return `<c r="${ref}" s="${s}">${f}<v>${v}</v></c>`;
  return f ? `<c r="${ref}" s="${s}" t="str">${f}<v>${esc(v)}</v></c>` : `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
}

function sheetXml(x: XSheet, styles: Styles): string {
  const links: string[] = [];
  const rows = [...x.rows.keys()].sort((a, b) => a - b).map((r) => {
    const cells = [...x.rows.get(r)!].sort((a, b) => a[0] - b[0]);
    for (const [c, cell] of cells) if (cell.link) links.push(`<hyperlink ref="${letter(c)}${r}" location="${esc(cell.link)}" display="${esc(String(cell.v ?? ""))}"/>`);
    const height = x.heights.get(r);
    return `<row r="${r}"${height ? ` ht="${height}" customHeight="1"` : ""}>${cells.map(([c, cell]) => cellXml(`${letter(c)}${r}`, cell, styles)).join("")}</row>`;
  });
  const z = x.freeze;
  const pane = z
    ? `<pane ${z.cols ? `xSplit="${z.cols}" ` : ""}ySplit="${z.rows}" topLeftCell="${letter(z.cols + 1)}${z.rows + 1}" activePane="${z.cols ? "bottomRight" : "bottomLeft"}" state="frozen"/>`
    : "";
  let priority = 1;
  const conds =
    x.rules.map((r) => `<conditionalFormatting sqref="${r.ref}"><cfRule type="expression" dxfId="${styles.rule(r)}" priority="${priority++}" stopIfTrue="1"><formula>${esc(r.when)}</formula></cfRule></conditionalFormatting>`).join("") +
    x.bars.map((b) => `<conditionalFormatting sqref="${b.ref}"><cfRule type="dataBar" priority="${priority++}"><dataBar><cfvo type="num" val="0"/><cfvo type="max"/><color rgb="FF${b.color}"/></dataBar></cfRule></conditionalFormatting>`).join("");
  return (
    `${XML}<worksheet xmlns="${MAIN}"><sheetPr>${x.tab ? `<tabColor rgb="FF${x.tab}"/>` : ""}<pageSetUpPr fitToPage="1"/></sheetPr>` +
    `<sheetViews><sheetView showGridLines="0" workbookViewId="0">${pane}</sheetView></sheetViews>` +
    `${x.columns.length ? `<cols>${x.columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width}" customWidth="1"${c.hidden ? ' hidden="1"' : ""}/>`).join("")}</cols>` : ""}` +
    `<sheetData>${rows.join("")}</sheetData>` +
    `${x.filter ? `<autoFilter ref="${x.filter}"/>` : ""}` +
    `${x.merges.length ? `<mergeCells count="${x.merges.length}">${x.merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : ""}${conds}` +
    `${x.lists.length ? `<dataValidations count="${x.lists.length}">${x.lists.map((l) => `<dataValidation type="list" allowBlank="0" showErrorMessage="1" errorTitle="Pick From The List" error="Press the arrow and pick a name from the list." sqref="${l.ref}"><formula1>${esc(l.from)}</formula1></dataValidation>`).join("")}</dataValidations>` : ""}` +
    `${links.length ? `<hyperlinks>${links.join("")}</hyperlinks>` : ""}` +
    `<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`
  );
}

/**
 * Centres and makes bold what stands under a heading of the owner's list, in every table of every
 * sheet (owner, 2027-01-02). Done here, so that no report can miss it. A table ends at an empty cell.
 */
function centreColumns(x: XSheet) {
  const on = new Set<number>();
  let above = 0;
  for (const r of [...x.rows.keys()].sort((a, b) => a - b)) {
    const row = x.rows.get(r)!;
    for (const c of [...on]) if (r !== above + 1 || !row.has(c)) on.delete(c);
    above = r;
    for (const [c, cell] of row) {
      if (cell.s?.head) {
        if (isCentred(String(cell.v ?? ""))) on.add(c);
        else on.delete(c);
      } else if (on.has(c)) row.set(c, { ...cell, s: { ...cell.s, align: "center", bold: true } });
    }
  }
}

/** `names` are cells the formulas call by name, as `place()` writes them. */
export async function reportWorkbook(sheets: XSheet[], names: Record<string, string> = {}): Promise<Buffer> {
  const zip = new JSZip();
  const styles = new Styles();
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const rel = "http://schemas.openxmlformats.org/package/2006/relationships";
  sheets.forEach(centreColumns);
  sheets.forEach((s, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s, styles)));
  zip.file("xl/styles.xml", styles.xml());
  zip.file(
    "[Content_Types].xml",
    `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>` +
      `${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${type}.worksheet+xml"/>`).join("")}</Types>`,
  );
  zip.file("_rels/.rels", `${XML}<Relationships xmlns="${rel}"><Relationship Id="rId1" Type="${RELS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `${XML}<Relationships xmlns="${rel}">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${RELS}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="${RELS}/styles" Target="styles.xml"/></Relationships>`,
  );
  const fixed = (ref: string) => ref.replace(/([A-Z]+)(\d+)/g, "$$$1$$$2");
  const defined = [
    ...sheets.flatMap((s, i) => [
      ...(s.filter ? [{ sort: `_xlnm._FilterDatabase${i}`, xml: `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(place(s.name, fixed(s.filter)))}</definedName>` }] : []),
      ...(s.headRow ? [{ sort: `_xlnm.Print_Titles${i}`, xml: `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">${esc(place(s.name, `$${s.headRow}:$${s.headRow}`))}</definedName>` }] : []),
    ]),
    ...Object.entries(names).map(([name, ref]) => ({ sort: name, xml: `<definedName name="${name}">${esc(ref)}</definedName>` })),
  ];
  zip.file(
    "xl/workbook.xml",
    `${XML}<workbook xmlns="${MAIN}" xmlns:r="${RELS}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}"${s.hidden ? ' state="hidden"' : ""} r:id="rId${i + 1}"/>`).join("")}</sheets>` +
      `${defined.length ? `<definedNames>${defined.map((d) => d.xml).join("")}</definedNames>` : ""}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
  );
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

// ---------------------------------------------------------------------------------------

export const S = {
  title: { bold: true, size: 15, color: WHITE, fill: BLUE } as Style,
  note: { fill: PALE_BLUE } as Style,
  head: { bold: true, color: WHITE, fill: BLUE, align: "center", wrap: true, border: true, head: true } as Style,
  link: { color: BLUE, underline: true, bold: true } as Style,
  section: { bold: true, size: 13, color: WHITE, fill: ORANGE } as Style,
};

/** A sheet of the plain writer, so a report can carry its other tables as well. */
export function fromPlain(given: Sheet, name: string): XSheet {
  // Every word starts with a capital, as the plain writer does it.
  const s = { ...given, title: titleCase(given.title), note: given.note && titleCase(given.note), head: given.head.map(titleCase), empty: titleCase(given.empty) };
  const x = new XSheet(name);
  const cols = s.head.length;
  x.columns = s.widths.map((width) => ({ width }));
  x.across(1, 1, cols, { v: s.title, s: S.title }, 30).across(2, 1, cols, { v: s.note ?? "", s: S.note }, 20);
  s.head.forEach((h, i) => x.set(3, i + 1, { v: h, s: S.head }));
  x.heights.set(3, 32);
  const FILL = { green: GREEN, amber: AMBER, red: RED, purple: "D5C2F5", grey: "D5DAE1", blue: "9CCBF7" };
  const cell = (c: Cell, i: number, over: Style = {}): XCell => {
    const base: Style = { border: true, ...over };
    if (typeof c === "number") return { v: c, s: { ...base, align: "right", fmt: Number.isInteger(c) ? "int" : "num" } };
    if (typeof c === "string") return { v: c, s: { ...base, align: s.left.includes(i) || over.bold ? "left" : "center", wrap: !over.bold } };
    if ("inr" in c) return { v: c.inr, s: { ...base, align: "right", fmt: "money" } };
    if ("day" in c) return { v: c.day, s: { ...base, align: "center", fmt: "day" } };
    if ("min" in c) return { v: c.min / 60, s: { ...base, align: "right", fmt: "num" } };
    return { v: c.text, s: { ...base, align: "center", fill: FILL[c.fill] } };
  };
  if (!s.rows.length) x.across(4, 1, cols, { v: s.empty, s: { align: "center" } });
  s.rows.forEach((r, n) => r.forEach((c, i) => x.set(4 + n, i + 1, cell(c, i))));
  if (s.total && s.rows.length) s.total.forEach((c, i) => x.set(4 + s.rows.length, i + 1, cell(c, i, { bold: true, fill: LIGHT_ORANGE })));
  if (s.rows.length) x.filter = `A3:${letter(cols)}${3 + s.rows.length}`;
  x.freeze = { rows: 3, cols: s.freeze ?? 0 };
  x.headRow = 3;
  return x;
}

/**
 * Plain tables of named columns, each with its headings in the first row, as the older reports have
 * them. Words of the app's own are written with capitals, as writeBook does it.
 */
export function rowSheets(given: { name: string; rows: Record<string, unknown>[] }[]): XSheet[] {
  const naming = sheetNamer();
  return given.map(({ name, rows }) => {
    const x = new XSheet(naming(titleCase(name)));
    if (!rows.length) {
      x.columns = [{ width: 40 }];
      return x.set(1, 1, { v: "Nothing In This Range.", s: S.head });
    }
    const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    const labels = keys[0] === "Figure" || keys[0] === "Item";
    x.columns = keys.map((k) => ({ width: Math.min(40, Math.max(k.length, ...rows.slice(0, 200).map((r) => String(r[k] ?? "").length)) + 3) }));
    keys.forEach((k, i) => x.set(1, i + 1, { v: titleCase(k), s: S.head }));
    x.heights.set(1, 32);
    rows.forEach((r, n) =>
      keys.forEach((k, i) => {
        const v = r[k];
        const number = typeof v === "number" && Number.isFinite(v);
        const text = v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v);
        x.set(n + 2, i + 1, { v: number ? v : labels && i === 0 && text ? titleCase(text) : text, s: { border: true, align: number ? "right" : "left", wrap: !number } });
      }),
    );
    x.freeze = { rows: 1, cols: 0 };
    x.filter = `A1:${letter(keys.length)}${rows.length + 1}`;
    x.headRow = 1;
    return x;
  });
}
