import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setSetting } from "../../src/utils/app-settings";
import { as, makeBank, makeUser, onlyActiveCcm, prisma, uniq } from "./helpers";

/**
 * Payroll from attendance to a paid payslip (owner, 2026-12-30). January is 21 December to 20 January
 * (owner, 2027-01-01), and the office machine sent its first punch on 31 December.
 */
type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, ccm: U, acc: U, head: U, csm: U, paster: U, clerk: U;
let machine: number;
let visitor: string;
const at = (iso: string) => vi.setSystemTime(new Date(`${iso}:00+05:30`));
const day = (d: number) => `2027-01-${String(d).padStart(2, "0")}`;
const date = (d: string) => new Date(`${d}T00:00:00Z`);
const WEEKDAYS = Array.from({ length: 31 }, (_, i) => new Date(Date.UTC(2026, 11, 21 + i))).filter((d) => d.getUTCDay() !== 0).map((d) => d.toISOString().slice(0, 10));
/** The machine sent nothing at all on these two, so nobody can say who was there. */
const SILENT = [day(12), day(13)];
const MONTH = "/api/payroll/months/2027-01";
const rowOf = async (u: U) => (await as(admin).get(MONTH)).body.rows.find((r: any) => r.user_id === u.id);
const ask = (u: U, body: object) => as(u).post("/api/attendance-requests").send({ reason: "Was at work", ...body });
const numberOf = new Map<number, string>();
const punch = (number: string, d: string, ...times: string[]) =>
  prisma.bioPunch.createMany({ data: times.map((t) => ({ machine_id: machine, number, at: new Date(`${d}T${t}:00+05:30`), day: date(d), received_at: new Date() })) });

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at("2026-12-20T10:03");
  [admin, ccm, acc, head, csm, paster, clerk] = [await makeUser("ADMIN"), await makeUser("COST_CONTROL_MANAGER"), await makeUser("ACCOUNTS"), await makeUser("OPERATIONS_HEAD"), await makeUser("CSM"), await makeUser("PASTER"), await makeUser("DESIGNER")];
  await onlyActiveCcm(ccm);
  await prisma.user.updateMany({ data: { created_at: new Date() } });
  // Other files leave people in the shared database; only these are on payroll here.
  const mine = [csm.id, paster.id, clerk.id];
  for (const u of await prisma.user.findMany({ where: { id: { notIn: mine }, role: { not: "CLIENT" } }, select: { id: true } }))
    await prisma.payProfile.upsert({ where: { user_id: u.id }, create: { user_id: u.id, on_payroll: false }, update: { on_payroll: false } });
  await prisma.publicHoliday.deleteMany({ where: { day: { gte: date("2026-12-21"), lt: date("2027-02-21") } } });
  await prisma.payrollMonth.deleteMany();
  await prisma.bioPunch.deleteMany();

  machine = (await prisma.bioMachine.create({ data: { cloud_id: uniq("P").toUpperCase(), name: uniq("Door") } })).id;
  for (const [i, u] of [csm, clerk].entries()) {
    numberOf.set(u.id, `88${i}${Date.now() % 100_000}`);
    await prisma.bioPerson.create({ data: { number: numberOf.get(u.id)!, name: u.name, user_id: u.id } });
  }
  visitor = uniq("Welder");
  await prisma.bioPerson.create({ data: { number: `889${Date.now() % 100_000}`, name: visitor } });
  await punch(`889${Date.now() % 100_000}`, day(4), "09:30", "18:30");
  for (const d of WEEKDAYS.filter((d) => d >= "2026-12-31" && !SILENT.includes(d))) {
    await punch(numberOf.get(csm.id)!, d, "09:30", "18:35");
    // The clerk was away on the 5th, when the machine was working.
    if (d !== day(5)) await punch(numberOf.get(clerk.id)!, d, "09:25", "18:30");
  }
  // The paster logs in on the phone: three days missed, and half of the 7th.
  for (const d of WEEKDAYS.filter((d) => ![day(4), day(5), day(6)].includes(d)))
    await prisma.attendance.create({ data: { user_id: paster.id, kind: "DUTY", day: date(d), in_at: new Date(`${d}T09:30:00+05:30`), out_at: new Date(`${d}T${d === day(7) ? "13:30" : "18:30"}:00+05:30`), status: "DONE", minutes: d === day(7) ? 240 : 540, in_lat: 17.98, in_lng: 79.53 } });
  at("2027-01-21T10:03");
});
afterAll(async () => {
  await prisma.payslip.deleteMany();
  await prisma.payrollMonth.deleteMany();
  await prisma.bioPunch.deleteMany({ where: { machine_id: machine } });
  await prisma.bioMachine.delete({ where: { id: machine } });
  vi.useRealTimers();
});

describe("who may see and change pay", () => {
  it("keeps salaries to the Admin, Cost Control and the Accountant", async () => {
    for (const u of [head, csm, paster, clerk]) expect((await as(u).get("/api/payroll/people")).status, u.role).toBe(403);
    for (const u of [admin, ccm, acc]) expect((await as(u).get("/api/payroll/people")).status, u.role).toBe(200);
  });
  it("lets only the Admin set a salary", async () => {
    const rows = [csm, paster, clerk].map((u) => ({ user_id: u.id, amount: 30_000 }));
    for (const u of [ccm, acc]) expect((await as(u).put("/api/payroll/salaries").send({ from_month: "2027-01", rows })).status).toBe(403);
    expect((await as(admin).put("/api/payroll/salaries").send({ from_month: "2027-01", rows })).status).toBe(200);
  });
  it("hides pay in the audit log from the Operations Head", async () => {
    await as(admin).put("/api/payroll/salaries").send({ from_month: "2027-01", rows: [{ user_id: clerk.id, amount: 24_000 }] });
    const tables = async (u: U) => (await as(u).get("/api/admin/audit-log?limit=100")).body.logs.map((l: any) => l.table_name);
    expect(await tables(admin)).toContain("SalaryRate");
    expect(await tables(head)).not.toContain("SalaryRate");
  });
});

describe("the days of a month", () => {
  it("are those of the Attendance page, from the 21st to the 20th", async () => {
    expect((await rowOf(clerk)).line.days).toMatchObject({ employed_days: 31, whole_month: true, unrecorded: 9, present: 15, absent: 1, blank: SILENT });
    expect((await rowOf(csm)).line.days).toMatchObject({ unrecorded: 9, present: 16, absent: 0, blank: SILENT });
    // Field staff log in on the phone, so their days count from the first one.
    expect((await rowOf(paster)).line.days).toMatchObject({ unrecorded: 0, present: 23, half_days: 1, absent: 3, blank: [] });
    expect((await rowOf(clerk)).notes.join()).toContain("before the office machines were connected");
  });
  it("name the people on the machine whom payroll cannot pay", async () => expect((await as(ccm).get(MONTH)).body.no_account).toContain(visitor));
  it("with nothing recorded are on To Fix in one run, and settled by a request the Admin approves", async () => {
    const blanks = async () => (await as(ccm).get("/api/attendance/to-fix")).body.blanks.filter((p: any) => [clerk.id, csm.id, paster.id].includes(p.user_id));
    expect((await blanks()).map((p: any) => p.ranges)).toEqual([[{ from: day(12), to: day(13), days: 2 }], [{ from: day(12), to: day(13), days: 2 }]]);
    const body = { kind: "FULL_DAY", day: day(12), to_day: day(13), user_id: clerk.id };
    expect((await ask(paster, body)).status).toBe(403);
    // The 14th was worked already, so it is no part of it.
    expect((await ask(ccm, { ...body, to_day: day(14) })).status).toBe(409);
    const made = await ask(ccm, body);
    expect(made.body.request).toMatchObject({ status: "PENDING", days: 2 });
    expect((await blanks()).map((p: any) => p.user_id)).toEqual([csm.id]);
    expect((await rowOf(clerk)).notes.join()).toContain("waits for the Admin");
    expect((await rowOf(clerk)).problems).toHaveLength(1);
    expect((await as(admin).post(`/api/attendance-requests/${made.body.request.id}/approve`).send({})).status).toBe(200);
    expect(await rowOf(clerk)).toMatchObject({ problems: [], line: { days: { present: 17, absent: 1, blank: [] }, net: 24_000 } });
  });
});

describe("the salary of a CSM", () => {
  it("is the one of their target, and is then not typed in payroll", async () => {
    const target = await prisma.csmTarget.create({ data: { user_id: csm.id, from_month: date(day(1)), salary: 36_000, multiplier: 10, target: 360_000, set_by: admin.id } });
    expect((await rowOf(csm)).line.salary).toBe(36_000);
    expect((await as(admin).get("/api/payroll/people")).body.people.find((p: any) => p.id === csm.id)).toMatchObject({ salary: 36_000, with_target: true, machine_no: numberOf.get(csm.id) });
    expect((await as(admin).put("/api/payroll/salaries").send({ from_month: "2027-01", rows: [{ user_id: csm.id, amount: 20_000 }] })).status).toBe(409);
    await prisma.csmTarget.delete({ where: { id: target.id } });
    expect((await rowOf(csm)).line.salary).toBe(30_000);
  });
});

describe("the month", () => {
  let bank: Awaited<ReturnType<typeof makeBank>>;
  it("collects advances, loans and overtime into one payslip", async () => {
    bank = await makeBank();
    at("2027-01-15T10:00");
    expect((await as(paster).post("/api/my-pay/advances").send({ amount: 3_000, reason: "School fees" })).status).toBe(201);
    expect((await as(paster).post("/api/my-pay/advances").send({ amount: 100, reason: "Again" })).status).toBe(409);
    const { advances } = (await as(ccm).get("/api/payroll/advances")).body;
    const adv = advances.find((a: any) => a.user_id === paster.id);
    expect((await as(ccm).post(`/api/payroll/advances/${adv.id}/pay`).send({ bank_id: bank.id })).status).toBe(409);
    expect((await as(admin).post(`/api/payroll/advances/${adv.id}/decision`).send({ status: "APPROVED" })).status).toBe(200);
    expect((await as(ccm).post(`/api/payroll/advances/${adv.id}/pay`).send({ bank_id: bank.id })).status).toBe(200);
    expect((await as(ccm).post(`/api/payroll/advances/${adv.id}/pay`).send({ bank_id: bank.id })).status).toBe(409);
    expect((await as(admin).post("/api/payroll/loans").send({ user_id: paster.id, kind: "GIVEN", amount: 40_000, day: day(15) })).status).toBe(403);
    expect((await as(ccm).post("/api/payroll/loans").send({ user_id: paster.id, kind: "GIVEN", amount: 40_000, day: day(15) })).status).toBe(201);
    await setSetting("payroll_ot_rates", { PASTER: 100, HELPER: 0, DRIVER: 0, OTHER: 120 }, null);
    await prisma.overtimeEntry.create({ data: { user_id: paster.id, work_date: date(day(10)), start_minute: Math.round(date(day(10)).getTime() / 60_000) + 540, start_time: "09:00", end_time: "19:00", minutes: 600, status: "APPROVED", remarks: "Board fixing" } });
    at("2027-01-21T10:03");
    expect(await rowOf(paster)).toMatchObject({ problems: [], line: { missed: 3.5, cut: 2_500, overtime: 1_000, advance_cut: 3_000, loan_cut: 5_000, owed_after: 35_000, net: 20_500 } });
  });
  it("cannot be sent with a blank day, nor approved before it is sent", async () => {
    expect((await as(acc).post(`${MONTH}/send`)).status).toBe(403);
    const no = await as(ccm).post(`${MONTH}/send`);
    expect(no.status).toBe(409);
    expect(no.body.message).toContain("no attendance");
    expect((await as(admin).post(`${MONTH}/approve`).send({ net: 0 })).status).toBe(409);
    // A CSM's own leave page is for days to come. The Admin enters past days here, and they count at once.
    const leave = { kind: "LEAVE", day: day(12), to_day: day(13), user_id: csm.id };
    expect((await ask(admin, { ...leave, to_day: day(25) })).status).toBe(400);
    expect((await ask(admin, leave)).body.request.status).toBe("APPROVED");
    expect(await rowOf(csm)).toMatchObject({ problems: [], line: { missed: 2, leave_paid: 1, cut: 1_000, net: 29_000 } });
    expect((await as(ccm).post("/api/payroll/months/2027-02/send")).status).toBe(409);
    expect((await as(ccm).post(`${MONTH}/send`)).status).toBe(200);
    expect((await as(ccm).post(`${MONTH}/send`)).status).toBe(409);
  });
  it("shows each person their own draft, takes a question, and lets the Admin change pay", async () => {
    const mine = (await as(paster).get("/api/my-pay")).body;
    expect(mine.months).toHaveLength(1);
    expect(mine.months[0]).toMatchObject({ month: "2027-01", status: "DRAFT", line: { net: 20_500 } });
    expect((await as(csm).get("/api/my-pay")).body.months[0].line.net).toBe(29_000);
    expect((await as(paster).post("/api/my-pay/messages").send({ month: "2027-01", body: "I came on the 4th" })).status).toBe(201);
    expect((await rowOf(paster)).asks).toBe(true);
    expect((await as(admin).post(`${MONTH}/messages/${paster.id}`).send({ body: "I will add it" })).status).toBe(201);
    expect((await as(ccm).post(`${MONTH}/adjustments`).send({ user_id: paster.id, amount: 500, reason: "Came on the 4th" })).status).toBe(403);
    expect((await as(admin).post(`${MONTH}/adjustments`).send({ user_id: paster.id, amount: 500, reason: "Came on the 4th" })).status).toBe(201);
    expect((await rowOf(paster)).line.net).toBe(21_000);
    expect((await as(head).get("/api/my-pay")).status).toBe(200);
  });
  it("makes payslips on approval, once, and then holds the month still", async () => {
    const { net } = (await as(admin).get(MONTH)).body;
    expect((await as(admin).post(`${MONTH}/approve`).send({ net: net - 1 })).status).toBe(409);
    expect((await as(ccm).post(`${MONTH}/approve`).send({ net })).status).toBe(403);
    const both = await Promise.all([1, 2].map(() => as(admin).post(`${MONTH}/approve`).send({ net })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.payslip.count({ where: { month: date(day(1)) } })).toBe(3);
    expect((await as(paster).get("/api/my-pay")).body.owed).toBe(35_000);
    // The days and the overtime behind it stay as they are too.
    const no = await ask(admin, { kind: "TIMES", day: day(4), in_time: "09:30", out_time: "18:30", user_id: paster.id });
    expect(no.status).toBe(409);
    expect(no.body.message).toContain("is approved");
    const ot = await prisma.overtimeEntry.create({ data: { user_id: clerk.id, work_date: date(day(8)), start_minute: Math.round(date(day(8)).getTime() / 60_000) + 1320, start_time: "22:00", end_time: "23:00", minutes: 60, status: "PENDING", from_punches: true } });
    expect((await as(admin).put("/api/overtime/decision").send({ ids: [ot.id], status: "APPROVED" })).status).toBe(409);
    await prisma.overtimeEntry.delete({ where: { id: ot.id } });
    expect((await ask(ccm, { kind: "TIMES", day: day(21), in_time: "09:30", out_time: "10:00", user_id: paster.id })).status).toBe(201);
    expect((await as(admin).post(`${MONTH}/adjustments`).send({ user_id: paster.id, amount: 500, reason: "Again" })).status).toBe(409);
    expect((await as(admin).put("/api/payroll/salaries").send({ from_month: "2027-01", rows: [{ user_id: paster.id, amount: 1 }] })).status).toBe(409);
  });
  it("can be reopened while nobody is paid, and gives the loan and the advance back", async () => {
    expect((await as(admin).post(`${MONTH}/reopen`)).status).toBe(200);
    expect((await as(paster).get("/api/my-pay")).body).toMatchObject({ owed: 40_000, advances: [{ cut: false }] });
    const { net } = (await as(admin).get(MONTH)).body;
    expect((await as(admin).post(`${MONTH}/approve`).send({ net })).status).toBe(200);
  });
  it("pays from a bank once, and gives PDFs and the sheet to those who may have them", async () => {
    const slips = (await as(ccm).get(MONTH)).body.rows;
    const ids = slips.map((r: any) => r.payslip_id);
    const before = await prisma.bankEntry.count({ where: { bank_id: bank.id } });
    expect((await as(admin).post("/api/payroll/payslips/pay").send({ ids, bank_id: bank.id })).status).toBe(403);
    expect((await as(ccm).post("/api/payroll/payslips/pay").send({ ids, bank_id: bank.id, reference: "UTR123" })).status).toBe(200);
    expect((await as(ccm).post("/api/payroll/payslips/pay").send({ ids, bank_id: bank.id })).status).toBe(409);
    expect((await prisma.bankEntry.count({ where: { bank_id: bank.id } })) - before).toBe(3);
    expect((await as(admin).post(`${MONTH}/reopen`)).status).toBe(409);
    const pdf = await as(acc).get(`${MONTH}/payslips`).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on("data", (d: Buffer) => c.push(d)); r.on("end", () => cb(null, Buffer.concat(c))); });
    expect(pdf.status).toBe(200);
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe("%PDF");
    expect((await as(acc).get(`${MONTH}/excel`)).status).toBe(200);
    expect((await as(paster).get("/api/my-pay/payslips/2027-01")).headers["content-disposition"]).toContain("Payslip");
    expect((await as(paster).get(`${MONTH}/payslips`)).status).toBe(403);
  });
});
