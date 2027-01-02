import { isCentred } from "../utils/centred";
import { titleCase } from "../utils/title-case";
import JSZip from "jszip";

/**
 * Small Excel writer for the attendance files and the registers under Reports. SheetJS cannot write colours or borders, so the
 * workbook's XML is written here.
 */
export type Fill = "green" | "amber" | "red" | "purple" | "grey" | "blue";
/** `min` is a length of time in minutes, shown as 9:30 and still a number Excel can add up. */
export type Cell = string | number | { min: number } | { text: string; fill: Fill } | Money | Day;
/** Rupees, grouped as lakhs and crores, and still a number Excel can add up. */
export type Money = { inr: number };
/** A date as YYYY-MM-DD, saved as a real Excel date. */
export type Day = { day: string };
export interface Sheet {
  name: string;
  title: string;
  /** A line under the title, such as the day's counts. */
  note?: string;
  head: string[];
  widths: number[];
  /** Columns set to the left; the rest are centred. */
  left: number[];
  rows: Cell[][];
  /** Said in place of the rows when there are none. */
  empty: string;
  /** Columns that stay in view when scrolling sideways. */
  freeze?: number;
  landscape?: boolean;
  /** The registers' look (owner, 2026-12-28): blue headings, an orange totals row, long text wrapped, and Excel's own filters. */
  report?: boolean;
  /** Bold last row, for `report` sheets. */
  total?: Cell[];
}

const xml = (v: string | number) =>
  String(v)
    .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** Cell styles, by their place in cellXfs below. The fills follow TIME, in the order of FILLS. */
const TITLE = 1, HEAD = 2, LEFT = 3, CENTRE = 4, TIME = 5;
const FILLS: Record<Fill, string> = { green: "FFB7E4C7", amber: "FFFFD98A", red: "FFF7A8A8", purple: "FFD5C2F5", grey: "FFD5DAE1", blue: "FF9CCBF7" };
const FILL_KEYS = Object.keys(FILLS) as Fill[];
const fillStyle = (f: Fill) => TIME + 1 + FILL_KEYS.indexOf(f);

const solid = (rgb: string) => `<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/><bgColor indexed="64"/></patternFill></fill>`;
const edge = (side: string, style: string) => `<${side} style="${style}"><color rgb="FF000000"/></${side}>`;
const box = (style: string) => `<border>${["left", "right", "top", "bottom"].map((s) => edge(s, style)).join("")}<diagonal/></border>`;
const xf = (font: number, fill: number, border: number, align: string, numFmt = 0, wrap = false) =>
  `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${align}" vertical="center"${wrap ? ' wrapText="1"' : ""}/></xf>`;
/** The registers' cells, placed after the ones above. */
const R = TIME + 1 + FILL_KEYS.length;
const R_TITLE = R, R_NOTE = R + 1, R_HEAD = R + 2, R_LEFT = R + 3, R_CENTRE = R + 4, R_INR = R + 5, R_DAY = R + 6, R_NUM = R + 7, T_LEFT = R + 8, T_INR = R + 9, T_NUM = R + 10, R_LOSS = R + 11, T_LOSS = R + 12;
/** Centred and bold, for the columns of utils/centred.ts: a cell of a register, its totals row, and a cell of the other files. */
const R_KEY = R + 13, T_KEY = R + 14, KEY = R + 15;
const BLUE = 3 + FILL_KEYS.length, ORANGE = BLUE + 1, PALE = BLUE + 2;
const XFS = [
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`,
  xf(1, 0, 2, "center"),
  xf(2, 2, 2, "center", 0, true),
  xf(0, 0, 1, "left"),
  xf(0, 0, 1, "center"),
  xf(0, 0, 1, "center", 164),
  ...FILL_KEYS.map((_, i) => xf(0, 3 + i, 1, "center")),
  xf(4, BLUE, 0, "left"),
  xf(0, PALE, 0, "left"),
  xf(3, BLUE, 3, "center", 0, true),
  xf(0, 0, 3, "left", 0, true),
  xf(0, 0, 3, "center", 0, true),
  xf(0, 0, 3, "right", 165),
  xf(0, 0, 3, "center", 166),
  xf(0, 0, 3, "right"),
  xf(2, ORANGE, 3, "left"),
  xf(2, ORANGE, 3, "right", 165),
  xf(2, ORANGE, 3, "right"),
  // A format takes two conditions, so a large loss needs its own to be grouped in lakhs.
  xf(0, 0, 3, "right", 167),
  xf(2, ORANGE, 3, "right", 167),
  xf(2, 0, 3, "center", 0, true),
  xf(2, ORANGE, 3, "center"),
  xf(2, 0, 1, "center"),
];
const STYLES =
  `${XML}<styleSheet xmlns="${MAIN}">` +
  `<numFmts count="4"><numFmt numFmtId="164" formatCode="[h]:mm"/>` +
  `<numFmt numFmtId="165" formatCode="[&gt;=10000000]&quot;₹&quot;##\\,##\\,##\\,##0.00;[&gt;=100000]&quot;₹&quot;##\\,##\\,##0.00;&quot;₹&quot;#,##0.00"/>` +
  `<numFmt numFmtId="166" formatCode="dd\\-mm\\-yyyy"/>` +
  `<numFmt numFmtId="167" formatCode="[&lt;=-10000000]\\-&quot;₹&quot;##\\,##\\,##\\,##0.00;[&lt;=-100000]\\-&quot;₹&quot;##\\,##\\,##0.00;&quot;₹&quot;#,##0.00"/></numFmts>` +
  `<fonts count="5"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="12"/><color rgb="FF0563C1"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="15"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>` +
  `<fills count="${6 + FILL_KEYS.length}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${solid("FF9DC3E6")}${FILL_KEYS.map((k) => solid(FILLS[k])).join("")}${solid("FF1D6FF2")}${solid("FFFFD9A8")}${solid("FFEAF2FF")}</fills>` +
  `<borders count="4"><border><left/><right/><top/><bottom/><diagonal/></border>${box("thin")}${box("medium")}${box("thin").replaceAll("FF000000", "FFC9D6E8")}</borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="${XFS.length}">${XFS.join("")}</cellXfs>` +
  `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

/** 0 is A, 26 is AA. */
const col = (i: number): string => (i >= 26 ? col(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));

function cellXml(ref: string, v: Cell, style: number): string {
  if (typeof v === "number") return `<c r="${ref}" s="${style === T_LEFT ? T_NUM : style === R_LEFT || style === R_CENTRE ? R_NUM : style}"><v>${v}</v></c>`;
  if (typeof v === "object" && "min" in v) return `<c r="${ref}" s="${TIME}"><v>${v.min / 1440}</v></c>`;
  if (typeof v === "object" && "inr" in v) return `<c r="${ref}" s="${v.inr < 0 ? (style === T_LEFT || style === T_KEY ? T_LOSS : R_LOSS) : style === T_LEFT || style === T_KEY ? T_INR : R_INR}"><v>${v.inr}</v></c>`;
  if (typeof v === "object" && "day" in v) return `<c r="${ref}" s="${R_DAY}"><v>${Math.round(Date.parse(`${v.day}T00:00:00Z`) / 86_400_000) + 25_569}</v></c>`;
  const [text, s] = typeof v === "string" ? [v, style] : [v.text, fillStyle(v.fill)];
  return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xml(text)}</t></is></c>`;
}

function reportXml(s: Sheet): string {
  const last = col(s.head.length - 1);
  const row = (r: number, cells: Cell[], style: (i: number) => number, height?: number) =>
    `<row r="${r}"${height ? ` ht="${height}" customHeight="1"` : ""}>${cells.map((v, i) => cellXml(`${col(i)}${r}`, v, style(i))).join("")}</row>`;
  const across = (text: string) => s.head.map((_, i) => (i ? "" : text));
  const end = 3 + Math.max(1, s.rows.length);
  const key = s.head.map(isCentred);
  const body = s.rows.length ? s.rows.map((c, i) => row(4 + i, c, (n) => (key[n] ? R_KEY : s.left.includes(n) ? R_LEFT : R_CENTRE))) : [row(4, across(s.empty), () => R_CENTRE)];
  const merges = [`A1:${last}1`, `A2:${last}2`, ...(s.rows.length ? [] : [`A4:${last}4`])];
  return (
    `${XML}<worksheet xmlns="${MAIN}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>` +
    `<sheetViews><sheetView showGridLines="0" workbookViewId="0"><pane ${s.freeze ? `xSplit="${s.freeze}" ` : ""}ySplit="3" topLeftCell="${col(s.freeze ?? 0)}4" activePane="${s.freeze ? "bottomRight" : "bottomLeft"}" state="frozen"/></sheetView></sheetViews>` +
    `<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` +
    `<sheetData>${row(1, across(s.title), () => R_TITLE, 30)}${row(2, across(s.note ?? ""), () => R_NOTE, 20)}${row(3, s.head, () => R_HEAD, 32)}${body.join("")}${s.total && s.rows.length ? row(end + 1, s.total, (n) => (key[n] && n ? T_KEY : T_LEFT), 22) : ""}</sheetData>` +
    `${s.rows.length ? `<autoFilter ref="A3:${last}${end}"/>` : ""}` +
    `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` +
    `<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`
  );
}

function sheetXml(s: Sheet): string {
  if (s.report) return reportXml(s);
  const last = col(s.head.length - 1);
  const row = (r: number, cells: Cell[], style: (i: number) => number, height = 18) =>
    `<row r="${r}" ht="${height}" customHeight="1">${cells.map((v, i) => cellXml(`${col(i)}${r}`, v, style(i))).join("")}</row>`;
  /** Text in the first cell, across the whole width. */
  const across = (text: string) => s.head.map((_, i) => (i ? "" : text));
  const headAt = s.note ? 3 : 2;
  const first = headAt + 1;
  const key = s.head.map(isCentred);
  const body = s.rows.length
    ? s.rows.map((cells, i) => row(first + i, cells, (c) => (key[c] ? KEY : s.left.includes(c) ? LEFT : CENTRE)))
    : [row(first, across(s.empty), () => CENTRE)];
  const merges = [`A1:${last}1`, ...(s.note ? [`A2:${last}2`] : []), ...(s.rows.length ? [] : [`A${first}:${last}${first}`])];
  const pane = s.freeze
    ? `<pane xSplit="${s.freeze}" ySplit="${headAt}" topLeftCell="${col(s.freeze)}${first}" activePane="bottomRight" state="frozen"/>`
    : `<pane ySplit="${headAt}" topLeftCell="A${first}" activePane="bottomLeft" state="frozen"/>`;
  const headHeight = s.head.some((h) => h.includes("\n")) ? 34 : 20;
  return (
    `${XML}<worksheet xmlns="${MAIN}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>` +
    `<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>` +
    `<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` +
    `<sheetData>${row(1, across(s.title), () => TITLE, 22)}${s.note ? row(2, across(s.note), () => CENTRE, 20) : ""}${row(headAt, s.head, () => HEAD, headHeight)}${body.join("")}</sheetData>` +
    `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` +
    `<pageMargins left="0.5" right="0.5" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9"${s.landscape ? ' orientation="landscape"' : ""} fitToWidth="1" fitToHeight="0"/></worksheet>`
  );
}

export async function workbook(given: Sheet[]): Promise<Buffer> {
  // A capital on every word of the app's own text (owner, 2026-12-29); the rows stay as they are.
  const sheets = given.map((s) => ({ ...s, name: titleCase(s.name), title: titleCase(s.title), note: s.note && titleCase(s.note), head: s.head.map(titleCase), empty: titleCase(s.empty) }));
  const zip = new JSZip();
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  zip.file(
    "[Content_Types].xml",
    `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>` +
      `${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${type}.worksheet+xml"/>`).join("")}</Types>`,
  );
  const rels = (list: [id: string, kind: string, target: string][]) =>
    `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, kind, target]) => `<Relationship Id="${id}" Type="${RELS}/${kind}" Target="${target}"/>`).join("")}</Relationships>`;
  zip.file("_rels/.rels", rels([["rId1", "officeDocument", "xl/workbook.xml"]]));
  zip.file(
    "xl/workbook.xml",
    `${XML}<workbook xmlns="${MAIN}" xmlns:r="${RELS}"><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    rels([...sheets.map((_, i): [string, string, string] => [`rId${i + 1}`, "worksheet", `worksheets/sheet${i + 1}.xml`]), [`rId${sheets.length + 1}`, "styles", "styles.xml"]]),
  );
  zip.file("xl/styles.xml", STYLES);
  sheets.forEach((s, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
