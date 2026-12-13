/**
 * The recce report as a PDF that matches the PPT page for page (owner, 2026-12-12, round 3:
 * "use the PPT as the reference for the PDF"). Both draw the same plan from deck.ts; this file
 * only turns its items into pdfkit calls. Pages are 16:9 landscape, 13.333 x 7.5 in.
 */
import { readFileSync } from "node:fs";
import PDFDocument from "pdfkit";
import { CELL_FILL_ALPHA, CELL_PAD, C, LINE_GAP, PAGE_NO, SH, SW, frameItems, titleItems, type Deck, type Item, type TextItem } from "./deck";
import { asset } from "./report-data";

const PT = 72;
const hex = (c: string) => `#${c}`;

/** pdfkit has openImage, but its type definitions leave it out. */
type Img = Buffer;
const openImage = (doc: PDFKit.PDFDocument, data: Buffer): Img => (doc as unknown as { openImage(b: Buffer): Img }).openImage(data);

/** Width and height of a photo shown whole inside a box. */
export function fit(aspect: number, bw: number, bh: number): [number, number] {
  return bw / aspect <= bh ? [bw, bw / aspect] : [bh * aspect, bh];
}

export async function makePdf(deck: Deck, title: string): Promise<Buffer> {
  const doc = new PDFDocument({
    size: [SW * PT, SH * PT],
    margin: 0,
    autoFirstPage: false,
    bufferPages: true,
    info: { Title: title, Author: "Sai Balaji Digitals", Subject: "Store Recce report" },
  });
  doc.registerFont("R", asset("carlito-400.woff"));
  doc.registerFont("B", asset("carlito-700.woff"));
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  /** Brand images are opened once and reused on every page. */
  const files = new Map<string, Img>();
  const fileImage = (p: string) => {
    let img = files.get(p);
    if (!img) {
      img = openImage(doc, readFileSync(p));
      files.set(p, img);
    }
    return img;
  };

  const text = (it: TextItem) => {
    if (!it.text) return;
    const lines = it.text.split("\n").length;
    const lineH = it.size * LINE_GAP;
    const top = it.valign === "middle" ? it.y * PT + (it.h * PT - lines * lineH) / 2 : it.y * PT;
    doc.save();
    if (it.alpha != null) doc.fillOpacity(it.alpha);
    doc
      .font(it.bold ? "B" : "R")
      .fontSize(it.size)
      .fillColor(hex(it.color))
      .text(it.text, it.x * PT, top + (lineH - it.size * 1.22) / 2, {
        width: it.w * PT,
        align: it.align ?? "left",
        lineGap: lineH - it.size * 1.22,
        characterSpacing: it.spacing ?? 0,
        link: it.link,
        underline: !!it.underline,
        lineBreak: true,
      });
    doc.restore();
  };

  const draw = (it: Item) => {
    switch (it.k) {
      case "text":
        return text(it);
      case "line":
        doc
          .save()
          .moveTo(it.x * PT, it.y * PT)
          .lineTo((it.x + it.w) * PT, it.y * PT)
          .lineWidth(it.pt)
          .stroke(hex(it.color))
          .restore();
        return;
      case "rect": {
        doc.save();
        doc.rect(it.x * PT, it.y * PT, it.w * PT, it.h * PT);
        if (it.fill) doc.fill(hex(it.fill));
        if (it.stroke) {
          doc.rect(it.x * PT, it.y * PT, it.w * PT, it.h * PT).lineWidth(it.pt ?? 0.75);
          if (it.dash) doc.dash(4 * (it.pt ?? 1), { space: 3 * (it.pt ?? 1) });
          doc.stroke(hex(it.stroke));
          doc.undash();
        }
        doc.restore();
        return;
      }
      case "image": {
        const img = it.photo ? openImage(doc, it.photo.data) : it.path ? fileImage(it.path) : null;
        if (!img) return;
        doc.save();
        if (it.alpha != null) doc.opacity(it.alpha);
        if (it.round) doc.circle((it.x + it.w / 2) * PT, (it.y + it.h / 2) * PT, (Math.min(it.w, it.h) / 2) * PT).clip();
        doc.image(img, it.x * PT, it.y * PT, { width: it.w * PT, height: it.h * PT });
        doc.restore();
        if (it.link) doc.link(it.x * PT, it.y * PT, it.w * PT, it.h * PT, it.link);
        return;
      }
      case "table": {
        let y = it.y;
        it.rows.forEach((row, r) => {
          const h = it.rowH[r];
          let x = it.x;
          row.forEach((c, i) => {
            const w = it.colW[i];
            doc.save();
            doc.rect(x * PT, y * PT, w * PT, h * PT);
            if (c.fill) doc.fillOpacity(CELL_FILL_ALPHA).fill(hex(c.fill)).fillOpacity(1);
            doc
              .rect(x * PT, y * PT, w * PT, h * PT)
              .lineWidth(0.5)
              .stroke(hex(C.line));
            doc.restore();
            text({
              k: "text",
              x: x + CELL_PAD.x,
              y: y + CELL_PAD.y,
              w: w - 2 * CELL_PAD.x,
              h: h - 2 * CELL_PAD.y,
              text: c.text,
              size: it.size,
              bold: c.bold,
              color: c.color ?? C.ink,
              align: c.align,
              valign: "middle",
              link: c.link,
              underline: !!c.link,
            });
            x += w;
          });
          y += h;
        });
        return;
      }
    }
  };

  const frame = frameItems(deck.footer);
  deck.pages.forEach((p, n) => {
    doc.addPage({ size: [SW * PT, SH * PT], margin: 0 });
    for (const it of frame) draw(it);
    draw({ k: "text", ...PAGE_NO, text: String(n + 1), bold: true, color: C.blue, align: "right", valign: "middle" });
    for (const it of titleItems(p)) draw(it);
    for (const it of p.items) draw(it);
  });
  doc.end();
  return done;
}
