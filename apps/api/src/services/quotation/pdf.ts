/**
 * The quotation PDF (owner, 2026-12-14): A4 upright, laid out like the owner's sample quotation
 * SBD26328 with the letterhead at the top, and the Recce report's background behind it: the
 * blue and orange brand lines, faint triangles in the corners and the big faint SB logo.
 *
 * The letterhead lettering (owner, 2026-12-15: "like the old letterhead, and everything stays
 * clear") is drawn as vector outlines from assets/recce/letterhead_paths.json: the name in heavy
 * blue block letters with a light-to-deep blue face and a navy shade, the tagline in a bold
 * serif, so both stay sharp at any zoom or print size. The bundled font has no rupee sign or
 * arrow, so both are drawn as small shapes.
 *
 * Every cell is measured before it is drawn: text wraps inside its column and numbers shrink to
 * fit, so nothing runs over a border. Pages carry "Page n of N" when there is more than one.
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

const PW = 595.28;
const PH = 841.89;
const M = 30;
const CWID = PW - 2 * M;
const BLUE = "#1C75BC";
const BLUE_DARK = "#17599A";
const NAVY = "#0B3B6F";
const TAGLINE = "#1F3A7A";
const LINE_BLUE = "#009CDC";
const LINE_ORANGE = "#F7AE0A";
const ORANGE = "#E8890C";
const INK = "#1C2436";
const MUTED = "#5B6475";
const GRID = "#1C2436";
const RULE = "#8C96A6";
const SHADE = "#E3EAF4";
const ZEBRA = "#F3F6FA";
/** Where page content starts, under the letterhead and its brand lines. */
const BODY_TOP = 116;
/** Where page content stops: the footer starts below it. */
const FOOT_TOP = PH - 84;
const num = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));

type Doc = PDFKit.PDFDocument;

interface Outline {
  d: string;
  advance: number;
  top: number;
  bottom: number;
}
let outlines: { name: Outline; tagline: Outline } | null = null;
const letterhead = () => (outlines ??= JSON.parse(readFileSync(asset("letterhead_paths.json"), "utf8")) as { name: Outline; tagline: Outline });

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

/** The letterhead name and tagline as outlines, centred in [x, x + width]. */
function drawLettering(doc: Doc, x: number, width: number) {
  const { name, tagline } = letterhead();
  // The name: Arial Black squeezed to 90 % width, like the sample's block letters.
  const sx = 0.9;
  const s = width / (name.advance * sx);
  const nameTop = 25;
  const base = nameTop + name.top * s;
  doc.save().translate(x + 1.1, base + 1.4).scale(s * sx, -s).path(name.d).fill(NAVY).restore();
  doc.save().translate(x, base).scale(s * sx, -s);
  const face = doc.linearGradient(0, name.top, 0, name.bottom);
  face.stop(0, "#4FB3F0").stop(0.55, BLUE).stop(1, "#14569A");
  doc.path(name.d).fill(face).restore();
  // The tagline, a little narrower than the name and centred under it.
  const tw = width * 0.97;
  const ts = tw / tagline.advance;
  const tBase = base + 9 + tagline.top * ts;
  doc.save().translate(x + (width - tw) / 2, tBase).scale(ts, -ts).path(tagline.d).fill(TAGLINE).restore();
}

/** Letterhead, background and footer: the same on every page. */
function frame(doc: Doc, t: QuotationText) {
  // Background: the big faint logo and the corner triangles, as on the Recce reports.
  doc.save().opacity(0.07).image(asset("logo_badge.png"), (PW - 400) / 2, 250, { width: 400 }).restore();
  doc.image(asset("tri_left.png"), 0, 104, { width: 40 });
  doc.image(asset("tri_right.png"), PW - 45, PH - 122, { width: 45 });

  // Letterhead: the round logo (442 px, about 450 dpi at this size), then the lettering.
  doc.image(asset("logo_top.png"), M - 4, 10, { width: 72 });
  drawLettering(doc, M + 78, CWID - 78);
  // Brand lines, blue over orange, under the letterhead.
  doc.save().rect(0, 92, PW, 4).fill(LINE_BLUE).rect(0, 97, PW, 4).fill(LINE_ORANGE).restore();

  // Footer: website, branches, offices, care line, then orange over blue lines.
  let y = FOOT_TOP + 6;
  doc.font("R").fontSize(9).fillColor(BLUE);
  const visit = "For More Details Visit our Official Website : ";
  const vw = doc.widthOfString(visit);
  const ww = doc.font("B").widthOfString(t.website);
  const vx = (PW - vw - ww) / 2;
  doc.font("R").text(visit, vx, y, { lineBreak: false });
  doc.font("B").fillColor(ORANGE).text(t.website, vx + vw, y, { lineBreak: false, link: `https://${t.website.replace(/^https?:\/\//, "")}` });
  y += 14;
  const branches = t.branches
    .split(",")
    .map((b) => b.trim())
    .filter(Boolean);
  if (branches.length) {
    const cw = CWID / branches.length;
    doc.fillColor(INK);
    branches.forEach((b, i) => doc.font("B").fontSize(fitSize(doc, b, cw - 4, 8.8, "B")).text(b, M + i * cw, y, { width: cw, align: "center", lineBreak: false }));
    y += 13;
  }
  doc.fillColor(INK);
  for (const line of splitLines(t.offices)) {
    doc.font("R").fontSize(fitSize(doc, line, CWID, 7.4)).text(line, M, y, { width: CWID, align: "center", lineBreak: false });
    y += 10;
  }
  y += 2;
  const care = [t.care_phone && `SBD Care: ${t.care_phone}`, t.email && `E-mail: ${t.email}`, t.website && `Website: ${t.website}`].filter(Boolean) as string[];
  if (care.length) {
    const cw = CWID / care.length;
    doc.fillColor(BLUE_DARK);
    care.forEach((c, i) => doc.font("B").fontSize(fitSize(doc, c, cw - 4, 8.5, "B")).text(c, M + i * cw, y, { width: cw, align: "center", lineBreak: false }));
  }
  doc.save().rect(0, PH - 10, PW, 4).fill(LINE_ORANGE).rect(0, PH - 5, PW, 5).fill(LINE_BLUE).restore();
}

/* ------------------------------------------------------------------ tables */

interface Col {
  w: number;
  align: "left" | "center" | "right";
  /** Numbers stay on one line and shrink to fit instead of wrapping. */
  oneLine?: boolean;
}

const PAD = 4;

/** Height of a row whose text cells wrap inside their columns. */
function rowHeight(doc: Doc, cells: string[], cols: Col[], size: number, font: "R" | "B" = "R") {
  doc.font(font).fontSize(size);
  let h = doc.currentLineHeight();
  cells.forEach((c, i) => {
    if (!cols[i].oneLine) h = Math.max(h, doc.heightOfString(c || " ", { width: cols[i].w - 2 * PAD }));
  });
  return h + 2 * PAD + 1;
}

function drawRow(doc: Doc, y: number, cells: string[], cols: Col[], h: number, opts: { size: number; font?: "R" | "B"; color?: string; fill?: string; line?: string }) {
  let cx = M;
  const font = opts.font ?? "R";
  if (opts.fill) doc.save().rect(M, y, cols.reduce((a, c) => a + c.w, 0), h).fill(opts.fill).restore();
  cells.forEach((c, i) => {
    const col = cols[i];
    const inner = col.w - 2 * PAD;
    doc.save().lineWidth(0.5).strokeColor(opts.line ?? RULE).rect(cx, y, col.w, h).stroke().restore();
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

const splitLines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/** A block of lines in one column of the TO / FROM box: each [text, bold, colour]. */
type Block = [string, boolean, string?][];

function blockHeight(doc: Doc, block: Block, width: number) {
  return block.reduce((h, [s, bold]) => h + doc.font(bold ? "B" : "R").fontSize(bold ? 9.8 : 9.2).heightOfString(s || " ", { width }) + 1.5, 0);
}

function drawBlock(doc: Doc, block: Block, x: number, y: number, width: number) {
  for (const [s, bold, color] of block) {
    doc.font(bold ? "B" : "R").fontSize(bold ? 9.8 : 9.2).fillColor(color ?? INK).text(s, x, y, { width });
    y = doc.y + 1.5;
  }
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
  /** Starts a new page when `h` more points will not fit above the footer. */
  const room = (h: number) => {
    if (y + h <= FOOT_TOP - 6) return false;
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
  const toBlock: Block = [[`M/s. ${q.client_name}`, true], ...splitLines(q.to_address).map((l): [string, boolean] => [l, false]), [`GST : ${q.to_gstin.trim() || "–"}`, true]];
  const fromBlock: Block = [[`M/s. ${t.from_company}`, true], ...splitLines(t.from_address).map((l): [string, boolean] => [l, false]), ...(t.from_gstin ? [[`GST : ${t.from_gstin}`, true] as [string, boolean]] : [])];
  const infoBlock: Block = [
    ["Quote No :", false, MUTED],
    [q.quote_no, true, BLUE],
    ["Date :", false, MUTED],
    [ddmmyyyySlash(q.quote_date), true],
    ["Valid till :", false, MUTED],
    [ddmmyyyySlash(valid), true],
  ];
  const blocks = [toBlock, fromBlock, infoBlock];
  const headH = 18;
  const bodyH = Math.max(...blocks.map((b, i) => blockHeight(doc, b, inner[i]))) + 10;
  const boxTop = y;
  doc.save().rect(M, y, CWID, headH).fill(SHADE).restore();
  let cx = M;
  ["TO", "FROM", "QUOTATION"].forEach((label, i) => {
    doc.font("B").fontSize(9.5).fillColor(BLUE_DARK).text(label, cx + 6, y + 4.5, { width: inner[i], lineBreak: false });
    cx += colW[i];
  });
  y += headH;
  cx = M;
  blocks.forEach((b, i) => {
    drawBlock(doc, b, cx + 6, y + 5, inner[i]);
    cx += colW[i];
  });
  y += bodyH;
  doc.save().lineWidth(0.6).strokeColor(RULE);
  doc.moveTo(M, boxTop + headH).lineTo(M + CWID, boxTop + headH).stroke();
  doc.moveTo(M + colW[0], boxTop).lineTo(M + colW[0], y).stroke();
  doc.moveTo(M + colW[0] + colW[1], boxTop).lineTo(M + colW[0] + colW[1], y).stroke();
  doc.restore();
  doc.save().lineWidth(1.1).strokeColor(GRID).rect(M, boxTop, CWID, y - boxTop).stroke().restore();
  y += 8;

  // Kind Attn.
  if (q.attn_name.trim()) {
    doc.font("R").fontSize(11).fillColor(INK).text(`Kind Attn. ${q.attn_title} ${q.attn_name.trim()}`, M, y, { width: CWID, align: "center" });
    y = doc.y + 4;
  }

  // Subject bar.
  doc.font("R").fontSize(10.5);
  const subjLabelW = doc.font("B").widthOfString("Subject :") + 10;
  const subjH = Math.max(20, doc.font("R").heightOfString(q.subject || " ", { width: CWID - subjLabelW - 16 }) + 9);
  doc.save().rect(M, y, CWID, subjH).fill(SHADE).restore();
  doc.font("B").fillColor(INK).text("Subject :", M + 8, y + 4.5, { lineBreak: false });
  doc.font("R").text(q.subject || "–", M + 8 + subjLabelW, y + 4.5, { width: CWID - subjLabelW - 16 });
  y += subjH + 6;

  // Intro.
  if (t.intro.trim()) {
    doc.font("R").fontSize(9.2).fillColor(INK).text(t.intro.trim(), M + 10, y, { width: CWID - 20, align: "center" });
    y = doc.y + 6;
  }

  // Lines. Widths in points; Amount takes what is left (about 70 pt, room for 99,99,999.99).
  const cols: Col[] = [
    { w: 24, align: "center", oneLine: true },
    { w: 92, align: "left" },
    { w: 70, align: "left" },
    { w: 104, align: "left" },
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
  const headH2 = 20;
  const headRow = () => {
    drawRow(doc, y, head, headCols, headH2, { size: 8.8, font: "B", color: "#FFFFFF", fill: BLUE_DARK, line: BLUE_DARK });
    y += headH2;
  };
  const SIZE = 8.8;
  const firstH = q.items.length ? rowHeight(doc, [String(q.items[0].s_no), q.items[0].store_name, q.items[0].area_name, q.items[0].description], cols, SIZE) : 20;
  room(headH2 + firstH);
  const tableTop = y;
  let pageTableTop = tableTop;
  headRow();
  q.items.forEach((it, idx) => {
    const cells = [String(it.s_no), it.store_name, it.area_name, it.description, num(it.width_in), num(it.height_in), num(it.qty), num(it.total_sft), inr(it.rate), inr(it.amount)];
    const h = rowHeight(doc, cells, cols, SIZE);
    if (room(h)) {
      pageTableTop = y;
      headRow();
    }
    drawRow(doc, y, cells, cols, h, { size: SIZE, fill: idx % 2 ? ZEBRA : undefined });
    y += h;
  });
  doc.save().lineWidth(1.1).strokeColor(GRID).rect(M, pageTableTop, CWID, y - pageTableTop).stroke().restore();

  // Totals: the validity note on the left, Total / GST / Grand Total on the right, then the
  // grand total in words across the whole width.
  const valueW = 110;
  const labelW = 92;
  const totW = labelW + valueW;
  const rowH = 19;
  doc.font("R").fontSize(9);
  const words = `Amount in words : ${rupeesInWords(q.grand_total)}`;
  const wordsH = doc.heightOfString(words, { width: CWID - 16 }) + 9;
  room(3 * rowH + wordsH);
  const totTop = y;
  const totRows: [string, number, boolean][] = [
    ["Total", q.total, false],
    ["GST (18%)", q.gst, false],
    ["Grand Total", q.grand_total, true],
  ];
  const x0 = M + CWID - totW;
  for (const [label, value, bold] of totRows) {
    if (bold) doc.save().rect(x0, y, totW, rowH).fill(SHADE).restore();
    doc.save().lineWidth(0.5).strokeColor(RULE).rect(x0, y, labelW, rowH).stroke().rect(x0 + labelW, y, valueW, rowH).stroke().restore();
    const font = bold ? "B" : "R";
    doc.font(font).fontSize(9.5).fillColor(INK).text(label, x0 + 6, y + 5, { width: labelW - 12, lineBreak: false });
    const v = inr(value);
    const size = fitSize(doc, v, valueW - 12 - RUPEE_W(9.5), bold ? 10 : 9.5, font);
    doc.font(font).fontSize(size);
    const vw = doc.widthOfString(v);
    const vx = x0 + totW - 6 - vw;
    rupee(doc, vx - RUPEE_W(size), y + (rowH - size * 0.78) / 2, size, INK);
    doc.text(v, vx, y + (rowH - doc.currentLineHeight()) / 2, { lineBreak: false });
    y += rowH;
  }
  doc
    .font("B")
    .fontSize(10)
    .fillColor(BLUE)
    .text(`* This quotation is valid up to ${t.validity_days} days only.`, M + 8, totTop + (3 * rowH) / 2 - 6, { width: CWID - totW - 16, align: "center" });
  doc.save().lineWidth(0.5).strokeColor(RULE).moveTo(M, y).lineTo(M + CWID, y).stroke().restore();
  doc.font("B").fontSize(9).fillColor(INK).text("Amount in words : ", M + 8, y + 4.5, { width: CWID - 16, continued: true }).font("R").text(rupeesInWords(q.grand_total));
  y += wordsH;
  doc.save().lineWidth(1.1).strokeColor(GRID).rect(M, totTop, CWID, y - totTop).stroke().restore();
  y += 9;

  // Tagline, terms, bank details, closing line.
  if (t.tagline.trim()) {
    doc.font("B").fontSize(9.2);
    room(doc.heightOfString(t.tagline.trim(), { width: CWID }) + 6);
    doc.fillColor(ORANGE).text(t.tagline.trim(), M, y, { width: CWID, align: "center" });
    y = doc.y + 5;
  }
  const terms = splitLines(t.terms);
  if (t.bank.trim()) terms.push(`Bank Details: ${t.bank.trim()}`);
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
  // The closing line on the left and "Yours Faithfully" with the CSM's name, their number and
  // the office number on the right, side by side so a short quotation stays on one page.
  const signW = 190;
  const signX = M + CWID - signW;
  doc.font("B").fontSize(10.5);
  const closingH = t.closing.trim() ? doc.heightOfString(t.closing.trim(), { width: CWID - signW - 20 }) : 0;
  room(Math.max(closingH + 10, 50));
  const top = y;
  if (closingH) doc.font("B").fontSize(10.5).fillColor(BLUE).text(t.closing.trim(), M, top + 8, { width: CWID - signW - 20, align: "center" });
  doc.font("B").fontSize(10.5).fillColor(ORANGE).text("Yours Faithfully,", signX, top, { width: signW, align: "center", underline: true });
  doc.fillColor(INK).text(q.signer.name, signX, doc.y + 3, { width: signW, align: "center" });
  const phones = [q.signer.phone, t.office_phone]
    .map((p) => (p ?? "").trim())
    .filter(Boolean)
    .join(" / ");
  if (phones) doc.text(phones, signX, doc.y + 1, { width: signW, align: "center" });

  // "Page n of N" under the brand lines, when the quotation runs over one page.
  const range = doc.bufferedPageRange();
  if (range.count > 1) {
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      doc.font("R").fontSize(7.8).fillColor(MUTED).text(`${q.quote_no}  ·  Page ${i + 1} of ${range.count}`, M, 104, { width: CWID, align: "right", lineBreak: false });
    }
  }
  doc.end();
  return done;
}
