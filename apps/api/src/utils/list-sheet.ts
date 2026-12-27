import * as xlsx from "xlsx";
import { withListChecks, type ListCheck } from "./order-template";

export interface PickList {
  title: string;
  names: string[];
  /** The columns on the first sheet that pick from it, as letters. */
  columns: string[];
  what: string;
  /** Said when a name typed in Excel is not in the list. It may still be kept. */
  error: string;
}

/** The workbook as a file, its first sheet's columns picking from a hidden Lists sheet (rows 2 to `lastRow`). */
export function writeWithLists(wb: xlsx.WorkBook, lists: PickList[], lastRow: number): Buffer {
  const used = lists.filter((l) => l.names.length);
  if (used.length) {
    const longest = Math.max(...used.map((l) => l.names.length));
    const grid = [used.map((l) => l.title), ...Array.from({ length: longest }, (_, i) => used.map((l) => l.names[i] ?? ""))];
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(grid), "Lists");
    wb.Workbook = { Sheets: wb.SheetNames.map((n) => ({ Hidden: n === "Lists" ? 1 : 0 })) };
  }
  const checks: ListCheck[] = used.flatMap((l, i) => {
    const col = String.fromCharCode(65 + i);
    return l.columns.map((c) => ({ sqref: `${c}2:${c}${lastRow}`, source: `Lists!$${col}$2:$${col}$${l.names.length + 1}`, what: l.what, error: l.error }));
  });
  return withListChecks(xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer, "xl/worksheets/sheet1.xml", checks);
}
