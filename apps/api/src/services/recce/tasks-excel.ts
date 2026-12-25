/**
 * Recce tasks from Excel (owner, 2026-12-16; the owner's own template since 2026-12-25). The
 * client is picked on the screen, so the sheet holds only its stores, one row each. Rows are
 * returned as they are, right or wrong: the CSM corrects them on the screen before assigning.
 */
import * as xlsx from "xlsx";

export const TASKS_HEADER = ["S.No", "Store Name", "Area Name", "Manager Name", "Contact Number", "Location Details", "Paster Name", "Remarks"];

export function tasksTemplate(): Buffer {
  const ws = xlsx.utils.aoa_to_sheet([TASKS_HEADER]);
  ws["!cols"] = TASKS_HEADER.map((h) => ({ wch: h === "S.No" ? 6 : h === "Location Details" || h === "Remarks" ? 36 : 20 }));
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, ws, "Recce List");
  return xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

export interface TaskRow {
  /** The row in the sheet, the header being row 1. */
  row: number;
  /** Only in sheets made from the template before 2026-12-25. */
  client: string;
  store_name: string;
  area_name: string;
  /** An address, or a Google Maps link. */
  address: string;
  manager_name: string;
  manager_phone: string;
  /** The Paster's or Helper's full name, username or employee code. */
  paster: string;
  notes: string;
}

type Field = keyof Omit<TaskRow, "row">;
const key = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
const ALIASES: Record<Field, string[]> = {
  client: ["client", "clientname"],
  store_name: ["storename", "store"],
  area_name: ["areaname", "area"],
  address: ["locationdetails", "location", "address", "storeaddress"],
  manager_name: ["managername", "manager", "storemanager"],
  manager_phone: ["contactnumber", "contactno", "contact", "managerphone", "managernumber", "phone", "phonenumber", "mobile", "mobilenumber"],
  paster: ["pastername", "paster", "helpername", "assignto", "assignedto", "username"],
  notes: ["remarks", "remark", "notes", "note"],
};

export const MAX_TASK_ROWS = 300;

export function readTasks(buf: Buffer): { rows: TaskRow[]; problem?: string } {
  let wb: xlsx.WorkBook;
  try {
    wb = xlsx.read(buf, { type: "buffer" });
  } catch {
    return { rows: [], problem: "The file could not be read. Upload the .xlsx sheet." };
  }
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) return { rows: [], problem: "The file has no sheet." };
  // Blank rows are kept while reading, so that the row numbers match the sheet's.
  const raw = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: true, defval: "", raw: false });
  // A title may stand above the header.
  const top = raw.slice(0, 10).findIndex((r) => r.some((h) => ALIASES.store_name.includes(key(String(h)))));
  if (top < 0) return { rows: [], problem: "The sheet needs a Store Name column. Download the template." };
  const head = raw[top].map((h) => key(String(h)));
  const col = Object.fromEntries(
    Object.entries(ALIASES).map(([f, names]) => [f, names.map((n) => head.indexOf(n)).find((i) => i >= 0) ?? -1]),
  ) as Record<Field, number>;
  const first = xlsx.utils.decode_range(sheet["!ref"] ?? "A1").s.r;
  const rows: TaskRow[] = [];
  raw.slice(top + 1).forEach((r, i) => {
    const text = (f: Field, max: number) => (col[f] >= 0 ? String(r[col[f]] ?? "").trim().slice(0, max) : "");
    const row: TaskRow = {
      row: first + top + i + 2,
      client: text("client", 200),
      store_name: text("store_name", 120),
      area_name: text("area_name", 80),
      address: text("address", 300),
      manager_name: text("manager_name", 80),
      manager_phone: text("manager_phone", 40).replace(/[^\d+]/g, "").slice(0, 20),
      paster: text("paster", 100),
      notes: text("notes", 1000),
    };
    // A row with only a serial number is an empty one.
    const { row: _row, ...cells } = row;
    if (Object.values(cells).some(Boolean)) rows.push(row);
  });
  if (!rows.length) return { rows, problem: "The sheet has no rows under the header." };
  if (rows.length > MAX_TASK_ROWS) return { rows: [], problem: `Upload at most ${MAX_TASK_ROWS} rows at a time.` };
  return { rows };
}
