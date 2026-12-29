import * as xlsx from "xlsx";
import { titleCase } from "./title-case";

/** Sheets whose first column holds labels, by the text in their first cell. */
const LABEL_COLUMN = new Set(["Figure", "Item", "FY starting"]);

/**
 * Writes the workbook with a capital on every word of its sheet names and headings (owner,
 * 2026-12-29): the first row, the labels of a summary, and all of a "How to fill" guide. The
 * data stays as it is. Uploads ignore capitals in headings, so older templates still work.
 */
export function writeBook(wb: xlsx.WorkBook, compression = false): Buffer {
  const sheets: Record<string, xlsx.WorkSheet> = {};
  wb.SheetNames = wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name]!;
    const guide = name === "How to fill";
    const labels = LABEL_COLUMN.has(String((ws["A1"] as xlsx.CellObject | undefined)?.v ?? ""));
    if (ws["!ref"]) {
      const { s, e } = xlsx.utils.decode_range(ws["!ref"]);
      for (let r = s.r; r <= (guide || labels ? e.r : s.r); r++)
        for (let c = s.c; c <= (labels && r > s.r ? s.c : e.c); c++) {
          const cell = ws[xlsx.utils.encode_cell({ r, c })] as xlsx.CellObject | undefined;
          if (cell?.t === "s" && !cell.f) cell.v = titleCase(String(cell.v));
        }
    }
    const title = titleCase(name);
    sheets[title] = ws;
    return title;
  });
  wb.Sheets = sheets;
  return xlsx.write(wb, { type: "buffer", bookType: "xlsx", compression }) as Buffer;
}
