/**
 * Recce tasks from Excel (owner, 2026-12-16): the Admin or a CSM uploads the stores to survey,
 * one row each, and each row becomes a draft Recce on the named Paster's list to fill in.
 */
import * as xlsx from "xlsx";

export const TASKS_HEADER = ["Client", "Store Name", "Area", "Address", "Manager Name", "Manager Phone", "Paster", "Notes"];

export function tasksTemplate(): Buffer {
  const ws = xlsx.utils.aoa_to_sheet([
    TASKS_HEADER,
    ["Big C Mobiles", "Big C Hanamkonda", "Warangal", "Main Road, Hanamkonda", "Ravi", "9876543210", "RAMU", "Front board and two glass stickers"],
  ]);
  ws["!cols"] = TASKS_HEADER.map((h) => ({ wch: h === "Address" || h === "Notes" ? 36 : 20 }));
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, ws, "Recce tasks");
  return xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

export interface TaskRow {
  row: number;
  client: string;
  store_name: string;
  area_name: string;
  address: string;
  manager_name: string;
  manager_phone: string;
  /** The Paster's username, employee code or full name. */
  paster: string;
  notes: string;
}

type Field = keyof Omit<TaskRow, "row">;
const key = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
const ALIASES: Record<Field, string[]> = {
  client: ["client", "clientname"],
  store_name: ["storename", "store"],
  area_name: ["area", "areaname", "location"],
  address: ["address", "storeaddress"],
  manager_name: ["managername", "manager", "storemanager"],
  manager_phone: ["managerphone", "managernumber", "phone", "mobile", "contactnumber"],
  paster: ["paster", "assignto", "assignedto", "pastername", "username"],
  notes: ["notes", "note", "remarks", "remark"],
};

export const MAX_TASK_ROWS = 300;

export function readTasks(buf: Buffer): { rows: TaskRow[]; problems: string[] } {
  let wb: xlsx.WorkBook;
  try {
    wb = xlsx.read(buf, { type: "buffer" });
  } catch {
    return { rows: [], problems: ["The file could not be read. Upload the .xlsx sheet."] };
  }
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) return { rows: [], problems: ["The file has no sheet."] };
  const raw = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: false, defval: "", raw: false });
  if (raw.length < 2) return { rows: [], problems: ["The sheet has no rows under the header."] };
  const head = (raw[0] as unknown[]).map((h) => key(String(h)));
  const col = Object.fromEntries(Object.entries(ALIASES).map(([f, names]) => [f, head.findIndex((h) => names.includes(h))])) as Record<Field, number>;
  const needed: Field[] = ["client", "store_name", "area_name", "paster"];
  if (needed.some((f) => col[f] < 0)) return { rows: [], problems: ["The sheet needs the columns Client, Store Name, Area and Paster. Download the template."] };
  if (raw.length - 1 > MAX_TASK_ROWS) return { rows: [], problems: [`Upload at most ${MAX_TASK_ROWS} rows at a time.`] };
  const rows: TaskRow[] = [];
  const problems: string[] = [];
  raw.slice(1).forEach((r, i) => {
    const text = (f: Field) => (col[f] >= 0 ? String((r as unknown[])[col[f]] ?? "").trim() : "");
    const row: TaskRow = {
      row: i + 2,
      client: text("client"),
      store_name: text("store_name").slice(0, 100),
      area_name: text("area_name"),
      address: text("address").slice(0, 300),
      manager_name: text("manager_name").slice(0, 100),
      manager_phone: text("manager_phone").replace(/[^\d+]/g, "").slice(0, 15),
      paster: text("paster"),
      notes: text("notes").slice(0, 500),
    };
    if (!row.client && !row.store_name && !row.paster) return;
    const missing = needed.filter((f) => !row[f]);
    if (missing.length) problems.push(`Row ${row.row}: fill ${missing.map((f) => TASKS_HEADER[Object.keys(ALIASES).indexOf(f)]).join(", ")}.`);
    else rows.push(row);
  });
  return { rows, problems };
}
