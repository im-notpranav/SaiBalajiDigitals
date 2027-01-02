import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import app from "../../src/app";
import { as, makeUser, prisma, uniq } from "./helpers";

/** Punches from the BioMax machines, straight into the CRM (owner, 2026-12-31). */

vi.mock("../../src/utils/config", async (original) => ({ ...(await original<object>()), BIO_KEY: "test-bio-key" }));

type U = Awaited<ReturnType<typeof makeUser>>;
const DAY = "2027-03-02";
const A = "TESTMACHINEA";
const B = "TESTMACHINEB";
let admin: U, ccm: U, pm: U, csm: U, ops: U, staff: U, a: number, b: number;

const at = (time: string, day = DAY) => new Date(`${day}T${time}:00+05:30`).toISOString();
const punch = (cloud_id: string, number: string, time: string, over = {}) => ({ cloud_id, number, at: at(time), received_at: at(time), io_mode: "16777216", verify_mode: "1", ...over });
const send = (punches: object[], machines: object[] = [], key = "test-bio-key") => request(app).post("/api/bio/punches").set("x-bio-key", key).send({ machines, punches });
const day = async (u: U = ccm, date = DAY) => (await as(u).get(`/api/attendance/machine?date=${date}`)).body;
const link = (links: { number: string; user_id: number | null }[], u: U = ccm) => as(u).put("/api/attendance/machine/setup/links").send({ links });
const give = (number: string, user_id: number | null, u: U = ccm) => link([{ number, user_id }], u);
const list = (rows: object[], u: U = ccm) => as(u).post("/api/attendance/machine/setup/people").send({ rows });
const setup = async (u: U = ccm) => (await as(u).get("/api/attendance/machine/setup")).body;
const personOf = async (number: string) => (await setup()).people.find((p: any) => p.number === number);
const names = (body: any) => body.rows.map((r: any) => r.user?.name ?? r.listed?.name ?? r.number);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(at("20:00")));
  admin = await makeUser("ADMIN");
  ccm = await makeUser("COST_CONTROL_MANAGER");
  pm = await makeUser("OPERATION_MANAGER");
  csm = await makeUser("CSM");
  ops = await makeUser("OPERATIONS_HEAD");
  staff = await makeUser("DESIGNER");
  staff = await prisma.user.update({ where: { id: staff.id }, data: { username: `SBD${uniq("7").toUpperCase()}` } });
  await send([punch(A, "500", "09:00"), punch(A, "500", "18:30"), punch(B, "500", "10:00")], [{ cloud_id: A, last_seen: at("19:59") }]);
  a = (await prisma.bioMachine.findUniqueOrThrow({ where: { cloud_id: A } })).id;
  b = (await prisma.bioMachine.findUniqueOrThrow({ where: { cloud_id: B } })).id;
});
afterAll(() => void vi.useRealTimers());

describe("what the receiver sends", () => {
  it("is taken only with the key, and only when it is a list of punches", async () => {
    expect((await send([punch(A, "1", "09:00")], [], "wrong")).status).toBe(401);
    expect((await request(app).post("/api/bio/punches").send({ machines: [], punches: [] })).status).toBe(401);
    expect((await send([punch(A, "1", "09:00", { at: "yesterday" })])).status).toBe(400);
    expect(await prisma.bioPunch.count({ where: { number: "1" } })).toBe(0);
  });

  it("is saved once however often it comes, on the India-time day", async () => {
    const late = punch(A, "900", "23:59");
    expect((await send([late, late])).body).toEqual({ saved: 1 });
    expect((await send([late])).body).toEqual({ saved: 0 });
    const early = await send([punch(A, "900", "00:05", { at: at("00:05", "2027-03-01") })]);
    expect(early.body.saved).toBe(1);
    const days = await prisma.bioPunch.findMany({ where: { number: "900" }, orderBy: { at: "asc" }, select: { day: true } });
    expect(days.map((d) => d.day.toISOString().slice(0, 10))).toEqual(["2027-03-01", DAY]);
    await prisma.bioPunch.deleteMany({ where: { number: "900" } });
  });

  it("puts a machine on the list by itself, with when it was last heard of", async () => {
    const { machines } = await day();
    expect(machines.find((m: any) => m.id === a)).toMatchObject({ name: "Machine INEA", branch: null, last_seen: at("19:59"), clock_off: 0 });
  });

  it("shows a machine whose clock is wrong", async () => {
    await send([punch(B, "77", "11:00", { at: at("10:20"), received_at: at("19:00") })]);
    expect((await day()).machines.find((m: any) => m.id === b).clock_off).toBe(520);
    await prisma.bioPunch.deleteMany({ where: { number: "77" } });
  });
});

describe("whose number it is", () => {
  it("is the same person on every machine, also for punches from before", async () => {
    const before = await day();
    expect(before.rows).toHaveLength(1);
    expect(before.rows[0]).toMatchObject({ user: null, listed: null, number: "500", first_at: at("09:00"), last_at: at("18:30"), minutes: 570 });
    expect(before.rows[0].punches.map((p: any) => p.machine_id)).toEqual([a, b, a]);
    expect((await give("500", staff.id)).status).toBe(200);
    expect(names(await day())).toEqual([staff.name]);
  });

  it("does not take a second tap straight after the first for leaving", async () => {
    await send([punch(A, "600", "09:00"), punch(A, "600", "09:01")]);
    expect((await day()).rows.find((r: any) => r.number === "600")).toMatchObject({ last_at: null, minutes: null });
  });

  it("joins two numbers of one person", async () => {
    await give("600", staff.id);
    const { rows } = await day();
    expect(rows).toHaveLength(1);
    expect(rows[0].punches).toHaveLength(5);
  });

  it("can be changed and taken back, and the audit log has it", async () => {
    await give("600", csm.id, admin);
    expect((await give("600", null)).status).toBe(200);
    expect(await prisma.bioPerson.count({ where: { number: "600" } })).toBe(0);
    const log = await prisma.auditLog.findMany({ where: { table_name: "BioPerson", changed_by: { in: [admin.id, ccm.id] } }, orderBy: { id: "asc" } });
    expect(log.map((l) => [l.action, l.changed_by])).toEqual([["UPDATE", admin.id], ["DELETE", ccm.id]]);
  });

  it("refuses a number nobody knows, and someone who has left", async () => {
    const gone = await makeUser("PASTER", { is_active: false });
    expect((await give("12345", staff.id)).status).toBe(404);
    expect((await give("600", gone.id)).status).toBe(400);
  });
});

describe("the office's list of numbers and names", () => {
  let arun: U, bela: U;
  const person = async (name: string, code: string) => {
    const u = await makeUser("DESIGNER");
    return prisma.user.update({ where: { id: u.id }, data: { name, username: `SBD${code}` } });
  };
  beforeAll(async () => {
    arun = await person("Arun Testwala", "7105");
    bela = await person("Bela Samplekar", "7300");
  });

  it("offers a person only when code and name agree, and tells the other cases apart", async () => {
    const saved = await list([
      { number: "07105", name: "Testwala Arunn Md", designation: "Operator" },
      { number: "7204", name: "Samplekar Bela", designation: "CSM" },
      { number: "7300", name: "Chandni Mockeri", designation: "" },
      { number: "7401", name: "Dev Kumar", designation: null },
    ]);
    expect(saved.body).toEqual({ added: 4, changed: 0, unlinked: 0 });
    expect((await personOf("7105")).hint).toEqual({ kind: "same", user_id: arun.id });
    expect((await personOf("7204")).hint).toEqual({ kind: "name", user_id: bela.id });
    expect((await personOf("7300")).hint).toEqual({ kind: "clash", user_id: bela.id });
    expect((await personOf("7401")).hint).toBeNull();
    expect((await personOf("7105")).user).toBeNull();
  });

  it("shows someone without an account by the name in the list, on whichever machine", async () => {
    await send([punch(A, "7401", "09:10"), punch(B, "7401", "18:00")]);
    const row = (await day()).rows.find((r: any) => r.number === "7401");
    expect(row).toMatchObject({ user: null, listed: { name: "Dev Kumar", designation: null }, minutes: 530 });
    expect(await personOf("7401")).toMatchObject({ last_at: at("18:00"), last_machine_id: b });
  });

  it("links many at once, or none when one of them is wrong", async () => {
    expect((await link([{ number: "7105", user_id: arun.id }, { number: "99999", user_id: bela.id }])).status).toBe(404);
    expect((await personOf("7105")).user).toBeNull();
    expect((await link([{ number: "7105", user_id: arun.id }, { number: "7204", user_id: bela.id }])).status).toBe(200);
    expect((await personOf("7105")).user).toEqual({ id: arun.id, name: "Arun Testwala" });
    expect((await personOf("7300")).hint.kind).toBe("clash");
  });

  it("keeps a listed name when its account is taken away", async () => {
    await give("7204", null);
    expect(await personOf("7204")).toMatchObject({ name: "Samplekar Bela", user: null });
    await give("7204", bela.id);
  });

  it("keeps the links when it comes again, but not for a number that went to someone else", async () => {
    const again = await list([{ number: "7105", name: "Arun T Testwala", designation: "Operator" }, { number: "7204", name: "Farid Standin", designation: "CSM" }, { number: "7401", name: "Dev Kumar", designation: null }]);
    expect(again.body).toEqual({ added: 0, changed: 2, unlinked: 1 });
    expect((await personOf("7105")).user.id).toBe(arun.id);
    expect((await personOf("7204")).user).toBeNull();
    expect((await personOf("7300")).name).toBe("Chandni Mockeri");
  });

  it("is refused whole when a code is wrong or comes twice", async () => {
    expect((await list([{ number: "7501", name: "Gita One" }, { number: "07501", name: "Gita Two" }])).body.message).toBe("Code 7501 is on the list twice.");
    expect((await list([{ number: "75 01", name: "Gita One" }])).status).toBe(400);
    expect((await list([{ number: "7501", name: "" }])).status).toBe(400);
    expect(await prisma.bioPerson.count({ where: { number: "7501" } })).toBe(0);
  });

  it("offers the code alone when the list has no name for the number", async () => {
    const hari = await person("Hari Fakeson", "7600");
    await send([punch(A, "7600", "09:30")]);
    expect(await personOf("7600")).toMatchObject({ name: null, hint: { kind: "code", user_id: hari.id } });
  });
});

describe("who may see and change it", () => {
  it("lets Cost Control and the Admin set it up, the managers read, and nobody else in", async () => {
    expect((await as(csm).get("/api/attendance/machine")).status).toBe(403);
    expect((await as(pm).get("/api/attendance/machine")).status).toBe(200);
    expect((await as(ops).get("/api/attendance/machine")).status).toBe(200);
    for (const u of [pm, csm]) expect((await as(u).get("/api/attendance/machine/setup")).status).toBe(403);
    for (const u of [pm, csm, ops]) {
      expect((await give("600", staff.id, u)).status).toBe(403);
      expect((await list([{ number: "1", name: "Someone" }], u)).status).toBe(403);
      expect((await as(u).patch(`/api/attendance/machine/${a}`).send({ name: "X", branch_id: null })).status).toBe(403);
    }
  });

  it("shows a branch's manager only the machine in their own office", async () => {
    expect((await day(pm)).machines).toEqual([]);
    expect((await as(admin).patch(`/api/attendance/machine/${a}`).send({ name: "Head office door", branch_id: pm.branch_id })).status).toBe(200);
    const mine = await day(pm);
    expect(mine.machines.map((m: any) => m.name)).toEqual(["Head office door"]);
    expect(mine.rows.flatMap((r: any) => r.punches).every((p: any) => p.machine_id === a)).toBe(true);
    expect((await day()).machines).toHaveLength(2);
    expect((await as(admin).patch(`/api/attendance/machine/${a}`).send({ name: " ", branch_id: null })).status).toBe(400);
    expect((await as(admin).patch(`/api/attendance/machine/${a}`).send({ name: "X", branch_id: 9999 })).status).toBe(400);
  });
});

describe("the month's sheet", () => {
  // 21 January to 20 February: 1 February is the 12th date.
  const M = "2027-02";
  const ON = "TESTMACHINEM";
  const OFF = "TESTMACHINEN";
  let worker: U, on: string, month: any;
  const get = async (u: U = ccm, m = M) => (await as(u).get(`/api/attendance/machine/month?month=${m}`)).body;
  const row = (name: string) => month.rows.find((r: any) => r.name === name);
  const mark = (name: string, d: number) => row(name).marks[d + 10];
  const on2 = (number: string, d: number, time: string, machine = ON) => punch(machine, number, time, { at: at(time, `${M}-${String(d).padStart(2, "0")}`), received_at: at(time, `${M}-${String(d).padStart(2, "0")}`) });

  beforeAll(async () => {
    worker = await makeUser("PASTER");
    on = worker.name;
    // 2027-02-07 and 14 are Sundays; the 10th is made a holiday.
    await prisma.publicHoliday.create({ data: { day: new Date(`${M}-10`), name: "Test holiday" } });
    await list([{ number: "8001", name: worker.name }, { number: "8002", name: "Ivan Listonly", designation: "Welder" }, { number: "8003", name: "Jaya Neverhere" }, { number: "8004", name: "Kiran Otherdoor" }]);
    await give("8001", worker.id);
    await prisma.leaveRecord.create({ data: { user_id: worker.id, from_date: new Date(`${M}-11`), to_date: new Date(`${M}-12`), status: "APPROVED" } });
    await prisma.attendance.create({ data: { user_id: worker.id, day: new Date(`${M}-09`), kind: "DUTY", status: "DONE", in_at: new Date(at("09:00", `${M}-09`)), out_at: new Date(at("18:00", `${M}-09`)), minutes: 540, in_lat: 0, in_lng: 0 } as any });
    await send([
      // Someone else's punch on the 5th shows the machine was working.
      ...[3, 4, 5, 8, 9, 11, 12, 13].map((d) => on2("8002", d, "09:00")),
      on2("8002", 3, "18:00"), on2("8002", 4, "09:01"),
      on2("8001", 4, "09:00"), on2("8001", 4, "18:00"), on2("8001", 7, "10:00"), on2("8001", 10, "10:00"),
      on2("8004", 3, "09:00", OFF), on2("8004", 8, "09:00", OFF),
    ]);
    month = await get();
    // Other files have that day as a working one.
    return async () => void (await prisma.publicHoliday.deleteMany({ where: { day: new Date(`${M}-10`) } }));
  });

  it("marks present, absent, Sunday, holiday and leave", () => {
    expect(mark(on, 4)).toBe("P");
    expect(mark(on, 5)).toBe("A");
    expect(mark(on, 7)).toBe("WOP");
    expect(mark(on, 10)).toBe("HP");
    expect([mark(on, 11), mark(on, 12)]).toEqual(["L", "L"]);
    expect(mark("Ivan Listonly", 7)).toBe("WO");
    expect(mark("Ivan Listonly", 10)).toBe("H");
    expect(row(on)).toMatchObject({ present: 4, leave: 2, worked_off: 2 });
  });

  it("takes a login in the app as present", () => expect(mark(on, 9)).toBe("P"));

  it("leaves a day empty when nothing is known: before the first punch, or with the machine silent", () => {
    // Field staff could have logged in on the phone, so they are absent also before their first punch.
    expect(mark(on, 3)).toBe("A");
    expect(mark("Ivan Listonly", 2)).toBeNull();
    // Nobody punched on that machine on the 15th, nor on the other one on the 4th.
    expect(mark("Ivan Listonly", 15)).toBeNull();
    expect(mark("Kiran Otherdoor", 4)).toBeNull();
    expect(row("Kiran Otherdoor").absent).toBe(0);
  });

  it("makes a day with a single punch a half day, a second tap included", () => {
    expect(row("Ivan Listonly").one_punch).toEqual([14, 15, 18, 19, 21, 22, 23]);
    expect([3, 4, 5].map((d) => mark("Ivan Listonly", d))).toEqual(["P", "HD", "HD"]);
    expect(row("Ivan Listonly").half).toBe(7);
  });

  it("lists someone who never came apart, instead of absent every day", () => {
    expect(row("Jaya Neverhere")).toBeUndefined();
    expect(month.missing.some((p: any) => p.name === "Jaya Neverhere")).toBe(true);
  });

  it("does not call anyone absent today, or in the days to come", async () => {
    // From 21 February, so DAY is the 10th date.
    const now = await get(ccm, DAY.slice(0, 7));
    for (const r of now.rows) expect(r.marks.slice(9).filter((m: any) => m && m !== "P")).toEqual([]);
    expect((await get(ccm, "2099-01")).month).toBe(DAY.slice(0, 7));
  });

  it("shows a branch only its own machine's people, and nobody else's names", async () => {
    const mine = await get(pm);
    expect(mine.rows).toEqual([]);
    expect(JSON.stringify(mine.missing)).not.toContain("Neverhere");
    expect((await as(csm).get("/api/attendance/machine/month")).status).toBe(403);
    expect((await as(csm).get("/api/attendance/machine/month/excel")).status).toBe(403);
  });

  it("comes as Excel, of one office when asked", async () => {
    const xlsx = await import("xlsx");
    const book = async (q = "") => {
      const r = await as(ccm).get(`/api/attendance/machine/month/excel?month=${M}${q}`).buffer(true).parse((res, done) => { const all: Buffer[] = []; res.on("data", (c: Buffer) => all.push(c)); res.on("end", () => done(null, Buffer.concat(all))); });
      expect(r.status).toBe(200);
      const wb = xlsx.read(r.body);
      return wb.SheetNames.map((n) => JSON.stringify(xlsx.utils.sheet_to_json(wb.Sheets[n]!, { header: 1 })));
    };
    const [sheet, none] = await book();
    expect(sheet).toContain("Ivan Listonly");
    expect(none).toContain("Jaya Neverhere");
    const [other] = await book(`&office=${encodeURIComponent(row("Kiran Otherdoor").office)}`);
    expect(other).toContain("Kiran Otherdoor");
    expect(other).not.toContain("Ivan Listonly");
  });
});
