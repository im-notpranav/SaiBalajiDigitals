import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { as, makeUser, prisma, uniq } from "./helpers";

/** Corrections of a day and leave of office staff, which only the Admin approves (owner, 2027-01-01). */

type U = Awaited<ReturnType<typeof makeUser>>;
let boss: U, boss2: U, ccm: U, manager: U, designer: U, csm: U, paster: U;
let machine: number;
let n = 0;
const at = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`);
const number = () => `77${++n}${Date.now() % 10_000}`;
const punches = (who: string, day: string, ...times: string[]) =>
  prisma.bioPunch.createMany({ data: times.map((t) => ({ machine_id: machine, number: who, at: at(day, t), day: new Date(day), received_at: at(day, t) })) });
const linked = async (role: Parameters<typeof makeUser>[0]) => {
  const u = await makeUser(role);
  await prisma.user.update({ where: { id: u.id }, data: { created_at: new Date("2026-06-01") } });
  const own = number();
  await prisma.bioPerson.create({ data: { number: own, name: u.name, user_id: u.id } });
  return [u, own] as const;
};
const daysOf = async (who: string) => Object.fromEntries((await as(boss).get(`/api/attendance/days?month=2027-01&${who}`)).body.days.map((d: any) => [d.day, d]));
const ask = (u: U, body: object) => as(u).post("/api/attendance-requests").send({ reason: "Forgot to punch", ...body });
const decide = (u: U, id: number, how: "approve" | "reject" | "cancel", body: object = {}) => as(u).post(`/api/attendance-requests/${id}/${how}`).send(body);
const told = (u: U, link: string) => prisma.notification.count({ where: { user_id: u.id, link } });

let dNo: string, cNo: string, listedNo: string;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // Not the same minute as in another file: names are made from the time.
  vi.setSystemTime(at("2027-01-12", "14:07"));
  [boss, boss2, ccm, manager] = [await makeUser("ADMIN"), await makeUser("ADMIN"), await makeUser("COST_CONTROL_MANAGER"), await makeUser("OPERATION_MANAGER")];
  paster = await makeUser("PASTER");
  machine = (await prisma.bioMachine.create({ data: { cloud_id: uniq("M").toUpperCase(), name: uniq("Door") } })).id;
  [designer, dNo] = await linked("DESIGNER");
  [csm, cNo] = await linked("CSM");
  listedNo = number();
  await prisma.bioPerson.create({ data: { number: listedNo, name: `Listed ${uniq("L")}`, designation: "Welder" } });
  // One punch on the 4th, nothing on the 5th, late on the 6th to the 8th.
  await punches(dNo, "2027-01-04", "09:30");
  for (const d of ["2027-01-06", "2027-01-07", "2027-01-08"]) for (const who of [dNo, cNo]) await punches(who, d, "10:00", "18:30");
  await punches(listedNo, "2027-01-04", "18:30");
  await punches(listedNo, "2027-01-06", "09:30", "18:30");
});
afterAll(async () => {
  vi.useRealTimers();
  await prisma.bioPunch.deleteMany({ where: { machine_id: machine } });
  await prisma.bioMachine.delete({ where: { id: machine } });
});

describe("right times", () => {
  it("count once the Admin approves them, and the punch is kept", async () => {
    const made = await ask(designer, { kind: "TIMES", day: "2027-01-04", out_time: "18:30" });
    expect(made.status).toBe(201);
    const id = made.body.request.id;
    expect(made.body.request).toMatchObject({ status: "PENDING", mine: true, in_at: at("2027-01-04", "09:30").toISOString(), out_at: at("2027-01-04", "18:30").toISOString() });
    expect((await daysOf(`user_id=${designer.id}`))["2027-01-04"]).toMatchObject({ status: "HALF_DAY", asked: true, corrected: null });
    expect(await told(boss, `approvals/other/att-${id}`)).toBe(1);
    // Cost Control sees it with the day as it is, and cannot approve it.
    const row = (await as(ccm).get("/api/attendance-requests?view=waiting")).body.requests.find((r: any) => r.id === id);
    expect(row).toMatchObject({ name: designer.name, now: { status: "HALF_DAY", out_at: null } });
    for (const u of [ccm, manager, designer]) expect((await decide(u, id, "approve")).status).toBe(403);

    expect((await decide(boss, id, "approve")).status).toBe(200);
    expect((await decide(boss, id, "approve")).status).toBe(409);
    expect((await daysOf(`user_id=${designer.id}`))["2027-01-04"]).toMatchObject({ status: "PRESENT", days: 1, minutes: 540, source: "REQUEST", corrected: "TIMES", asked: false });
    expect(await told(designer, `my-attendance/${id}`)).toBe(1);
    expect(await prisma.bioPunch.count({ where: { number: dNo, day: new Date("2027-01-04") } })).toBe(1);

    // Undone by the Admin only; the day is then as the machine says.
    expect((await decide(designer, id, "cancel")).status).toBe(403);
    expect((await decide(boss, id, "cancel")).status).toBe(200);
    expect((await daysOf(`user_id=${designer.id}`))["2027-01-04"]).toMatchObject({ status: "HALF_DAY", cut: "ONE_PUNCH" });
  });

  it("are checked: both for an empty day, in order, not to come, once at a time, and only one's own", async () => {
    const t = (body: object, u = designer) => ask(u, { kind: "TIMES", day: "2027-01-05", ...body });
    expect((await t({})).status).toBe(400);
    expect((await t({ out_time: "18:30" })).status).toBe(400);
    expect((await t({ in_time: "09:30" })).status).toBe(400);
    expect((await t({ in_time: "09:30", out_time: "09:00" })).status).toBe(400); // Until 9 am next day: too long.
    expect((await t({ day: "2027-01-12", in_time: "09:30", out_time: "18:30" })).status).toBe(400);
    expect((await t({ day: "2027-01-13", in_time: "09:30", out_time: "18:30" })).status).toBe(400);
    expect((await t({ day: "2026-11-20", in_time: "09:30", out_time: "18:30" })).status).toBe(400);
    expect((await t({ in_time: "09:30", out_time: "18:30", reason: "x" })).status).toBe(400);
    expect((await t({ in_time: "09:30", out_time: "18:30", user_id: csm.id })).status).toBe(403);
    const first = await t({ in_time: "09:30", out_time: "18:30" });
    expect(first.status).toBe(201);
    expect((await t({ in_time: "09:40", out_time: "18:30" })).status).toBe(409);
    expect((await decide(csm, first.body.request.id, "cancel")).status).toBe(404);
    expect((await decide(designer, first.body.request.id, "cancel")).status).toBe(200);
  });

  it("the only punch becomes the time out when the time in was forgotten", async () => {
    const made = await ask(ccm, { kind: "TIMES", day: "2027-01-04", in_time: "09:30", number: listedNo });
    expect(made.body.request).toMatchObject({ number: listedNo, user_id: null, out_at: at("2027-01-04", "18:30").toISOString(), mine: false });
    await decide(boss, made.body.request.id, "approve");
    expect((await daysOf(`number=${listedNo}`))["2027-01-04"]).toMatchObject({ status: "PRESENT", corrected: "TIMES" });
    expect(await told(ccm, "attendance")).toBeGreaterThan(0);
  });

  it("entered by the Admin count at once, and the newest takes the place of the older", async () => {
    const first = await ask(boss, { kind: "TIMES", day: "2027-01-05", in_time: "09:30", out_time: "14:00", user_id: designer.id });
    expect(first.body.request.status).toBe("APPROVED");
    expect((await daysOf(`user_id=${designer.id}`))["2027-01-05"]).toMatchObject({ status: "HALF_DAY", cut: "SHORT" });
    await ask(boss, { kind: "TIMES", day: "2027-01-05", in_time: "09:30", out_time: "18:30", user_id: designer.id });
    expect((await daysOf(`user_id=${designer.id}`))["2027-01-05"]).toMatchObject({ status: "PRESENT" });
    expect((await prisma.attendanceRequest.findUniqueOrThrow({ where: { id: first.body.request.id } })).status).toBe("CANCELLED");
  });
});

describe("a full day after all", () => {
  it("excuses a CSM's third late, which still counts as one of the month's", async () => {
    const day = "2027-01-08";
    expect((await daysOf(`user_id=${csm.id}`))[day]).toMatchObject({ status: "ABSENT", cut: "LATES" });
    expect((await ask(csm, { kind: "FULL_DAY", day: "2027-01-06" })).status).toBe(409);
    const { body } = await ask(csm, { kind: "FULL_DAY", day });
    await decide(boss, body.request.id, "approve");
    expect((await daysOf(`user_id=${csm.id}`))[day]).toMatchObject({ status: "PRESENT", days: 1, cut: null, late: true, corrected: "FULL_DAY" });
    const people = (await as(boss).get("/api/csm-requests/attendance?month=2027-01")).body.people;
    expect(people.find((p: any) => p.user_id === csm.id)).toMatchObject({ present: 3, lates: 3 });
  });

  it("counts for a day without any punch", async () => {
    const { body } = await ask(csm, { kind: "FULL_DAY", day: "2027-01-07" }).then(async () => ask(designer, { kind: "FULL_DAY", day: "2027-01-08" }));
    await decide(boss, body.request.id, "approve");
    expect((await daysOf(`user_id=${designer.id}`))["2027-01-08"]).toMatchObject({ status: "PRESENT", days: 1 });
    await punches(cNo, "2027-01-11", "09:30", "18:30");
    const absent = (await ask(designer, { kind: "FULL_DAY", day: "2027-01-11" })).body.request;
    await decide(boss, absent.id, "approve");
    expect((await daysOf(`user_id=${designer.id}`))["2027-01-11"]).toMatchObject({ status: "PRESENT", days: 1, in_at: null, source: "REQUEST" });
  });
});

describe("leave of office staff", () => {
  it("is asked for in the app, decided by the Admin, and shows on the calendar", async () => {
    const made = await ask(designer, { kind: "LEAVE", day: "2027-01-14", to_day: "2027-01-15", reason: "Family function" });
    expect(made.status).toBe(201);
    expect((await ask(designer, { kind: "LEAVE", day: "2027-01-15" })).status).toBe(409);
    await decide(boss, made.body.request.id, "approve");
    vi.setSystemTime(at("2027-01-16", "14:00"));
    const mine = (await as(designer).get("/api/attendance-requests/mine?month=2027-01")).body;
    expect(mine.linked).toBe(true);
    expect(mine.days.filter((d: any) => d.status === "ON_LEAVE").map((d: any) => d.day)).toEqual(["2027-01-14", "2027-01-15"]);
    vi.setSystemTime(at("2027-01-12", "14:00"));
    // Not begun, so the person may still take it back.
    expect((await decide(designer, made.body.request.id, "cancel")).status).toBe(200);
  });

  it("is asked for by Cost Control for someone without an account, and not for field staff or CSMs", async () => {
    expect((await ask(ccm, { kind: "LEAVE", day: "2027-01-07", number: listedNo })).status).toBe(201);
    for (const user_id of [paster.id, csm.id]) expect((await ask(ccm, { kind: "LEAVE", day: "2027-01-14", user_id })).status).toBe(400);
    // Once the day is over their own Leave page is closed to it, so it is a correction like any other.
    const late = await ask(ccm, { kind: "LEAVE", day: "2027-01-05", user_id: csm.id });
    expect(late.body.request.status).toBe("PENDING");
    expect((await decide(ccm, late.body.request.id, "cancel")).status).toBe(200);
    expect((await ask(csm, { kind: "LEAVE", day: "2027-01-14" })).status).toBe(400);
  });
});

it("the To Fix list has days without a time out until they are asked about, and numbers nobody has", async () => {
  await punches(listedNo, "2027-01-11", "09:30");
  const stray = number();
  await punches(stray, "2027-01-11", "09:30");
  const list = async (u = ccm) => (await as(u).get("/api/attendance/to-fix")).body;
  const has = async () => (await list()).days.some((d: any) => d.key === listedNo && d.day.day === "2027-01-11");
  expect(await has()).toBe(true);
  expect((await list()).unknown.map((x: any) => x.number)).toContain(stray);
  const { body } = await ask(ccm, { kind: "TIMES", day: "2027-01-11", out_time: "18:30", number: listedNo });
  expect(await has()).toBe(false);
  await decide(boss, body.request.id, "reject", { note: "Not seen" });
  expect(await has()).toBe(true);
  expect((await as(designer).get("/api/attendance/to-fix")).status).toBe(403);
});

describe("around a request", () => {
  it("an Admin's own goes to another Admin", async () => {
    const { body } = await ask(boss, { kind: "LEAVE", day: "2027-01-18" });
    expect(body.request.status).toBe("PENDING");
    expect((await decide(boss, body.request.id, "approve")).status).toBe(403);
    expect((await decide(boss2, body.request.id, "approve")).status).toBe(200);
  });

  it("sent back, it is corrected and asked again", async () => {
    const { body } = await ask(designer, { kind: "TIMES", day: "2027-01-04", out_time: "19:30" });
    expect((await decide(boss, body.request.id, "reject", { note: "It was 6:30", send_back: true })).status).toBe(200);
    const back = (await as(designer).get("/api/my-requests/returns")).body.returns.find((r: any) => r.source === "attendance");
    expect(back.ask).toMatchObject({ kind: "TIMES", day: "2027-01-04", in_time: "09:30", out_time: "19:30" });
    const again = await ask(designer, { kind: "TIMES", day: "2027-01-04", out_time: "18:30", return_id: back.id });
    expect(again.status).toBe(201);
    expect((await as(designer).get("/api/my-requests/returns")).body.returns).toHaveLength(0);
    const log = (await as(designer).get("/api/my-requests")).body.rows.filter((r: any) => r.source === "attendance");
    expect(log.map((r: any) => r.status)).toEqual(expect.arrayContaining(["WAITING", "RETURNED"]));
  });

  it("waits on the Admin's pending tasks and dashboard", async () => {
    const kinds = JSON.stringify((await as(boss).get("/api/pending-tasks")).body);
    expect(kinds).toContain("attendance_requests");
  });
});
