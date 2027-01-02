import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as xlsx from "xlsx";
import { attendanceRound, remindToShare } from "../../src/services/attendance-alerts";
import { setSetting } from "../../src/utils/app-settings";
import { DEFAULT_TIMING } from "../../src/utils/attendance-timing";
import { as, makeUser, prisma, uniq } from "./helpers";

/** Timing by role, late days, permissions, groups, the five-block report and its reminders (owner, 2027-01-02). */

type U = Awaited<ReturnType<typeof makeUser>>;
type Role = Parameters<typeof makeUser>[0];
let boss: U, ccm: U, viewer: U, designer: U, csm: U, accounts: U, paster: U;
let machine: number;
let n = 0;
const at = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`);
const number = () => `66${++n}${Date.now() % 10_000}`;
const numberOf = new Map<number, string>();
const punches = (who: U | string, day: string, ...times: string[]) =>
  prisma.bioPunch.createMany({ data: times.map((t) => ({ machine_id: machine, number: typeof who === "string" ? who : numberOf.get(who.id)!, at: at(day, t), day: new Date(day), received_at: at(day, t) })) });
const linked = async (role: Role) => {
  const u = await makeUser(role);
  await prisma.user.update({ where: { id: u.id }, data: { created_at: new Date("2026-06-01") } });
  numberOf.set(u.id, number());
  await prisma.bioPerson.create({ data: { number: numberOf.get(u.id)!, name: u.name, user_id: u.id } });
  return u;
};
const daysOf = async (u: U, month = "2027-01") => Object.fromEntries((await as(boss).get(`/api/attendance/days?month=${month}&user_id=${u.id}`)).body.days.map((d: any) => [d.day, d]));
const ask = (u: U, body: object) => as(u).post("/api/attendance-requests").send({ reason: "Bank work", ...body });
const decide = (u: U, id: number, how: "approve" | "reject" | "cancel", body: object = {}) => as(u).post(`/api/attendance-requests/${id}/${how}`).send(body);
const daily = async (date: string, u = ccm) => (await as(u).get(`/api/attendance/daily?date=${date}`)).body;
const told = (u: U, title: string) => prisma.notification.findMany({ where: { user_id: u.id, title } });
const file = async (path: string, u = ccm) => {
  const res = await as(u).get(path).buffer(true).parse((r, done) => {
    const parts: Buffer[] = [];
    r.on("data", (c: Buffer) => parts.push(c));
    r.on("end", () => done(null, Buffer.concat(parts)));
  });
  return { res, rows: res.status === 200 ? xlsx.utils.sheet_to_json<any[]>(Object.values(xlsx.read(res.body, { type: "buffer" }).Sheets)[0]!, { header: 1 }) : [] };
};

/** Monday to Saturday. The 10th is a Sunday. */
const WEEK = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09"];
const TODAY = "2027-01-12";

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // Not the same minute as in another file: names are made from the time.
  vi.setSystemTime(at(TODAY, "14:13"));
  await setSetting("attendance_timing", DEFAULT_TIMING, null);
  // Left by another file, either would change the days here.
  await prisma.payrollMonth.deleteMany({ where: { month: new Date("2027-01-01") } });
  await prisma.publicHoliday.deleteMany({ where: { day: { gte: new Date("2026-12-21"), lt: new Date("2027-02-21") } } });
  [boss, ccm, viewer] = [await makeUser("ADMIN"), await makeUser("COST_CONTROL_MANAGER"), await makeUser("OPERATIONS_HEAD")];
  machine = (await prisma.bioMachine.create({ data: { cloud_id: uniq("K").toUpperCase(), name: uniq("Door"), last_seen: new Date() } })).id;
  [designer, csm, accounts, paster] = [await linked("DESIGNER"), await linked("CSM"), await linked("ACCOUNTS"), await linked("PASTER")];
});
afterAll(async () => {
  vi.useRealTimers();
  await setSetting("attendance_timing", DEFAULT_TIMING, null);
  await prisma.bioPunch.deleteMany({ where: { machine_id: machine } });
  await prisma.bioMachine.delete({ where: { id: machine } });
  await prisma.attendanceShare.deleteMany();
});

describe("late days", () => {
  it("are free three times and the sixth is absent, for office staff and CSMs", async () => {
    for (const u of [designer, csm]) {
      for (const d of WEEK) await punches(u, d, "09:31", "19:00");
      const days = await daysOf(u);
      expect(WEEK.map((d) => days[d].status)).toEqual(["PRESENT", "PRESENT", "PRESENT", "PRESENT", "PRESENT", "ABSENT"]);
      expect(days[WEEK[5]!]).toMatchObject({ cut: "LATES", late_no: 6, in_at: at(WEEK[5]!, "09:31").toISOString() });
      // The same when only that day is looked at.
      expect((await daily(WEEK[5]!)).rows.find((r: any) => r.user_id === u.id)).toMatchObject({ status: "ABSENT", cut: "LATES", blocks: ["ABSENT", "LATE"] });
    }
  });

  it("are not counted on a day with an approved visit", async () => {
    const visit = await prisma.csmDayRequest.create({ data: { user_id: csm.id, kind: "VISIT", day: new Date(WEEK[0]!), reason: "Site check", client_name: "Test client", area: "Ameerpet", status: "APPROVED" } });
    expect((await daysOf(csm))[WEEK[5]!]).toMatchObject({ status: "PRESENT", late_no: 5 });
    await prisma.csmDayRequest.delete({ where: { id: visit.id } });
  });

  it("go by the old times before 2 January and by the new count in that whole month", async () => {
    const u = await linked("DESIGNER");
    await punches(u, "2026-12-28", "09:45", "18:15");
    for (const d of ["2026-12-29", "2026-12-30", "2026-12-31"]) await punches(u, d, "09:46", "18:30");
    for (const d of WEEK.slice(0, 3)) await punches(u, d, "09:31", "19:00");
    const days = await daysOf(u);
    expect(days["2026-12-28"]).toMatchObject({ status: "PRESENT", late: false, early: false });
    // The third of them would have been a half day.
    expect(days["2026-12-31"]).toMatchObject({ status: "PRESENT", late: true, late_no: 3 });
    expect(days[WEEK[2]!]).toMatchObject({ status: "ABSENT", late_no: 6 });
  });
});

describe("the timing", () => {
  it("is by role, and only shown for field staff", async () => {
    await punches(accounts, WEEK[0]!, "10:00", "20:00");
    await punches(accounts, WEEK[1]!, "10:01", "19:59");
    await punches(paster, WEEK[0]!, "10:00", "19:00");
    for (const d of WEEK.slice(1)) await punches(paster, d, "10:01", "19:00");
    const a = await daysOf(accounts);
    expect([a[WEEK[0]!], a[WEEK[1]!]]).toMatchObject([{ late: false, early: false }, { late: true, early: true, late_no: 1 }]);
    await punches(paster, "2027-01-11", "10:30", "19:00");
    const p = await daysOf(paster);
    expect(p[WEEK[0]!]).toMatchObject({ status: "PRESENT", late: false });
    expect(p["2027-01-11"]).toMatchObject({ status: "PRESENT", late: true, late_no: null, cut: null });
  });

  it("is a person's own where the Admin gave one", async () => {
    const u = await linked("DESIGNER");
    await punches(u, WEEK[0]!, "11:00", "20:00");
    expect((await daysOf(u))[WEEK[0]!]).toMatchObject({ late: true });
    const put = (who: U, timing: object | null, from = "2027-01-02") => as(who).put(`/api/attendance/timing/people/${u.id}`).send({ timing, from });
    for (const who of [ccm, viewer, designer]) expect((await put(who, { in: "11:00", out: "20:00" })).status, who.role).toBe(403);
    for (const wrong of [{ in: "11:00" }, { in: "20:00", out: "11:00" }, { in: "14:00", out: "23:00" }]) expect((await put(boss, wrong)).status).toBe(400);
    const saved = await put(boss, { in: "11:00", out: "20:00" });
    expect(saved.body.people.find((p: any) => p.id === u.id)).toMatchObject({ now: { in: "11:00", out: "20:00" }, since: "2027-01-02", coming: [] });
    expect((await daysOf(u))[WEEK[0]!]).toMatchObject({ late: false, early: false });
    expect((await as(u).get("/api/attendance-requests/mine?month=2027-01")).body.timing).toEqual({ in: "11:00", out: "20:00" });
    expect((await put(boss, null)).status).toBe(200);
    expect((await daysOf(u))[WEEK[0]!]).toMatchObject({ late: true });
  });

  it("of a person counts from the day the Admin picks, and leaves the days before it, also when it is taken away", async () => {
    const u = await linked("DESIGNER");
    for (const d of WEEK) await punches(u, d, "09:30", "19:10");
    const put = (timing: object | null, from?: string) => as(boss).put(`/api/attendance/timing/people/${u.id}`).send({ timing, from });
    const ofMe = async () => (await as(boss).get("/api/attendance/timing")).body.people.find((p: any) => p.id === u.id);
    const early = async () => { const d = await daysOf(u); return WEEK.map((x) => d[x].early); };
    const own = { in: "10:00", out: "20:00" };
    // From today, when no day is picked: what was counted stays.
    expect((await put(own)).status).toBe(200);
    expect(await early()).toEqual([false, false, false, false, false, false]);
    expect(await ofMe()).toMatchObject({ now: own, since: TODAY });
    expect((await put(own, WEEK[3])).status).toBe(200);
    expect(await early()).toEqual([false, false, false, true, true, true]);
    // Taken away from the last day on: the two before keep it.
    expect((await put(null, WEEK[5])).status).toBe(200);
    expect(await early()).toEqual([false, false, false, true, true, false]);
    expect(await ofMe()).toBeUndefined();
    // One for a day to come is shown, and replaced by an earlier change.
    expect((await put(own, "2027-01-18")).body.people.find((p: any) => p.id === u.id)).toMatchObject({ now: null, coming: [{ from: "2027-01-18", timing: own }] });
    expect((await put({ in: "11:00", out: "20:00" })).status).toBe(200);
    expect(await ofMe()).toMatchObject({ now: { in: "11:00", out: "20:00" }, since: TODAY, coming: [] });
    for (const wrong of ["2027-01-01", "2027-02-31", "soon"]) expect((await put(own, wrong)).status, wrong).toBe(400);
    const log = await prisma.auditLog.findFirst({ where: { table_name: "PersonTiming" }, orderBy: { id: "desc" } });
    expect(log).toMatchObject({ action: "DELETE", changed_by: boss.id });
  });

  it("of a person never changes a month whose payroll is approved", async () => {
    const root = await makeUser("ADMIN", { is_super_admin: true });
    const u = await linked("DESIGNER");
    for (const d of WEEK) await punches(u, d, "09:30", "19:10");
    const was = await daysOf(u);
    const paid = { month: new Date("2027-01-01") };
    await prisma.payrollMonth.create({ data: { ...paid, status: "APPROVED" } });
    const inSettings = (from?: string) => as(boss).put(`/api/attendance/timing/people/${u.id}`).send({ timing: { in: "10:00", out: "20:00" }, from });
    const inForm = (more: object) => as(root).put(`/api/users/${u.id}`).send({ name: u.name, username: u.username, role: "DESIGNER", phone: `8${String(Date.now()).slice(-9)}`, email: `${u.username.toLowerCase()}@example.com`, ...more });
    for (const from of [undefined, WEEK[0]]) {
      expect((await inSettings(from)).status).toBe(409);
      const refused = await inForm({ shift_in: "10:00", shift_out: "20:00", shift_from: from });
      expect([refused.status, refused.body.message]).toEqual([409, expect.stringContaining("approved")]);
    }
    expect(await prisma.personTiming.count({ where: { user_id: u.id } })).toBe(0);
    // Everything else about the person can still be saved, also with the timing as it is.
    expect((await inForm({ shift_in: "", shift_out: "" })).status).toBe(200);
    // The month after is open.
    expect((await inSettings("2027-01-21")).status).toBe(200);
    expect((await daysOf(u))[WEEK[5]!]).toEqual(was[WEEK[5]!]);
    await prisma.payrollMonth.delete({ where: paid });
  });

  it("of a role is changed by the Admin, from a day on", async () => {
    const now = (await as(ccm).get("/api/attendance/timing")).body.now;
    expect(now).toMatchObject({ CSM: { in: "09:30", out: "19:00" }, ACCOUNTS: { in: "10:00", out: "20:00" }, OFFICE: { in: "09:30", out: "19:00" }, FIELD: { in: "10:00", out: "21:00" } });
    const next = { ...now, from: WEEK[3], OFFICE: { in: "09:45", out: "19:00" } };
    expect((await as(ccm).put("/api/attendance/timing").send(next)).status).toBe(403);
    expect((await as(boss).put("/api/attendance/timing").send({ ...next, from: "2027-01-01" })).status).toBe(400);
    expect((await as(boss).put("/api/attendance/timing").send({ ...next, from: "2027-02-31" })).status).toBe(400);
    expect((await as(boss).put("/api/attendance/timing").send({ ...next, CSM: { in: "19:00", out: "09:30" } })).status).toBe(400);
    expect((await as(boss).put("/api/attendance/timing").send(next)).status).toBe(200);
    const days = await daysOf(designer);
    expect(WEEK.map((d) => days[d].late)).toEqual([true, true, true, false, false, false]);
    expect((await daysOf(csm))[WEEK[5]!].late).toBe(true);
    // A month whose payroll is approved keeps its days.
    const paid = { month: new Date("2027-01-01") };
    await prisma.payrollMonth.create({ data: { ...paid, status: "APPROVED" } });
    expect((await as(boss).put("/api/attendance/timing").send({ ...next, from: TODAY })).status).toBe(409);
    await prisma.payrollMonth.delete({ where: paid });
    // The refused one is saved nowhere, and two at once are both kept in turn.
    expect((await as(boss).get("/api/attendance/timing")).body.now.from).toBe(WEEK[3]);
    const both = await Promise.all(["2027-01-25", "2027-01-26"].map((from) => as(boss).put("/api/attendance/timing").send({ ...next, from })));
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    const kept = (await prisma.appSetting.findUniqueOrThrow({ where: { key: "attendance_timing" } })).value as { from: string }[];
    expect(kept.map((t) => t.from).slice(0, 2)).toEqual(["2027-01-02", WEEK[3]]);
    await setSetting("attendance_timing", DEFAULT_TIMING, null);
  });

  it("is in the form of a user as well", async () => {
    const root = await makeUser("ADMIN", { is_super_admin: true });
    const u = await linked("DESIGNER");
    const save = (timing: object) => as(root).put(`/api/users/${u.id}`).send({ name: u.name, username: u.username, role: "DESIGNER", phone: `9${String(Date.now()).slice(-9)}`, email: `${u.username.toLowerCase()}@example.com`, ...timing });
    expect((await save({ shift_in: "08:00", shift_out: null })).status).toBe(400);
    expect((await save({ shift_in: "08:00", shift_out: "17:00" })).status).toBe(200);
    const kept = async () => { const { shift_in, shift_out } = (await as(root).get("/api/users")).body.users.find((x: any) => x.id === u.id); return { shift_in, shift_out }; };
    expect((await save({ shift_in: "08:00", shift_out: "17:00", shift_from: "2027-02-31" })).status).toBe(400);
    expect((await save({})).status).toBe(200);
    expect(await kept()).toEqual({ shift_in: "08:00", shift_out: "17:00" });
    expect((await save({ shift_in: "", shift_out: "" })).status).toBe(200);
    expect(await kept()).toEqual({ shift_in: null, shift_out: null });
  });
});

describe("permission to come late or leave early", () => {
  it("takes the day out of the count, and names who gave it", async () => {
    const made = await ask(designer, { kind: "LATE", day: WEEK[1] });
    expect(made.body.request).toMatchObject({ kind: "LATE", status: "PENDING" });
    expect((await daysOf(designer))[WEEK[1]!]).toMatchObject({ late_permit: "ASKED", asked: false, late_no: 2 });
    expect((await ask(designer, { kind: "LATE", day: WEEK[1] })).status).toBe(409);
    expect((await decide(ccm, made.body.request.id, "approve")).status).toBe(403);
    const done = await decide(boss, made.body.request.id, "approve");
    expect(done.body.request).toMatchObject({ status: "APPROVED", decider: { name: boss.name } });
    const days = await daysOf(designer);
    expect(days[WEEK[1]!]).toMatchObject({ status: "PRESENT", late: true, late_permit: "GIVEN", late_no: null });
    expect(days[WEEK[5]!]).toMatchObject({ status: "PRESENT", late_no: 5 });
    const total = (await as(boss).get("/api/attendance/report?month=2027-01")).body.totals.find((t: any) => t.user_id === designer.id);
    expect(total.lates).toBe(5);
  });

  it("is for a day that is late or early, for a coming one, and not for field staff or a day off", async () => {
    await punches(csm, "2027-01-11", "09:30", "18:00");
    expect((await ask(csm, { kind: "LATE", day: "2027-01-11" })).status).toBe(409);
    expect((await ask(csm, { kind: "EARLY", day: "2027-01-11" })).status).toBe(201);
    expect((await ask(csm, { kind: "LATE", day: "2027-01-17" })).status).toBe(400);
    expect((await ask(paster, { kind: "LATE", day: "2027-01-14" })).status).toBe(400);
    expect((await ask(csm, { kind: "LATE", day: "2027-01-14", reason: "" })).status).toBe(400);
    // A coming day, which the person may still take back.
    const made = (await ask(csm, { kind: "LATE", day: "2027-01-14" })).body.request;
    await decide(boss, made.id, "approve");
    expect((await as(csm).get("/api/attendance-requests/mine?month=2027-01")).body.requests.map((r: any) => r.id)).toContain(made.id);
    expect((await decide(csm, made.id, "cancel")).status).toBe(200);
    // Today, before the first punch.
    const today = await ask(csm, { kind: "LATE", day: TODAY });
    expect(today.status).toBe(201);
    await decide(boss, today.body.request.id, "reject", { note: "No" });
  });
});

describe("a half day", () => {
  it("is still shown as late, and as permitted, and is not one of the month's lates", async () => {
    const u = await linked("DESIGNER");
    await punches(u, WEEK[0]!, "11:00", "15:50");
    await punches(u, WEEK[1]!, "09:30", "15:00");
    await punches(u, WEEK[2]!, "09:45", "19:00");
    const row = async (d: string) => (await daily(d)).rows.find((r: any) => r.user_id === u.id);
    expect(await row(WEEK[0]!)).toMatchObject({ status: "HALF_DAY", cut: "SHORT", late: true, late_no: null, blocks: ["PRESENT", "LATE"] });
    const lates = async () => (await as(boss).get("/api/attendance/report?month=2027-01")).body.totals.find((t: any) => t.user_id === u.id).lates;
    expect(await lates()).toBe(1);
    for (const [kind, day] of [["LATE", WEEK[0]], ["EARLY", WEEK[1]]]) {
      const made = await ask(u, { kind, day });
      expect(made.status).toBe(201);
      await decide(boss, made.body.request.id, "approve");
    }
    expect(await row(WEEK[0]!)).toMatchObject({ status: "HALF_DAY", days: 0.5, late: true, late_permit: "GIVEN" });
    expect(await row(WEEK[1]!)).toMatchObject({ status: "HALF_DAY", cut: "LEFT_EARLY", early: true, early_permit: "GIVEN" });
    expect(await lates()).toBe(1);
    const said = async (day: string) => (await file(`/api/attendance/daily/blocks/excel?date=${day}`)).rows.find((r) => r[1] === u.name)![6];
    expect(await said(WEEK[0]!)).toBe("Late, permitted, Left early");
    expect(await said(WEEK[1]!)).toBe("Left early, permitted, Left before 4 pm");
  });

  it("is what a phone login without a logout leaves, also after a punch, for the office and CSMs", async () => {
    for (const role of ["DESIGNER", "CSM"] as const) {
      const u = await linked(role);
      await punches(u, WEEK[3]!, "09:50");
      await prisma.attendance.create({ data: { user_id: u.id, kind: "DUTY", day: new Date(WEEK[3]!), status: "NO_LOGOUT", in_at: at(WEEK[3]!, "10:10"), in_lat: 17.9, in_lng: 79.5 } });
      expect((await daily(WEEK[3]!)).rows.find((r: any) => r.user_id === u.id)).toMatchObject({ status: "HALF_DAY", cut: "ONE_PUNCH", out_at: null, blocks: expect.arrayContaining(["PRESENT", "NO_OUT"]) });
      expect((await as(ccm).get("/api/attendance/to-fix")).body.days.filter((d: any) => d.user_id === u.id).map((d: any) => d.day.cut)).toEqual(["ONE_PUNCH"]);
    }
  });
});

it("leaves the late starts of field staff out of the register's total", async () => {
  // Late on five days of that week, which is only shown.
  expect(Object.values(await daysOf(paster)).filter((d: any) => d.late).length).toBeGreaterThan(4);
  const total = (await as(boss).get("/api/attendance/report?month=2027-01")).body.totals.find((t: any) => t.user_id === paster.id);
  expect(total.lates).toBe(0);
});

describe("a first punch at 4 pm or later", () => {
  it("is a logout without a login: a half day until it is corrected", async () => {
    const u = await linked("DESIGNER");
    await punches(u, WEEK[2]!, "18:30");
    expect((await daysOf(u))[WEEK[2]!]).toMatchObject({ status: "HALF_DAY", cut: "NO_IN", in_at: null, out_at: at(WEEK[2]!, "18:30").toISOString() });
    const fixes = async () => (await as(ccm).get("/api/attendance/to-fix")).body.days.filter((d: any) => d.user_id === u.id).map((d: any) => d.day.cut);
    expect(await fixes()).toEqual(["NO_IN"]);
    const report = (await as(boss).get("/api/attendance/report?month=2027-01")).body.rows.filter((r: any) => r.user_id === u.id);
    expect(report).toHaveLength(1);
    const made = await ask(u, { kind: "TIMES", day: WEEK[2], in_time: "09:30" });
    expect(made.body.request.out_at).toBe(at(WEEK[2]!, "18:30").toISOString());
    await decide(boss, made.body.request.id, "approve");
    expect((await daysOf(u))[WEEK[2]!]).toMatchObject({ status: "PRESENT", corrected: "TIMES", corrected_by: boss.name });
    expect(await fixes()).toEqual([]);
  });

  it("stays overtime for real night work, and tells the employee otherwise", async () => {
    const u = await linked("DESIGNER");
    await punches(u, "2027-01-08", "20:00", "23:30");
    await punches(u, "2027-01-11", "17:45");
    expect((await daysOf(u))["2027-01-08"]).toMatchObject({ status: "OVERTIME", cut: null });
    vi.setSystemTime(at(TODAY, "08:20"));
    await attendanceRound();
    expect(await told(u, "No punch in")).toMatchObject([{ link: "my-attendance/2027-01-11", body: expect.stringContaining("half day") }]);
    vi.setSystemTime(at(TODAY, "14:13"));
  });
});

describe("the daily report", () => {
  const DAY = "2027-01-11";
  let driver: U, listed: string;
  beforeAll(async () => {
    driver = await linked("DRIVER");
    listed = `Listed ${uniq("L")}`;
    const own = number();
    await prisma.bioPerson.create({ data: { number: own, name: listed, designation: "Welder" } });
    await punches(own, DAY, "09:30", "19:00");
    await punches(driver, DAY, "09:00");
    await punches(accounts, DAY, "17:00");
  });

  it("puts everyone in a group, and in the blocks they belong to", async () => {
    const { rows, no_out } = await daily(DAY);
    const of = (is: (r: any) => boolean) => { const r = rows.find(is); return r && [r.group, r.blocks]; };
    expect(of((r) => r.user_id === driver.id)).toEqual(["DRIVER", ["PRESENT", "NO_OUT"]]);
    expect(of((r) => r.user_id === accounts.id)).toEqual(["ACCOUNTS", ["PRESENT", "NO_IN"]]);
    expect(of((r) => r.user_id === csm.id)).toEqual(["CSM", ["PRESENT"]]);
    expect(of((r) => r.user_id === paster.id)).toEqual(["PASTER", ["PRESENT", "LATE"]]);
    expect(of((r) => r.user_id === designer.id)).toEqual(["OFFICE", ["ABSENT"]]);
    expect(of((r) => r.name === listed)).toEqual(["NO_LOGIN", ["PRESENT"]]);
    expect(no_out.day).toBe(DAY);
    // This morning's report has those who never left the working day before.
    const now = await daily(TODAY);
    expect(now.no_out).toMatchObject({ day: DAY });
    expect(now.no_out.rows.map((r: any) => r.user_id)).toContain(driver.id);
  });

  it("is an Excel file with five blocks, of one group or everyone", async () => {
    const all = await file(`/api/attendance/daily/blocks/excel?date=${DAY}`);
    const heads = all.rows.map((r) => String(r[1] ?? "")).filter((t) => /^(Present|Absent|Late|Login Missing|Logout Missing) \(\d+\)$/.test(t));
    expect(heads.map((t) => t.replace(/ \(.*/, ""))).toEqual(["Present", "Absent", "Late", "Login Missing", "Logout Missing"]);
    const one = await file(`/api/attendance/daily/blocks/excel?date=${DAY}&group=DRIVER`);
    expect(one.res.headers["content-disposition"]).toContain("Drivers");
    const names = one.rows.map((r) => r[1]);
    expect(names.filter((x) => x === driver.name)).toHaveLength(2);
    expect(names).not.toContain(csm.name);
    expect((await file(`/api/attendance/daily/blocks/excel?date=${DAY}&group=NOBODY`)).res.status).toBe(400);
    expect((await as(designer).get(`/api/attendance/daily/blocks/excel?date=${DAY}`)).status).toBe(403);
  });
});

describe("sharing the day's report", () => {
  const first = "Share today's attendance";
  const second = "Today's attendance is still not shared";
  const roundAt = (day: string, time: string) => remindToShare(at(day, time));

  it("is reminded of at 11:00 and 11:45, once each, and not after it is shared", async () => {
    expect(await roundAt("2027-01-12", "10:59")).toBe(false);
    expect(await roundAt("2027-01-12", "11:00")).toBe(true);
    expect(await roundAt("2027-01-12", "11:01")).toBe(false);
    expect(await roundAt("2027-01-12", "11:45")).toBe(true);
    expect(await roundAt("2027-01-12", "11:46")).toBe(false);
    expect(await told(ccm, first)).toMatchObject([{ link: "attendance/today/2027-01-12" }]);
    expect(await told(ccm, second)).toHaveLength(1);
    expect(await told(boss, first)).toHaveLength(0);
    // The next day it is shared between the two.
    vi.setSystemTime(at("2027-01-13", "11:10"));
    expect(await roundAt("2027-01-13", "11:10")).toBe(true);
    for (const u of [designer, viewer]) expect((await as(u).post("/api/attendance/daily/shared").send({ day: "2027-01-13" })).status).toBe(403);
    expect((await as(ccm).post("/api/attendance/daily/shared").send({ day: "2027-01-14" })).status).toBe(400);
    expect((await as(ccm).post("/api/attendance/daily/shared").send({ day: "2027-01-13" })).status).toBe(200);
    expect((await as(boss).post("/api/attendance/daily/shared").send({ day: "2027-01-13" })).status).toBe(200);
    expect((await daily("2027-01-13")).shared).toMatchObject({ by: ccm.name });
    expect(await roundAt("2027-01-13", "11:45")).toBe(false);
  });

  it("is not reminded of on a day off, or once the morning is over", async () => {
    expect(await roundAt("2027-01-17", "11:00")).toBe(false);
    expect(await roundAt("2027-01-14", "13:00")).toBe(false);
    await prisma.publicHoliday.create({ data: { day: new Date("2027-01-15"), name: "Test holiday" } });
    expect(await roundAt("2027-01-15", "11:00")).toBe(false);
    await prisma.publicHoliday.delete({ where: { day: new Date("2027-01-15") } });
  });
});
