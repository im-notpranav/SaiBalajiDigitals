/**
 * An uploaded Excel file as plain rows of cells, so its wrong cells can be corrected on the
 * screen and the sheet sent again. Every sheet starts at A1, so the row numbers are Excel's own.
 */

export type Cell = string | number | boolean | null;
export interface GridSheet {
  name: string;
  rows: Cell[][];
}

const MAX_ROWS = 10_000;
const MAX_COLS = 40;
const two = (n: number) => String(n).padStart(2, "0");

/**
 * Reads a file. `text` keeps every cell as Excel shows it, so a code or phone number typed as
 * 088 stays 088; otherwise numbers stay numbers. Dates read as dd/mm/yyyy, the way people type
 * them here, and never pass through a time zone.
 */
export async function readGrid(file: File, text = false): Promise<GridSheet[]> {
  // Loaded here, not with the page: this library is a large download few visits need.
  const xlsx = await import("xlsx");
  let wb;
  try {
    wb = xlsx.read(new Uint8Array(await file.arrayBuffer()), {
      type: "array",
      cellNF: true,
      cellFormula: false,
      cellHTML: false,
      sheetRows: MAX_ROWS,
    });
  } catch {
    throw new Error("Could not read the file. Make sure it is a valid Excel file.");
  }
  return wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name]!;
    const rows: Cell[][] = [];
    if (ws["!ref"]) {
      const { e } = xlsx.utils.decode_range(ws["!ref"]);
      for (let r = 0; r <= e.r; r++) {
        const row: Cell[] = [];
        for (let c = 0; c <= Math.min(e.c, MAX_COLS - 1); c++) {
          const cell = ws[xlsx.utils.encode_cell({ r, c })];
          let v: Cell = "";
          if (cell && cell.v != null) {
            const day = cell.t === "n" && cell.z && xlsx.SSF.is_date(String(cell.z)) ? xlsx.SSF.parse_date_code(cell.v as number) : null;
            if (day?.y) v = `${two(day.d)}/${two(day.m)}/${day.y}`;
            else if (text || cell.t === "e") v = String(cell.w ?? cell.v);
            else v = cell.v as Cell;
          }
          row.push(v);
        }
        while (row.length && row[row.length - 1] === "") row.pop();
        rows.push(row);
      }
      while (rows.length && !rows[rows.length - 1]!.length) rows.pop();
    }
    return { name, rows };
  });
}

/** The rows as an .xlsx file again, to send to the server. */
export async function gridFile(sheets: GridSheet[], name: string): Promise<File> {
  const xlsx = await import("xlsx");
  const wb = xlsx.utils.book_new();
  // A Recce from Drafts keeps its rows apart from the sheet, and a workbook must have one.
  if (!sheets.length) xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([]), "Sheet1");
  for (const s of sheets) xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(s.rows.length ? s.rows : [[""]]), s.name);
  const out = xlsx.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  return new File([out], name.replace(/\.(xlsx?|csv)$/i, "") + ".xlsx");
}
