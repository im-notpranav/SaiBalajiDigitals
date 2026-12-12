/**
 * The recce report as a 16:9 PowerPoint, plain like the PDF (owner, 2026-12-12, round 2).
 *
 * Slide 1: the details and the outside photo. Slide 2: the inside photos. One slide per work:
 * a big photo and a small table. Last: a table of all works with totals (10 rows a slide).
 * White slides, no charts; the logo sits large and faint in the centre. Native tables and text,
 * so the CSM can edit it. Photos are shown whole, in their own orientation.
 */
import pptxgen from "pptxgenjs";
import { feetText, num } from "../../utils/recce";
import { asset, type Photo, type ReportData } from "./report-data";

const NAVY = "1E2357";
const BLUE = "0A8BD6";
const INK = "1C2436";
const MUTED = "5B6475";
const LINE = "D5DCE6";
const HEAD = "EEF3F9";
const ZEBRA = "F8FAFC";
const WHITE = "FFFFFF";
const FONT = "Calibri";
const SW = 13.333;
const LM = 0.55;
const CW = SW - 2 * LM;
const TOP = 1.75;
const BOTTOM = 6.85;
const TABLE_ROWS = 10;

/** Logo files' pixel sizes (assets/recce), for their aspect ratios. */
const LOGO = { w: 2712, h: 395 };

const pad2 = (n: number) => String(n).padStart(2, "0");
const jpeg = (p: Photo) => `image/jpeg;base64,${p.data.toString("base64")}`;

type Slide = pptxgen.Slide;

export async function makePptx(d: ReportData): Promise<Buffer> {
  const pres = new pptxgen();
  pres.layout = "LAYOUT_WIDE";
  pres.theme = { headFontFace: FONT, bodyFontFace: FONT };
  pres.company = "Sai Balaji Digitals Pvt Ltd";
  pres.title = `Recce ${d.recce_no} ${d.store}`;
  const N = d.works.length;

  pres.defineSlideMaster({
    title: "PLAIN",
    background: { color: WHITE },
    objects: [
      // The logo, large and faint, in the middle of every slide (owner, 2026-12-12).
      { image: { path: asset("logo_badge.png"), x: (SW - 3.8) / 2, y: (7.5 - 3.8) / 2, w: 3.8, h: 3.8, transparency: 95 } as any },
      { image: { path: asset("logo_light.png"), x: LM, y: 0.35, w: 2.5, h: (2.5 * LOGO.h) / LOGO.w } },
      {
        text: {
          text: `RECCE REPORT  ·  ${d.recce_no}`,
          options: { x: SW - LM - 5, y: 0.4, w: 5, h: 0.3, fontFace: FONT, fontSize: 11, bold: true, color: MUTED, align: "right", margin: 0 },
        },
      },
      { line: { x: LM, y: 0.92, w: CW, h: 0, line: { color: LINE, width: 0.75 } } },
      {
        text: {
          text: `${d.client_short}  ·  ${d.store}, ${d.area}  ·  ${d.date_long}`,
          options: { x: LM, y: 7.02, w: 9, h: 0.26, fontFace: FONT, fontSize: 10, color: MUTED, margin: 0 },
        },
      },
    ],
    slideNumber: { x: SW - LM - 0.6, y: 7.0, w: 0.6, h: 0.3, fontFace: FONT, fontSize: 11, bold: true, color: NAVY, align: "right" },
  });

  const T = (s: Slide, text: string, o: pptxgen.TextPropsOptions) =>
    s.addText(text, { fontFace: FONT, margin: 0, isTextBox: true, valign: "top", color: INK, ...o });
  const heading = (s: Slide, text: string, sub?: string) => {
    T(s, text, { x: LM, y: 1.05, w: CW, h: 0.5, fontSize: 26, bold: true, color: NAVY, fit: "shrink" });
    if (sub) T(s, sub, { x: LM, y: 1.5, w: CW, h: 0.3, fontSize: 13, color: MUTED });
  };
  /** A photo shown whole, centred in the box. */
  const photo = (s: Slide, p: Photo, x: number, y: number, bw: number, bh: number) => {
    const a = p.width / p.height;
    const [w, h] = bw / a <= bh ? [bw, bw / a] : [bh * a, bh];
    s.addImage({ data: jpeg(p), x: x + (bw - w) / 2, y: y + (bh - h) / 2, w, h, line: { color: LINE, width: 0.75 } } as any);
  };
  const label = (s: Slide, text: string, x: number, y: number) => T(s, text, { x, y, w: 4, h: 0.25, fontSize: 11, bold: true, color: MUTED });
  const cell = (text: string, o: pptxgen.TableCellProps = {}): pptxgen.TableCell => ({ text, options: o });
  const facts = (s: Slide, rows: [string, string][], x: number, y: number, w: number, lw: number, bold?: string) =>
    s.addTable(
      rows.map(([k, v], i) => {
        const fill = { color: k === bold ? HEAD : i % 2 ? WHITE : ZEBRA };
        return [cell(k, { bold: true, color: MUTED, fill }), cell(v, { color: INK, bold: k === bold, fill })];
      }),
      {
        x,
        y,
        w,
        colW: [lw, w - lw],
        fontFace: FONT,
        fontSize: 13,
        valign: "middle",
        margin: [0.06, 0.1, 0.06, 0.1],
        border: { type: "solid", color: LINE, pt: 0.5 },
      },
    );

  /* ---------------------------------------------------------------- 1. details + outside */
  let s = pres.addSlide({ masterName: "PLAIN" });
  heading(s, "Store Recce Report", `${d.store}, ${d.area}`);
  const person = (p: { name: string; phone: string } | null) => (p ? [p.name, p.phone].filter(Boolean).join(" · ") || "–" : "Not assigned");
  facts(
    s,
    [
      ["Recce No", d.recce_no],
      ["Date", `${d.date_long}, ${d.time}`],
      ["Client", d.client],
      ["Store", d.store],
      ["Area", d.area],
      ["Address", d.address || "–"],
      ["Location", d.geo ? `${d.geo.lat.toFixed(6)}, ${d.geo.lng.toFixed(6)}` : "–"],
      ["Store manager", d.store_manager.name || d.store_manager.phone ? person(d.store_manager) : "–"],
      ["Client CSM", person(d.csm)],
      ["Recce by", person(d.recce_by)],
      ["Works", `${N} works · ${num(d.total_qty)} pieces · ${d.total_sft.toFixed(2)} SFT`],
    ],
    LM,
    TOP + 0.25,
    6.3,
    1.75,
  );
  if (d.map_link) {
    T(s, "Open in Google Maps", { x: LM, y: BOTTOM - 0.05, w: 3, h: 0.25, fontSize: 11, bold: true, color: BLUE, hyperlink: { url: d.map_link } });
  }
  label(s, "OUTSIDE PHOTO", 7.15, TOP);
  photo(s, d.outside, 7.15, TOP + 0.3, SW - LM - 7.15, BOTTOM - TOP - 0.3);

  /* ---------------------------------------------------------------- 2. inside photos */
  s = pres.addSlide({ masterName: "PLAIN" });
  heading(s, "Inside the store");
  const bw = (CW - 0.4) / 2;
  const inside: [string, Photo][] = [
    ["INSIDE 1", d.inside1],
    ["INSIDE 2", d.inside2],
  ];
  inside.forEach(([text, p], i) => {
    const x = LM + i * (bw + 0.4);
    label(s, text, x, TOP);
    photo(s, p, x, TOP + 0.3, bw, BOTTOM - TOP - 0.3);
  });

  /* ---------------------------------------------------------------- 3. one slide per work */
  d.works.forEach((w, i) => {
    s = pres.addSlide({ masterName: "PLAIN" });
    heading(s, `Work ${pad2(i + 1)} of ${pad2(N)}`, w.media);
    const tw = 4.5;
    photo(s, w.photo, LM, TOP + 0.1, CW - tw - 0.35, BOTTOM - TOP - 0.1);
    facts(
      s,
      [
        ["Media", w.media],
        ["Size", `${num(w.w)} x ${num(w.h)} in (${feetText(w.w)} x ${feetText(w.h)})`],
        ["Qty", String(w.qty)],
        ["SFT", w.sft.toFixed(2)],
        ["Placement / remark", w.placement || "–"],
      ],
      SW - LM - tw,
      TOP + 0.1,
      tw,
      1.45,
      "SFT",
    );
  });

  /* ---------------------------------------------------------------- 4. all works */
  const head = ["#", "Media", "Placement / remark", "W x H (in)", "Qty", "SFT"].map((t, i) =>
    cell(t, { bold: true, color: NAVY, fill: { color: HEAD }, align: i >= 3 ? "right" : "left" }),
  );
  const colW = [0.55, 3.4, 4.6, 1.65, 0.9, 1.133];
  const pages = Math.max(1, Math.ceil(N / TABLE_ROWS));
  for (let pg = 0; pg < pages; pg++) {
    s = pres.addSlide({ masterName: "PLAIN" });
    heading(s, pg ? "All works (continued)" : "All works", `${N} works · ${d.total_sft.toFixed(2)} SFT in total`);
    const rows: pptxgen.TableRow[] = [head];
    d.works.slice(pg * TABLE_ROWS, (pg + 1) * TABLE_ROWS).forEach((w, j) => {
      const fill = { color: j % 2 ? ZEBRA : WHITE };
      rows.push([
        cell(pad2(pg * TABLE_ROWS + j + 1), { fill }),
        cell(w.media, { fill }),
        cell(w.placement || "–", { fill }),
        cell(`${num(w.w)} x ${num(w.h)}`, { fill, align: "right" }),
        cell(String(w.qty), { fill, align: "right" }),
        cell(w.sft.toFixed(2), { fill, align: "right" }),
      ]);
    });
    const last = pg === pages - 1;
    if (last) {
      const t = { bold: true, color: NAVY, fill: { color: HEAD } };
      rows.push([
        cell("", t),
        cell("Total", t),
        cell("", t),
        cell("", t),
        cell(num(d.total_qty), { ...t, align: "right" }),
        cell(d.total_sft.toFixed(2), { ...t, align: "right" }),
      ]);
    }
    s.addTable(rows, {
      x: LM,
      y: TOP + 0.15,
      w: CW,
      colW,
      fontFace: FONT,
      fontSize: 12,
      color: INK,
      valign: "middle",
      rowH: 0.36,
      margin: [0.04, 0.08, 0.04, 0.08],
      border: { type: "solid", color: LINE, pt: 0.5 },
    });
    const notes = d.notes.trim();
    if (last && notes) {
      const used = TOP + 0.15 + rows.length * 0.36 + 0.3;
      if (used < BOTTOM - 0.6) {
        label(s, "SITE NOTES", LM, used);
        T(s, notes, { x: LM, y: used + 0.3, w: CW, h: BOTTOM - used - 0.3, fontSize: 12, fit: "shrink" });
      }
    }
  }

  return (await pres.write({ outputType: "nodebuffer" })) as Buffer;
}
