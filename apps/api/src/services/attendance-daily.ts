import JSZip from "jszip";
import { prisma } from "../utils/prisma";
import { FIELD_ROLES, fieldPerson, ROLE_LABEL } from "../utils/roles";
import { dayKey, formatMinutes, parseDay } from "../utils/work-allocation";

/**
 * One day's attendance of field staff, and the Absent Detail sheet Cost Control sends out (owner,
 * 2026-12-28). Nobody types it in: no login that day is Absent, approved leave is On leave, and
 * Sundays and public holidays make nobody absent.
 */
export type DayStatus = "PRESENT" | "HALF_DAY" | "ABSENT" | "ON_LEAVE" | "DAY_OFF" | "OVERTIME";
export const DAY_STATUS_LABEL: Record<DayStatus, string> = {
  PRESENT: "Present",
  HALF_DAY: "Half day",
  ABSENT: "Absent",
  ON_LEAVE: "On leave",
  DAY_OFF: "Day off",
  OVERTIME: "Overtime",
};

export interface DailyRow {
  user_id: number;
  name: string;
  emp_code: string | null;
  role: string;
  status: DayStatus;
  in_at: string | null;
  out_at: string | null;
  minutes: number;
}

/** In code order as on the owner's sheet; people without a code come last, by name. */
const byCode = (a: DailyRow, b: DailyRow) =>
  Number(!a.emp_code) - Number(!b.emp_code) ||
  (a.emp_code ?? "").localeCompare(b.emp_code ?? "", "en", { numeric: true }) ||
  a.name.localeCompare(b.name);

export async function dailyReport(day: string): Promise<{ day_off: string | null; rows: DailyRow[] }> {
  const date = parseDay(day);
  /** Midnight in India at the end of the day: an account made later is not on this day's list. */
  const dayEnd = new Date(`${day}T24:00:00+05:30`);
  const worked = { OR: [{ attendance: { some: { kind: "DUTY" as const, day: date } } }, { overtime: { some: { status: "APPROVED" as const, work_date: date } } }] };
  const [people, holiday] = await Promise.all([
    prisma.user.findMany({
      // Someone in an office role who also holds a field role, or who has since left, is listed only
      // for a day they worked: otherwise they would be absent every day.
      where: { OR: [{ is_active: true, role: { in: [...FIELD_ROLES] }, created_at: { lt: dayEnd } }, worked] },
      select: {
        id: true,
        name: true,
        role: true,
        extra_roles: true,
        emp_code: true,
        attendance: { where: { kind: "DUTY", day: date }, orderBy: { in_at: "asc" }, select: { status: true, in_at: true, out_at: true, minutes: true } },
        overtime: { where: { status: "APPROVED", work_date: date }, select: { id: true } },
        leaveRecords: { where: { status: "APPROVED", cancelled_at: null, from_date: { lte: date }, to_date: { gte: date } }, select: { id: true } },
      },
    }),
    prisma.publicHoliday.findFirst({ where: { day: date } }),
  ]);
  const day_off = holiday?.name ?? (date.getUTCDay() === 0 ? "Sunday" : null);

  const rows = people.map((u): DailyRow => {
    const duty = u.attendance;
    const status: DayStatus = duty.length
      ? duty.every((a) => a.status === "NO_LOGOUT") ? "HALF_DAY" : "PRESENT"
      : u.overtime.length ? "OVERTIME"
      : day_off ? "DAY_OFF"
      : u.leaveRecords.length ? "ON_LEAVE"
      : "ABSENT";
    return {
      user_id: u.id,
      name: u.name,
      emp_code: u.emp_code,
      role: fieldPerson(u).role ?? u.role,
      status,
      in_at: duty[0]?.in_at.toISOString() ?? null,
      // Several logins on one day: the last logout, and none while one is still open.
      out_at: duty.some((a) => a.status === "OPEN") ? null : (duty.map((a) => a.out_at).filter((d) => d !== null).pop()?.toISOString() ?? null),
      minutes: duty.reduce((sum, a) => sum + (a.minutes ?? 0), 0),
    };
  });
  return { day_off, rows: rows.sort(byCode) };
}

// ---------------------------------------------------------------------------
// The Excel file. SheetJS cannot write colours or borders, so the workbook's XML is written here.
// ---------------------------------------------------------------------------

type Cell = string | number;
interface Sheet {
  name: string;
  title: string;
  head: string[];
  widths: number[];
  /** Columns set to the left; the rest are centred. */
  left: number[];
  rows: Cell[][];
  /** Said in place of the rows when there are none. */
  empty: string;
}

const xml = (v: Cell) =>
  String(v)
    .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** Cell styles, by their place in cellXfs below. */
const TITLE = 1, HEAD = 2, LEFT = 3, CENTRE = 4;
const edge = (side: string, style: string) => `<${side} style="${style}"><color rgb="FF000000"/></${side}>`;
const box = (style: string) => `<border>${["left", "right", "top", "bottom"].map((s) => edge(s, style)).join("")}<diagonal/></border>`;
const xf = (font: number, fill: number, border: number, align: string) =>
  `<xf numFmtId="0" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${align}" vertical="center"/></xf>`;
const STYLES =
  `${XML}<styleSheet xmlns="${MAIN}">` +
  `<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="12"/><color rgb="FF0563C1"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
  `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF9DC3E6"/><bgColor indexed="64"/></patternFill></fill></fills>` +
  `<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border>${box("thin")}${box("medium")}</borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${xf(1, 0, 2, "center")}${xf(2, 2, 2, "center")}${xf(0, 0, 1, "left")}${xf(0, 0, 1, "center")}</cellXfs>` +
  `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

function sheetXml(s: Sheet): string {
  const col = (i: number) => String.fromCharCode(65 + i);
  const last = col(s.head.length - 1);
  const cell = (ref: string, v: Cell, style: number) =>
    typeof v === "number" ? `<c r="${ref}" s="${style}"><v>${v}</v></c>` : `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
  const row = (r: number, cells: Cell[], style: (i: number) => number, height = 18) =>
    `<row r="${r}" ht="${height}" customHeight="1">${cells.map((v, i) => cell(`${col(i)}${r}`, v, style(i))).join("")}</row>`;
  /** Text in the first cell, across the whole width. */
  const across = (text: string) => s.head.map((_, i) => (i ? "" : text));
  const body = s.rows.length ? s.rows.map((cells, i) => row(i + 3, cells, (c) => (s.left.includes(c) ? LEFT : CENTRE))) : [row(3, across(s.empty), () => CENTRE)];
  const merges = [`A1:${last}1`, ...(s.rows.length ? [] : [`A3:${last}3`])];
  return (
    `${XML}<worksheet xmlns="${MAIN}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` +
    `<sheetData>${row(1, across(s.title), () => TITLE, 22)}${row(2, s.head, () => HEAD, 20)}${body.join("")}</sheetData>` +
    `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` +
    `<pageMargins left="0.5" right="0.5" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" fitToWidth="1" fitToHeight="0"/></worksheet>`
  );
}

async function workbook(sheets: Sheet[]): Promise<Buffer> {
  const zip = new JSZip();
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  zip.file(
    "[Content_Types].xml",
    `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>` +
      `${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${type}.worksheet+xml"/>`).join("")}</Types>`,
  );
  const rels = (list: [id: string, kind: string, target: string][]) =>
    `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, kind, target]) => `<Relationship Id="${id}" Type="${RELS}/${kind}" Target="${target}"/>`).join("")}</Relationships>`;
  zip.file("_rels/.rels", rels([["rId1", "officeDocument", "xl/workbook.xml"]]));
  zip.file(
    "xl/workbook.xml",
    `${XML}<workbook xmlns="${MAIN}" xmlns:r="${RELS}"><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    rels([...sheets.map((_, i): [string, string, string] => [`rId${i + 1}`, "worksheet", `worksheets/sheet${i + 1}.xml`]), [`rId${sheets.length + 1}`, "styles", "styles.xml"]]),
  );
  zip.file("xl/styles.xml", STYLES);
  sheets.forEach((s, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

const clock = (iso: string | null, day: string) => {
  if (!iso) return "";
  const at = new Date(iso);
  const time = at.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
  return at.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) > day ? `${time} (+1)` : time;
};
/** Codes such as 106 are numbers in the sheet; "007" or "A12" stay as written. */
const code = (c: string | null): Cell => (c && /^[1-9]\d{0,8}$/.test(c) ? Number(c) : (c ?? ""));

/** Sheet 1 is the owner's Absent Detail; sheet 2 is everyone, with login and logout. */
export function dailyWorkbook(day: string, { day_off, rows }: Awaited<ReturnType<typeof dailyReport>>): Promise<Buffer> {
  const on = day.split("-").reverse().join("-");
  const away = rows.filter((r) => r.status === "ABSENT" || r.status === "ON_LEAVE");
  return workbook([
    {
      name: "Absent Detail",
      title: `${on} - Absent Detail`,
      head: ["S.No", "Name of Emp", "Code", "Status"],
      widths: [8, 32, 12, 14],
      left: [1],
      rows: away.map((r, i) => [i + 1, r.name, code(r.emp_code), DAY_STATUS_LABEL[r.status]]),
      empty: day_off ? `Day off (${day_off})` : "Nobody was absent",
    },
    {
      name: "All staff",
      title: `${on} - Attendance${day_off ? ` (${day_off})` : ""}`,
      head: ["S.No", "Name of Emp", "Code", "Role", "Status", "Login", "Logout", "Hours"],
      widths: [8, 32, 12, 12, 14, 14, 16, 12],
      left: [1],
      rows: rows.map((r, i) => [
        i + 1,
        r.name,
        code(r.emp_code),
        ROLE_LABEL[r.role] ?? r.role,
        DAY_STATUS_LABEL[r.status],
        clock(r.in_at, day),
        r.status === "HALF_DAY" ? "No logout" : clock(r.out_at, day),
        r.minutes ? formatMinutes(r.minutes) : "",
      ]),
      empty: "No field staff",
    },
  ]);
}
