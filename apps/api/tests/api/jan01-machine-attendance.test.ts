import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { as, makeUser, prisma, uniq } from "./helpers";

/** Punches on the office machines as attendance, for everyone (owner, 2027-01-01). */

type U = Awaited<ReturnType<typeof makeUser>>;
let boss: U, ccm: U, manager: U, designer: U, csm: U, paster: U, quiet: U;
let machine: number;
let n = 0;
const at = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`);
const number = () => `88${++n}${Date.now() % 10_000}`;
const punches = (who: string, day: string, ...times: string[]) =>
  prisma.bioPunch.createMany({ data: times.map((t) => ({ machine_id: machine, number: who, at: at(day, t), day: new Date(day), received_at: at(day, t) })) });
const linked = async (role: Parameters<typeof makeUser>[0]) => {
  const u = await makeUser(role);
  await prisma.user.update({ where: { id: u.id }, data: { created_at: new Date("2026-06-01") } });
  const own = number();
  await prisma.bioPerson.create({ data: { number: own, name: u.name, user_id: u.id } });
  return [u, own] as const;
};
const daysOf = async (who: string, u = boss) => Object.fromEntries((await as(u).get(`/api/attendance/days?month=2027-01&${who}`)).body.days.map((d: any) => [d.day, d]));
const totalOf = async (name: string, u = boss) => (await as(u).get("/api/attendance/report?month=2027-01")).body.totals.find((t: any) => t.name === name);

let dNo: string, cNo: string, pNo: string, listedNo: string;
const listed = `Listed ${uniq("L")}`;
// The working days of 4 to 9 January, and Monday the 11th. Sunday is the 10th.
const WEEK = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08"];

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at("2027-01-12", "14:00"));
  [boss, ccm, manager, quiet] = [await makeUser("ADMIN"), await makeUser("COST_CONTROL_MANAGER"), await makeUser("OPERATION_MANAGER"), await makeUser("DESIGNER")];
  machine = (await prisma.bioMachine.create({ data: { cloud_id: uniq("M").toUpperCase(), name: uniq("Door") } })).id;
  [designer, dNo] = await linked("DESIGNER");
  [csm, cNo] = await linked("CSM");
  [paster, pNo] = await linked("PASTER");
  listedNo = number();
  await prisma.bioPerson.create({ data: { number: listedNo, name: listed, designation: "Welder" } });
  // Late three times in the month, and the same for the CSM.
  for (const who of [dNo, cNo]) {
    for (const d of WEEK.slice(0, 3)) await punches(who, d, "10:00", "18:30");
    await punches(who, WEEK[3]!, "09:30", "15:30");
    await punches(who, WEEK[4]!, "09:30");
  }
  await punches(listedNo, WEEK[0]!, "09:30", "18:30");
  await punches(listedNo, WEEK[1]!, "20:00");
  await punches(listedNo, WEEK[2]!, "04:00", "09:30", "18:30");
  await punches(listedNo, "2027-01-09", "09:30", "18:30");
  await punches(pNo, WEEK[0]!, "08:00", "17:00");
  // Today, at 2 pm.
  await punches(dNo, "2027-01-12", "09:50");
});
afterAll(async () => {
  vi.useRealTimers();
  // Another file counts the machines, and the deletes of people in the audit log.
  await prisma.bioPunch.deleteMany({ where: { machine_id: machine } });
  await prisma.bioMachine.delete({ where: { id: machine } });
});

describe("the days", () => {
  it("have the punch in and out, and the third late is a half day for office staff", async () => {
    const d = await daysOf(`user_id=${designer.id}`);
    expect(d[WEEK[0]!]).toMatchObject({ status: "PRESENT", late: true, in_at: at(WEEK[0]!, "10:00").toISOString(), out_at: at(WEEK[0]!, "18:30").toISOString(), source: "MACHINE" });
    expect(d[WEEK[2]!]).toMatchObject({ status: "HALF_DAY", cut: "LATES", late: true });
    expect(d[WEEK[3]!]).toMatchObject({ status: "HALF_DAY", cut: "LEFT_EARLY" });
    expect(d[WEEK[4]!]).toMatchObject({ status: "HALF_DAY", cut: "ONE_PUNCH", out_at: null });
  });

  it("make a CSM absent on the third late, with the times still shown", async () => {
    const people = (await as(boss).get("/api/csm-requests/attendance?month=2027-01")).body.people;
    const mine = people.find((p: any) => p.user_id === csm.id);
    expect(mine).toMatchObject({ present: 2, half_days: 2, days: 3, lates: 3 });
    const third = mine.calendar.find((d: any) => d.day === WEEK[2]);
    expect(third).toMatchObject({ status: "ABSENT", cut: "LATES", in_at: at(WEEK[2]!, "10:00").toISOString() });
    const own = (await as(csm).get("/api/attendance/mine?month=2027-01")).body;
    expect(own.days.find((d: any) => d.day === WEEK[2])).toMatchObject({ status: "ABSENT" });
  });

  it("do not count a late on a day with an approved visit, so the third one is another day", async () => {
    const status = async () => {
      const { people } = (await as(boss).get("/api/csm-requests/attendance?month=2027-01")).body;
      return people.find((p: any) => p.user_id === csm.id).calendar.find((d: any) => d.day === WEEK[2]).status;
    };
    const visit = { user_id: csm.id, kind: "VISIT", day: new Date(WEEK[0]!), reason: "Site check", client_name: "Test client", area: "Ameerpet" } as const;
    const asked = await prisma.csmDayRequest.create({ data: { ...visit, status: "PENDING" } });
    expect(await status()).toBe("ABSENT");
    await prisma.csmDayRequest.update({ where: { id: asked.id }, data: { status: "APPROVED" } });
    expect(await status()).toBe("PRESENT");
    await prisma.csmDayRequest.delete({ where: { id: asked.id } });
  });

  it("are absent without a punch only after the first one, and when the machine was working", async () => {
    const d = await daysOf(`user_id=${designer.id}`);
    expect(d["2027-01-09"].status).toBe("ABSENT"); // Only the listed person punched that day.
    expect(d["2027-01-10"].status).toBe("DAY_OFF");
    expect(d["2027-01-11"].status).toBeNull(); // Nobody did.
    expect(d["2027-01-02"].status).toBeNull();
    expect(Object.keys(d)[0]).toBe("2026-12-21");
    expect(Object.keys(d).at(-1)).toBe("2027-01-20");
  });

  it("say nothing against anyone before the day is over", async () => {
    expect((await daysOf(`user_id=${designer.id}`))["2027-01-12"]).toMatchObject({ status: "PRESENT", days: null, late: true, cut: null });
  });

  it("put a night with the day it began, as overtime only", async () => {
    const d = await daysOf(`number=${listedNo}`);
    expect(d[WEEK[1]!]).toMatchObject({ status: "OVERTIME", days: 0, out_at: at(WEEK[2]!, "04:00").toISOString() });
    expect(d[WEEK[2]!]).toMatchObject({ status: "PRESENT", in_at: at(WEEK[2]!, "09:30").toISOString() });
  });

  it("count a field person's punches without a login", async () => {
    expect((await daysOf(`user_id=${paster.id}`))[WEEK[0]!]).toMatchObject({ status: "PRESENT", days: 1, minutes: 540, source: "MACHINE" });
  });
});

it("a punch after a forgotten logout ends the day, so it is no longer a missed one", async () => {
  const day = WEEK[1]!;
  const { id } = await prisma.attendance.create({ data: { user_id: paster.id, kind: "DUTY", day: new Date(day), status: "NO_LOGOUT", in_at: at(day, "09:00"), in_lat: 17.9, in_lng: 79.5 } });
  const toFix = async () => (await as(boss).get("/api/attendance/to-fix")).body.days.filter((d: any) => d.user_id === paster.id).map((d: any) => d.day.day);
  expect(await toFix()).toContain(day);
  await punches(pNo, day, "18:00");
  expect(await toFix()).not.toContain(day);
  expect((await as(boss).get("/api/attendance?month=2027-01")).body.entries.find((e: any) => e.id === id)).toMatchObject({ half_day: false });
});

describe("who is on the lists", () => {
  it("someone without an account is, by name; someone nothing is known of is not", async () => {
    expect(await totalOf(listed)).toMatchObject({ user_id: null, key: listedNo, role: "Welder", full_days: 3 });
    expect(await totalOf(quiet.name)).toBeUndefined();
    const { people } = (await as(boss).get("/api/attendance?month=2027-01")).body;
    expect(people.map((p: any) => p.name)).toEqual(expect.arrayContaining([listed, designer.name, paster.name]));
    expect((await as(boss).get("/api/attendance/report/excel?month=2027-01&number=" + listedNo)).status).toBe(200);
  });

  it("CSMs are for the Admin and Cost Control only", async () => {
    for (const u of [boss, ccm]) expect((await totalOf(csm.name, u))?.absent).toBeGreaterThan(0);
    expect(await totalOf(csm.name, manager)).toBeUndefined();
    expect(await daysOf(`user_id=${csm.id}`, manager)).toEqual({});
  });

  it("the third late is right on a single day's report too", async () => {
    const { rows } = (await as(boss).get(`/api/attendance/daily?date=${WEEK[2]}`)).body;
    expect(rows.find((r: any) => r.user_id === designer.id)).toMatchObject({ status: "HALF_DAY", cut: "LATES" });
    expect(rows.find((r: any) => r.user_id === csm.id)).toMatchObject({ status: "ABSENT", cut: "LATES" });
  });
});
