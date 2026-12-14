/**
 * Quotation spreadsheets (owner, 2026-12-14):
 * - the quotation's Excel in the order upload template's layout, one row per line, so the rows
 *   can be pasted into a bulk order upload; the quotation's own details come after Amount;
 * - the blank sheet for bulk-uploading lines, and the reader for it.
 */
import * as xlsx from "xlsx";
import { ORDER_TEMPLATE_HEADER } from "../../utils/order-template";
import { ddmmyyyySlash } from "../../utils/quotation";

export interface SheetQuote {
  quote_no: string;
  quote_date: Date;
  client_name: string;
  subject: string;
  status: string;
  items: {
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
    measurement_no: string | null;
    order_no: string | null;
  }[];
  total: number;
  gst: number;
  grand_total: number;
}

const EXTRA = ["Quote No", "Subject", "Measurement No", "Status"];

/** One sheet: the template's 13 columns, then the quotation's details; GST and totals below. */
export function quotationWorkbook(q: SheetQuote): Buffer {
  const header = [...ORDER_TEMPLATE_HEADER, ...EXTRA];
  const rows: (string | number)[][] = [header];
  for (const it of q.items) {
    rows.push([
      it.s_no,
      ddmmyyyySlash(q.quote_date),
      q.client_name,
      it.area_name,
      it.store_name,
      it.order_no ?? "",
      it.description,
      it.width_in,
      it.height_in,
      it.qty,
      it.total_sft,
      it.rate,
      it.amount,
      q.quote_no,
      q.subject,
      it.measurement_no ?? "",
      q.status,
    ]);
  }
  rows.push([]);
  rows.push(["", "", "", "", "", "", "", "", "", "", "", "Total", q.total]);
  rows.push(["", "", "", "", "", "", "", "", "", "", "", "GST (18%)", q.gst]);
  rows.push(["", "", "", "", "", "", "", "", "", "", "", "Grand Total", q.grand_total]);
  const ws = xlsx.utils.aoa_to_sheet(rows);
  ws["!cols"] = header.map((h) => ({ wch: Math.max(8, Math.min(32, h.length + 4)) }));
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, ws, "Quotation");
  return xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

/** The columns of the bulk-upload sheet for quotation lines. */
export const LINES_HEADER = ["Store Name", "Area Name", "Description", "Size (W) Inches", "Size (H) Inches", "Qty", "Rate"];

export function linesTemplate(): Buffer {
  const ws = xlsx.utils.aoa_to_sheet([LINES_HEADER, ["Big C Mobiles", "Warangal", "ACP Led Sign Board", 120, 48, 1, 750]]);
  ws["!cols"] = LINES_HEADER.map(() => ({ wch: 20 }));
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, ws, "Lines");
  return xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

export interface UploadedLine {
  row: number;
  store_name: string;
  area_name: string;
  description: string;
  width_in: number;
  height_in: number;
  qty: number;
  /** Null when the sheet left it empty: the form fills it from the rate card. */
  rate: number | null;
}

type Field = keyof Omit<UploadedLine, "row">;
const key = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
/** Header names the reader accepts for each field, so the order template's sheet works too. */
const ALIASES: Record<Field, string[]> = {
  store_name: ["storename", "store"],
  area_name: ["areaname", "area", "location"],
  description: ["description", "media"],
  width_in: ["sizewinches", "sizew", "width", "widthinches"],
  height_in: ["sizehinches", "sizeh", "height", "heightinches"],
  qty: ["qty", "quantity"],
  rate: ["rate"],
};

/** Reads the uploaded sheet's lines. Rows missing a size or a description are listed as problems. */
export function readLines(buf: Buffer): { lines: UploadedLine[]; problems: string[] } {
  let wb: xlsx.WorkBook;
  try {
    wb = xlsx.read(buf, { type: "buffer" });
  } catch {
    return { lines: [], problems: ["The file could not be read. Upload the .xlsx sheet."] };
  }
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) return { lines: [], problems: ["The file has no sheet."] };
  const rows = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: false, defval: "" });
  if (!rows.length) return { lines: [], problems: ["The sheet is empty."] };
  const head = (rows[0] as unknown[]).map((h) => key(String(h)));
  const col = Object.fromEntries(Object.entries(ALIASES).map(([f, names]) => [f, head.findIndex((h) => names.includes(h))])) as Record<Field, number>;
  const needed: Field[] = ["store_name", "area_name", "description", "width_in", "height_in", "qty"];
  if (needed.some((f) => col[f] < 0)) return { lines: [], problems: [`The sheet needs the columns ${LINES_HEADER.slice(0, 6).join(", ")}.`] };
  const lines: UploadedLine[] = [];
  const problems: string[] = [];
  rows.slice(1).forEach((r, i) => {
    const cell = (f: Field) => (col[f] >= 0 ? (r as unknown[])[col[f]] : "");
    const text = (f: Field) => String(cell(f) ?? "").trim();
    const n = (f: Field) => {
      const v = cell(f);
      const x = typeof v === "number" ? v : Number(String(v ?? "").replace(/,/g, "").trim());
      return Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN;
    };
    const line: UploadedLine = {
      row: i + 2,
      store_name: text("store_name").slice(0, 100),
      area_name: text("area_name").slice(0, 100),
      description: text("description").slice(0, 200),
      width_in: n("width_in"),
      height_in: n("height_in"),
      qty: n("qty"),
      rate: text("rate") === "" ? null : n("rate"),
    };
    if (!line.store_name && !line.description && !(line.width_in > 0)) return; // a blank row
    const bad: string[] = [];
    if (!line.store_name) bad.push("store name");
    if (!line.area_name) bad.push("area");
    if (!line.description) bad.push("description");
    if (!(line.width_in > 0)) bad.push("width");
    if (!(line.height_in > 0)) bad.push("height");
    if (!(line.qty > 0)) bad.push("qty");
    if (line.rate !== null && !(line.rate > 0)) bad.push("rate");
    if (bad.length) problems.push(`Row ${line.row}: check the ${bad.join(", ")}.`);
    else lines.push(line);
  });
  if (lines.length > 300) return { lines: [], problems: ["Up to 300 lines can be uploaded at a time."] };
  return { lines, problems };
}
