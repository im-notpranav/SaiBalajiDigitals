import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { attendanceRound } from "../../src/services/attendance-alerts";
import { requestPunchOvertime } from "../../src/services/overtime-punches";
import { as, makeUser, prisma, uniq } from "./helpers";

/** Overtime requests from the punches, and the attendance alerts (owner, 2027-01-01). */

type U = Awaited<ReturnType<typeof makeUser>>;
let boss: U, ccm: U, pm: U, designer: U, csm: U, paster: U;
let machine: number, name: string;
let dNo: string, cNo: string, pNo: string, listedNo: string;
let n = 0;
const at = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`);
const number = () => `78${++n}${Date.now() % 10_000}`;
const punches = (who: string, day: string, ...times: string[]) =>
  prisma.bioPunch.createMany({ data: times.map((t) => ({ machine_id: machine, number: who, at: at(day, t), day: new Date(day), received_at: at(day, t) })) });
const linked = async (role: Parameters<typeof makeUser>[0]) => {
  const u = await makeUser(role);
  await prisma.user.update({ where: { id: u.id }, data: { created_at: new Date("2026-06-01") } });
  const own = number();
  await prisma.bioPerson.create({ data: { number: own, name: u.name, user_id: u.id } });
  return [u, own] as const;
};
const entries = (who: { user_id: number } | { number: string }) => prisma.overtimeEntry.findMany({ where: who, orderBy: { work_date: "asc" } });
const told = (u: U, title: string) => prisma.notification.findMany({ where: { user_id: u.id, title } });
const decide = (u: U, body: object) => as(u).put("/api/overtime/decision").send(body);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // Not the same minute as in another file: names are made from the time.
  vi.setSystemTime(at("2027-02-16", "08:11"));
  [boss, ccm, pm] = [await makeUser("ADMIN"), await makeUser("COST_CONTROL_MANAGER"), await makeUser("OPERATION_MANAGER")];
  name = uniq("Gate");
  machine = (await prisma.bioMachine.create({ data: { cloud_id: uniq("G").toUpperCase(), name, last_seen: at("2027-02-16", "08:10") } })).id;
  [[designer, dNo], [csm, cNo], [paster, pNo]] = [await linked("DESIGNER"), await linked("CSM"), await linked("PASTER")];
  listedNo = number();
  await prisma.bioPerson.create({ data: { number: listedNo, name: `Listed ${uniq("O")}`, designation: "Welder" } });
});
afterAll(async () => {
  vi.useRealTimers();
  await prisma.bioPunch.deleteMany({ where: { machine_id: machine } });
  await prisma.bioMachine.delete({ where: { id: machine } });
});

describe("overtime from the punches", () => {
  beforeAll(async () => {
    await punches(dNo, "2027-02-10", "09:30", "23:30"); // A working day.
    await punches(dNo, "2027-02-14", "09:30", "23:00"); // A Sunday.
    await punches(listedNo, "2027-02-14", "10:00", "16:00");
    await punches(pNo, "2027-02-14", "10:00", "16:00");
    await prisma.attendance.create({ data: { user_id: paster.id, day: new Date("2027-02-14"), kind: "OVERTIME", day_off: true, status: "DONE", in_at: at("2027-02-14", "10:05"), out_at: at("2027-02-14", "15:50"), minutes: 345, in_lat: 17.38, in_lng: 78.48 } });
  });

  it("becomes one request a day, within the usual limits, and not beside an overtime login", async () => {
    await requestPunchOvertime();
    expect(await requestPunchOvertime()).toBe(0);
    const own = await entries({ user_id: designer.id });
    expect(own).toMatchObject([
      { start_time: "22:00", end_time: "23:30", minutes: 90, status: "PENDING", from_punches: true },
      { start_time: "09:30", end_time: "17:30", minutes: 480, status: "PENDING" },
    ]);
    expect(await entries({ number: listedNo })).toMatchObject([{ user_id: null, minutes: 360, from_punches: true }]);
    expect(await entries({ user_id: paster.id })).toEqual([]);
    expect((await told(pm, "Overtime waiting for approval")).length).toBeGreaterThan(0);
  });

  it("counts once the Production Manager approves it, also for someone without an account", async () => {
    const day = async (who: string) => (await as(ccm).get(`/api/attendance/days?month=2027-02&${who}`)).body.days.find((d: any) => d.day === "2027-02-14");
    expect(await day(`user_id=${designer.id}`)).toMatchObject({ status: "DAY_OFF", overtime_minutes: 0, overtime_waiting: 480 });
    const list = (await as(pm).get("/api/overtime?from=2027-02-01&to=2027-02-16")).body.entries;
    const other = list.find((e: any) => e.user.emp_code === listedNo);
    expect(other).toMatchObject({ user: { id: null, role: null, job: "Welder" }, from_punches: true, login: null });
    expect(list.find((e: any) => e.user.id === designer.id).user).toMatchObject({ role: "DESIGNER" });
    const own = (await entries({ user_id: designer.id }))[1]!;
    expect((await decide(ccm, { ids: [own.id], status: "APPROVED" })).status).toBe(403);
    expect((await decide(pm, { ids: [own.id, other.id], status: "APPROVED" })).status).toBe(200);
    expect(await day(`user_id=${designer.id}`)).toMatchObject({ status: "OVERTIME", overtime_minutes: 480, overtime_waiting: 0 });
    expect(await day(`number=${listedNo}`)).toMatchObject({ status: "OVERTIME", overtime_minutes: 360 });
    expect(await told(designer, "Overtime approved")).toHaveLength(1);
    // What is decided stays as it is.
    expect(await requestPunchOvertime()).toBe(0);
  });

  it("follows a corrected day while it waits", async () => {
    const fix = (out_time: string) => as(boss).post("/api/attendance-requests").send({ kind: "TIMES", day: "2027-02-10", in_time: "09:30", out_time, reason: "Saw the register", user_id: designer.id });
    expect((await fix("23:00")).status).toBe(201);
    expect((await entries({ user_id: designer.id }))[0]).toMatchObject({ minutes: 60, end_time: "23:00" });
    expect((await fix("18:30")).status).toBe(201);
    expect(await entries({ user_id: designer.id })).toHaveLength(1);
  });

  it("cannot be sent back to someone without an account, and moves to the account once matched", async () => {
    await punches(listedNo, "2027-02-11", "09:30", "23:59");
    await requestPunchOvertime();
    const waiting = (await entries({ number: listedNo })).find((e) => e.status === "PENDING")!;
    expect((await decide(pm, { ids: [waiting.id], status: "REJECTED", reason: "Which work?", send_back: true })).status).toBe(400);
    const person = await makeUser("PRODUCTION");
    expect((await as(ccm).put("/api/attendance/machine/setup/links").send({ links: [{ number: listedNo, user_id: person.id }] })).status).toBe(200);
    expect(await entries({ number: listedNo })).toEqual([]);
    expect(await entries({ user_id: person.id })).toMatchObject([{ status: "APPROVED", minutes: 360, number: null }]);
    await requestPunchOvertime();
    expect((await entries({ user_id: person.id })).map((e) => e.status)).toEqual(["PENDING", "APPROVED"]);
  });
});

describe("alerts", () => {
  it("tell the employee the next morning of a missing time out and the sixth late, once", async () => {
    await punches(dNo, "2027-02-15", "09:30");
    // Lates count from the 21st; the 15th is the sixth here, and the third was free.
    for (const d of ["2027-02-08", "2027-02-09", "2027-02-10", "2027-02-11", "2027-02-12", "2027-02-15"]) await punches(cNo, d, "10:00", "18:30");
    vi.setSystemTime(at("2027-02-16", "07:50"));
    await attendanceRound();
    expect(await told(designer, "No punch out")).toHaveLength(0);
    vi.setSystemTime(at("2027-02-16", "08:15"));
    await attendanceRound();
    await attendanceRound();
    expect(await told(designer, "No punch out")).toMatchObject([{ link: "my-attendance/2027-02-15" }]);
    expect(await told(csm, "Late too often this month")).toMatchObject([{ link: "my-attendance/2027-02-15", body: expect.stringMatching(/your 6th day.*absent/) }]);
    expect(await told(ccm, "Late too often this month")).toMatchObject([{ link: `attendance/u${csm.id}/2027-02-15` }]);
  });

  it("give the office the morning's numbers at 10:30, and not on a Sunday", async () => {
    await punches(dNo, "2027-02-16", "10:00");
    const title = "Attendance this morning";
    vi.setSystemTime(at("2027-02-16", "10:20"));
    await prisma.bioMachine.update({ where: { id: machine }, data: { last_seen: new Date() } });
    await attendanceRound();
    expect(await told(boss, title)).toHaveLength(0);
    vi.setSystemTime(at("2027-02-16", "10:31"));
    await attendanceRound();
    await attendanceRound();
    for (const u of [boss, ccm]) expect(await told(u, title)).toMatchObject([{ body: expect.stringMatching(/^\d+ present, \d+ of them late\. \d+ on leave\. \d+ not in yet\.$/) }]);
    expect(await told(pm, title)).toHaveLength(0);
    vi.setSystemTime(at("2027-02-21", "10:31"));
    await attendanceRound();
    expect(await told(boss, title)).toHaveLength(1);
  });

  it("say once that a machine is silent, and again the next time", async () => {
    const title = `${name} sends nothing`;
    const seen = (time: string) => prisma.bioMachine.update({ where: { id: machine }, data: { last_seen: at("2027-02-17", time) } });
    const roundAt = async (time: string) => { vi.setSystemTime(at("2027-02-17", time)); await attendanceRound(); return (await told(ccm, title)).length; };
    await seen("11:00");
    expect(await roundAt("11:29")).toBe(0);
    expect(await roundAt("11:31")).toBe(1);
    expect(await roundAt("11:46")).toBe(1);
    await seen("12:00");
    expect(await roundAt("12:31")).toBe(2);
    // Nobody is there after office hours.
    await seen("18:40");
    expect(await roundAt("19:11")).toBe(2);
  });
});
