import { isCentred } from "./centred";
import { titleCase } from "./title-case";

/**
 * A table drawn as a picture and handed to WhatsApp (owner, 2027-01-02). WhatsApp lets no app post
 * into a normal group by itself, so the person presses Send there: on a phone the picture goes
 * straight into WhatsApp, and on a computer it is copied and the group opens, ready for Ctrl+V.
 */
export type SheetPicture = {
  title: string;
  /** Lines under the title, such as the person and the date. */
  lines?: string[];
  columns: { label: string; width: number; align?: "left" | "center" | "right" }[];
  /** A row with one cell is a heading across the whole table. */
  rows: (string | number | null | undefined)[][];
  footer?: string;
};

const BLUE = "#0a66ff";
const ORANGE = "#ff7a00";
const LINE = "#9db7e8";
const FONT = '"Segoe UI", Roboto, Arial, sans-serif';
const PAD = 7;
const LH = 18;
/** Browsers refuse a taller canvas on some phones. */
const MAX_HEIGHT = 14_000;

const wrap = (g: CanvasRenderingContext2D, text: string, width: number): string[] => {
  const out: string[] = [];
  for (const part of text.split("\n")) {
    let line = "";
    for (const word of part.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (g.measureText(next).width <= width) {
        line = next;
        continue;
      }
      if (line) out.push(line);
      line = word;
      while (g.measureText(line).width > width && line.length > 1) {
        let n = line.length - 1;
        while (n > 1 && g.measureText(line.slice(0, n)).width > width) n--;
        out.push(line.slice(0, n));
        line = line.slice(n);
      }
    }
    out.push(line);
  }
  return out;
};

/** The picture as a PNG. Long sheets get a smaller scale, so that every row fits. */
export async function drawSheet(p: SheetPicture): Promise<Blob> {
  const canvas = document.createElement("canvas");
  const g = canvas.getContext("2d");
  if (!g) throw new Error("This browser cannot make the picture.");
  const width = p.columns.reduce((n, c) => n + c.width, 0) + 2;
  const head = `700 13px ${FONT}`;
  const body = `400 13px ${FONT}`;
  // The serial and order numbers stand out here as in every table.
  const strong = p.columns.map((c) => isCentred(c.label));

  g.font = head;
  const labels = p.columns.map((c) => wrap(g, titleCase(c.label), c.width - PAD * 2));
  const headHeight = Math.max(...labels.map((l) => l.length)) * LH + PAD * 2;
  g.font = body;
  const rows = p.rows.map((r) => {
    if (r.length === 1) return { cells: [[String(r[0] ?? "")]], height: LH + PAD * 2, across: true };
    const cells = p.columns.map((c, i) => {
      g.font = strong[i] ? head : body;
      return wrap(g, String(r[i] ?? ""), c.width - PAD * 2);
    });
    return { cells, height: Math.max(...cells.map((l) => l.length)) * LH + PAD * 2, across: false };
  });
  const top = 40 + (p.lines?.length ?? 0) * 20 + 10;
  const height = top + headHeight + rows.reduce((n, r) => n + r.height, 0) + (p.footer ? 34 : 0) + 2;

  const scale = Math.min(2, MAX_HEIGHT / height);
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  g.scale(scale, scale);
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, width, height);
  g.textBaseline = "middle";

  g.fillStyle = BLUE;
  g.font = `700 20px ${FONT}`;
  g.fillText(titleCase(p.title), PAD, 22);
  g.fillStyle = "#33435c";
  g.font = `600 14px ${FONT}`;
  p.lines?.forEach((l, i) => g.fillText(l, PAD, 48 + i * 20));

  const cell = (lines: string[], x: number, y: number, c: SheetPicture["columns"][number], h: number) => {
    g.textAlign = c.align ?? "left";
    const at = c.align === "center" ? x + c.width / 2 : c.align === "right" ? x + c.width - PAD : x + PAD;
    const from = y + (h - lines.length * LH) / 2 + LH / 2;
    lines.forEach((l, i) => g.fillText(l, at, from + i * LH));
    g.textAlign = "left";
    g.strokeRect(x, y, c.width, h);
  };
  g.strokeStyle = LINE;
  g.lineWidth = 1;
  let y = top;
  let x = 1;
  g.font = head;
  p.columns.forEach((c, i) => {
    g.fillStyle = BLUE;
    g.fillRect(x, y, c.width, headHeight);
    g.fillStyle = "#ffffff";
    cell(labels[i]!, x, y, { ...c, align: "center" }, headHeight);
    x += c.width;
  });
  y += headHeight;
  rows.forEach((r, n) => {
    x = 1;
    if (r.across) {
      g.fillStyle = "#ffe3c7";
      g.fillRect(1, y, width - 2, r.height);
      g.fillStyle = "#a34a00";
      g.font = head;
      g.fillText(titleCase(r.cells[0]![0]!), PAD, y + r.height / 2);
      g.strokeRect(1, y, width - 2, r.height);
      g.font = body;
    } else {
      g.font = body;
      if (n % 2) {
        g.fillStyle = "#f2f7ff";
        g.fillRect(1, y, width - 2, r.height);
      }
      p.columns.forEach((c, i) => {
        g.fillStyle = "#1c2738";
        g.font = strong[i] ? head : body;
        cell(r.cells[i]!, x, y, strong[i] ? { ...c, align: "center" } : c, r.height);
        x += c.width;
      });
    }
    y += r.height;
  });
  if (p.footer) {
    g.fillStyle = ORANGE;
    g.font = head;
    g.fillText(p.footer, PAD, y + 18);
  }
  return new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error("The picture could not be made."))), "image/png"));
}

/** What happened, so the page can say what to do next. */
export type Shared = "shared" | "copied" | "downloaded" | "cancelled";

const onPhone = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

const download = (blob: Blob, name: string) => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
};

/** Only a WhatsApp invite link is opened, whatever was saved. */
export const isGroupLink = (link?: string | null): link is string => /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9_-]{10,64}(\?[\w=&-]*)?$/.test(link ?? "");

/** Call it straight from a click: browsers refuse to share or copy otherwise. */
export async function sendPicture(blob: Blob, name: string, text: string, group?: string | null): Promise<Shared> {
  const file = new File([blob], name, { type: "image/png" });
  if (onPhone() && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], text });
      return "shared";
    } catch (e) {
      if ((e as DOMException).name === "AbortError") return "cancelled";
    }
  }
  let result: Shared = "copied";
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  } catch {
    download(blob, name);
    result = "downloaded";
  }
  window.open(isGroupLink(group) ? group : "https://web.whatsapp.com/", "_blank", "noopener");
  return result;
}
