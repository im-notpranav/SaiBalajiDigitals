import type { CsmLeave, Prisma } from "@prisma/client";
import { dayOffName } from "./overtime";
import { addDays, dayKey, daysBetween, parseDay, todayIST } from "../utils/work-allocation";

type Tx = Prisma.TransactionClient;

/** The calls of a leave (owner, 2026-12-30): a reminder at 5:30 pm, another at 6 pm, and the call at 6 pm. */
const FIRST = "17:30";
const CALL = "18:00";
const at = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`);

const short = (day: string) => parseDay(day).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
/** "21 Oct" or "21 Oct to 23 Oct". */
export const leaveDates = (l: { from_date: Date; to_date: Date }) => {
  const [a, b] = [dayKey(l.from_date), dayKey(l.to_date)];
  return a === b ? short(a) : `${short(a)} to ${short(b)}`;
};

/** The last working day before `day`, or today when that is already past. */
async function handOverDay(tx: Tx, day: string, today: string) {
  let d = addDays(day, -1);
  for (let i = 0; i < 14 && d > today && (await dayOffName(tx, d)); i++) d = addDays(d, -1);
  return d < today ? today : d;
}

type Named = { id: number; name: string };

/**
 * Puts the leave's calls on both CSMs' day sheets: the evening before, when the person going
 * explains the work, and each working day of the leave, when the cover tells how it went.
 */
export async function addLeaveCalls(tx: Tx, l: Pick<CsmLeave, "id" | "from_date" | "to_date">, person: Named, cover: Named, now = new Date()) {
  const today = todayIST();
  const [from, to] = [dayKey(l.from_date), dayKey(l.to_date)];
  const rows: Prisma.DaySheetEntryCreateManyInput[] = [];
  const add = (user_id: number, day: string, note: string) => {
    // One reminder at once when both times have passed, as with leave approved in the evening.
    const late = at(day, CALL) <= now;
    const first = at(day, FIRST) <= now ? now : at(day, FIRST);
    rows.push({ user_id, day: parseDay(day), activity: "Call", note, time: CALL, remind_at: first, remind_again_at: late ? null : at(day, CALL), csm_leave_id: l.id });
  };
  const dates = leaveDates(l);
  const first = await handOverDay(tx, from, today);
  add(person.id, first, `Call ${cover.name} at 6 pm and explain your work. ${cover.name} covers your leave (${dates}).`);
  add(cover.id, first, `${person.name} calls you at 6 pm to explain the work. You cover their leave (${dates}).`);
  for (let i = 0; i <= daysBetween(from, to); i++) {
    const day = addDays(from, i);
    // The hand-over call of a leave approved on the day itself is already there.
    if (day < today || day === first || (await dayOffName(tx, day))) continue;
    add(cover.id, day, `Call ${person.name} at 6 pm and tell them about today's work on their clients.`);
    add(person.id, day, `${cover.name} calls you at 6 pm about today's work on your clients.`);
  }
  await tx.daySheetEntry.createMany({ data: rows });
}

/** Takes the calls still to come off both sheets. */
export const dropLeaveCalls = (tx: Tx, leaveId: number) =>
  tx.daySheetEntry.deleteMany({ where: { csm_leave_id: leaveId, completed_at: null, day: { gte: parseDay(todayIST()) } } });
