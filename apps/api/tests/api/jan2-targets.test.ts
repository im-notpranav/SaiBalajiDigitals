import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";
import { addMonths, thisMonth } from "../../src/services/csm-targets";

/** A CSM's target as salary times, a typed amount or a number of orders, and the filters (owner, 2027-01-02). */

type U = Awaited<ReturnType<typeof makeUser>>;
let boss: U, admin: U;
const last = addMonths(thisMonth(), -1), before = addMonths(thisMonth(), -2);
beforeAll(async () => {
  [boss, admin] = [await makeUser("ADMIN"), await makeUser("ADMIN")];
  await prisma.user.update({ where: { id: boss.id }, data: { is_super_admin: true } });
  await prisma.user.update({ where: { id: admin.id }, data: { is_super_admin: false } });
});

const setTarget = (u: U, body: object, who: U = boss) => as(who).put(`/api/csm-targets/setup/${u.id}`).send({ from: before, salary: 100, ...body });
const list = async (who: U, month = last) => (await as(who).get(`/api/csm-targets?month=${month}`)).body;
const rowOf = async (u: U, month = last, who: U = admin) => (await list(who, month)).rows.find((r: any) => r.user_id === u.id);
/** An order of a month, with what makes it count or not. */
async function order(u: U, month = last, over: object = {}) {
  const { order: o } = await makeOrder(u, { installed: true });
  return prisma.order.update({ where: { id: o.id }, data: { date: new Date(`${month}-15T06:00:00Z`), ...over } });
}
const bill = async (u: U, amount: number, month = last) =>
  prisma.invoice.create({ data: { order_id: (await order(u, before)).id, invoice_no: uniq("J"), bill_amount: amount, tax_amount: 0, billing_date: new Date(`${month}-15T06:00:00Z`) } });
const decide = (u: U, more: object = {}) => as(admin).post("/api/csm-targets/incentives").send({ user_id: u.id, month: last, eligible: true, ...more });

describe("the three ways to set a target", () => {
  it("needs the salary on every one, and what the basis is made from", async () => {
    const u = await makeUser("CSM");
    expect((await setTarget(u, { basis: "AMOUNT", target: 5000 }, admin)).status).toBe(403);
    for (const bad of [{ basis: "AMOUNT" }, { basis: "AMOUNT", target: 0 }, { basis: "AMOUNT", target: 5000, salary: 0 }, { basis: "ORDERS" }, { basis: "ORDERS", order_target: 2.5 }, { basis: "ORDERS", order_target: 50, salary: 0 }, { basis: "OTHER" }])
      expect((await setTarget(u, bad)).status, JSON.stringify(bad)).toBe(400);
    expect(await prisma.csmTarget.count({ where: { user_id: u.id } })).toBe(0);

    expect((await setTarget(u, {})).body).toEqual({ target: 7500, order_target: null });
    expect((await setTarget(u, { basis: "AMOUNT", target: 5000, order_target: 9 })).body).toEqual({ target: 5000, order_target: null });
    expect((await setTarget(u, { basis: "ORDERS", order_target: 50, target: 9 })).body).toEqual({ target: 7500, order_target: 50 });
    const saved = await prisma.csmTarget.findFirstOrThrow({ where: { user_id: u.id } });
    expect({ basis: saved.basis, salary: Number(saved.salary), target: Number(saved.target) }).toEqual({ basis: "ORDERS", salary: 100, target: 7500 });
    const note = await prisma.notification.findFirstOrThrow({ where: { user_id: u.id }, orderBy: { id: "desc" } });
    expect(note.body).toContain("50 orders");
    // Back on the salary, nothing of the orders stays behind.
    await setTarget(u, {});
    expect(await prisma.csmTarget.findFirst({ where: { user_id: u.id } })).toMatchObject({ basis: "SALARY", order_target: null });
  });

  it("works a typed amount as the salary one works", async () => {
    const u = await makeUser("CSM");
    await setTarget(u, { basis: "AMOUNT", target: 1000 });
    await bill(u, 1500);
    expect(await rowOf(u)).toMatchObject({ basis: "AMOUNT", target: 1000, order_target: null, orders_done: null, achieved: 1500, percent: 150, reached: true, excess: 500, calculated: 7.5 });
  });

  it("counts the orders the CSM made in the month, and leaves the slabs on billing", async () => {
    const u = await makeUser("CSM");
    await setTarget(u, { basis: "ORDERS", order_target: 2 });
    await order(u);
    await order(u, before);
    await order(u, last, { status: "Completed", cancelled_at: new Date() });
    await order(u, last, { is_general: true });
    await order(u, last, { is_lump_sum: true });
    const free = await order(u);
    await prisma.orderItem.updateMany({ where: { order_id: free.id }, data: { remarks: "FreeOfCost", remarks_confirmed: true } });
    expect(await rowOf(u)).toMatchObject({ basis: "ORDERS", target: 7500, order_target: 2, orders_done: 1, percent: 50, reached: false, calculated: 0 });
    expect((await rowOf(u, before)).orders_done).toBe(1);
    await bill(u, 8500);
    // Above the rupees though short of the orders: the incentive is earned all the same.
    expect(await rowOf(u)).toMatchObject({ orders_done: 1, reached: false, achieved: 8500, excess: 1000, calculated: 15, incentive: { state: "OPEN" } });
    await order(u);
    for (const who of [admin, u]) expect(await rowOf(u, last, who)).toMatchObject({ orders_done: 2, percent: 100, reached: true, calculated: 15 });

    const wide = await as(u).get(`/api/reports/register/targets?from=${last}-01&to=${last}-28&view=detailed`);
    expect(wide.body.view.rows[0]).toMatchObject({ orders: "2 of 2 orders", reached: 1, achieved: 8500 });
    const two = await as(u).get(`/api/reports/register/targets?from=${before}-01&to=${last}-28&view=simple`);
    expect(two.body.view.rows[0]).toMatchObject({ reached: 1 });
    expect(two.body.view.rows[0].orders).toMatch(/ of 4 orders$/);
  });

  it("keeps the count a month was decided on, and takes a new one when it is decided again", async () => {
    const u = await makeUser("CSM");
    await setTarget(u, { basis: "ORDERS", order_target: 3 });
    await order(u);
    await bill(u, 8500);
    expect((await decide(u)).status).toBe(200);
    await order(u);
    expect(await rowOf(u)).toMatchObject({ orders_done: 1, incentive: { state: "ELIGIBLE", changed: false } });
    expect(await prisma.csmIncentive.findFirst({ where: { user_id: u.id } })).toMatchObject({ basis: "ORDERS", order_target: 3, orders_done: 1 });
    expect((await setTarget(u, { basis: "AMOUNT", target: 1 })).status).toBe(409);
    expect((await decide(u)).status).toBe(200);
    expect((await rowOf(u)).orders_done).toBe(2);
  });
});

describe("the Admin's filters", () => {
  it("go into the Excel file and the report too", async () => {
    const [north, south] = await Promise.all([uniq("North "), uniq("South ")].map((name) => prisma.branch.create({ data: { name, code: uniq("B").slice(-6), is_active: true } })));
    const [a, b] = [await makeUser("CSM"), await makeUser("CSM")];
    await prisma.user.update({ where: { id: a.id }, data: { branch_id: north!.id } });
    await prisma.user.update({ where: { id: b.id }, data: { branch_id: south!.id } });
    try {
      await setTarget(a, { basis: "AMOUNT", target: 1000 });
      await setTarget(b, { basis: "ORDERS", order_target: 5 });
      await bill(a, 2000);
      expect((await rowOf(a)).branch).toEqual({ id: north!.id, name: north!.name });
      const names = async (q: string) => {
        const r = await as(admin).get(`/api/reports/register/targets?from=${last}-01&to=${last}-28&view=detailed&${q}`);
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        return r.body.view.rows.map((x: any) => x.csm) as string[];
      };
      expect(await names(`branch=${north!.id}`)).toEqual([a.name]);
      expect(await names(`q=${encodeURIComponent(south!.name)}`)).toEqual([b.name]);
      expect(await names(`csm=${b.id}`)).toEqual([b.name]);
      for (const [q, has, not] of [["basis=ORDERS", b, a], ["basis=AMOUNT", a, b], ["reached=yes", a, b], ["reached=no", b, a], ["decision=OPEN", a, b], ["decision=BELOW", b, a]] as const) {
        const got = await names(q);
        expect([got.includes(has.name), got.includes(not.name), got.includes("Sai Balaji Digitals")], q).toEqual([true, false, false]);
      }
      expect(await names(`branch=${north!.id}&reached=no`)).toEqual([]);

      const file = await as(admin).get(`/api/reports/register/targets/export?from=${last}-01&to=${last}-28&branch=${south!.id}&basis=ORDERS`).buffer(true).parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on("data", (d: Buffer) => parts.push(d));
        res.on("end", () => cb(null, Buffer.concat(parts)));
      });
      expect(file.status).toBe(200);
      const text = JSON.stringify(xlsx.utils.sheet_to_json(xlsx.read(file.body, { type: "buffer" }).Sheets["Detailed View"]!, { header: 1 }));
      expect(text).toContain(b.name);
      expect(text).toContain("0 of 5 orders");
      expect(text).toContain(`Branch: ${south!.name}`);
      expect(text).not.toContain(a.name);
      // A CSM's own file is theirs whatever is asked.
      expect((await as(b).get(`/api/reports/register/targets?from=${last}-01&to=${last}-28&view=detailed&branch=${north!.id}&q=zzz`)).body.view.rows.map((x: any) => x.csm)).toEqual([b.name]);
    } finally {
      await prisma.user.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { branch_id: null } });
      await prisma.branch.updateMany({ where: { id: { in: [north!.id, south!.id] } }, data: { is_active: false } });
    }
  });
});
