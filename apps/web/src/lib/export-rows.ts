import { titleCase } from "./title-case";

type Rows = Record<string, string | number | null>[];

/** Saves the rows on screen as an Excel file. */
export const exportRows = (fileName: string, sheet: string, rows: Rows) => exportSheets(fileName, { [sheet]: rows });

/** The same with several sheets, by name. The library loads only when it is asked for. */
export async function exportSheets(fileName: string, sheets: Record<string, Rows>) {
  const xlsx = await import("xlsx");
  const book = xlsx.utils.book_new();
  for (const [sheet, rows] of Object.entries(sheets)) {
    const ws = xlsx.utils.json_to_sheet(rows);
    const heads = Object.keys(rows[0] ?? {});
    if (heads.length) xlsx.utils.sheet_add_aoa(ws, [heads.map(titleCase)]);
    ws["!cols"] = heads.map((h) => ({ wch: Math.min(40, Math.max(h.length, ...rows.map((r) => String(r[h] ?? "").length)) + 2) }));
    xlsx.utils.book_append_sheet(book, ws, titleCase(sheet).slice(0, 31));
  }
  xlsx.writeFile(book, fileName);
}
