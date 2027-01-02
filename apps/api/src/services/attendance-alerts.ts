import { attendanceMonth, ordinal } from "../utils/attendance-month";
import { prisma } from "../utils/prisma";
import { todayIst } from "../utils/report-range";
import { addDays, parseDay, todayIST } from "../utils/work-allocation";
import { notifyRole, notifyUser } from "./notifications.service";
import { dayOffName, istMinute } from "./overtime";
import { requestPunchOvertime } from "./overtime-punches";
import { staffDays } from "./staff-days";

/**
 * The attendance alerts (owner, 2027-01-01), and the overtime worked out from the punches:
 *  1. no time out, or no time in: the employee, the next morning, with the day ready to be corrected;
 *  2. who came: the Admin and Cost Control at 10:30 am on a working day;
 *  3. a machine that sent nothing for 30 minutes in office hours: the Admin and Cost Control;
 *  4. a late day that counts as absent: the employee and Cost Control, the next morning;
 *  5. the day's report not shared yet: Cost Control at 11:00 and at 11:45 (owner, 2027-01-02).
 * Each is sent once: the alert itself, kept in the Notification table, says that it was.
 */
const MORNING = 8 * 60;
const SUMMARY = 10 * 60 + 30;
/** After a restart later than this the morning is over, and nobody needs its numbers. */
const SUMMARY_UNTIL = 13 * 60;
const OFFICE_OPENS = 9 * 60 + 30;
const OFFICE_CLOSES = 19 * 60;
/** Each reminder is sent once, and none after the morning. */
const REMINDERS = [11 * 60, 11 * 60 + 45];
const REMINDERS_UNTIL = 13 * 60;
const SILENT_MS = 30 * 60_000;
/** Older days are not news, for instance when someone's number is matched a month late. */
const DAYS_BACK = 3;
const OFFICE = ["ADMIN", "COST_CONTROL_MANAGER"] as const;
const LATE_CUT = "Late too often this month";

const dateOf = (day: string) => parseDay(day).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
/** The link names the day, or when the machine went quiet, so the same news is never sent twice. */
const sent = async (title: string, link: string, user_id?: number) => (await prisma.notification.count({ where: { title, link, user_id } })) > 0;

/** Alerts 1 and 4, for the days just over. Returns how many were sent. */
export async function alertDaysOver(): Promise<number> {
  const today = todayIST();
  const from = addDays(today, -DAYS_BACK);
  let n = 0;
  for (const p of await staffDays(parseDay(from), parseDay(today), { csms: true })) {
    for (const d of p.days) {
      const link = `my-attendance/${d.day}`;
      if (d.cut === "ONE_PUNCH" && !d.asked && p.user_id) {
        const title = d.source === "MACHINE" ? "No punch out" : "No logout";
        if (await sent(title, link, p.user_id)) continue;
        await notifyUser(p.user_id, title, `On ${dateOf(d.day)} you came at ${timeOf(d.in_at!)} and there is no time out, so it counts as a half day. Open this to send the right time to the Admin.`, "warning", null, link);
        n++;
      }
      if (d.cut === "NO_IN" && !d.asked && p.user_id && !(await sent("No punch in", link, p.user_id))) {
        await notifyUser(p.user_id, "No punch in", `On ${dateOf(d.day)} your only punch was at ${timeOf(d.out_at!)}, so the time in is missing and it counts as a half day. Open this to send the right time to the Admin.`, "warning", null, link);
        n++;
      }
      if (d.cut === "LATES") {
        const nth = ordinal(d.late_no!);
        const counts = d.status === "ABSENT" ? "absent" : "a half day";
        const month = new Date(`${attendanceMonth(d.day)}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", timeZone: "UTC" });
        if (p.user_id && !(await sent(LATE_CUT, link, p.user_id))) {
          await notifyUser(p.user_id, LATE_CUT, `${dateOf(d.day)} was your ${nth} day late or left early in ${month}, so it counts as ${counts}. If there was a reason, open this to ask the Admin.`, "warning", null, link);
          n++;
        }
        const office = `attendance/${p.key}/${d.day}`;
        if (!(await sent(LATE_CUT, office))) {
          await notifyRole("COST_CONTROL_MANAGER", LATE_CUT, `${p.name} (${p.emp_code}) was late or left early for the ${nth} time in ${month} on ${dateOf(d.day)}. The day counts as ${counts}.`, "warning", null, office);
          n++;
        }
      }
    }
  }
  return n;
}

/** Alert 2. */
export async function alertMorning(): Promise<boolean> {
  const today = todayIST();
  const title = "Attendance this morning";
  const link = `attendance/today/${today}`;
  if (await sent(title, link)) return false;
  const days = (await staffDays(parseDay(today), parseDay(addDays(today, 1)), { csms: true })).map((p) => p.days[0]!);
  const count = (is: (d: (typeof days)[number]) => boolean) => days.filter(is).length;
  const body = `${count((d) => !!(d.in_at || d.out_at))} present, ${count((d) => d.late)} of them late. ${count((d) => d.status === "ON_LEAVE")} on leave. ${count((d) => d.status === "ABSENT")} not in yet.`;
  for (const role of OFFICE) await notifyRole(role, title, body, "info", null, link);
  return true;
}

/** Alert 5. Nothing is sent once the day's report is shared, or on a day off. */
export async function remindToShare(now = new Date()): Promise<boolean> {
  const minute = istMinute(now);
  // After a restart between the two, only the later one is due.
  const due = REMINDERS.filter((m) => m <= minute).pop();
  if (!due || minute >= REMINDERS_UNTIL) return false;
  const today = todayIst(now);
  const title = due === REMINDERS[0] ? "Share today's attendance" : "Today's attendance is still not shared";
  const link = `attendance/today/${today}`;
  if ((await sent(title, link)) || (await dayOffName(prisma, today)) || (await prisma.attendanceShare.findUnique({ where: { day: parseDay(today) } }))) return false;
  await notifyRole("COST_CONTROL_MANAGER", title, "Open the day, check who is absent, late or has a punch missing, and send the report to the WhatsApp group.", "warning", null, link);
  return true;
}

/** Alert 3. A machine asks for news all day long, so silence means that it is cut off. */
export async function alertSilentMachines(now = new Date()): Promise<number> {
  const silent = await prisma.bioMachine.findMany({ where: { last_seen: { lt: new Date(now.getTime() - SILENT_MS) } }, select: { id: true, name: true, last_seen: true } });
  let n = 0;
  for (const m of silent) {
    const title = `${m.name} sends nothing`;
    // Once for each time that it goes quiet.
    const link = `attendance/machine/${m.last_seen!.getTime()}`;
    if (await sent(title, link)) continue;
    const since = `${dateOf(todayIst(m.last_seen!))}, ${timeOf(m.last_seen!.toISOString())}`;
    for (const role of OFFICE) await notifyRole(role, title, `The attendance machine was last heard from on ${since}. Check its power and internet. It keeps the punches and sends them when it is back.`, "warning", null, link);
    n++;
  }
  return n;
}

/** Whatever is due now. One that fails does not hold up the others. */
export async function attendanceRound(now = new Date()): Promise<void> {
  const minute = istMinute(now);
  const run = (what: string, job: () => Promise<unknown>) => job().catch((err) => console.error(`[attendance] ${what}:`, err));
  if (minute >= MORNING) {
    await run("overtime from punches", () => requestPunchOvertime());
    await run("alerts of days over", alertDaysOver);
  }
  if (minute < OFFICE_OPENS || minute >= OFFICE_CLOSES || (await dayOffName(prisma, todayIST()))) return;
  await run("silent machines", () => alertSilentMachines(now));
  if (minute >= SUMMARY && minute < SUMMARY_UNTIL) await run("morning summary", alertMorning);
}
