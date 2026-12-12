/**
 * The recce report as an A4 portrait PDF, plain and easy to read (owner, 2026-12-12, round 2).
 *
 * Page 1: the details (client, store, area, address, location, manager, CSM, recce by) and the
 * outside photo. Page 2: the inside photos. Then one page per work: a big photo and a small
 * table. Last: a table of all works with totals, the site notes and three sign lines.
 * No charts, QR codes or decoration; the logo sits large and faint in the centre of each page.
 * Photos are always shown whole, in their own orientation. Drawn with pdfkit in millimetres.
 */
import PDFDocument from "pdfkit";
import { feetText, num } from "../../utils/recce";
import { COMPANY, asset, type Photo, type ReportData } from "./report-data";

const MM = 72 / 25.4;
export const COL = {
  navy: "#1E2357",
  blue: "#0A8BD6",
  ink: "#1C2436",
  muted: "#5B6475",
  line: "#D5DCE6",
  head: "#EEF3F9",
  zebra: "#F8FAFC",
};
const PAGE_W = 210;
const PAGE_H = 297;
const LM = 14;
const CW = PAGE_W - 2 * LM;
/** Content starts below the header and ends above the footer. */
const TOP = 30;
const BOTTOM = 280;

/** pdfkit has openImage, but its type definitions leave it out. */
type Img = Buffer;
const openImage = (doc: PDFKit.PDFDocument, data: Buffer): Img => (doc as unknown as { openImage(b: Buffer): Img }).openImage(data);

/** Width and height of a photo shown whole inside a box. */
export function fit(aspect: number, bw: number, bh: number): [number, number] {
  return bw / aspect <= bh ? [bw, bw / aspect] : [bh * aspect, bh];
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const aspectOf = (p: Photo) => p.width / p.height;

interface TextOpts {
  size: number;
  bold?: boolean;
  color?: string;
  w?: number;
  h?: number;
  align?: "left" | "center" | "right";
}

/** All-works table: one header row, then rows of this height. */
const ROW_H = 8.5;
const HEAD_H = 9;
const COLS = [
  { key: "no", label: "#", w: 10, align: "left" as const },
  { key: "media", label: "Media", w: 50, align: "left" as const },
  { key: "place", label: "Placement / remark", w: 56, align: "left" as const },
  { key: "size", label: "W x H (in)", w: 28, align: "right" as const },
  { key: "qty", label: "Qty", w: 14, align: "right" as const },
  { key: "sft", label: "SFT", w: 24, align: "right" as const },
];

export async function makePdf(d: ReportData): Promise<Buffer> {
  const doc = new PDFDocument({
    size: "A4",
    margin: 0,
    autoFirstPage: false,
    bufferPages: true,
    info: { Title: `Recce ${d.recce_no} ${d.store}`, Author: "Sai Balaji Digitals", Subject: "Store recce report" },
  });
  doc.registerFont("R", asset("carlito-400.woff"));
  doc.registerFont("B", asset("carlito-700.woff"));
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const text = (s: string, x: number, y: number, o: TextOpts) =>
    doc
      .font(o.bold ? "B" : "R")
      .fontSize(o.size)
      .fillColor(o.color ?? COL.ink)
      .text(s, x * MM, y * MM, {
        width: o.w !== undefined ? o.w * MM : undefined,
        height: o.h !== undefined ? o.h * MM : undefined,
        ellipsis: o.h !== undefined ? "…" : undefined,
        align: o.align ?? "left",
        lineBreak: o.w !== undefined,
      });
  const heightOf = (s: string, size: number, w: number, bold = false) =>
    doc
      .font(bold ? "B" : "R")
      .fontSize(size)
      .heightOfString(s, { width: w * MM }) / MM;
  const line = (x1: number, y1: number, x2: number, y2: number, color = COL.line, lw = 0.3) =>
    doc
      .moveTo(x1 * MM, y1 * MM)
      .lineTo(x2 * MM, y2 * MM)
      .lineWidth(lw * MM)
      .stroke(color);
  const rect = (x: number, y: number, w: number, h: number, fill?: string, stroke?: string) => {
    doc.rect(x * MM, y * MM, w * MM, h * MM);
    if (fill && stroke) doc.lineWidth(0.3 * MM).fillAndStroke(fill, stroke);
    else if (fill) doc.fill(fill);
    else if (stroke) doc.lineWidth(0.3 * MM).stroke(stroke);
  };
  /** A photo shown whole, centred across the box and at its top (or middle), with a thin frame. */
  const photo = (img: Img, p: Photo, x: number, y: number, bw: number, bh: number, middle = false) => {
    const [w, h] = fit(aspectOf(p), bw, bh);
    const px = x + (bw - w) / 2;
    const py = middle ? y + (bh - h) / 2 : y;
    doc.image(img, px * MM, py * MM, { width: w * MM, height: h * MM });
    rect(px, py, w, h, undefined, COL.line);
  };
  const heading = (s: string, y: number, sub?: string) => {
    text(s, LM, y, { size: 18, bold: true, color: COL.navy, w: CW, h: 9 });
    if (sub) text(sub, LM, y + 8.5, { size: 10.5, color: COL.muted, w: CW, h: 5.5 });
    return y + (sub ? 16 : 11);
  };
  const newPage = () => {
    doc.addPage({ size: "A4", margin: 0 });
    // The logo, large and faint, in the middle of the page (owner, 2026-12-12).
    doc.save();
    doc.opacity(0.05);
    const w = 105;
    doc.image(asset("logo_badge.png"), ((PAGE_W - w) / 2) * MM, ((PAGE_H - w) / 2) * MM, { width: w * MM });
    doc.restore();
    doc.image(asset("logo_light.png"), LM * MM, 10 * MM, { height: 9 * MM });
    text("RECCE REPORT", LM + CW - 80, 10.5, { size: 9, bold: true, color: COL.muted, w: 80, align: "right" });
    text(d.recce_no, LM + CW - 80, 15, { size: 11, bold: true, color: COL.navy, w: 80, align: "right" });
    line(LM, 22.5, LM + CW, 22.5, COL.line, 0.4);
  };

  const img = {
    outside: openImage(doc, d.outside.data),
    inside1: openImage(doc, d.inside1.data),
    inside2: openImage(doc, d.inside2.data),
    works: d.works.map((w) => openImage(doc, w.photo.data)),
  };

  /* ---------------------------------------------------------------- 1. details + outside */
  newPage();
  let y = heading("Store Recce Report", TOP, `${d.store}, ${d.area}`);
  const person = (p: { name: string; phone: string } | null) => (p ? [p.name, p.phone].filter(Boolean).join(" · ") || "–" : "Not assigned");
  const rows: [string, string][] = [
    ["Recce No", d.recce_no],
    ["Date", `${d.date_long}, ${d.time}`],
    ["Client", d.client],
    ["Store", d.store],
    ["Area", d.area],
    ["Address", d.address || "–"],
    ["Location", d.geo ? `${d.geo.lat.toFixed(6)}, ${d.geo.lng.toFixed(6)}${d.geo.acc != null ? `  (±${Math.round(d.geo.acc)} m)` : ""}` : "–"],
    ["Store manager", d.store_manager.name || d.store_manager.phone ? person(d.store_manager) : "–"],
    ["Client CSM", person(d.csm)],
    ["Recce by", person(d.recce_by)],
    ["Works", `${d.works.length} works  ·  ${num(d.total_qty)} pieces  ·  ${d.total_sft.toFixed(2)} SFT`],
  ];
  const LW = 38;
  for (const [i, [k, v]] of rows.entries()) {
    const h = Math.max(7, heightOf(v, 10.5, CW - LW - 44) + 2.6);
    if (i % 2 === 0) rect(LM, y, CW, h, COL.zebra);
    text(k, LM + 2, y + 1.6, { size: 10, bold: true, color: COL.muted, w: LW - 2 });
    text(v, LM + LW, y + 1.4, { size: 10.5, color: COL.ink, w: CW - LW - 44 });
    if (k === "Location" && d.map_link) {
      // The whole row opens the map on a phone or computer.
      doc.link(LM * MM, y * MM, CW * MM, h * MM, d.map_link);
      text("Open in Google Maps", LM + CW - 42, y + 1.6, { size: 9.5, bold: true, color: COL.blue, w: 40, align: "right" });
    }
    y += h;
  }
  line(LM, y, LM + CW, y);
  y += 6;
  text("OUTSIDE PHOTO", LM, y, { size: 9, bold: true, color: COL.muted });
  y += 5;
  photo(img.outside, d.outside, LM, y, CW, BOTTOM - y);

  /* ---------------------------------------------------------------- 2. inside photos */
  newPage();
  y = heading("Inside the store", TOP);
  const both = [
    { label: "INSIDE 1", img: img.inside1, p: d.inside1 },
    { label: "INSIDE 2", img: img.inside2, p: d.inside2 },
  ];
  const avail = BOTTOM - y;
  // Two portrait photos sit side by side; otherwise one above the other.
  if (both.every((b) => aspectOf(b.p) < 1)) {
    const bw = (CW - 6) / 2;
    both.forEach((b, i) => {
      const x = LM + i * (bw + 6);
      text(b.label, x, y, { size: 9, bold: true, color: COL.muted });
      photo(b.img, b.p, x, y + 5, bw, avail - 5);
    });
  } else {
    const bh = (avail - 6) / 2 - 5;
    both.forEach((b, i) => {
      const top = y + i * (bh + 11);
      text(b.label, LM, top, { size: 9, bold: true, color: COL.muted });
      photo(b.img, b.p, LM, top + 5, CW, bh);
    });
  }

  /* ---------------------------------------------------------------- 3. one page per work */
  for (const [i, w] of d.works.entries()) {
    newPage();
    y = heading(`Work ${pad2(i + 1)} of ${pad2(d.works.length)}`, TOP, w.media);
    const facts: [string, string][] = [
      ["Media", w.media],
      ["Size", `${num(w.w)} x ${num(w.h)} in   (${feetText(w.w)} x ${feetText(w.h)})`],
      ["Qty", String(w.qty)],
      ["SFT", w.sft.toFixed(2)],
      ["Placement / remark", w.placement || "–"],
    ];
    const rowH = (v: string) => Math.max(7.5, heightOf(v, 11, CW - 52) + 3);
    const tableH = facts.reduce((s, [, v]) => s + rowH(v), 0);
    photo(img.works[i], w.photo, LM, y, CW, BOTTOM - y - tableH - 6);
    let ty = BOTTOM - tableH;
    line(LM, ty, LM + CW, ty);
    for (const [k, v] of facts) {
      const h = rowH(v);
      if (k === "SFT") rect(LM, ty, CW, h, COL.head);
      line(LM, ty + h, LM + CW, ty + h);
      text(k, LM + 2, ty + 2, { size: 10, bold: true, color: COL.muted, w: 46 });
      text(v, LM + 50, ty + 1.8, { size: 11, bold: k === "SFT", color: COL.ink, w: CW - 52 });
      ty += h;
    }
  }

  /* ---------------------------------------------------------------- 4. all works + sign-off */
  newPage();
  y = heading("All works", TOP, `${d.works.length} works  ·  ${d.total_sft.toFixed(2)} SFT in total`);
  const tableHead = (top: number) => {
    rect(LM, top, CW, HEAD_H, COL.head);
    let x = LM;
    for (const c of COLS) {
      text(c.label, x + 2, top + 2.6, { size: 9.5, bold: true, color: COL.navy, w: c.w - 4, align: c.align });
      x += c.w;
    }
    return top + HEAD_H;
  };
  y = tableHead(y);
  for (const [i, w] of d.works.entries()) {
    if (y + ROW_H > BOTTOM - ROW_H) {
      newPage();
      y = tableHead(heading("All works (continued)", TOP));
    }
    if (i % 2 === 1) rect(LM, y, CW, ROW_H, COL.zebra);
    const cells: Record<string, string> = {
      no: pad2(i + 1),
      media: w.media,
      place: w.placement || "–",
      size: `${num(w.w)} x ${num(w.h)}`,
      qty: String(w.qty),
      sft: w.sft.toFixed(2),
    };
    let x = LM;
    for (const c of COLS) {
      text(cells[c.key], x + 2, y + 2.2, { size: 9.5, color: COL.ink, w: c.w - 4, h: 4.6, align: c.align });
      x += c.w;
    }
    line(LM, y + ROW_H, LM + CW, y + ROW_H);
    y += ROW_H;
  }
  // Totals row.
  rect(LM, y, CW, ROW_H + 1, COL.head);
  text("Total", LM + 12, y + 2.6, { size: 10.5, bold: true, color: COL.navy, w: 60 });
  const qx = LM + COLS.slice(0, 4).reduce((s, c) => s + c.w, 0);
  text(num(d.total_qty), qx + 2, y + 2.6, { size: 10.5, bold: true, color: COL.navy, w: COLS[4].w - 4, align: "right" });
  text(d.total_sft.toFixed(2), qx + COLS[4].w + 2, y + 2.6, { size: 10.5, bold: true, color: COL.navy, w: COLS[5].w - 4, align: "right" });
  y += ROW_H + 9;

  const notes = d.notes.trim();
  const notesH = notes ? heightOf(notes, 10.5, CW - 6) + 14 : 0;
  if (y + notesH + 34 > BOTTOM) {
    newPage();
    y = TOP;
  }
  if (notes) {
    text("SITE NOTES", LM, y, { size: 9, bold: true, color: COL.muted });
    text(notes, LM + 3, y + 6, { size: 10.5, color: COL.ink, w: CW - 6 });
    y += notesH;
  }
  // Three sign lines: the recce person, the store manager, the client's CSM.
  const signY = Math.max(y + 16, BOTTOM - 18);
  const sw = (CW - 16) / 3;
  const signers: [string, string][] = [
    ["Recce by", d.recce_by.name],
    ["Store manager", d.store_manager.name],
    ["Client CSM", d.csm?.name ?? ""],
  ];
  signers.forEach(([role, name], i) => {
    const x = LM + i * (sw + 8);
    line(x, signY, x + sw, signY, COL.muted, 0.35);
    text(role, x, signY + 2, { size: 9, bold: true, color: COL.muted, w: sw });
    if (name) text(name, x, signY + 6.5, { size: 10, color: COL.ink, w: sw, h: 5 });
  });

  /* ---------------------------------------------------------------- footers */
  const range = doc.bufferedPageRange();
  for (let n = 0; n < range.count; n++) {
    doc.switchToPage(range.start + n);
    line(LM, 284, LM + CW, 284, COL.line, 0.3);
    text(`${d.client_short} · ${d.store}, ${d.area} · ${d.date_long}  ·  ${COMPANY.website}`, LM, 286.5, {
      size: 8.5,
      color: COL.muted,
      w: 150,
      h: 4.5,
    });
    text(`Page ${n + 1} of ${range.count}`, LM + CW - 40, 286.5, { size: 8.5, bold: true, color: COL.navy, w: 40, align: "right" });
  }
  doc.end();
  return done;
}
