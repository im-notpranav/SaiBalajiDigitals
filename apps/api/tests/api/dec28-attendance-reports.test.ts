import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as xlsx from "xlsx";
import { as, makeUser, prisma, uniq } from "./helpers";

/** The month is 21 December to 20 January, so 1 January is the 12th date. The day report, one employee's month, everyone's month, and the calendar's days (owner, 2026-12-28). */

type U = Awaited<ReturnType<typeof makeUser>>;
let ccm: U, csm: U, p: U, never: U, joined: U, office: U;

const person = async (emp_code: string | null, created_at = new Date("2026-06-01")) => {
  const u = await makeUser("PASTER");
  return prisma.user.update({ where: { id: u.id }, data: { emp_code, created_at } });
};
const at = (day: number, hm: string) => new Date(`2027-01-${String(day).padStart(2, "0")}T${hm}:00+05:30`);
/** 31 December of the same month is day 0, the 30th is -1, and so on. */
const place = (day: number) => day + 10;
const date = (day: number) => new Date(`2027-01-${String(day).padStart(2, "0")}`);
const login = (u: U, day: number, status: "DONE" | "NO_LOGOUT" | "OPEN" = "DONE", kind: "DUTY" | "OVERTIME" = "DUTY") =>
  prisma.attendance.create({
    data: { user_id: u.id, kind, day: date(day), status, in_at: at(day, kind === "DUTY" ? "09:00" : "19:00"), in_lat: 17.9, in_lng: 79.5, ...(status === "DONE" && { out_at: at(day, kind === "DUTY" ? "18:30" : "21:00"), minutes: kind === "DUTY" ? 570 : 120 }) },
  });
const overtime = async (u: U, day: number, status: "APPROVED" | "PENDING" = "APPROVED") => {
  const a = await login(u, day, "DONE", "OVERTIME");
  await prisma.overtimeEntry.create({
    data: { user_id: u.id, work_date: date(day), start_time: "19:00", end_time: "21:00", minutes: 120, start_minute: Math.round(date(day).getTime() / 60_000) + 1140, attendance_id: a.id, status },
  });
};
const excel = async (path: string, u = ccm) => {
  const res = await as(u).get(`/api/attendance/${path}`).buffer(true).parse((r, done) => {
    const parts: Buffer[] = [];
    r.on("data", (c: Buffer) => parts.push(c));
    r.on("end", () => done(null, Buffer.concat(parts)));
  });
  expect(res.status).toBe(200);
  const wb = xlsx.read(res.body, { type: "buffer" });
  return { name: res.headers["content-disposition"], sheets: wb.SheetNames, rows: (s: string) => xlsx.utils.sheet_to_json<any[]>(wb.Sheets[s], { header: 1, defval: "" }) };
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // A Monday. The 3rd, 10th and 17th are Sundays.
  vi.setSystemTime(new Date("2027-01-18T08:00:00+05:30"));
  [ccm, csm] = [await makeUser("COST_CONTROL_MANAGER"), await makeUser("CSM")];
  p = await person(uniq("R"));
  never = await person(uniq("R"));
  joined = await person(null, at(12, "10:00"));
  office = await prisma.user.update({ where: { id: (await makeUser("OPERATION_MANAGER")).id }, data: { extra_roles: ["DRIVER"], created_at: new Date("2026-06-01") } });
  await login(p, 4);
  await overtime(p, 4);
  await login(p, 5, "NO_LOGOUT");
  await overtime(p, 10);
  await overtime(p, 17, "PENDING");
  await login(office, 6);
  await prisma.leaveRecord.create({ data: { user_id: p.id, from_date: date(6), to_date: date(7), status: "APPROVED" } });
});
afterAll(() => void vi.useRealTimers());

describe("attendance reports", () => {
  it("the day report has everyone, with overtime and the counts", async () => {
    const f = await excel("daily/report/excel?date=2027-01-04");
    expect(f.name).toContain("Attendance All Staff 04-01-2027.xlsx");
    const [title, note, head, ...rows] = f.rows("Day Report");
    expect(title[0]).toContain("04-01-2027");
    expect(note[0]).toMatch(/Present \d+ .*Half Day \d+ .*Absent \d+ .*Overtime \d+/);
    expect(head).toContain("Overtime Hours");
    const mine = rows.find((r) => r[1] === p.name)!;
    expect(mine.slice(4, 7)).toEqual(["Present", expect.stringMatching(/^9:00/), expect.stringMatching(/^6:30/)]);
    expect(mine[7]).toBeCloseTo(570 / 1440);
    expect(mine[8]).toMatch(/^7:00/);
    expect(mine[10]).toBeCloseTo(120 / 1440);
    expect(rows.find((r) => r[1] === never.name)![4]).toBe("Absent");
  });

  it("the register has a mark for each date and the totals", async () => {
    const f = await excel("report/excel?month=2027-01");
    expect(f.name).toContain("Attendance All Staff January 2027.xlsx");
    expect(f.sheets).toEqual(["Attendance", "Overtime Hours"]);
    const [, , head, ...rows] = f.rows("Attendance");
    expect(head).toHaveLength(4 + 31 + 9);
    const mark = (u: U, day: number) => rows.find((r) => r[1] === u.name)![4 + place(day)];
    expect([3, 4, 5, 6, 7, 8, 10, 17, 18, 19].map((d) => mark(p, d))).toEqual(["OFF", "P", "HD", "L", "L", "A", "OT", "OFF", "", ""]);
    // 28 days gone: 4 Sundays, so 24 working days.
    expect(rows.find((r) => r[1] === never.name)!.slice(35)).toEqual([0, 0, 24, 0, 4, 0, 0, 0, 0]);
    expect([11, 12, 13].map((d) => mark(joined, d))).toEqual(["", "A", "A"]);
    expect([5, 6, 7].map((d) => mark(office, d))).toEqual(["", "P", ""]);
    const [, , ...ot] = f.rows("Overtime Hours");
    expect(ot.find((r) => r[1] === p.name)!.at(-1)).toBeCloseTo(240 / 1440);
  });

  it("one employee's month has every date and a total", async () => {
    const f = await excel(`report/excel?month=2027-01&user_id=${p.id}`);
    expect(f.name).toContain(p.name);
    const [title, note, , ...rows] = f.rows("Attendance");
    expect(title[0]).toContain(p.name);
    expect(note[0]).toContain("Present 1   Half Days 1");
    expect(rows).toHaveLength(32);
    expect(rows[place(5)].slice(0, 5)).toEqual(["05-01-2027", "Tue", "Half day", expect.stringMatching(/^9:00/), "No logout"]);
    expect(rows[0][0]).toBe("21-12-2026");
    expect(rows[place(3)]).toEqual(["03-01-2027", "Sun", "Day off", "", "", "", "", "", "", "Sunday", ""]);
    expect(rows[31][0]).toBe("Total");
    expect(rows[31][8]).toBeCloseTo(240 / 1440);
  });

  it("the screen's totals include someone who never came", async () => {
    const { totals } = (await as(ccm).get("/api/attendance/report?month=2027-01")).body;
    expect(totals.find((t: any) => t.user_id === never.id)).toMatchObject({ full_days: 0, absent: 24, leave: 0 });
    expect(totals.find((t: any) => t.user_id === p.id)).toMatchObject({ full_days: 1, half_days: 1, days: 1.5, leave: 2, overtime_minutes: 240 });
  });

  it("the employee's calendar has the same days, and so has the office's", async () => {
    const mine = (await as(p).get("/api/attendance/mine?month=2027-01")).body.days;
    expect(mine).toHaveLength(31);
    expect([3, 4, 5, 6, 8, 10, 18, 19].map((d) => mine[place(d)].status)).toEqual(["DAY_OFF", "PRESENT", "HALF_DAY", "ON_LEAVE", "ABSENT", "OVERTIME", null, null]);
    expect((await as(ccm).get(`/api/attendance/days?month=2027-01&user_id=${p.id}`)).body.days).toEqual(mine);
  });

  it("refuses a month to come, an unknown person, and anyone outside the office", async () => {
    expect((await as(ccm).get("/api/attendance/report/excel?month=2027-02")).status).toBe(400);
    expect((await as(ccm).get("/api/attendance/report/excel?month=2027-01&user_id=99999999")).status).toBe(404);
    expect((await as(ccm).get("/api/attendance/report/excel?month=2027-01&number=99999999")).status).toBe(404);
    for (const u of [csm, p]) for (const path of ["report/excel", "daily/report/excel?date=2027-01-04", `days?user_id=${p.id}`]) expect((await as(u).get(`/api/attendance/${path}`)).status).toBe(403);
  });
});
