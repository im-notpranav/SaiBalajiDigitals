/**
 * The quotation PDF: A4 upright on the owner's letterhead "SBD CRM Estimation Format"
 * (owner, 2026-12-22): the round logo, the company name and tagline, blue and orange brand lines,
 * faint triangles in the corners, the big faint logo and the office footer.
 *
 * The name and tagline are vector outlines taken from that letterhead, already in page
 * coordinates (assets/recce/letterhead_paths.json), so they stay sharp at any zoom or print
 * size. The footer text comes from Admin Settings. The bundled font has no rupee sign or arrow,
 * so both are drawn as small shapes.
 *
 * Every cell is measured before it is drawn: text wraps inside its column and numbers shrink to
 * fit, so nothing runs over a border. Pages carry "Page 1 of 2" at the bottom when there is more
 * than one.
 *
 * The table is drawn in sectors (owner, 2026-12-22): the headings, the lines, the totals and the
 * amount in words each have a heavy outline, and every line inside a sector is thin.
 */
import { readFileSync } from "fs";
import PDFDocument from "pdfkit";
import type { QuotationText } from "../../utils/app-settings";
import { asset } from "../recce/report-data";
import { ddmmyyyySlash, inr, rupeesInWords } from "../../utils/quotation";

export interface QuoteLine {
  s_no: number;
  store_name: string;
  area_name: string;
  description: string;
  width_in: number;
  height_in: number;
  qty: number;
  total_sft: number;
  rate: number;
  amount: number;
}

export interface QuoteDoc {
  quote_no: string;
  quote_date: Date;
  client_name: string;
  to_address: string;
  to_gstin: string;
  attn_title: string;
  attn_name: string;
  subject: string;
  items: QuoteLine[];
  total: number;
  gst: number;
  grand_total: number;
  /** The CSM who signs: their name, then their number and the office number. */
  signer: { name: string; phone: string };
  text: QuotationText;
}

/* ------------------------------------------------------------------ page */

export const PW = 595.28;
export const PH = 841.89;
export const M = 30;
export const CWID = PW - 2 * M;
const BLUE = "#1C75BC";
const BLUE_DARK = "#17599A";
const NAME_BLUE = "#0093D0";
const TAGLINE = "#FAA633";
const LINE_BLUE = "#0093D0";
const LINE_ORANGE = "#F7AE0A";
const ORANGE = "#E8890C";
export const INK = "#1C2436";
export const MUTED = "#5B6475";
const GRID = "#1C2436";
const RULE = "#8C96A6";
export const SHADE = "#E3EAF4";
export const ZEBRA = "#F3F6FA";
/** Where page content starts, under the letterhead and its brand lines. */
export const BODY_TOP = 102;
/** Where page content stops, just above the brand lines at the bottom. */
const PAGE_END = PH - 30;
/** Where the footer starts, on the last page only. */
export const FOOT_TOP = PH - 90;
/** With more than one page the footer sits this much higher, so the page number fits under it. */
export const FOOT_UP = 11;
/** Lines inside a sector of the table, and the outline around it. */
const THIN = 0.5;
const HEAVY = 1.6;
/** Text sizes of the TO / FROM box: the names, and the addresses under them. */
const NAME_SIZE = 11.2;
const ADDR_SIZE = 10.4;
/** The round logo in the letterhead, and the same logo big and faint behind the page. */
const LOGO_X = 42;
const LOGO_Y = 7;
const LOGO_W = 66;
const WATERMARK_W = 400;
const WATERMARK_X = (PW - WATERMARK_W) / 2;
const WATERMARK_Y = 250;
const num = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));

type Doc = PDFKit.PDFDocument;

let outlines: { name: string; tagline: string } | null = null;
const letterhead = () => (outlines ??= JSON.parse(readFileSync(asset("letterhead_paths.json"), "utf8")) as { name: string; tagline: string });

/** The corner triangles of the letterhead: [x, y of the flat side, half width, y of the point, colour]. */
const TRIANGLES: [number, number, number, number, string][] = [
  [15.76, 86.33, 15.48, 115.89, LINE_BLUE],
  [46.72, 86.33, 15.48, 115.89, LINE_ORANGE],
  [15.76, 145.46, 15.48, 115.89, LINE_ORANGE],
  [46.72, 145.46, 15.48, 115.89, LINE_BLUE],
  [15.76, 145.46, 15.48, 175.02, LINE_BLUE],
  [583.37, 717.37, 15.3, 746.59, LINE_BLUE],
  [568.07, 746.54, 15.3, 775.76, LINE_ORANGE],
  [552.77, 775.76, 15.3, 804.98, LINE_BLUE],
  [583.21, 775.94, 15.3, 805.16, LINE_BLUE],
  [552.84, 831.84, 14.05, 805, LINE_BLUE],
  [580.94, 831.84, 14.05, 805, LINE_ORANGE],
];

/** The rupee sign as a small shape, its top-left at (x, y), `size` points tall. */
function rupee(doc: Doc, x: number, y: number, size: number, color: string) {
  const s = size * 0.78;
  const w = s * 0.62;
  doc.save().lineWidth(s * 0.1).strokeColor(color).lineCap("round").lineJoin("round");
  doc.moveTo(x, y).lineTo(x + w, y).stroke();
  doc.moveTo(x, y + s * 0.24).lineTo(x + w, y + s * 0.24).stroke();
  doc
    .moveTo(x + s * 0.12, y)
    .bezierCurveTo(x + w * 0.95, y, x + w * 0.95, y + s * 0.47, x + s * 0.12, y + s * 0.47)
    .lineTo(x + s * 0.04, y + s * 0.47)
    .lineTo(x + w * 0.92, y + s)
    .stroke();
  doc.restore();
}
const RUPEE_W = (size: number) => size * 0.78 * 0.62 + 3;

/** The ▶ bullet of the terms, as a small filled triangle. */
function arrow(doc: Doc, x: number, y: number, size: number) {
  const h = size * 0.55;
  doc.save().fillColor(INK).moveTo(x, y).lineTo(x + h * 0.9, y + h / 2).lineTo(x, y + h).closePath().fill().restore();
}

/** The largest font size up to `size` at which one line of `s` fits in `width`. */
function fitSize(doc: Doc, s: string, width: number, size: number, font: "R" | "B" = "R") {
  doc.font(font).fontSize(size);
  const w = doc.widthOfString(s);
  return w <= width ? size : Math.max(6, Math.floor((size * width * 10) / w) / 10);
}

/** One line of bold and regular pieces, centred on the page with its baseline at `base`. */
function centredLine(doc: Doc, parts: { s: string; bold?: boolean; color?: string; link?: string }[], base: number, size: number) {
  const widthAt = (z: number) => parts.reduce((w, p) => w + doc.font(p.bold ? "B" : "R").fontSize(z).widthOfString(p.s), 0);
  const fit = Math.min(size, (size * CWID) / widthAt(size));
  let x = (PW - widthAt(fit)) / 2;
  for (const p of parts) {
    doc.font(p.bold ? "B" : "R").fontSize(fit).fillColor(p.color ?? INK);
    doc.text(p.s, x, base, { lineBreak: false, baseline: "alphabetic", link: p.link });
    x += doc.widthOfString(p.s);
  }
}

/** Letterhead, background and brand lines: the same on every page. */
export function frame(doc: Doc, t: QuotationText) {
  // Background: the big faint logo and the corner triangles.
  doc.save().opacity(0.06).image(asset("logo_badge.png"), WATERMARK_X, WATERMARK_Y, { width: WATERMARK_W }).restore();
  doc.save().fillOpacity(0.1);
  for (const [x, flat, half, point, color] of TRIANGLES) {
    doc.moveTo(x - half, flat).lineTo(x + half, flat).lineTo(x, point).closePath().fill(color);
  }
  doc.restore();

  // Letterhead: the round logo, the name and tagline, then the brand lines, blue over orange.
  doc.image(asset("logo_top.png"), LOGO_X, LOGO_Y, { width: LOGO_W });
  const { name, tagline } = letterhead();
  doc.save().path(name).fill(NAME_BLUE).path(tagline).fill(TAGLINE).restore();
  doc.save().rect(0, 81.8, PW, 1.8).fill(LINE_BLUE).rect(0, 84.5, PW, 1.8).fill(LINE_ORANGE).restore();
  // At the bottom of the page, orange over blue.
  doc.save().rect(0, PH - 10.05, PW, 4).fill(LINE_ORANGE).rect(0, PH - 4.03, PW, 4.03).fill(LINE_BLUE).restore();
}

/** The office footer, on the last page only: website, states, a rule, the offices and the care line. */
export function footer(doc: Doc, t: QuotationText, up: number) {
  const site = t.website.trim();
  centredLine(
    doc,
    [
      { s: "For More Details Visit our Official Website : ", bold: true, color: BLUE },
      { s: site, bold: true, color: ORANGE, link: site ? `https://${site.replace(/^https?:\/\//, "")}` : undefined },
    ],
    PH - 75.4 - up,
    8.6,
  );
  const branches = t.branches
    .split(/[,|]/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (branches.length) centredLine(doc, [{ s: branches.join(" | "), bold: true }], PH - 65.7 - up, 8.6);
  doc.save().lineWidth(0.57).strokeColor("#231F20").moveTo(45.64, PH - 61.3 - up).lineTo(549.64, PH - 61.3 - up).stroke().restore();
  const offices = splitLines(t.offices);
  const step = offices.length > 3 ? 22.6 / (offices.length - 1) : 11.3;
  offices.forEach((line, i) => {
    // The office's name before the first colon and its phone number at the end are bold.
    const [, label = "", rest = line, phone = ""] = /^([^:]{1,20}:)?(.*?)(\s(?:Call|Off)\s*:.*)?$/.exec(line) ?? [];
    const parts = [{ s: label, bold: true }, { s: rest }, { s: phone, bold: true }].filter((p) => p.s);
    centredLine(doc, parts, PH - 51 - up + i * step, Math.min(7.8, step));
  });
  const care = [t.care_phone && `SBD Care: ${t.care_phone}`, t.email && `E-mail: ${t.email}`, site && `Website: ${site}`].filter(Boolean) as string[];
  const cw = 504 / Math.max(care.length, 1);
  care.forEach((c, i) => {
    const align = care.length === 1 || (i > 0 && i < care.length - 1) ? "center" : i === 0 ? "left" : "right";
    doc.font("B").fontSize(fitSize(doc, c, cw - 4, 9.4, "B")).fillColor(BLUE_DARK).text(c, 45.64 + i * cw, PH - 16.4 - up, { width: cw, align, lineBreak: false, baseline: "alphabetic" });
  });
}

/* ------------------------------------------------------------------ tables */

export interface Col {
  w: number;
  align: "left" | "center" | "right";
  /** Numbers stay on one line and shrink to fit instead of wrapping. */
  oneLine?: boolean;
}

const PAD = 4;

/** Height of a row whose text cells wrap inside their columns. */
export function rowHeight(doc: Doc, cells: string[], cols: Col[], size: number, font: "R" | "B" = "R") {
  doc.font(font).fontSize(size);
  let h = doc.currentLineHeight();
  cells.forEach((c, i) => {
    if (!cols[i].oneLine) h = Math.max(h, doc.heightOfString(c || " ", { width: cols[i].w - 2 * PAD }));
  });
  return h + 2 * PAD + 1;
}

export function drawRow(doc: Doc, y: number, cells: string[], cols: Col[], h: number, opts: { size: number; font?: "R" | "B"; color?: string; fill?: string }) {
  let cx = M;
  const font = opts.font ?? "R";
  if (opts.fill) doc.save().rect(M, y, cols.reduce((a, c) => a + c.w, 0), h).fill(opts.fill).restore();
  cells.forEach((c, i) => {
    const col = cols[i];
    const inner = col.w - 2 * PAD;
    doc.save().lineWidth(THIN).strokeColor(RULE).rect(cx, y, col.w, h).stroke().restore();
    if (col.oneLine) {
      const size = fitSize(doc, c, inner, opts.size, font);
      doc.font(font).fontSize(size);
      doc.fillColor(opts.color ?? INK).text(c, cx + PAD, y + (h - doc.currentLineHeight()) / 2, { width: inner, align: col.align, lineBreak: false });
    } else {
      doc.font(font).fontSize(opts.size);
      const th = doc.heightOfString(c || " ", { width: inner });
      doc.fillColor(opts.color ?? INK).text(c, cx + PAD, y + (h - th) / 2 + 0.5, { width: inner, align: col.align });
    }
    cx += col.w;
  });
}

/** The heavy outline of one sector of the table, over the whole width. */
function outline(doc: Doc, top: number, bottom: number, x = M, w = CWID) {
  doc.save().lineWidth(HEAVY).lineJoin("miter").strokeColor(GRID).rect(x, top, w, bottom - top).stroke().restore();
}

const splitLines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/** A block of lines in one column of the TO / FROM box: each [text, bold, colour]. */
type Block = [string, boolean, string?][];

function blockHeight(doc: Doc, block: Block, width: number) {
  return block.reduce((h, [s, bold]) => h + doc.font(bold ? "B" : "R").fontSize(bold ? 10.8 : 9.8).heightOfString(s || " ", { width }) + 1.5, 0);
}

function drawBlock(doc: Doc, block: Block, x: number, y: number, width: number) {
  for (const [s, bold, color] of block) {
    doc.font(bold ? "B" : "R").fontSize(bold ? 10.8 : 9.8).fillColor(color ?? INK).text(s, x, y, { width });
    y = doc.y + 1.5;
  }
}

/** `text` broken into `n` lines of similar width (the narrowest limit that still fits in n lines). */
function addressLines(doc: Doc, text: string, n = 3) {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return Array<string>(n).fill("");
  doc.font("R").fontSize(ADDR_SIZE);
  const wl = (s: string) => doc.widthOfString(s);
  const pack = (limit: number) => {
    const out: string[] = [];
    let cur = "";
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w;
      if (cur && wl(next) > limit) {
        out.push(cur);
        cur = w;
      } else cur = next;
    }
    out.push(cur);
    return out;
  };
  let lo = Math.max(...words.map(wl));
  let hi = Math.max(lo, wl(words.join(" ")));
  let best = pack(hi);
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    const p = pack(mid);
    if (p.length <= n) {
      best = p;
      hi = mid;
    } else lo = mid;
  }
  while (best.length < n) best.push("");
  return best.slice(0, n);
}

/* ------------------------------------------------------------------ the document */

export async function makeQuotationPdf(q: QuoteDoc): Promise<Buffer> {
  const t = q.text;
  const doc = new PDFDocument({ size: "A4", margin: 0, autoFirstPage: false, bufferPages: true, info: { Title: `Quotation ${q.quote_no}`, Author: t.from_company } });
  doc.registerFont("R", asset("carlito-400.woff"));
  doc.registerFont("B", asset("carlito-700.woff"));
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((ok, bad) => {
    doc.on("end", () => ok(Buffer.concat(chunks)));
    doc.on("error", bad);
  });
  let y = 0;
  const newPage = () => {
    doc.addPage();
    frame(doc, t);
    y = BODY_TOP;
  };
  /** Starts a new page when `h` more points will not fit on this one. */
  const room = (h: number) => {
    if (y + h <= PAGE_END) return false;
    newPage();
    return true;
  };
  newPage();

  // Title.
  doc.font("B").fontSize(15).fillColor(BLUE);
  const title = "QUOTATION / ESTIMATION";
  doc.text(title, (PW - doc.widthOfString(title)) / 2, y, { lineBreak: false, underline: true });
  y += 22;

  // TO | FROM | the quotation's own details: one cell each, its lines wrapping inside it.
  const colW = [CWID * 0.375, CWID * 0.375, CWID * 0.25];
  const inner = colW.map((w) => w - 12);
  const valid = new Date(q.quote_date.getTime() + t.validity_days * 86_400_000);
  // TO and FROM: the name, the address in three lines (four when three would make it small), and
  // the GSTN pinned to the bottom of the box.
  const addrOf = (a: string, width: number) => {
    const ls = splitLines(a);
    const fits = (lines: string[]) => lines.every((l) => fitSize(doc, l, width, ADDR_SIZE) >= ADDR_SIZE - 0.4);
    if (ls.length === 3 && fits(ls)) return ls;
    const whole = ls.map((l, i) => (i < ls.length - 1 && !/[,;.-]$/.test(l) ? `${l},` : l)).join(" ");
    const three = addressLines(doc, whole);
    return fits(three) ? three : addressLines(doc, whole, 4);
  };
  const parties = [
    { name: `M/s. ${q.client_name}`, addr: addrOf(q.to_address, inner[0]), gst: `GSTN : ${q.to_gstin.trim() || "–"}` },
    { name: `M/s. ${t.from_company}`, addr: addrOf(t.from_address, inner[1]), gst: t.from_gstin ? `GSTN : ${t.from_gstin}` : "" },
  ];
  const NAME_LH = 14.5;
  const ADDR_LH = 12.8;
  const GST_LH = 13;
  const partyH = 6 + NAME_LH + Math.max(...parties.map((p) => p.addr.length)) * ADDR_LH + 6 + GST_LH + 5;
  const infoBlock: Block = [
    ["Quote No :", false, MUTED],
    [q.quote_no, true, BLUE],
    ["Date :", false, MUTED],
    [ddmmyyyySlash(q.quote_date), true],
    ["Valid till :", false, MUTED],
    [ddmmyyyySlash(valid), true],
  ];
  const headH = 19;
  const bodyH = Math.max(partyH, blockHeight(doc, infoBlock, inner[2]) + 10);
  const boxTop = y;
  doc.save().rect(M, y, CWID, headH).fill(SHADE).restore();
  let cx = M;
  ["TO", "FROM", "QUOTATION"].forEach((label, i) => {
    doc.font("B").fontSize(10.4).fillColor(BLUE_DARK).text(label, cx + 6, y + 4, { width: inner[i], lineBreak: false });
    cx += colW[i];
  });
  y += headH;
  cx = M;
  parties.forEach((p, i) => {
    const px = cx + 6;
    let py = y + 6;
    doc.font("B").fontSize(fitSize(doc, p.name, inner[i], NAME_SIZE, "B")).fillColor(INK).text(p.name, px, py, { width: inner[i], lineBreak: false });
    py += NAME_LH;
    for (const l of p.addr) {
      doc.font("R").fontSize(fitSize(doc, l, inner[i], ADDR_SIZE)).fillColor(INK).text(l, px, py, { width: inner[i], lineBreak: false });
      py += ADDR_LH;
    }
    if (p.gst) doc.font("B").fontSize(fitSize(doc, p.gst, inner[i], 10.4, "B")).fillColor(INK).text(p.gst, px, y + bodyH - 5 - GST_LH + 1, { width: inner[i], lineBreak: false });
    cx += colW[i];
  });
  drawBlock(doc, infoBlock, cx + 6, y + 5, inner[2]);
  y += bodyH;
  doc.save().lineWidth(0.6).strokeColor(RULE);
  doc.moveTo(M, boxTop + headH).lineTo(M + CWID, boxTop + headH).stroke();
  doc.moveTo(M + colW[0], boxTop).lineTo(M + colW[0], y).stroke();
  doc.moveTo(M + colW[0] + colW[1], boxTop).lineTo(M + colW[0] + colW[1], y).stroke();
  doc.restore();
  outline(doc, boxTop, y);
  y += 9;

  // Kind Attn.
  if (q.attn_name.trim()) {
    doc.font("R").fontSize(12).fillColor(INK).text(`Kind Attn. ${q.attn_title} ${q.attn_name.trim()}`, M, y, { width: CWID, align: "center" });
    y = doc.y + 4;
  }

  // Subject bar.
  doc.font("R").fontSize(11.4);
  const subjLabelW = doc.font("B").widthOfString("Subject :") + 10;
  const subjH = Math.max(20, doc.font("R").heightOfString(q.subject || " ", { width: CWID - subjLabelW - 16 }) + 9);
  doc.save().rect(M, y, CWID, subjH).fill(SHADE).restore();
  doc.font("B").fillColor(INK).text("Subject :", M + 8, y + 4.5, { lineBreak: false });
  doc.font("R").text(q.subject || "–", M + 8 + subjLabelW, y + 4.5, { width: CWID - subjLabelW - 16 });
  y += subjH + 6;

  // Intro.
  if (t.intro.trim()) {
    doc.font("R").fontSize(10).fillColor(INK).text(t.intro.trim(), M + 10, y, { width: CWID - 20, align: "center" });
    y = doc.y + 6;
  }

  // Lines. Widths in points; Amount takes what is left (about 77 pt, room for 99,99,999.99).
  const cols: Col[] = [
    { w: 24, align: "center", oneLine: true },
    { w: 88, align: "left" },
    { w: 66, align: "left" },
    { w: 92, align: "left" },
    { w: 36, align: "center", oneLine: true },
    { w: 36, align: "center", oneLine: true },
    { w: 28, align: "center", oneLine: true },
    { w: 42, align: "center", oneLine: true },
    { w: 46, align: "right", oneLine: true },
    { w: 0, align: "right", oneLine: true },
  ];
  cols[9].w = CWID - cols.slice(0, 9).reduce((a, c) => a + c.w, 0);
  const head = ["S.No", "Store Name", "Area Name", "Description", "W (in)", "H (in)", "Qty", "SFT", "Rate", "Amount"];
  const headCols = cols.map((c) => ({ ...c, align: "center" as const, oneLine: true }));
  const headH2 = 21;
  const headRow = () => {
    drawRow(doc, y, head, headCols, headH2, { size: 9.4, font: "B", color: "#FFFFFF", fill: BLUE_DARK });
    y += headH2;
  };
  /** The outlines of the headings and of the lines under them, once a page's part of the table is drawn. */
  const closeTable = (top: number) => {
    outline(doc, top + headH2, y);
    outline(doc, top, top + headH2);
  };
  const SIZE = 9;
  const firstH = q.items.length ? rowHeight(doc, [String(q.items[0].s_no), q.items[0].store_name, q.items[0].area_name, q.items[0].description], cols, SIZE) : 20;
  room(headH2 + firstH);
  let pageTableTop = y;
  headRow();
  q.items.forEach((it, idx) => {
    const cells = [String(it.s_no), it.store_name, it.area_name, it.description, num(it.width_in) === "0" ? "-" : num(it.width_in), num(it.height_in) === "0" ? "-" : num(it.height_in), num(it.qty), it.total_sft ? num(it.total_sft) : "-", inr(it.rate), inr(it.amount)];
    const h = rowHeight(doc, cells, cols, SIZE);
    if (y + h > PAGE_END) {
      closeTable(pageTableTop);
      newPage();
      pageTableTop = y;
      headRow();
    }
    drawRow(doc, y, cells, cols, h, { size: SIZE, fill: idx % 2 ? ZEBRA : undefined });
    y += h;
  });
  closeTable(pageTableTop);

  // Totals: the validity note on the left, Total / GST / Grand Total on the right, then the
  // grand total in words across the whole width.
  // The label and value cells sit exactly under the SFT + Rate and Amount columns above, so
  // their borders continue the table's column lines.
  const x0 = M + cols.slice(0, 7).reduce((a, c) => a + c.w, 0);
  const labelW = cols[7].w + cols[8].w;
  const valueW = cols[9].w;
  const totW = labelW + valueW;
  const rowH = 19;
  doc.font("R").fontSize(9.6);
  const words = `Amount in words : ${rupeesInWords(q.grand_total)}`;
  const wordsH = doc.heightOfString(words, { width: CWID - 16 }) + 9;
  room(3 * rowH + wordsH);
  const totTop = y;
  const totRows: [string, number, boolean][] = [
    ["Total", q.total, false],
    ["GST (18%)", q.gst, false],
    ["Grand Total", q.grand_total, true],
  ];
  for (const [label, value, bold] of totRows) {
    if (bold) doc.save().rect(x0, y, totW, rowH).fill(SHADE).restore();
    if (y > totTop) doc.save().lineWidth(THIN).strokeColor(RULE).moveTo(x0, y).lineTo(x0 + totW, y).stroke().restore();
    const font = bold ? "B" : "R";
    doc.font(font).fontSize(9.5).fillColor(INK).text(label, x0 + 6, y + 5, { width: labelW - 12, lineBreak: false });
    const v = inr(value);
    const size = fitSize(doc, v, valueW - 8 - RUPEE_W(9.5), bold ? 10 : 9.5, font);
    doc.font(font).fontSize(size);
    const vw = doc.widthOfString(v);
    const vx = x0 + totW - 4 - vw;
    rupee(doc, vx - RUPEE_W(size), y + (rowH - size * 0.78) / 2, size, INK);
    doc.text(v, vx, y + (rowH - doc.currentLineHeight()) / 2, { lineBreak: false });
    y += rowH;
  }
  doc
    .font("B")
    .fontSize(10)
    .fillColor(BLUE)
    .text(`* This quotation is valid up to ${t.validity_days} days only.`, M + 8, totTop + (3 * rowH) / 2 - 6, { width: x0 - M - 16, align: "center" });
  // Heavy lines left and right of the labels and of the amounts, and around the words.
  outline(doc, totTop, y);
  outline(doc, totTop, y, x0, labelW);
  outline(doc, totTop, y, x0 + labelW, valueW);
  doc.font("B").fontSize(9.6).fillColor(INK).text("Amount in words : ", M + 8, y + 4.5, { width: CWID - 16, continued: true }).font("R").text(rupeesInWords(q.grand_total));
  outline(doc, y, y + wordsH);
  y += wordsH + 9;

  // Tagline, terms, bank details, closing line.
  if (t.tagline.trim()) {
    doc.font("B").fontSize(9.2);
    room(doc.heightOfString(t.tagline.trim(), { width: CWID }) + 6);
    doc.fillColor(ORANGE).text(t.tagline.trim(), M, y, { width: CWID, align: "center" });
    y = doc.y + 5;
  }
  const terms = splitLines(t.terms);
  if (t.bank.trim()) terms.push(`Bank Details: ${t.bank.trim()}`);
  const signW = 190;
  const signX = M + CWID - signW - 4;
  const phones = [q.signer.phone, t.office_phone]
    .map((p) => (p ?? "").trim())
    .filter(Boolean)
    .join(" / ");
  doc.font("B").fontSize(10.5);
  const signH = doc.currentLineHeight() * (phones ? 3 : 2) + (phones ? 4 : 3);
  // About three empty lines between the closing line and the signature, two when space is short.
  const GAP = 38;
  const MIN_GAP = 25;
  const footUp = () => (doc.bufferedPageRange().count > 1 ? FOOT_UP : 0);
  const end = () => FOOT_TOP - footUp() - 6;
  // The terms, closing line and signature stay together: when they do not all fit under the
  // totals, they move to the last page as one block instead of leaving that page almost empty.
  const closing = t.closing.trim();
  const closingH = closing ? doc.font("B").fontSize(10.5).heightOfString(closing, { width: CWID - 40 }) + 6 : 0;
  doc.font("B").fontSize(8.8);
  const termsH = terms.length ? 24 + terms.reduce((h, x) => h + doc.heightOfString(x, { width: CWID - 30 }) + 2, 0) : 0;
  const endH = termsH + closingH + MIN_GAP + signH;
  if (y + endH > end() && BODY_TOP + endH <= FOOT_TOP - FOOT_UP - 6) newPage();
  if (terms.length) {
    room(18 + 12 * Math.min(terms.length, 3));
    doc.font("B").fontSize(10.5).fillColor(BLUE).text("Estimation — Terms & Conditions :", M, y, { underline: true });
    y = doc.y + 4;
    for (const term of terms) {
      const i = term.indexOf(":");
      const label = i > 0 && i < 40 ? term.slice(0, i + 1) : "";
      const rest = label ? term.slice(i + 1).trim() : term;
      doc.font("R").fontSize(8.8);
      room(doc.heightOfString(`${label} ${rest}`, { width: CWID - 30 }) + 2);
      arrow(doc, M + 8, y + 2.3, 8.8);
      if (label) doc.font("B").fillColor(INK).text(`${label} `, M + 18, y, { width: CWID - 30, continued: true }).font("R").text(rest);
      else doc.font("R").fillColor(INK).text(rest, M + 18, y, { width: CWID - 30 });
      y = doc.y + 2;
    }
    y += 6;
  }
  // The closing line is centred on the page. "Yours Faithfully", with the CSM's name, their number
  // and the office number, follows it at the right edge of the table (owner, 2026-12-22).
  if (closing) {
    doc.font("B").fontSize(10.5);
    // Kept on the same page as the signature and the footer.
    if (y + closingH + MIN_GAP + signH > end()) newPage();
    doc.font("B").fontSize(10.5);
    doc.fillColor(BLUE).text(closing, M + 20, y, { width: CWID - 40, align: "center" });
    y = doc.y + 6;
  }
  if (y + MIN_GAP + signH > end()) newPage();
  footer(doc, t, footUp());
  const signTop = Math.min(y + GAP, end() - signH);
  doc.font("B").fontSize(10.5).fillColor(ORANGE).text("Yours Faithfully,", signX, signTop, { width: signW, align: "right", underline: true });
  doc.fillColor(INK).text(q.signer.name, signX, doc.y + 3, { width: signW, align: "right" });
  if (phones) doc.text(phones, signX, doc.y + 1, { width: signW, align: "right" });

  // The page number, centred at the bottom, when the quotation runs over one page.
  const range = doc.bufferedPageRange();
  if (range.count > 1) {
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      const label = `${q.quote_no}  ·  Page ${i + 1} of ${range.count}`;
      doc.font("R").fontSize(8.4).fillColor(MUTED).text(label, M, PH - 14, { width: CWID, align: "center", lineBreak: false, baseline: "alphabetic" });
    }
  }
  doc.end();
  return done;
}
