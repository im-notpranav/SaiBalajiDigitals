/** Saves the rows on screen as an Excel file. The library loads only when it is asked for. */
export async function exportRows(fileName: string, sheet: string, rows: Record<string, string | number | null>[]) {
  const xlsx = await import("xlsx");
  const ws = xlsx.utils.json_to_sheet(rows);
  const heads = Object.keys(rows[0] ?? {});
  ws["!cols"] = heads.map((h) => ({ wch: Math.min(40, Math.max(h.length, ...rows.map((r) => String(r[h] ?? "").length)) + 2) }));
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, ws, sheet.slice(0, 31));
  xlsx.writeFile(book, fileName);
}
