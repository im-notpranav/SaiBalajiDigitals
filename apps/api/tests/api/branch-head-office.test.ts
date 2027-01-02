import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import jwt from "jsonwebtoken";
import request from "supertest";
import app from "../../src/app";
import { addMasters, as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/** Head office over the branches: the picker, the tags, the Branch Manager, and Profit & Loss by branch (owner, 2026-12-29). */

type U = Awaited<ReturnType<typeof makeUser>>;
const HYD = 1;
let vja: number, blr: number;
let boss: U, admin: U, accounts: U, ccm: U, head: U, vjaHead: U;
const flex = uniq("Office flex ");
const client = uniq("Office client ");
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const inBranch = async (role: Parameters<typeof makeUser>[0], branch_id: number) => prisma.user.update({ where: { id: (await makeUser(role)).id }, data: { branch_id } });

interface Team { branch: number; code: string; name: string; csm: U; pm: U; exec: U; operator: U; machine: number; area: string }
const teams: Team[] = [];
/** One finished order of each branch, by branch code. */
const orders = new Map<string, { id: number; order_no: string }>();

const at = (u: U, url: string, branch?: number) => {
  const r = as(u).get(url);
  return branch ? r.set("X-Branch", String(branch)) : r;
};
const file = async (u: U, url: string, branch?: number) => {
  const res = await at(u, url, branch).buffer(true).parse((r, done) => {
    const parts: Buffer[] = [];
    r.on("data", (c: Buffer) => parts.push(c));
    r.on("end", () => done(null, Buffer.concat(parts)));
  });
  expect(res.status, url).toBe(200);
  const wb = xlsx.read(res.body, { type: "buffer" });
  return (sheet: string) => xlsx.utils.sheet_to_json<any[]>(wb.Sheets[sheet]!, { header: 1, defval: "" });
};

beforeAll(async () => {
  [boss, admin, accounts, ccm, head] = [await makeUser("ADMIN", { is_super_admin: true }), await makeUser("ADMIN"), await makeUser("ACCOUNTS"), await makeUser("COST_CONTROL_MANAGER"), await makeUser("OPERATIONS_HEAD")];
  await addMasters({ clients: [client], media: [flex] });
  await prisma.media.update({ where: { name: flex }, data: { standard_rate: 5 } });
  // The other files may leave branches of their own in the shared database.
  const branches = await prisma.branch.findMany({ where: { code: { in: ["HYD", "VJA", "BLR"] } }, orderBy: { id: "asc" } });
  vja = branches.find((b) => b.code === "VJA")!.id;
  blr = branches.find((b) => b.code === "BLR")!.id;
  for (const id of [vja, blr]) expect((await as(boss).post(`/api/branches/${id}/open`)).status).toBe(200);
  vjaHead = await inBranch("BRANCH_MANAGER", vja);
  for (const b of branches) {
    const [csm, pm, exec, operator] = [await inBranch("CSM", b.id), await inBranch("OPERATION_MANAGER", b.id), await inBranch("PRODUCTION_MANAGER", b.id), await inBranch("PRODUCTION", b.id)];
    const machine = (await prisma.machine.create({ data: { name: uniq("Printer "), branch_id: b.id } })).id;
    await prisma.operatorMachine.create({ data: { user_id: operator.id, machine_id: machine } });
    const area = uniq("Office area ");
    await prisma.area.create({ data: { name: area, base_branch_id: b.id } });
    teams.push({ area, branch: b.id, code: b.code, name: b.name, csm, pm, exec, operator, machine });
  }
});
afterAll(async () => {
  // The other files count every cost of the month.
  await prisma.overheadCost.deleteMany({ where: { created_by: boss.id } });
  await prisma.branch.updateMany({ where: { id: { in: [vja, blr] } }, data: { is_active: false } });
});

describe("one order from each branch", () => {
  it("is made, installed, billed and paid", async () => {
    for (const t of teams) {
      const made = await as(t.csm).post("/api/orders").send({
        client_name: client, date: today(),
        stores: [{ store_name: "S", location: t.area, items: [{ media: flex, width_inches: 120, height_inches: 120, qty: 1, rate: 100 }] }],
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const id = made.body.id as number;
      orders.set(t.code, { id, order_no: made.body.order_no });
      const { items, stores } = await prisma.order.findUniqueOrThrow({ where: { id }, include: { items: true, stores: true } });
      const line = items.find((i) => i.media === flex)!;

      expect((await as(t.exec).patch(`/api/production/lines/${line.id}/machine`).send({ machine_id: t.machine })).status, t.code).toBe(200);
      const started = await as(t.operator).post(`/api/production/lines/${line.id}/start`).send({});
      expect(started.status, JSON.stringify(started.body)).toBe(200);
      const printed = await as(t.operator).patch(`/api/orders/${id}/items/${line.id}/complete`).send({ production_completed: true });
      expect(printed.status, JSON.stringify(printed.body)).toBe(200);
      const fitted = await as(t.pm).put(`/api/orders/${id}/stores/${stores[0]!.id}/install`).send({ installed: true });
      expect(fitted.status, JSON.stringify(fitted.body)).toBe(200);

      // From here the head office Accountant takes over, whatever the branch.
      const billed = await as(accounts).post(`/api/orders/${id}/invoices`).send({ invoice_no: uniq("INV"), bill_amount: 10_000, billing_date: today(), store_ids: [stores[0]!.id] });
      expect(billed.status, JSON.stringify(billed.body)).toBe(201);
      const owed = await prisma.invoice.findFirstOrThrow({ where: { order_id: id } });
      const paid = await as(accounts).post(`/api/orders/${id}/payments`).send({ amount: Number(owed.bill_amount) + Number(owed.tax_amount), paid_on: today() });
      expect(paid.status, JSON.stringify(paid.body)).toBeLessThan(300);
      const done = await prisma.order.findUniqueOrThrow({ where: { id } });
      expect([done.branch_id, done.status]).toEqual([t.branch, "PaymentReceived"]);
    }
  });
});

describe("the branch picker", () => {
  const listed = async (u: U, branch?: number) => {
    const found: string[] = [];
    for (const [code, o] of orders) if ((await at(u, `/api/orders?q=${o.order_no}`, branch)).body.data.some((x: any) => x.id === o.id)) found.push(code);
    return found;
  };

  it("is offered to head office, and branch staff are told their own branch", async () => {
    for (const u of [boss, admin, accounts, ccm, head]) expect((await as(u).get("/api/auth/me")).body.user.branches.map((b: any) => b.code), u.role).toEqual(["HYD", "VJA", "BLR"]);
    const mine = (await as(teams[1]!.csm).get("/api/auth/me")).body.user;
    expect(mine.branch).toMatchObject({ code: "VJA" });
    expect(mine.branches).toBeUndefined();
    expect((await as(vjaHead).get("/api/auth/me")).body.user.branch).toMatchObject({ code: "VJA" });
  });

  it("narrows lists, and never one order opened by itself", async () => {
    for (const u of [admin, accounts, head]) {
      expect(await listed(u), u.role).toEqual(["HYD", "VJA", "BLR"]);
      expect(await listed(u, vja), u.role).toEqual(["VJA"]);
    }
    const hydOrder = orders.get("HYD")!;
    expect((await at(admin, `/api/orders/${hydOrder.id}`, vja)).status).toBe(200);
    // Not a branch: everything, as without one.
    expect(await listed(admin, 999_999)).toEqual(["HYD", "VJA", "BLR"]);
  });

  it("gives branch staff nothing", async () => {
    expect(await listed(teams[0]!.csm, vja)).toEqual(["HYD"]);
  });

  it("does not hold back a change, or the banks", async () => {
    const hydOrder = orders.get("HYD")!;
    expect((await as(admin).post(`/api/orders/${hydOrder.id}/notes`).set("X-Branch", String(vja)).send({ body: "Seen" })).status).toBeLessThan(300);
    const [all, picked] = [await at(ccm, "/api/banks"), await at(ccm, "/api/banks", vja)];
    expect(picked.body).toEqual(all.body);
  });

  it("narrows reports and their Excel files, which name the branch", async () => {
    const url = `/api/reports/register/orders?from=${today()}&to=${today()}`;
    const rows = (await at(admin, url, vja)).body.rows as any[];
    expect(rows.map((r) => r.order_no)).toContain(orders.get("VJA")!.order_no);
    expect(rows.map((r) => r.order_no)).not.toContain(orders.get("HYD")!.order_no);
    expect(rows.every((r) => r.branch.code === "VJA")).toBe(true);

    const sheet = (await file(admin, `/api/reports/register/orders/export?from=${today()}&to=${today()}`))("Order Status");
    const headAt = sheet.findIndex((r) => r[0] === "Order No");
    const branchAt = sheet[headAt]!.length - 1;
    expect(sheet[headAt]![branchAt]).toBe("Branch"); // Last, by the owner's choice of 2026-12-30.
    for (const t of teams) expect(sheet.find((r) => r[0] === orders.get(t.code)!.order_no)![branchAt]).toBe(t.name);

    const list = (await file(accounts, `/api/orders/export?q=${orders.get("BLR")!.order_no}`))("Orders");
    expect(list[0]!.at(-1)).toBe("Branch");
    expect(list[1]!.at(-1)).toBe("Bangalore");
    // Branch staff get the sheet they always had.
    expect((await file(teams[2]!.csm, `/api/orders/export?q=${orders.get("BLR")!.order_no}`))("Orders")[0]).not.toContain("Branch");
  });
});

describe("the branch tag", () => {
  it("is on payment requests for head office, and not for branch staff", async () => {
    const t = teams[1]!;
    const { order } = await makeOrder(t.csm);
    const made = await prisma.paymentRequest.create({ data: { order_id: order.id, requested_by: t.csm.id, upi_id: "test@upi", amount: 700, purpose: "Travel", bill_details_required: true, route: "CCM_ONLY", status: "CCM_REVIEW", idempotency_key: uniq("k") } });
    const find = async (u: U, branch?: number) => (await at(u, "/api/payment-requests?limit=100", branch)).body.requests.find((r: any) => r.id === made.id);
    expect((await find(ccm)).order.branch).toEqual({ name: "Vijayawada", code: "VJA" });
    expect(await find(ccm, blr)).toBeUndefined();
    expect((await find(t.csm)).order.branch).toBeUndefined();
  });
});

describe("the Branch Manager (owner, 2027-01-02)", () => {
  it("is a role of its own, always in a branch", async () => {
    const body = { name: "Branch Manager", username: uniq("BM").toUpperCase(), password: "Secret#123", phone: "9876543210", email: "bm@example.com", role: "BRANCH_MANAGER" };
    const made = await as(boss).post("/api/users").send({ ...body, branch_id: vja });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.branch_id).toBe(vja);
    const { password: _p, ...saved } = body;
    expect((await as(boss).put(`/api/users/${made.body.id}`).send({ ...saved, branch_id: null })).body.branch_id).not.toBeNull();
    // The Operations Head is head office's again, and takes no branch.
    await expect(prisma.user.update({ where: { id: head.id }, data: { branch_id: vja } }).then((u) => u.branch_id)).resolves.toBeNull();
  });

  it("sees its own branch's orders and reports with their amounts, and no page about the whole company", async () => {
    const seen = (await as(vjaHead).get(`/api/reports/register/orders?from=${today()}&to=${today()}`)).body.rows.map((r: any) => r.order_no);
    expect(seen).toContain(orders.get("VJA")!.order_no);
    expect(seen).not.toContain(orders.get("HYD")!.order_no);
    for (const url of ["/api/banks", "/api/admin/audit-log"]) {
      expect((await as(vjaHead).get(url)).status, url).toBe(403);
      expect((await as(head).get(url)).status, url).toBe(200);
    }
    const order = await as(vjaHead).get(`/api/orders/${orders.get("VJA")!.id}`);
    expect(order.status).toBe(200);
    expect(JSON.stringify(order.body)).toContain("10000");
    expect((await as(vjaHead).get(`/api/orders/${orders.get("HYD")!.id}`)).status).toBe(404);
  });

  it("gets the overview of its branch, and never the profit", async () => {
    const [mine, whole] = [await as(vjaHead).get("/api/dashboard/ops-head"), await as(head).get("/api/dashboard/ops-head")];
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    const paid = (r: typeof mine) => r.body.pipeline.reduce((n: number, p: any) => n + p.count, 0);
    expect(paid(mine)).toBeGreaterThan(0);
    expect(paid(mine)).toBeLessThan(paid(whole));
    expect((await as(vjaHead).get(`/api/reports/profit?from=${today()}&to=${today()}`)).status).toBe(403);
  });

  it("approves nothing, even when the super admin once allowed it", async () => {
    await prisma.approvalPermission.create({ data: { user_id: vjaHead.id, kind: "REPRINT", allowed: true } });
    const queue = await as(vjaHead).get("/api/approvals/queue");
    expect(queue.body.kinds ?? []).toEqual([]);
    const ask = await prisma.masterNameRequest.create({ data: { kind: "LOCATION", name: uniq("New area "), requested_by: teams[1]!.csm.id } });
    for (const what of ["approve", "reject"]) expect((await as(vjaHead).post(`/api/approvals/name/${ask.id}/${what}`).send({ note: "Ours" })).status, what).toBe(403);
    expect((await prisma.masterNameRequest.findUniqueOrThrow({ where: { id: ask.id } })).status).toBe("PENDING");
    const kinds = (await as(head).get("/api/approvals/queue")).body.kinds.map((k: any) => k.key);
    expect(kinds).toEqual(expect.arrayContaining(["REPRINT", "NEW_CLIENT", "LINE_ITEM", "RATE_CARD"]));
  });

  it("changes nothing of an order", async () => {
    const id = orders.get("VJA")!.id;
    for (const r of [as(vjaHead).post("/api/orders").send({}), as(vjaHead).put(`/api/orders/${id}`).send({}), as(vjaHead).post(`/api/orders/${id}/payments`).send({ amount: 1, paid_on: today() })]) expect((await r).status).toBe(403);
    const note = await as(vjaHead).post(`/api/orders/${id}/notes`).send({ body: "Seen by the branch" });
    expect(note.status, JSON.stringify(note.body)).toBe(201);
    expect((note.body.note ?? note.body).author_role).toBe("BRANCH_MANAGER");
  });
});

describe("Profit & Loss by branch", () => {
  it("puts each cost on its branch and leaves head office's apart", async () => {
    const month = today().slice(0, 7);
    const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
    const url = `/api/reports/profit?from=${month}-01&to=${end}`;
    const byBranch = (body: any) => new Map<string, any>(body.by_branch.map((b: any) => [b.name, b]));
    // The other files leave costs of their own in the shared database.
    const before = byBranch((await as(boss).get(url)).body);
    const cost = (label: string, amount: number, branch_id?: number | null) => as(boss).post("/api/production-costs/overheads").send({ month, label, amount, branch_id });
    expect((await cost("Rent", 3_000, vja)).status).toBe(200);
    expect((await cost("Rent", 9_000)).status).toBe(200);
    expect((await cost("Rent", 1, 999_999)).status).toBe(400);
    const rows = (await as(boss).get("/api/production-costs/overheads")).body.months.find((m: any) => m.month === month).rows;
    expect(rows.map((r: any) => [r.amount, r.branch])).toEqual(expect.arrayContaining([[3_000, "Vijayawada"], [9_000, null]]));

    const all = (await as(boss).get(url)).body;
    const by = byBranch(all);
    expect([...by.keys()]).toEqual(expect.arrayContaining(["Hyderabad", "Vijayawada", "Bangalore", "Head office"]));
    // ₹10,000 of work, 100 sft at ₹5.
    expect(by.get("Bangalore")).toMatchObject({ orders: 1, income: 10_000, expenses: 500, profit: 9_500 });
    expect(by.get("Vijayawada")).toMatchObject({ orders: 1, income: 10_000 });
    expect(by.get("Vijayawada").expenses - before.get("Vijayawada").expenses).toBeCloseTo(3_000, 2);
    expect(by.get("Head office").expenses - (before.get("Head office")?.expenses ?? 0)).toBeCloseTo(9_000, 2);
    expect(by.get("Hyderabad").expenses).toBe(before.get("Hyderabad").expenses);
    // The rows add up to the company's own figure.
    expect(all.by_branch.reduce((n: number, b: any) => n + b.profit, 0)).toBeCloseTo(all.totals.net, 2);

    const one = (await at(boss, url, vja)).body;
    expect(one.by_branch).toEqual([]);
    expect(one.totals.net).toBeCloseTo(by.get("Vijayawada").profit, 2);
    expect((await as(admin).get(url)).status).toBe(403);
  });
});

describe("head office people who also work as staff", () => {
  it("find the leads they were given while acting as a CSM", async () => {
    const both = await prisma.user.update({ where: { id: (await makeUser("ACCOUNTS")).id }, data: { extra_roles: ["CSM"] } });
    expect(both.branch_id).toBeNull();
    const lead = await prisma.lead.create({ data: { lead_no: uniq("L"), company_name: "Walk in", contact_name: "A", mobile: "9999999999", area_name: teams[0]!.area, source: "Other", requirements: "Board", created_by: both.id, csm_user_id: both.id, status: "ASSIGNED" } });
    const cookie = `token=${jwt.sign({ id: both.id, active_role: "CSM" }, process.env.JWT_SECRET!)}`;
    const inRole = await request(app).get("/api/leads").set("Cookie", cookie);
    expect(inRole.status, JSON.stringify(inRole.body)).toBe(200);
    expect(JSON.stringify(inRole.body)).toContain(lead.lead_no);
  });
});

describe("opening and closing", () => {
  it("is the super admin's, and refuses a branch with people or open orders", async () => {
    expect((await as(admin).post(`/api/branches/${blr}/close`)).status).toBe(403);
    expect((await as(boss).post(`/api/branches/${HYD}/close`)).status).toBe(400);
    const shut = await as(boss).post(`/api/branches/${blr}/close`);
    expect(shut.status).toBe(409);
    expect(shut.body.message).toBe("Bangalore still has 4 staff. Move or finish them first.");
    const needs = (await as(admin).get("/api/branches")).body.branches.find((b: any) => b.id === blr).needs;
    expect(needs).toEqual(expect.arrayContaining(["Branch Manager", "a machine for each line item it makes"]));
    expect(needs).not.toContain("CSM");

    await prisma.user.updateMany({ where: { branch_id: blr }, data: { is_active: false } });
    expect((await as(boss).post(`/api/branches/${blr}/close`)).body.branch.is_active).toBe(false);
    expect((await as(boss).post(`/api/branches/${blr}/open`)).body.branch.is_active).toBe(true);
  });
});
