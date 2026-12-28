/**
 * Reads rows copied from Excel or Google Sheets (cells split by tabs, rows by new lines) as
 * quotation lines (owner, 2026-12-15: "paste rows from Excel"). Columns as in the upload
 * template: Store Name, Area Name, Description, W, H, Qty, Rate (Rate may be left out).
 * A first row whose W is not a number is taken as the header and skipped. No imports, so the
 * API's unit tests can check it.
 */

export interface PastedLine {
  row: number;
  store_name: string;
  area_name: string;
  description: string;
  width_in: number;
  height_in: number;
  qty: number;
  rate: number | null;
}

/** "1,250.00" or "₹ 750" as a number; null when empty or not a number. */
function amount(cell: string | undefined): number | null {
  const s = (cell ?? "").replace(/[₹,\s]/g, "");
  if (!s) return null;
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}

const ok = (n: number | null): n is number =>
  n != null && Number.isFinite(n) && n > 0 && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

/** True when the text looks like several rows of cells, not one value. */
export const looksLikeRows = (text: string) =>
  text.includes("\t") && (text.trim().includes("\n") || text.split("\t").length >= 5);

export function parsePastedLines(text: string, perPiece: (media: string) => boolean = () => false): { lines: PastedLine[]; problems: string[] } {
  const lines: PastedLine[] = [];
  const problems: string[] = [];
  const rows = text.replace(/\r/g, "").split("\n");
  let seen = 0;
  rows.forEach((raw, i) => {
    if (!raw.trim()) return;
    const c = raw.split("\t").map((s) => s.trim());
    seen += 1;
    const row = i + 1;
    if (seen === 1 && c.length >= 4 && amount(c[3]) !== null && Number.isNaN(amount(c[3]))) return; // header
    if (c.length < 6) {
      problems.push(`Row ${row}: needs Store, Area, Description, W, H and Qty.`);
      return;
    }
    const [store_name, area_name, description] = c;
    const w = amount(c[3]);
    const h = amount(c[4]);
    const q = amount(c[5]) ?? 1;
    const r = amount(c[6]);
    if (!store_name || !area_name || !description) {
      problems.push(`Row ${row}: store, area and description are needed.`);
      return;
    }
    // An item charged by the piece may leave both sizes empty.
    const noSize = !w && !h && !Number.isNaN(w) && !Number.isNaN(h) && perPiece(description);
    if ((!noSize && (!ok(w) || !ok(h))) || !ok(q)) {
      problems.push(`Row ${row}: W, H and Qty must be more than 0, up to 2 decimals.`);
      return;
    }
    if (r != null && !ok(r)) {
      problems.push(`Row ${row}: the rate must be more than 0, up to 2 decimals.`);
      return;
    }
    lines.push({
      row,
      store_name,
      area_name,
      description,
      width_in: noSize ? 0 : w!,
      height_in: noSize ? 0 : h!,
      qty: q,
      rate: r,
    });
  });
  if (lines.length > 300) {
    problems.push(`Paste up to 300 lines at a time.`);
    lines.length = 300;
  }
  return { lines, problems };
}
