/**
 * The quotation PDF (owner, 2026-12-14): A4 upright, laid out like the owner's sample quotation
 * SBD26328 with the letterhead at the top, and the Recce report's background behind it: the
 * blue and orange brand lines, faint triangles in the corners and the big faint SB logo.
 *
 * The sample's letterhead picture is only 595 x 100 px, so it is drawn here instead (the round
 * logo, the company name and the tagline) to stay sharp when printed. The bundled font has no
 * rupee sign or arrow, so both are drawn as small shapes.
 */
import PDFDocument from "pdfkit";
import type { QuotationText } from "../../utils/app-settings";
import { asset } from "../recce/report-data";
import { ddmmyyyySlash, inr } from "../../utils/quotation";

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
const LINE_BLUE = "#009CDC";
const LINE_ORANGE = "#F7AE0A";
const ORANGE = "#E8890C";
const INK = "#1C2436";
const MUTED = "#5B6475";
const GRID = "#1C2436";
const SHADE = "#E3EAF4";
/** Where page content stops: the footer starts below it. */
const FOOT_TOP = PH - 118;
const num = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));

type Doc = PDFKit.PDFDocument;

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

/** The ▶ bullet of the terms, as a small filled triangle. */
function arrow(doc: Doc, x: number, y: number, size: number) {
  const h = size * 0.55;
  doc.save().fillColor(INK).moveTo(x, y).lineTo(x + h * 0.9, y + h / 2).lineTo(x, y + h).closePath().fill().restore();
}

/** Letterhead, background and footer: the same on every page. */
function frame(doc: Doc, t: QuotationText) {
  // Background: the big faint logo and the corner triangles, as on the Recce reports.
  doc.save().opacity(0.07).image(asset("logo_badge.png"), (PW - 400) / 2, 250, { width: 400 }).restore();
  doc.image(asset("tri_left.png"), 0, 104, { width: 40 });
  doc.image(asset("tri_right.png"), PW - 45, PH - 122, { width: 45 });

  // Letterhead: the round logo, the company name and the tagline.
  doc.image(asset("logo_top.png"), M - 2, 14, { width: 70 });
  doc.font("B").fontSize(31).fillColor(BLUE).text("SAI BALAJI DIGITALS PVT LTD", M + 80, 22, {
    width: CWID - 80,
    align: "center",
    characterSpacing: 1.2,
    lineBreak: false,
  });
  doc
    .font("R")
    .fontSize(10.5)
    .fillColor(ORANGE)
    .text("Where Excellence Meets Precision - Elevate Your Brand with Unmatched Printing Solutions", M + 80, 60, {
      width: CWID - 80,
      align: "center",
      lineBreak: false,
    });
  // Brand lines, blue over orange, under the letterhead.
  doc.save().rect(0, 90, PW, 4).fill(LINE_BLUE).rect(0, 95, PW, 4).fill(LINE_ORANGE).restore();

  // Footer: website, branches, offices, care line, then orange over blue lines.
  let y = FOOT_TOP + 8;
  doc.font("R").fontSize(9.5).fillColor(BLUE);
  const visit = "For More Details Visit our Official Website : ";
  const vw = doc.widthOfString(visit);
  const ww = doc.font("B").widthOfString(t.website);
  const vx = (PW - vw - ww) / 2;
  doc.font("R").text(visit, vx, y, { lineBreak: false });
  doc.font("B").fillColor(ORANGE).text(t.website, vx + vw, y, { lineBreak: false, link: `https://${t.website.replace(/^https?:\/\//, "")}` });
  y += 16;
  const branches = t.branches
    .split(",")
    .map((b) => b.trim())
    .filter(Boolean);
  if (branches.length) {
    const cw = CWID / branches.length;
    doc.font("B").fontSize(9).fillColor(INK);
    branches.forEach((b, i) => doc.text(b, M + i * cw, y, { width: cw, align: "center", lineBreak: false }));
    y += 15;
  }
  doc.font("R").fontSize(7.6).fillColor(INK);
  for (const line of t.offices
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)) {
    doc.text(line, M, y, { width: CWID, align: "center", lineBreak: false });
    y += 11;
  }
  y += 3;
  const care = [t.care_phone && `SBD Care: ${t.care_phone}`, t.email && `E-mail: ${t.email}`, t.website && `Website: ${t.website}`].filter(Boolean) as string[];
  if (care.length) {
    doc.font("B").fontSize(8.8).fillColor(BLUE_DARK);
    const cw = CWID / care.length;
    care.forEach((c, i) => doc.text(c, M + i * cw, y, { width: cw, align: "center", lineBreak: false }));
  }
  doc.save().rect(0, PH - 10, PW, 4).fill(LINE_ORANGE).rect(0, PH - 5, PW, 5).fill(LINE_BLUE).restore();
}

/* ------------------------------------------------------------------ tables */

interface Col {
  w: number;
  align: "left" | "center" | "right";
}

/** Height of a row whose cells wrap inside their columns. */
function rowHeight(doc: Doc, cells: string[], cols: Col[], size: number) {
  doc.font("R").fontSize(size);
  let h = 0;
  cells.forEach((c, i) => {
    h = Math.max(h, doc.heightOfString(c || " ", { width: cols[i].w - 8 }));
  });
  return h + 8;
}

function drawRow(doc: Doc, y: number, cells: string[], cols: Col[], h: number, opts: { size: number; font?: "R" | "B"; color?: string; fill?: string }) {
  let cx = M;
  cells.forEach((c, i) => {
    if (opts.fill) doc.save().rect(cx, y, cols[i].w, h).fill(opts.fill).restore();
    doc.save().lineWidth(0.6).strokeColor(GRID).rect(cx, y, cols[i].w, h).stroke().restore();
    doc
      .font(opts.font ?? "R")
      .fontSize(opts.size)
      .fillColor(opts.color ?? INK)
      .text(c, cx + 4, y + 4, { width: cols[i].w - 8, align: cols[i].align });
    cx += cols[i].w;
  });
}

const splitLines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/* ------------------------------------------------------------------ the document */

export async function makeQuotationPdf(q: QuoteDoc): Promise<Buffer> {
  const t = q.text;
  const doc = new PDFDocument({ size: "A4", margin: 0, autoFirstPage: false, info: { Title: `Quotation ${q.quote_no}`, Author: t.from_company } });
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
    y = 110;
  };
  /** Starts a new page when `h` more points will not fit above the footer. */
  const room = (h: number) => {
    if (y + h <= FOOT_TOP - 6) return false;
    newPage();
    return true;
  };
  newPage();

  // Title.
  doc.font("B").fontSize(17).fillColor(BLUE);
  const title = "QUOTATION / ESTIMATION";
  doc.text(title, (PW - doc.widthOfString(title)) / 2, y, { lineBreak: false, underline: true });
  y += 30;

  // TO | FROM | date and number.
  const third = [CWID * 0.37, CWID * 0.37, CWID * 0.26];
  const fromLines = splitLines(t.from_address);
  const toLines = splitLines(q.to_address);
  const lines = Math.max(fromLines.length, toLines.length, 2);
  const boxRows: [string, string, string, boolean][] = [
    ["TO", "FROM", "", true],
    [`M/s. ${q.client_name}`, `M/s. ${t.from_company}`, `Date : ${ddmmyyyySlash(q.quote_date)}`, true],
    ...Array.from({ length: lines }, (_, i): [string, string, string, boolean] => [toLines[i] ?? "", fromLines[i] ?? "", i === 0 ? "QUOTE_NO" : "", false]),
    [`GST : ${q.to_gstin.trim() || "–"}`, t.from_gstin ? `GST : ${t.from_gstin}` : "", "", true],
  ];
  const boxTop = y;
  for (const [a, b, c, bold] of boxRows) {
    const cells = [a, b, c === "QUOTE_NO" ? `Quote No : ${q.quote_no}` : c];
    doc.font(bold ? "B" : "R").fontSize(bold ? 10.5 : 9.8);
    const h = Math.max(...cells.map((s, i) => doc.heightOfString(s || " ", { width: third[i] - 12 }))) + 8;
    let cx = M;
    cells.forEach((s, i) => {
      if (i === 2 && c === "QUOTE_NO") {
        doc.font("B").fontSize(10.5).fillColor(INK).text("Quote No : ", cx + 6, y + 4, { continued: true }).fillColor(BLUE).text(q.quote_no);
      } else {
        doc.font(bold || (i === 2 && s) ? "B" : "R").fillColor(INK).text(s, cx + 6, y + 4, { width: third[i] - 12 });
      }
      doc.save().lineWidth(0.5).strokeColor(MUTED).moveTo(cx, y + h).lineTo(cx + third[i], y + h).stroke().restore();
      cx += third[i];
    });
    y += h;
  }
  doc.save().lineWidth(1.4).strokeColor(GRID).rect(M, boxTop, CWID, y - boxTop).stroke().restore();
  doc.save().lineWidth(0.6).strokeColor(MUTED);
  doc.moveTo(M + third[0], boxTop).lineTo(M + third[0], y).stroke();
  doc.moveTo(M + third[0] + third[1], boxTop).lineTo(M + third[0] + third[1], y).stroke();
  doc.restore();
  y += 14;

  // Kind Attn.
  if (q.attn_name.trim()) {
    doc.font("R").fontSize(12).fillColor(INK).text(`Kind Attn. ${q.attn_title} ${q.attn_name.trim()}`, M, y, { width: CWID, align: "center" });
    y += 22;
  }

  // Subject bar.
  doc.font("R").fontSize(11);
  const subjH = Math.max(22, doc.heightOfString(q.subject || " ", { width: CWID - 80 }) + 10);
  doc.save().rect(M, y, CWID, subjH).fill(SHADE).restore();
  doc.font("B").fillColor(INK).text("Subject :", M + 8, y + 5, { lineBreak: false });
  doc.font("R").text(q.subject || "–", M + 72, y + 5, { width: CWID - 80 });
  y += subjH + 8;

  // Intro.
  if (t.intro.trim()) {
    doc.font("R").fontSize(9.8).fillColor(INK).text(t.intro.trim(), M + 10, y, { width: CWID - 20, align: "center" });
    y = doc.y + 10;
  }

  // Lines.
  const cols: Col[] = [
    { w: 30, align: "center" },
    { w: 80, align: "left" },
    { w: 66, align: "left" },
    { w: 106, align: "left" },
    { w: 42, align: "center" },
    { w: 42, align: "center" },
    { w: 30, align: "center" },
    { w: 44, align: "center" },
    { w: 44, align: "right" },
    { w: 0, align: "right" },
  ];
  cols[9].w = CWID - cols.slice(0, 9).reduce((a, c) => a + c.w, 0);
  const head = ["S.No", "Store Name", "Area Name", "Description", "Size(W)", "Size(H)", "Qty", "SFT", "Rate", "Amount"];
  const headRow = () => {
    drawRow(doc, y, head, cols.map((c) => ({ ...c, align: "center" as const })), 22, { size: 9, font: "B", color: "#FFFFFF", fill: BLUE_DARK });
    y += 22;
  };
  room(22 + 24);
  headRow();
  for (const it of q.items) {
    const cells = [String(it.s_no), it.store_name, it.area_name, it.description, num(it.width_in), num(it.height_in), num(it.qty), num(it.total_sft), inr(it.rate), inr(it.amount)];
    const h = rowHeight(doc, cells, cols, 9);
    if (room(h)) headRow();
    drawRow(doc, y, cells, cols, h, { size: 9 });
    y += h;
  }

  // Totals: the validity note on the left, Total / GST / Grand Total on the right.
  const valueW = cols[9].w;
  const labelW = cols[8].w + cols[7].w;
  const totW = labelW + valueW;
  room(3 * 20 + 4);
  const totTop = y;
  const totRows: [string, number, boolean][] = [
    ["Total", q.total, false],
    ["GST (18%)", q.gst, false],
    ["Grand Total", q.grand_total, true],
  ];
  const x0 = M + CWID - totW;
  for (const [label, value, bold] of totRows) {
    doc.save().lineWidth(0.6).strokeColor(GRID).rect(x0, y, labelW, 20).stroke().rect(x0 + labelW, y, valueW, 20).stroke().restore();
    doc.font(bold ? "B" : "R").fontSize(9.5).fillColor(INK).text(label, x0 + 5, y + 5, { width: labelW - 10, lineBreak: false });
    const v = inr(value);
    const vw = doc.widthOfString(v);
    const vx = x0 + labelW + valueW - 6 - vw;
    rupee(doc, vx - 9, y + 6.2, 9.5, INK);
    doc.text(v, vx, y + 5, { lineBreak: false });
    y += 20;
  }
  doc.save().lineWidth(1.4).strokeColor(GRID).rect(M, totTop, CWID, y - totTop).stroke().restore();
  doc
    .font("B")
    .fontSize(10.5)
    .fillColor(BLUE)
    .text(`* This quotation is valid up to ${t.validity_days} days only.`, M, totTop + (y - totTop) / 2 - 6, { width: CWID - totW, align: "center" });
  y += 14;

  // Tagline, terms, bank details, closing line.
  if (t.tagline.trim()) {
    room(30);
    doc.font("B").fontSize(9.5).fillColor(ORANGE).text(t.tagline.trim(), M, y, { width: CWID, align: "center" });
    y = doc.y + 6;
  }
  const terms = splitLines(t.terms);
  if (t.bank.trim()) terms.push(`Bank Details: ${t.bank.trim()}`);
  if (terms.length) {
    room(20 + 13 * Math.min(terms.length, 4));
    doc.font("B").fontSize(11).fillColor(BLUE).text("Estimation — Terms & Conditions :", M, y, { underline: true });
    y = doc.y + 4;
    for (const term of terms) {
      const i = term.indexOf(":");
      const label = i > 0 && i < 40 ? term.slice(0, i + 1) : "";
      const rest = label ? term.slice(i + 1).trim() : term;
      doc.font("R").fontSize(9.3);
      room(doc.heightOfString(`${label} ${rest}`, { width: CWID - 30 }) + 3);
      arrow(doc, M + 8, y + 2.5, 9.3);
      if (label) doc.font("B").fillColor(INK).text(`${label} `, M + 18, y, { width: CWID - 30, continued: true }).font("R").text(rest);
      else doc.font("R").fillColor(INK).text(rest, M + 18, y, { width: CWID - 30 });
      y = doc.y + 3;
    }
    y += 6;
  }
  // The closing line on the left and "Yours Faithfully" with the CSM's name, their number and
  // the office number on the right, side by side so a short quotation stays on one page.
  const signW = 200;
  const signX = M + CWID - signW;
  doc.font("B").fontSize(11);
  const closingH = t.closing.trim() ? doc.heightOfString(t.closing.trim(), { width: CWID - signW - 20 }) : 0;
  room(Math.max(closingH, 52));
  const top = y;
  if (closingH) doc.font("B").fontSize(11).fillColor(BLUE).text(t.closing.trim(), M, top + 10, { width: CWID - signW - 20, align: "center" });
  doc.font("B").fontSize(10.5).fillColor(ORANGE).text("Yours Faithfully,", signX, top, { width: signW, align: "center", underline: true });
  doc.fillColor(INK).text(q.signer.name, signX, doc.y + 3, { width: signW, align: "center" });
  const phones = [q.signer.phone, t.office_phone]
    .map((p) => (p ?? "").trim())
    .filter(Boolean)
    .join(" / ");
  if (phones) doc.text(phones, signX, doc.y + 1, { width: signW, align: "center" });

  doc.end();
  return done;
}
