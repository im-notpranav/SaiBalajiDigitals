import { randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as xlsx from "xlsx";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as email from "../../src/services/email.service";
import { addMasters, as, CLIENT_DETAILS, makeUser, prisma, sharedCash, uniq } from "./helpers";

/**
 * The owner's list of 2026-12-31: bank details of every employee, default words on emailed reports,
 * cash customers named in reports, the admin told of new clients, every order of one client, and
 * orders that follow a CSM to another branch.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
const HYD = 1;
let vja: number;
let admin: U, csm: U, ccm: U, accounts: U, executive: U, opsHead: U;
const MEDIA = uniq("Flex ");
const AREA = uniq("Kukatpally ");
const phone = () => `9${String(randomInt(1e9)).padStart(9, "0")}`;
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

beforeAll(async () => {
  admin = await makeUser("ADMIN", { is_super_admin: true });
  csm = await makeUser("CSM");
  ccm = await makeUser("COST_CONTROL_MANAGER");
  accounts = await makeUser("ACCOUNTS");
  executive = await makeUser("PRODUCTION_MANAGER");
  opsHead = await makeUser("OPERATIONS_HEAD");
  vja = (await prisma.branch.findUniqueOrThrow({ where: { code: "VJA" } })).id;
  await prisma.branch.update({ where: { id: vja }, data: { is_active: true } });
  await addMasters({ media: [MEDIA], locations: [AREA] });
  await sharedCash();
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => prisma.branch.update({ where: { id: vja }, data: { is_active: false } }));

const orderFor = async (u: U, client_name: string, over: object = {}) => {
  const res = await as(u).post("/api/orders").send({
    client_name,
    date: today(),
    stores: [{ store_name: "Main", location: AREA, items: [{ media: MEDIA, width_inches: 120, height_inches: 12, qty: 1, rate: 100 }] }],
    ...over,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: number; order_no: string };
};
const cashOrder = async (who = { name: uniq("Ravi "), phone: phone(), area: AREA }) => ({ ...(await orderFor(csm, "Cash Customer", { cash_customer: who })), who });
const file = (u: U, url: string) =>
  as(u).get(url).buffer(true).parse((r, done) => {
    const parts: Buffer[] = [];
    r.on("data", (d: Buffer) => parts.push(d));
    r.on("end", () => done(null, Buffer.concat(parts)));
  });

describe("bank details of every employee", () => {
  const bank = { account_name: "Test Person", account_number: "000000001234", bank_name: "Test Bank", ifsc: "TEST0000001" };

  it("are kept by the admin and Cost Control, for any role", async () => {
    const paster = await makeUser("PASTER");
    for (const [by, of] of [[admin, csm], [ccm, accounts], [ccm, paster]] as const) {
      const res = await as(by).put(`/api/employee-bank/${of.id}`).send({ bank });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect((await as(admin).get(`/api/employee-bank/${of.id}`)).body.bank).toMatchObject(bank);
    }
    // The log and the notice carry the last digits only.
    const said = await prisma.notification.findFirstOrThrow({ where: { user_id: paster.id, title: "Your bank details were updated" } });
    const log = await prisma.auditLog.findFirstOrThrow({ where: { table_name: "EmployeeBank", record_id: paster.id } });
    for (const text of [said.body, JSON.stringify([log.old_data, log.new_data])]) {
      expect(text).toContain("ending 1234");
      expect(text).not.toContain(bank.account_number);
    }
    expect((await as(admin).put(`/api/employee-bank/${paster.id}`).send({ bank: null })).body.bank).toBeNull();
  });

  it("are optional one by one, and checked only where filled in", async () => {
    const paster = await makeUser("PASTER");
    const put = (b: object) => as(ccm).put(`/api/employee-bank/${paster.id}`).send({ bank: b });
    const none = { account_name: "", account_number: "", bank_name: "", ifsc: "" };
    for (const key of ["account_name", "account_number", "bank_name", "ifsc"] as const) {
      const res = await put({ [key]: bank[key] });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.bank).toMatchObject({ ...none, [key]: bank[key] });
    }
    const said = (await prisma.notification.findMany({ where: { user_id: paster.id, title: "Your bank details were updated" } })).map((n) => n.body).join("\n");
    expect(said).toContain("saved your account ending 1234.");
    expect(said).toContain("saved your bank details (Test Bank).");
    expect(said).toContain("saved your bank details.");
    const wrong = await put({ ...none, ifsc: "WRONG" });
    expect(wrong.status).toBe(400);
    expect(wrong.body.message).toBe("An IFSC code looks like ABCD0123456");
    expect((await put({ ...none, account_number: "12" })).status).toBe(400);
    expect((await put(none)).body.bank).toBeNull();
    expect(await prisma.employeeBank.count({ where: { user_id: paster.id } })).toBe(0);
  });

  it("are closed to everyone else, and to Cost Control for themselves", async () => {
    for (const u of [csm, accounts, executive, opsHead]) expect([403, 404]).toContain((await as(u).get(`/api/employee-bank/${ccm.id}`)).status);
    expect((await as(ccm).put(`/api/employee-bank/${ccm.id}`).send({ bank })).status).toBe(404);
    expect((await as(opsHead).get("/api/employee-bank")).status).toBe(403);
  });

  it("a CSM sees field staff only, to add their QR, and no bank account", async () => {
    const paster = await makeUser("PASTER");
    await as(admin).put(`/api/employee-bank/${paster.id}`).send({ bank });
    const list = await as(csm).get("/api/employee-bank");
    expect(list.status).toBe(200);
    expect(list.body.people.find((p: { id: number }) => p.id === paster.id)).toMatchObject({ bank: null });
    expect(list.body.people.some((p: { id: number }) => p.id === accounts.id)).toBe(false);
    expect(JSON.stringify(list.body)).not.toContain(bank.account_number);
    expect((await as(csm).get(`/api/employee-bank/${paster.id}`)).status).toBe(403);
  });
});

describe("an emailed report", () => {
  it("has a subject and a message without anyone typing them", async () => {
    const send = vi.spyOn(email, "sendExcelEmail").mockResolvedValue(undefined);
    const res = await as(admin).post(`/api/reports/register/orders/email?from=${today()}&to=${today()}`).send({ to: "boss@example.com" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [to, subject, message] = send.mock.calls[0]!;
    expect(to).toBe("boss@example.com");
    expect(subject).toMatch(/^SBD BMS reports of Order Register/i);
    expect(message).toMatch(/Please find attached/);
    await as(admin).post("/api/reports/register/orders/email").send({ to: "boss@example.com", subject: "My own", message: "Mine" });
    expect(send.mock.calls[1]!.slice(1, 3)).toEqual(["My own", "Mine"]);
  });

  it("goes only from those who may, and never the profit", async () => {
    const send = vi.spyOn(email, "sendExcelEmail").mockResolvedValue(undefined);
    expect((await as(executive).post("/api/reports/register/orders/email").send({ to: "boss@example.com" })).status).toBe(403);
    expect((await as(admin).post("/api/reports/register/orders/email").send({ to: "not an address" })).status).toBe(400);
    expect((await as(admin).post("/api/reports/register/profit/email").send({ to: "boss@example.com" })).status).toBeGreaterThanOrEqual(400);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("a cash customer in reports", () => {
  it("is the company, with Cash Customer as the store and the mobile number as the place", async () => {
    const { id, who } = await cashOrder();
    const row = (await as(admin).get(`/api/reports/register/orders?from=${today()}&to=${today()}&view=detailed`)).body.view.rows.find((r: { order_id: number }) => r.order_id === id);
    expect(row).toMatchObject({ client: who.name });
    expect(Object.values(row)).toEqual(expect.arrayContaining(["Cash Customer", who.phone]));
  });
});

describe("the admin", () => {
  const told = (title: string) => prisma.notification.count({ where: { user_id: admin.id, title } });

  it("hears of a new cash customer once, not at each order", async () => {
    const { who, id } = await cashOrder();
    expect(await told(`New cash customer: ${who.name}`)).toBe(1);
    expect(await prisma.notification.findFirst({ where: { user_id: admin.id, title: `New cash customer: ${who.name}` } })).toMatchObject({ link: `client-orders/o${id}`, order_id: id });
    await cashOrder(who);
    expect(await told(`New cash customer: ${who.name}`)).toBe(1);
  });

  it("hears of a new client, added or approved", async () => {
    const [name, asked] = [uniq("Client "), uniq("Asked ")];
    const added = await as(admin).post("/api/master-library/clients").send({ name, ...CLIENT_DETAILS });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect(await told(`New client: ${name}`)).toBe(1);
    const { gstin: _none, ...details } = CLIENT_DETAILS;
    const ask = await as(csm).post("/api/master-library/requests").send({ kind: "CLIENT", name: asked, details: { ...details, no_bill: true } });
    expect(await told(`New client: ${asked}`)).toBe(0);
    await as(admin).post(`/api/master-library/requests/${ask.body.request.id}/approve`).send({});
    expect(await told(`New client: ${asked}`)).toBe(1);
  });
});

describe("every order of one client", () => {
  const list = async () => (await as(admin).get("/api/reports/client-orders")).body.clients as { key: string; name: string; orders: number; open: number; phone: string | null }[];
  const open = async (who: string, view = "simple") => as(admin).get("/api/reports/register/orders").query({ who, view });

  it("is counted and opened, simple and detailed, whatever its date", async () => {
    const name = uniq("Acme ");
    await addMasters({ clients: [name] });
    const orders = [await orderFor(csm, name), await orderFor(csm, name)];
    await prisma.order.update({ where: { id: orders[0]!.id }, data: { date: new Date("2021-05-01T06:00:00Z"), status: "Completed" } });
    const mine = (await list()).find((c) => c.name === name)!;
    expect(mine).toMatchObject({ orders: 2, open: 1 });
    for (const view of ["simple", "detailed"]) {
      const res = await open(mine.key, view);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.period).toBe(name);
      expect(new Set(res.body.view.rows.map((r: { order_id: number }) => r.order_id))).toEqual(new Set(orders.map((o) => o.id)));
    }
    const excel = await file(admin, `/api/reports/register/orders/export?who=${mine.key}`);
    expect(excel.status).toBe(200);
    expect(JSON.stringify(xlsx.read(excel.body).Sheets)).toContain(orders[0]!.order_no);
  });

  it("works for a cash customer, by their mobile number", async () => {
    const first = await cashOrder();
    const second = await cashOrder(first.who);
    await cashOrder();
    const mine = (await list()).filter((c) => c.phone === first.who.phone);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ name: first.who.name, orders: 2 });
    const { body } = await open(mine[0]!.key);
    expect(body.view.rows.map((r: { order_id: number }) => r.order_id).sort()).toEqual([first.id, second.id].sort());
  });

  it("is the admin's alone, and says so when the client is gone", async () => {
    for (const u of [csm, accounts]) expect((await as(u).get("/api/reports/client-orders")).status).toBe(403);
    for (const who of ["c999999999", "x1", "o999999999"]) expect((await open(who)).status).toBe(400);
  });
});

describe("a CSM moved to another branch", () => {
  const branches = async (ids: number[]) => (await prisma.order.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" }, select: { branch_id: true } })).map((o) => o.branch_id);
  const move = (u: U, branch_id: number) => as(admin).put(`/api/users/${u.id}`).send({ name: u.name, username: u.username, role: "CSM", phone: "9000000009", email: `${u.username.toLowerCase()}@example.com`, branch_id });
  const machine = (name: string, branch_id: number) => prisma.machine.create({ data: { name: uniq(name), branch_id } });

  it("takes all their orders, open and closed, and nobody else's", async () => {
    const mover = await makeUser("CSM");
    const name = uniq("Moving ");
    await addMasters({ clients: [name] });
    const [a, b, other] = [await orderFor(mover, name), await orderFor(mover, name), await orderFor(csm, name)];
    await prisma.order.update({ where: { id: b.id }, data: { status: "Completed" } });
    const res = await move(mover, vja);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await branches([a.id, b.id, other.id])).toEqual([vja, vja, HYD]);
    expect((await as(mover).get(`/api/orders/${a.id}`)).status).toBe(200);
    expect((await as(executive).get(`/api/orders/${a.id}`)).status).toBe(404);
    // And back again.
    expect((await move(mover, HYD)).status).toBe(200);
    expect(await branches([a.id, b.id])).toEqual([HYD, HYD]);
  });

  it("gives work not started to the new branch's machines, and leaves what is begun", async () => {
    const mover = await makeUser("CSM");
    const name = uniq("Moving ");
    const media = uniq("Vinyl ");
    await addMasters({ clients: [name], media: [media] });
    const [h, v1, v2] = [await machine("H ", HYD), await machine("V1 ", vja), await machine("V2 ", vja)];
    const { id: media_id } = await prisma.media.update({ where: { name: media }, data: { default_machine_id: h.id } });
    await prisma.mediaMachine.createMany({ data: [h, v1, v2].map((m) => ({ media_id, machine_id: m.id })) });
    const item = { media, width_inches: 120, height_inches: 12, qty: 1, rate: 100 };
    const { id } = await orderFor(mover, name, { stores: [{ store_name: "Main", location: AREA, items: [item, item] }] });
    const lines = () => prisma.orderItem.findMany({ where: { order_id: id, media }, orderBy: { id: "asc" }, include: { parts: true } });
    const [begun] = await lines();
    expect(begun!.machine_id).toBe(h.id);
    await prisma.orderItem.update({ where: { id: begun!.id }, data: { started_at: new Date() } });
    expect((await move(mover, vja)).status).toBe(200);
    const [x, y] = await lines();
    expect(x!.machine_id).toBe(h.id);
    expect(y!.machine_id).toBe(v1.id);
    expect(y!.parts.map((p) => p.machine_id).sort()).toEqual([v1.id, v2.id].sort());
  });

  it("leaves an open field job with its team, and takes the rest", async () => {
    const mover = await makeUser("CSM");
    const paster = await makeUser("PASTER");
    const name = uniq("Moving ");
    await addMasters({ clients: [name] });
    const { id: order_id } = await orderFor(mover, name);
    const day = new Date(`${today()}T00:00:00Z`);
    const job = (over: object) => prisma.workJob.create({ data: { order_id, start_date: day, end_date: day, created_by: admin.id, csm_user_id: mover.id, ...over } as never });
    const team = { members: { create: { user_id: paster.id, slot_role: "PASTER", start_date: day, end_date: day, blocks_calendar: false } } };
    const [open, done, bare] = [await job(team), await job({ ...team, status: "COMPLETED" }), await job({})];
    expect((await move(mover, vja)).status).toBe(200);
    const now = await prisma.workJob.findMany({ where: { id: { in: [open.id, done.id, bare.id] } }, orderBy: { id: "asc" }, select: { branch_id: true } });
    expect(now.map((j) => j.branch_id)).toEqual([HYD, vja, vja]);
  });

  it("the migration moves the orders of those who changed branch before it", async () => {
    const mover = await makeUser("CSM");
    const name = uniq("Moving ");
    await addMasters({ clients: [name] });
    const [a, other] = [await orderFor(mover, name), await orderFor(csm, name)];
    expect((await move(mover, vja)).status).toBe(200);
    // As it stood before: the person moved, the order did not.
    await prisma.order.update({ where: { id: a.id }, data: { branch_id: HYD } });
    const sql = readFileSync(path.resolve(__dirname, "../../prisma/migrations/20270218000100_csm_orders_follow_branch/migration.sql"), "utf8");
    await prisma.$executeRawUnsafe(sql.slice(sql.indexOf("DO $$")));
    expect(await branches([a.id, other.id])).toEqual([vja, HYD]);
  });
});
