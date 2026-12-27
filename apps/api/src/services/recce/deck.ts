/**
 * The recce report laid out once, page by page, for both the PPT and the PDF (owner, 2026-12-12,
 * round 3: "the PDF and the PPT must be the same, but use the PPT as the reference").
 *
 * Pages are 16:9 (13.333 x 7.5 in). Every page has the brand frame: the round SB logo large and
 * faint across the middle (about 75 % of the page height), the page title at the top left with
 * the small round logo at the top right, the blue and orange brand lines under the title and
 * above the footer, and a faint "SAI BALAJI DIGITALS PVT LTD" watermark at the bottom.
 *
 * Pages: store details + outside photo; inside photos; one page per work with a Before box (the
 * paster's marked photo) and an After box with the installation photo once it is in (2026-12-27),
 * until then empty, which is a picture box in the PPT; all measurements with totals; site notes when they do not fit; thank you + contacts.
 *
 * Text that has to fit a cell is measured here with the Carlito font (the same widths as
 * Calibri), so the PPT and the PDF break lines in the same places.
 */
import PDFDocument from "pdfkit";
import { measurementNo, num } from "../../utils/recce";
import { asset, type Photo, type ReportData } from "./report-data";

/* ------------------------------------------------------------------ page and brand */

export const SW = 13.333;
export const SH = 7.5;
export const LM = 0.5;
export const CW = SW - 2 * LM;
/** Content sits between the header lines and the footer lines. */
export const TOP = 1.5;
export const BOTTOM = 6.75;

export const C = {
  blue: "1C75BC",
  blueDark: "17599A",
  orange: "F5A01A",
  ink: "1C2436",
  muted: "5B6475",
  line: "D5DCE6",
  head: "EAF2FA",
  zebra: "EEF3F9",
  white: "FFFFFF",
  /** The brand lines' own colours, from the owner's background reference (2026-12-14). */
  lineBlue: "009CDC",
  lineOrange: "F7AE0A",
};
export const FONT = "Calibri";

/**
 * The round SB logo: big and faint in the middle, small at the top right. The big one copies
 * the owner's reference slide (2026-12-12), measured from it: the picture is 6.8 in on the
 * 7.5 in page, its centre 3.95 in from the top. Strength 10% (owner, 2026-12-13: stronger than the
 * reference's 5%, picked from previews at 8, 10 and 12%).
 */
export const BG_LOGO = { size: 6.8, alpha: 0.1, centreY: 3.95 };
export const BG_LOGO_BOX = { x: (SW - BG_LOGO.size) / 2, y: BG_LOGO.centreY - BG_LOGO.size / 2, w: BG_LOGO.size, h: BG_LOGO.size };
/**
 * The brand lines, as in the owner's background reference (2026-12-14, "SBD - PPT Background"):
 * two 5 pt lines, blue over orange under the title, orange over blue above the footer.
 */
export const LINES = { blueY: 1.17, orangeY: 1.255, pt: 5, footOrangeY: 6.9, footBlueY: 6.985 };
/**
 * Small logo at the top right, as in the reference: it sits just above the lines, which stop
 * either side of it, leaving a white gap (owner, 2026-12-14; this replaced the ringed badge of
 * the day before). logo_top.png is solid (no see-through edge, which showed as a faint grey
 * ring) and is cut round by the PDF and PPT themselves. 1.1 in stays clear of the photo boxes.
 */
const TOP_SIZE = 1.1;
const LINES_BOTTOM = LINES.orangeY + LINES.pt / 144;
export const TOP_LOGO = { x: SW - LM - TOP_SIZE, y: LINES_BOTTOM + 0.1 - TOP_SIZE, w: TOP_SIZE, h: TOP_SIZE };
/** Where the lines stop around the small logo (the reference's white gap, scaled). */
export const LOGO_GAP = { x0: TOP_LOGO.x - 0.33, x1: Math.min(SW, TOP_LOGO.x + TOP_SIZE + 0.33) };
export const TOP_LOGO_PATH = asset("logo_top.png");
export const LOGO_PATH = asset("logo_badge.png");

/** The After box on a work page; the PPT puts a picture box here on its work layout. */
export const AFTER_PROMPT = "Click the picture icon to add the after-work photo";
export const AFTER_BOX = { x: LM + (CW + 0.3) / 2, y: 1.85, w: (CW - 0.3) / 2, h: 3.5 };
export const BEFORE_BOX = { x: LM, y: AFTER_BOX.y, w: AFTER_BOX.w, h: AFTER_BOX.h };

/* ------------------------------------------------------------------ items */

export type Align = "left" | "center" | "right";

export interface TextItem {
  k: "text";
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  /** Points. */
  size: number;
  bold?: boolean;
  italic?: boolean;
  color: string;
  align?: Align;
  valign?: "top" | "middle";
  link?: string;
  underline?: boolean;
  /** Extra space between letters, points. */
  spacing?: number;
  /** 0..1, 1 = solid. */
  alpha?: number;
  /** PDF only: the PPT shows its picture box's own prompt here instead. */
  pdfOnly?: boolean;
}
export interface LineItem {
  k: "line";
  x: number;
  y: number;
  w: number;
  color: string;
  /** Points. */
  pt: number;
}
export interface RectItem {
  k: "rect";
  x: number;
  y: number;
  w: number;
  h: number;
  fill?: string;
  stroke?: string;
  pt?: number;
  dash?: boolean;
}
export interface ImageItem {
  k: "image";
  x: number;
  y: number;
  w: number;
  h: number;
  photo?: Photo;
  path?: string;
  alpha?: number;
  /** Opens this address when the picture is clicked (PDF and PPT). */
  link?: string;
  /**
   * Cut to a circle by the PDF/PPT itself (a solid picture), so the edge is clean: a see-through
   * picture edge showed as a faint grey ring (owner, 2026-12-14).
   */
  round?: boolean;
}
export interface Cell {
  text: string;
  bold?: boolean;
  color?: string;
  fill?: string;
  align?: Align;
  /** Opens this address when the cell's text is clicked; shown underlined. */
  link?: string;
}
export interface TableItem {
  k: "table";
  x: number;
  y: number;
  colW: number[];
  rowH: number[];
  rows: Cell[][];
  size: number;
}
export type Item = TextItem | LineItem | RectItem | ImageItem | TableItem;

export interface Page {
  /** "work" pages get the After picture box in the PPT. */
  layout: "plain" | "work";
  /** The closing "Thank you" + contacts page: a combined deck keeps only the last one. */
  thanks?: boolean;
  title: string;
  sub: string;
  items: Item[];
}

export interface Deck {
  /** Same on every page: left of the footer. */
  footer: string;
  pages: Page[];
}

/** Table cell fills are see-through, so the big logo behind stays visible. */
export const CELL_FILL_ALPHA = 0.6;
/** Cell padding, inches. */
export const CELL_PAD = { x: 0.08, y: 0.04 };
/** Line height as a multiple of the font size (Calibri). */
export const LINE_GAP = 1.2;

/* ------------------------------------------------------------------ the brand frame */

/** The parts every page shares. The PPT puts them on its slide layouts; the PDF draws them. */
export function frameItems(footer: string): Item[] {
  return [
    { k: "image", ...BG_LOGO_BOX, path: LOGO_PATH, alpha: BG_LOGO.alpha },
    // Faint blue and orange triangles at the top left (under the lines) and the bottom right,
    // drawn from the reference's own shapes (owner, 2026-12-14).
    { k: "image", x: 0, y: LINES_BOTTOM, w: 0.769, h: 1.69, path: asset("tri_left.png") },
    { k: "image", x: SW - 0.866, y: SH - 2.341, w: 0.866, h: 2.341, path: asset("tri_right.png") },
    // Brand lines under the title, stopping either side of the small logo.
    ...gapLine(LINES.blueY, C.lineBlue),
    ...gapLine(LINES.orangeY, C.lineOrange),
    { k: "image", ...TOP_LOGO, path: TOP_LOGO_PATH, round: true },
    // And above the footer, straight across.
    { k: "line", x: 0, y: LINES.footOrangeY, w: SW, color: C.lineOrange, pt: LINES.pt },
    { k: "line", x: 0, y: LINES.footBlueY, w: SW, color: C.lineBlue, pt: LINES.pt },
    ...(footer ? [footerItem(footer)] : []),
    {
      k: "text",
      x: SW - LM - 0.6 - 5.6,
      y: 7.06,
      w: 5.6,
      h: 0.36,
      text: "SAI BALAJI DIGITALS PVT LTD",
      size: 17,
      bold: true,
      color: C.blue,
      align: "right",
      valign: "middle",
      spacing: 2,
      alpha: 0.28,
    },
  ];
}
/** One brand line under the title, in two parts with the gap for the small logo. */
const gapLine = (y: number, color: string): LineItem[] => [
  { k: "line", x: 0, y, w: LOGO_GAP.x0, color, pt: LINES.pt },
  ...(LOGO_GAP.x1 < SW ? [{ k: "line" as const, x: LOGO_GAP.x1, y, w: SW - LOGO_GAP.x1, color, pt: LINES.pt }] : []),
];
/** The footer text at the bottom left: client, store and date. */
export const footerItem = (footer: string): TextItem => ({ k: "text", x: LM, y: 7.1, w: 6.5, h: 0.28, text: footer, size: 10, color: C.muted, valign: "middle" });

/**
 * Several Recces' reports in one deck, one after another (owner, 2026-12-13: one combined PPT).
 * Each page keeps its own Recce's footer, so the shared frame carries none.
 */
export function combineDecks(decks: Deck[]): Deck {
  // Every Recce's details and measurement pages, one after another, and a single "Thank you"
  // page at the very end (owner, 2026-12-14), not one after each Recce.
  const pages = decks.flatMap((dk) => dk.pages.filter((p) => !p.thanks).map((p) => ({ ...p, items: [...p.items, footerItem(dk.footer)] })));
  const last = decks.at(-1);
  const thanks = last?.pages.find((p) => p.thanks);
  if (last && thanks) pages.push({ ...thanks, items: [...thanks.items, footerItem(last.footer)] });
  return { footer: "", pages };
}

/** Where the page number goes (right of the watermark). */
export const PAGE_NO = { x: SW - LM - 0.5, y: 7.1, w: 0.5, h: 0.28, size: 11 };

/** The page title and the line under it. */
export function titleItems(p: Page): TextItem[] {
  const w = TOP_LOGO.x - LM - 0.3;
  return [
    { k: "text", x: LM, y: 0.22, w, h: 0.58, text: p.title, size: 30, bold: true, color: C.blue, valign: "middle" },
    { k: "text", x: LM, y: 0.78, w, h: 0.3, text: p.sub, size: 13, color: C.muted, valign: "middle" },
  ];
}

/* ------------------------------------------------------------------ text measuring */

let measurer: PDFKit.PDFDocument | null = null;
function ruler(): PDFKit.PDFDocument {
  if (!measurer) {
    measurer = new PDFDocument({ size: [100, 100], margin: 0 });
    measurer.registerFont("R", asset("carlito-400.woff"));
    measurer.registerFont("B", asset("carlito-700.woff"));
  }
  return measurer;
}
/** Width of the text in inches. */
export function widthIn(text: string, size: number, bold = false): number {
  return ruler().font(bold ? "B" : "R").fontSize(size).widthOfString(text) / 72;
}

/** Cuts the text to the width with "…". */
export function clip(text: string, w: number, size: number, bold = false): string {
  if (widthIn(text, size, bold) <= w) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (widthIn(text.slice(0, mid).trimEnd() + "…", size, bold) <= w) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo).trimEnd() + "…";
}

/** Breaks the text into lines that fit the width, at most `max` lines (the last one clipped). */
export function wrap(text: string, w: number, size: number, bold = false, max = 3): string[] {
  const lines: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (widthIn(next, size, bold) <= w || !line) line = next;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  kept[max - 1] = clip(lines.slice(max - 1).join(" ") + " …", w, size, bold);
  return kept;
}

/** Row height for a number of text lines. */
const rowFor = (lines: number, size: number) => Math.max(0.36, (lines * size * LINE_GAP) / 72 + 2 * CELL_PAD.y + 0.06);

/* ------------------------------------------------------------------ helpers */

const pad2 = (n: number) => String(n).padStart(2, "0");

/** A photo shown whole and centred in a box, with a thin frame round the box. */
function photoIn(p: Photo, x: number, y: number, bw: number, bh: number): Item[] {
  const a = p.width / p.height;
  const [w, h] = bw / a <= bh ? [bw, bw / a] : [bh * a, bh];
  return [
    { k: "rect", x, y, w: bw, h: bh, stroke: C.line, pt: 0.75 },
    { k: "image", photo: p, x: x + (bw - w) / 2, y: y + (bh - h) / 2, w, h },
  ];
}
const label = (text: string, x: number, y: number, w = 5): TextItem => ({
  k: "text",
  x,
  y,
  w,
  h: 0.26,
  text,
  size: 11,
  bold: true,
  color: C.blueDark,
  spacing: 1,
});

/** A table whose cells are fitted to their columns: wrapped where allowed, clipped otherwise. */
function table(
  x: number,
  y: number,
  colW: number[],
  rows: Cell[][],
  size: number,
  /** Columns whose text may take more than one line. */
  wrapCols: number[] = [],
  maxLines = 2,
): TableItem {
  const rowH: number[] = [];
  const fitted = rows.map((row) => {
    let lines = 1;
    const cells = row.map((c, i) => {
      // A little short of the cell, so the PDF and PowerPoint never break a measured line again.
      const room = colW[i] - 2 * CELL_PAD.x - 0.08;
      if (wrapCols.includes(i)) {
        const ls = wrap(c.text, room, size, c.bold, maxLines);
        lines = Math.max(lines, ls.length);
        return { ...c, text: ls.join("\n") };
      }
      return { ...c, text: clip(c.text, room, size, c.bold) };
    });
    rowH.push(rowFor(lines, size));
    return cells;
  });
  return { k: "table", x, y, colW, rowH, rows: fitted, size };
}
export const tableHeight = (t: TableItem) => t.rowH.reduce((a, b) => a + b, 0);

/* ------------------------------------------------------------------ the deck */

export interface Contacts {
  company: string;
  phone: string;
  email: string;
  website: string;
  address: string;
}

/** The company's social pages (Admin Settings); an empty link leaves its icon out. */
export interface Social {
  instagram: string;
  x: string;
  linkedin: string;
  youtube: string;
  facebook: string;
}
const SOCIAL_ORDER = ["instagram", "x", "linkedin", "youtube", "facebook"] as const;
const NO_SOCIAL: Social = { instagram: "", x: "", linkedin: "", youtube: "", facebook: "" };

/** Round linked icons in a row at `y`: centred on the page, or ending at `right`. */
function socialRow(items: Item[], social: Social, y: number, size: number, right?: number): void {
  const links = SOCIAL_ORDER.filter((k) => social[k].trim());
  if (!links.length) return;
  const gap = size * 0.55;
  const rowW = links.length * size + (links.length - 1) * gap;
  const x0 = right != null ? right - rowW : (SW - rowW) / 2;
  links.forEach((k, i) => {
    items.push({ k: "image", x: x0 + i * (size + gap), y, w: size, h: size, path: asset(`social_${k}.png`), link: social[k].trim() });
  });
}

/** Rows a page on the All measurements table: 8, so every row can take 2 lines and still fit. */
const TABLE_ROWS = 8;

export function buildDeck(d: ReportData, contacts: Contacts, social: Social = NO_SOCIAL): Deck {
  const N = d.works.length;
  const pages: Page[] = [];
  const sub = `${d.recce_no}  ·  ${d.store}, ${d.area}`;
  const person = (p: { name: string; phone: string } | null) =>
    p ? [p.name, p.phone].filter(Boolean).join("  ·  ") || "–" : "Not assigned";

  /* 1. store details + outside photo */
  {
    const items: Item[] = [];
    const tw = 6.45;
    const details: Cell[][] = (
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
        ["Measurements", `${N} measurements  ·  ${num(d.total_qty)} pieces`],
      ] as [string, string][]
    ).map(([k, v], i) => [
      { text: k, bold: true, color: C.ink, fill: i % 2 ? undefined : C.zebra },
      // The latitude and longitude open the map too (owner, 2026-12-13).
      { text: v, color: k === "Location" && d.map_link ? C.blue : C.blueDark, fill: i % 2 ? undefined : C.zebra, link: k === "Location" && d.geo ? d.map_link || undefined : undefined },
    ]);
    // Up to 3 lines, so a long company name or address shows in full (owner, 2026-12-14).
    const t = table(LM, TOP + 0.1, [1.75, tw - 1.75], details, 13, [1], 3);
    items.push(t);
    if (d.map_link) {
      // A filled blue button with a pin, so the map link stands out (owner, 2026-12-13).
      const b = { x: LM, y: TOP + 0.1 + tableHeight(t) + 0.15, w: 2.75, h: 0.44 };
      items.push(
        { k: "rect", ...b, fill: C.blue },
        { k: "image", x: b.x + 0.14, y: b.y + 0.09, w: 0.26, h: 0.26, path: asset("map_pin.png"), link: d.map_link },
        { k: "text", x: b.x + 0.5, y: b.y, w: b.w - 0.6, h: b.h, text: "Open in Google Maps", size: 13, bold: true, color: C.white, valign: "middle", link: d.map_link },
      );
    }
    const px = LM + tw + 0.35;
    items.push(label("OUTSIDE PHOTO", px, TOP + 0.05));
    items.push(...photoIn(d.outside, px, TOP + 0.35, SW - LM - px, BOTTOM - TOP - 0.45));
    pages.push({ layout: "plain", title: "Store details", sub: `${d.recce_no}  ·  ${d.date_long}`, items });
  }

  /* 2. inside photos */
  {
    const items: Item[] = [];
    const bw = (CW - 0.3) / 2;
    (
      [
        ["INSIDE 1", d.inside1],
        ["INSIDE 2", d.inside2],
      ] as [string, Photo][]
    ).forEach(([text, p], i) => {
      const x = LM + i * (bw + 0.3);
      items.push(label(text, x, TOP + 0.05));
      items.push(...photoIn(p, x, TOP + 0.35, bw, BOTTOM - TOP - 0.45));
    });
    pages.push({ layout: "plain", title: "Inside the store", sub, items });
  }

  /* 3. one page per work: Before (marked photo) and After (empty), then the media details */
  d.works.forEach((w, i) => {
    const items: Item[] = [];
    items.push(label("BEFORE WORK", BEFORE_BOX.x, BEFORE_BOX.y - 0.33));
    items.push(...photoIn(w.photo, BEFORE_BOX.x, BEFORE_BOX.y, BEFORE_BOX.w, BEFORE_BOX.h));
    items.push(label("AFTER WORK", AFTER_BOX.x, AFTER_BOX.y - 0.33));
    if (w.after) items.push(...photoIn(w.after, AFTER_BOX.x, AFTER_BOX.y, AFTER_BOX.w, AFTER_BOX.h));
    else items.push({ k: "rect", ...AFTER_BOX, stroke: C.orange, pt: 1.25, dash: true }, {
      k: "text",
      x: AFTER_BOX.x,
      y: AFTER_BOX.y + AFTER_BOX.h / 2 - 0.35,
      w: AFTER_BOX.w,
      h: 0.7,
      text: "After-work photo goes here",
      size: 13,
      color: C.muted,
      align: "center",
      valign: "middle",
      pdfOnly: true,
    });
    // Media, Height (Inch), Width (Inch), Qty, Remarks: inches only, no feet and no SFT
    // (owner, 2026-12-13). Across the whole page, under both boxes (owner, 2026-12-12).
    const colW = [3.0, 1.6, 1.6, 0.9, CW - 7.1];
    const head = ["Media", "Height (Inch)", "Width (Inch)", "Qty", "Remarks"];
    const right = (j: number) => (j >= 1 && j <= 3 ? "center" : "left") as Align;
    const t = table(
      LM,
      BEFORE_BOX.y + BEFORE_BOX.h + 0.22,
      colW,
      [
        head.map((h, j) => ({ text: h, bold: true, color: C.blueDark, fill: C.head, align: right(j) })),
        [
          { text: w.media, bold: true, color: C.ink },
          { text: num(w.h), color: C.ink, align: "center" },
          { text: num(w.w), color: C.ink, align: "center" },
          { text: String(w.qty), bold: true, color: C.blue, align: "center" },
          { text: w.placement || "–", color: C.ink },
        ].map((c): Cell => c as Cell),
      ],
      13,
      [0, 4],
      2,
    );
    items.push(t);
    // Each measurement's own number, e.g. RCE260042-01 (owner, 2026-12-14).
    // With its after photo in, the page needs no empty picture box over it.
    pages.push({ layout: w.after ? "plain" : "work", title: `Measurement ${pad2(i + 1)} of ${pad2(N)}`, sub: `${measurementNo(d.recce_no, i)}  ·  ${w.media}  ·  ${d.store}, ${d.area}`, items });
  });

  /* 4. all measurements, 10 rows a page, totals on the last */
  // Same columns as the measurement pages, no feet and no SFT (owner, 2026-12-13).
  const head = ["Measurement No", "Media", "Height (Inch)", "Width (Inch)", "Qty", "Remarks"].map(
    (t, i): Cell => ({ text: t, bold: true, color: C.blueDark, fill: C.head, align: i >= 2 && i <= 4 ? "center" : "left" }),
  );
  const colW = [1.75, 3.6, 1.45, 1.45, 0.75, CW - 9.0];
  const tablePages = Math.max(1, Math.ceil(N / TABLE_ROWS));
  let notesDone = !d.notes.trim();
  for (let pg = 0; pg < tablePages; pg++) {
    const rows: Cell[][] = [head];
    d.works.slice(pg * TABLE_ROWS, (pg + 1) * TABLE_ROWS).forEach((w, j) => {
      const fill = j % 2 ? C.zebra : undefined;
      rows.push([
        { text: measurementNo(d.recce_no, pg * TABLE_ROWS + j), fill, color: C.ink },
        { text: w.media, fill, color: C.ink },
        { text: num(w.h), fill, color: C.ink, align: "center" },
        { text: num(w.w), fill, color: C.ink, align: "center" },
        { text: String(w.qty), fill, color: C.ink, align: "center" },
        { text: w.placement || "–", fill, color: C.ink },
      ]);
    });
    const last = pg === tablePages - 1;
    if (last) {
      const tot = { bold: true, color: C.blueDark, fill: C.head };
      rows.push([
        { text: "", ...tot },
        { text: "Total", ...tot },
        { text: "", ...tot },
        { text: "", ...tot },
        { text: num(d.total_qty), ...tot, align: "center" },
        { text: "", ...tot },
      ]);
    }
    // Media and remarks wrap to 2 lines rather than being cut (owner, 2026-12-14).
    const t = table(LM, TOP + 0.1, colW, rows, 12, [1, 5], 2);
    const items: Item[] = [t];
    if (last && !notesDone) {
      const y = TOP + 0.1 + tableHeight(t) + 0.25;
      const lines = wrap(d.notes.trim(), CW, 12, false, 20);
      const need = 0.32 + (lines.length * 12 * LINE_GAP) / 72;
      if (y + need <= BOTTOM) {
        items.push(label("SITE NOTES", LM, y));
        items.push({ k: "text", x: LM, y: y + 0.3, w: CW, h: need, text: lines.join("\n"), size: 12, color: C.ink });
        notesDone = true;
      }
    }
    pages.push({
      layout: "plain",
      title: pg ? "All measurements (continued)" : "All measurements",
      sub: `${N} measurements  ·  ${num(d.total_qty)} pieces in total`,
      items,
    });
  }
  if (!notesDone) {
    const lines = wrap(d.notes.trim(), CW, 13, false, 22);
    pages.push({
      layout: "plain",
      title: "Site notes",
      sub,
      items: [{ k: "text", x: LM, y: TOP + 0.1, w: CW, h: BOTTOM - TOP - 0.1, text: lines.join("\n"), size: 13, color: C.ink }],
    });
  }

  /* 5. thank you + contacts (set by the Admin in Settings) */
  {
    const items: Item[] = [];
    items.push({ k: "text", x: LM, y: 1.45, w: CW, h: 1.0, text: "Thank you", size: 60, bold: true, color: C.blue, align: "center", valign: "middle" });
    items.push({
      k: "text",
      x: LM,
      y: 2.4,
      w: CW,
      h: 0.45,
      text: `for choosing ${contacts.company}`,
      size: 20,
      color: C.muted,
      align: "center",
      valign: "middle",
    });
    const lines: [string, string][] = (
      [
        ["Phone", contacts.phone],
        ["Email", contacts.email],
        ["Website", contacts.website],
        ["Address", contacts.address],
        ["Your CSM", d.csm ? person(d.csm) : ""],
      ] as [string, string][]
    ).filter(([, v]) => v.trim());
    const lw = 1.6;
    const vw = 6.4;
    const x0 = (SW - lw - vw) / 2;
    let y = 3.1;
    for (const [k, v] of lines) {
      const vs = wrap(v, vw, 16, false, 2);
      const h = Math.max(0.42, (vs.length * 16 * LINE_GAP) / 72 + 0.1);
      items.push({ k: "text", x: x0, y, w: lw, h: 0.42, text: k, size: 16, bold: true, color: C.ink, valign: "middle" });
      items.push({
        k: "text",
        x: x0 + lw,
        y,
        w: vw,
        h,
        text: vs.join("\n"),
        size: 16,
        color: C.blueDark,
        valign: vs.length > 1 ? "top" : "middle",
        link: k === "Email" ? `mailto:${v}` : k === "Website" ? (/^https?:/i.test(v) ? v : `https://${v}`) : undefined,
      });
      y += h + 0.08;
    }
    // Social icons under the contact lines with "Follow us"; without the words when a long
    // address leaves less room; in the title band, left of the small logo, when none is left.
    const ICON = 0.46;
    const followY = y + 0.12;
    if (followY + 0.34 + ICON <= BOTTOM - 0.05) {
      if (SOCIAL_ORDER.some((k) => social[k].trim()))
        items.push({ k: "text", x: LM, y: followY, w: CW, h: 0.3, text: "Follow us", size: 12, bold: true, color: C.muted, align: "center", valign: "middle" });
      socialRow(items, social, followY + 0.34, ICON);
    } else if (y + 0.08 + ICON <= BOTTOM - 0.05) socialRow(items, social, y + 0.08, ICON);
    else socialRow(items, social, 0.62, 0.36, TOP_LOGO.x - 0.3);
    pages.push({ layout: "plain", thanks: true, title: "Contact us", sub: `${contacts.company}  ·  ${d.recce_no}`, items });
  }

  return { footer: `${d.client_label}  ·  ${d.store}, ${d.area}  ·  ${d.date_long}`, pages };
}

/* ------------------------------------------------------------------ the month's summary */

export interface MonthRecce {
  recce_no: string;
  date: string;
  client: string;
  store: string;
  area: string;
  recce_by: string;
  works: { media: string; placement: string; w: number; h: number; qty: number; sft: number }[];
}

const MONTH_ROWS = 12;

/** A table split over as many pages as it needs, the header row on each. */
function pagedTable(title: string, sub: string, head: Cell[], colW: number[], rows: Cell[][], total?: Cell[]): Page[] {
  const pages: Page[] = [];
  const n = Math.max(1, Math.ceil(rows.length / MONTH_ROWS));
  for (let pg = 0; pg < n; pg++) {
    const part: Cell[][] = rows.slice(pg * MONTH_ROWS, (pg + 1) * MONTH_ROWS).map((r, j) => r.map((c) => ({ ...c, fill: j % 2 ? C.zebra : undefined })));
    if (total && pg === n - 1) part.push(total);
    pages.push({ layout: "plain", title: pg ? `${title} (continued)` : title, sub, items: [table(LM, TOP + 0.1, colW, [head, ...part], 11.5)] });
  }
  return pages;
}

/** Header cells; columns rightFrom..rightTo-1 are right-aligned (numbers). */
const headCells = (labels: string[], rightFrom: number, rightTo = Infinity): Cell[] =>
  labels.map((t, i) => ({ text: t, bold: true, color: C.blueDark, fill: C.head, align: i >= rightFrom && i < rightTo ? "center" : "left" }));

/**
 * The month's recces for the hidden copy address (owner, 2026-12-12, round 3): totals per
 * client, every recce, then every work. No photos, so it stays small enough to email.
 */
export function buildMonthDeck(month: string, recces: MonthRecce[]): Deck {
  // No SFT and no feet in the PDF (owner, 2026-12-13); the monthly Excel still has them.
  const allWorks = recces.flatMap((r) => r.works.map((w, i) => ({ ...w, r, no: measurementNo(r.recce_no, i) })));
  const qtyAll = allWorks.reduce((a, w) => a + w.qty, 0);
  const sub = `${recces.length} Recces  ·  ${allWorks.length} measurements  ·  ${num(qtyAll)} pieces`;
  const ink = (text: string, align?: Align): Cell => ({ text, color: C.ink, align });
  const totalRow = (cells: string[], rightFrom: number, rightTo = Infinity): Cell[] =>
    cells.map((t, i) => ({ text: t, bold: true, color: C.blueDark, fill: C.head, align: i >= rightFrom && i < rightTo ? "center" : "left" }));

  const byClient = new Map<string, { recces: number; works: number; qty: number }>();
  for (const r of recces) {
    const m = byClient.get(r.client) ?? { recces: 0, works: 0, qty: 0 };
    m.recces += 1;
    m.works += r.works.length;
    m.qty += r.works.reduce((a, w) => a + w.qty, 0);
    byClient.set(r.client, m);
  }
  const clients = [...byClient.entries()].sort((a, b) => b[1].qty - a[1].qty || a[0].localeCompare(b[0]));

  const pages: Page[] = [
    ...pagedTable(
      `Recces · ${month}`,
      sub,
      headCells(["Client", "Recces", "Measurements", "Pieces"], 1),
      [7.333, 1.6, 1.8, 1.6],
      clients.map(([name, m]) => [ink(name), ink(String(m.recces), "center"), ink(String(m.works), "center"), ink(num(m.qty), "center")]),
      totalRow(["Total", String(recces.length), String(allWorks.length), num(qtyAll)], 1),
    ),
    ...pagedTable(
      "All Recces",
      sub,
      headCells(["Recce No", "Date", "Client", "Store, area", "Recce by", "Measurements", "Pieces"], 5),
      [1.35, 1.25, 2.95, 2.633, 1.75, 1.5, 0.9],
      recces.map((r) => [
        ink(r.recce_no),
        ink(r.date),
        ink(r.client),
        ink(`${r.store}, ${r.area}`),
        ink(r.recce_by),
        ink(String(r.works.length), "center"),
        ink(num(r.works.reduce((a, w) => a + w.qty, 0)), "center"),
      ]),
    ),
    ...pagedTable(
      "All measurements",
      sub,
      // Same columns as the measurement pages, remarks last (owner, 2026-12-13).
      headCells(["Measurement No", "Store", "Media", "Height (Inch)", "Width (Inch)", "Qty", "Remarks"], 3, 6),
      [1.75, 1.9, 2.5, 1.3, 1.3, 0.6, CW - 9.35],
      allWorks.map((w) => [
        ink(w.no),
        ink(w.r.store),
        ink(w.media),
        ink(num(w.h), "center"),
        ink(num(w.w), "center"),
        ink(String(w.qty), "center"),
        ink(w.placement || "–"),
      ]),
      totalRow(["Total", "", "", "", "", num(qtyAll), ""], 3, 6),
    ),
  ];
  return { footer: `Recce summary  ·  ${month}`, pages };
}
