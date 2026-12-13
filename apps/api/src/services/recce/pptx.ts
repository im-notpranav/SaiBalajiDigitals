/**
 * The recce report as a 16:9 PowerPoint (owner, 2026-12-12, round 3). The PPT is the reference
 * layout: the PDF draws the same pages from the same plan (deck.ts).
 *
 * The brand frame (big faint logo, small logo, brand lines, watermark, page number) sits on two
 * slide layouts, so the CSM can edit a slide without moving it. The "work" layout adds a
 * picture box where the After-work photo goes: click it in PowerPoint to add the photo.
 * Tables and text are native, so everything stays editable.
 */
import JSZip from "jszip";
import pptxgen from "pptxgenjs";
import { AFTER_BOX, AFTER_PROMPT, C, CELL_FILL_ALPHA, CELL_PAD, FONT, PAGE_NO, frameItems, titleItems, type Deck, type Item, type TextItem } from "./deck";

type Slide = pptxgen.Slide;
type MasterObject = NonNullable<pptxgen.SlideMasterProps["objects"]>[number];

const jpeg = (data: Buffer) => `image/jpeg;base64,${data.toString("base64")}`;
/** 0..1 opacity as PowerPoint's transparency percent. */
const transparency = (alpha?: number) => (alpha != null ? Math.round((1 - alpha) * 100) : undefined);

function textOptions(it: TextItem): pptxgen.TextPropsOptions {
  return {
    x: it.x,
    y: it.y,
    w: it.w,
    h: it.h,
    fontFace: FONT,
    fontSize: it.size,
    bold: it.bold,
    italic: it.italic,
    color: it.color,
    align: it.align ?? "left",
    valign: it.valign ?? "top",
    margin: 0,
    charSpacing: it.spacing,
    transparency: transparency(it.alpha),
    hyperlink: it.link ? { url: it.link } : undefined,
    underline: it.underline ? { style: "sng" } : undefined,
  };
}

/** A frame item as a slide-layout object. */
function masterObject(it: Item): MasterObject | null {
  switch (it.k) {
    case "image":
      return { image: { path: it.path, x: it.x, y: it.y, w: it.w, h: it.h, transparency: transparency(it.alpha), rounding: it.round } as pptxgen.ImageProps };
    case "line":
      return { line: { x: it.x, y: it.y, w: it.w, h: 0, line: { color: it.color, width: it.pt } } };
    case "text":
      return { text: { text: it.text, options: textOptions(it) } };
    default:
      return null;
  }
}

function draw(s: Slide, it: Item) {
  switch (it.k) {
    case "text":
      if (!it.pdfOnly) s.addText(it.text, { ...textOptions(it), isTextBox: true });
      return;
    case "line":
      s.addShape("line", { x: it.x, y: it.y, w: it.w, h: 0, line: { color: it.color, width: it.pt } });
      return;
    case "rect":
      s.addShape("rect", {
        x: it.x,
        y: it.y,
        w: it.w,
        h: it.h,
        ...(it.fill ? { fill: { color: it.fill } } : {}),
        line: it.stroke ? { color: it.stroke, width: it.pt ?? 0.75, dashType: it.dash ? "dash" : "solid" } : { width: 0 },
      });
      return;
    case "image":
      if (it.photo) s.addImage({ data: jpeg(it.photo.data), x: it.x, y: it.y, w: it.w, h: it.h });
      else if (it.path)
        s.addImage({
          path: it.path,
          x: it.x,
          y: it.y,
          w: it.w,
          h: it.h,
          transparency: transparency(it.alpha),
          rounding: it.round,
          ...(it.link ? { hyperlink: { url: it.link, tooltip: it.link } } : {}),
        } as pptxgen.ImageProps);
      return;
    case "table":
      s.addTable(
        it.rows.map((row) =>
          row.map((c) => ({
            // A linked cell carries its link on the text run, the way PowerPoint stores it.
            text: c.link ? [{ text: c.text, options: { hyperlink: { url: c.link }, underline: { style: "sng" as const }, color: c.color ?? C.ink } }] : c.text,
            options: { bold: c.bold, color: c.color ?? C.ink, fill: c.fill ? { color: c.fill, transparency: transparency(CELL_FILL_ALPHA) } : undefined, align: c.align ?? "left" },
          })),
        ),
        {
          x: it.x,
          y: it.y,
          w: it.colW.reduce((a, b) => a + b, 0),
          colW: it.colW,
          rowH: it.rowH,
          fontFace: FONT,
          fontSize: it.size,
          valign: "middle",
          margin: [CELL_PAD.y, CELL_PAD.x, CELL_PAD.y, CELL_PAD.x],
          border: { type: "solid", color: C.line, pt: 0.5 },
        },
      );
      return;
  }
}

export async function makePptx(deck: Deck, title: string): Promise<Buffer> {
  const pres = new pptxgen();
  pres.layout = "LAYOUT_WIDE";
  pres.theme = { headFontFace: FONT, bodyFontFace: FONT };
  pres.company = "Sai Balaji Digitals Pvt Ltd";
  pres.title = title;

  const frame = () =>
    frameItems(deck.footer)
      .map(masterObject)
      .filter((o): o is MasterObject => o !== null);
  const slideNumber = () => ({
    x: PAGE_NO.x,
    y: PAGE_NO.y,
    w: PAGE_NO.w,
    h: PAGE_NO.h,
    fontFace: FONT,
    fontSize: PAGE_NO.size,
    bold: true,
    color: C.blue,
    align: "right" as const,
  });
  pres.defineSlideMaster({ title: "PLAIN", background: { color: C.white }, objects: frame(), slideNumber: slideNumber() });
  pres.defineSlideMaster({
    title: "WORK",
    background: { color: C.white },
    objects: [
      ...frame(),
      {
        placeholder: {
          options: { name: "after", type: "pic", ...AFTER_BOX, fontFace: FONT, fontSize: 13, color: C.muted, align: "center", valign: "middle" },
          text: AFTER_PROMPT,
        },
      },
    ],
    slideNumber: slideNumber(),
  });

  for (const p of deck.pages) {
    const s = pres.addSlide({ masterName: p.layout === "work" ? "WORK" : "PLAIN" });
    for (const it of titleItems(p)) draw(s, it);
    for (const it of p.items) draw(s, it);
  }
  return picturePlaceholder((await pres.write({ outputType: "nodebuffer" })) as Buffer);
}

/**
 * pptxgenjs never writes type="pic" on a placeholder (it looks the type up twice), so the
 * After box would be a text box. This marks it as a picture box in the work layout and on
 * every slide that uses it, so PowerPoint shows its "insert picture" icon.
 */
async function picturePlaceholder(file: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(file);
  const parts = Object.keys(zip.files).filter((n) => /^ppt\/(slideLayouts\/slideLayout|slides\/slide)\d+\.xml$/.test(n));
  for (const n of parts) {
    const xml = await zip.file(n)!.async("string");
    // The After box is the only placeholder with a custom prompt.
    const fixed = xml.replace(/<p:ph(\s+)idx="(\d+)"(\s+)hasCustomPrompt="1"/g, '<p:ph type="pic"$1idx="$2"$3hasCustomPrompt="1"');
    if (fixed !== xml) zip.file(n, fixed);
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
