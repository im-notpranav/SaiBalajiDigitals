/**
 * An attendance month runs from the 21st to the 20th (owner, 2027-01-01): January 2027 is
 * 21 December to 20 January. The API has the same rule in utils/attendance-month.ts.
 */
const FIRST_DAY = 21;
const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
const short = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/** The month that today is in, by India time. */
export function thisAttendanceMonth() {
  const now = new Date(Date.now() + 330 * 60_000);
  return iso(now.getUTCFullYear(), now.getUTCMonth() + (now.getUTCDate() >= FIRST_DAY ? 1 : 0), 1).slice(0, 7);
}

/** The month that a day is in. */
export const attendanceMonthOf = (day: string) => iso(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1 + (Number(day.slice(8)) >= FIRST_DAY ? 1 : 0), 1).slice(0, 7);

/** ?day= on a person's own calendar: the day that an alert asks them to correct. */
export const daySearch = (s: Record<string, unknown>): { day?: string } => ({ day: typeof s.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.day) ? s.day : undefined });

/** "21 Dec to 20 Jan" */
export function monthSpanLabel(month: string) {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return `${short(iso(y, m - 2, FIRST_DAY))} to ${short(iso(y, m - 1, FIRST_DAY - 1))}`;
}

/** The number in a calendar's box, with the month's name where a month begins. */
export const boxDate = (day: string, first: boolean) => (first || day.endsWith("-01") ? short(day) : String(Number(day.slice(8))));
/** Empty boxes before a day, in weeks that start on Monday. */
export const boxesBefore = (day: string | undefined) => (day ? (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7 : 0);
