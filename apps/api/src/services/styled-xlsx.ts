import JSZip from "jszip";

/**
 * Small Excel writer for the attendance files. SheetJS cannot write colours or borders, so the
 * workbook's XML is written here.
 */
export type Fill = "green" | "amber" | "red" | "purple" | "grey" | "blue";
/** `min` is a length of time in minutes, shown as 9:30 and still a number Excel can add up. */
export type Cell = string | number | { min: number } | { text: string; fill: Fill };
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
const XFS = [
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`,
  xf(1, 0, 2, "center"),
  xf(2, 2, 2, "center", 0, true),
  xf(0, 0, 1, "left"),
  xf(0, 0, 1, "center"),
  xf(0, 0, 1, "center", 164),
  ...FILL_KEYS.map((_, i) => xf(0, 3 + i, 1, "center")),
];
const STYLES =
  `${XML}<styleSheet xmlns="${MAIN}">` +
  `<numFmts count="1"><numFmt numFmtId="164" formatCode="[h]:mm"/></numFmts>` +
  `<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="12"/><color rgb="FF0563C1"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
  `<fills count="${3 + FILL_KEYS.length}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${solid("FF9DC3E6")}${FILL_KEYS.map((k) => solid(FILLS[k])).join("")}</fills>` +
  `<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border>${box("thin")}${box("medium")}</borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="${XFS.length}">${XFS.join("")}</cellXfs>` +
  `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

/** 0 is A, 26 is AA. */
const col = (i: number): string => (i >= 26 ? col(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));

function cellXml(ref: string, v: Cell, style: number): string {
  if (typeof v === "number") return `<c r="${ref}" s="${style}"><v>${v}</v></c>`;
  if (typeof v === "object" && "min" in v) return `<c r="${ref}" s="${TIME}"><v>${v.min / 1440}</v></c>`;
  const [text, s] = typeof v === "string" ? [v, style] : [v.text, fillStyle(v.fill)];
  return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xml(text)}</t></is></c>`;
}

function sheetXml(s: Sheet): string {
  const last = col(s.head.length - 1);
  const row = (r: number, cells: Cell[], style: (i: number) => number, height = 18) =>
    `<row r="${r}" ht="${height}" customHeight="1">${cells.map((v, i) => cellXml(`${col(i)}${r}`, v, style(i))).join("")}</row>`;
  /** Text in the first cell, across the whole width. */
  const across = (text: string) => s.head.map((_, i) => (i ? "" : text));
  const headAt = s.note ? 3 : 2;
  const first = headAt + 1;
  const body = s.rows.length
    ? s.rows.map((cells, i) => row(first + i, cells, (c) => (s.left.includes(c) ? LEFT : CENTRE)))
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

export async function workbook(sheets: Sheet[]): Promise<Buffer> {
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
