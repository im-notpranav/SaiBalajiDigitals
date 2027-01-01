/**
 * Recce tasks from Excel (owner, 2026-12-16; the owner's own template since 2026-12-25). The
 * client is picked on the screen, so the sheet holds only its stores, one row each. Rows are
 * returned as they are, right or wrong: the CSM corrects them on the screen before assigning.
 */
import * as xlsx from "xlsx";
import { writeWithLists } from "../../utils/list-sheet";
import { dayOf } from "../../utils/order-template";

export const TASKS_HEADER = [
  "S.No", "Client Name", "Store Name", "Area Name", "Manager Name", "Contact Number", "Location Details",
  "Media 1", "Media 2", "Media 3", "Recce Date", "Paster Name", "Remarks",
];

export interface TaskSheetLists {
  client: string;
  areas: string[];
  media: string[];
  /** Pasters and Helpers, as the upload will match them. */
  people: string[];
}

/** Rows that come with the client's name already in them. */
const READY_ROWS = 100;

/**
 * The sheet for one client (owner, 2026-12-27): its name is on every row, and the area, media and
 * person are picked from drop-downs. A row with only the client's name counts as empty.
 */
export function tasksTemplate({ client, areas, media, people }: TaskSheetLists): Buffer {
  const ws = xlsx.utils.aoa_to_sheet([TASKS_HEADER, ...Array.from({ length: READY_ROWS }, (_, i) => [i + 1, client])]);
  const wide = new Set(["Client Name", "Location Details", "Remarks"]);
  ws["!cols"] = TASKS_HEADER.map((h) => ({ wch: h === "S.No" ? 6 : wide.has(h) ? 34 : 20 }));
  const guide = xlsx.utils.aoa_to_sheet([
    ["How to fill this sheet"],
    [],
    ["One row is one store. Store Name, Area Name and Paster Name are needed; the rest is optional."],
    ["Area Name, Media and Paster Name have drop-down lists: start typing and Excel suggests the names."],
    ["Fill in Contact Number and Location Details when you have them, so the Paster can call the manager and open the map."],
    ["Location Details can be the address or a Google Maps link."],
    ["Media is what to measure at the store. The Paster can add more."],
    ["Recce Date is the day to do it by, written day first: 31/12/2026."],
    [`Rows without a store are skipped. Upload at most ${MAX_TASK_ROWS} rows at a time.`],
  ]);
  guide["!cols"] = [{ wch: 110 }];
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, ws, "Recce List");
  xlsx.utils.book_append_sheet(wb, guide, "How to fill");
  const later = "You can correct it on the screen after the upload.";
  const at = (h: string) => xlsx.utils.encode_col(TASKS_HEADER.indexOf(h));
  return writeWithLists(
    wb,
    [
      { title: "Areas", names: areas, columns: [at("Area Name")], what: "area", error: `This area is not in Locations. ${later}` },
      { title: "Media", names: media, columns: [at("Media 1"), at("Media 2"), at("Media 3")], what: "media", error: `This media is not in the Master Library. ${later}` },
      { title: "Pasters and Helpers", names: people, columns: [at("Paster Name")], what: "Paster or Helper", error: `This is not an active Paster or Helper. ${later}` },
    ],
    MAX_TASK_ROWS + 1,
  );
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
  /** YYYY-MM-DD, or what was typed when it is not a date. */
  due_date: string;
  /** Every filled Media column, as written. */
  planned_media: string[];
}

type Field = keyof Omit<TaskRow, "row" | "planned_media">;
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
  due_date: ["reccedate", "date", "duedate"],
};

export const MAX_TASK_ROWS = 300;

export function readTasks(buf: Buffer): { rows: TaskRow[]; problem?: string } {
  let wb: xlsx.WorkBook;
  try {
    wb = xlsx.read(buf, { type: "buffer", sheetRows: 10_000, cellFormula: false, cellHTML: false });
  } catch {
    return { rows: [], problem: "The file could not be read. Upload the .xlsx sheet." };
  }
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) return { rows: [], problem: "The file has no sheet." };
  // Blank rows are kept while reading, so that the row numbers match the sheet's.
  const raw = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: true, defval: "", raw: false });
  // Date cells are read as Excel stores them: their shown text may be month first.
  const stored = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: true, defval: "", raw: true });
  // A title may stand above the header.
  const top = raw.slice(0, 10).findIndex((r) => r.some((h) => ALIASES.store_name.includes(key(String(h)))));
  if (top < 0) return { rows: [], problem: "The sheet needs a Store Name column. Download the template." };
  const head = raw[top].map((h) => key(String(h)));
  const col = Object.fromEntries(
    Object.entries(ALIASES).map(([f, names]) => [f, names.map((n) => head.indexOf(n)).find((i) => i >= 0) ?? -1]),
  ) as Record<Field, number>;
  // "Media 1", "Media 2" ...: the key drops the number.
  const mediaCols = head.flatMap((h, i) => (h === "media" || h === "lineitem" ? [i] : []));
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
      due_date: text("due_date", 40),
      planned_media: [...new Set(mediaCols.map((c) => String(r[c] ?? "").trim().slice(0, 200)).filter(Boolean))],
    };
    if (row.due_date) row.due_date = dayOf(stored[top + 1 + i]?.[col.due_date]) ?? row.due_date;
    // A row with only a serial number and the client's name is an empty one.
    const { row: _row, client: _client, planned_media, ...cells } = row;
    if (planned_media.length || Object.values(cells).some(Boolean)) rows.push(row);
  });
  if (!rows.length) return { rows, problem: "The sheet has no rows under the header." };
  if (rows.length > MAX_TASK_ROWS) return { rows: [], problem: `Upload at most ${MAX_TASK_ROWS} rows at a time.` };
  return { rows };
}
