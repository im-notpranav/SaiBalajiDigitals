import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeUser, prisma, uniq } from "./helpers";

/** A cost on one line of one order, the expenses box on the order page, and the holiday list (owner, 2026-12-29). */

type U = Awaited<ReturnType<typeof makeUser>>;
let owner: U, admin: U, head: U, csm: U, accounts: U, paster: U;
const flex = uniq("Flex "), vinyl = uniq("Vinyl "), client = uniq("Cost client ");

/** 100 sft billed, 40 sft reprinted and 20 sft free, all Flex, with 300 paid and 150 on the way. */
async function order() {
  const o = await prisma.order.create({
    data: { order_no: uniq("C"), client_name: client, creator_name: csm.name, created_by: csm.id, status: "Active", stores: { create: [{ s_no: 1, store_name: "Main", location: "Hyderabad" }] } },
    include: { stores: true },
  });
  const ids: number[] = [];
  for (const [i, [sft, remarks]] of ([[100, null], [40, "Reprint"], [20, "FreeOfCost"]] as const).entries()) {
    const l = await prisma.orderItem.create({
      data: { order_id: o.id, order_store_id: o.stores[0]!.id, s_no: i + 1, media: flex, width_inches: 120, height_inches: sft * 1.2, qty: 1, total_sft: sft, rate: 12, amount: sft * 12, ...(remarks ? { remarks, remarks_confirmed: true } : {}) },
    });
    ids.push(l.id);
  }
  for (const [status, amount] of [["PAID", 300], ["PAYMENT_PENDING", 150]] as const)
    await prisma.paymentRequest.create({ data: { order_id: o.id, requested_by: paster.id, upi_id: "test@upi", amount, paid_amount: status === "PAID" ? amount : null, paid_at: status === "PAID" ? new Date() : null, purpose: "Travel", bill_details_required: false, route: "ADMIN_THEN_CCM", status, idempotency_key: uniq("k") } });
  return { ...o, ids };
}
const expenses = async (u: U, id: number) => (await as(u).get(`/api/reports/order-expenses/${id}`)).body;

beforeAll(async () => {
  [owner, admin, head, csm, accounts, paster] = [await makeUser("ADMIN", { is_super_admin: true }), await makeUser("ADMIN"), await makeUser("OPERATIONS_HEAD"), await makeUser("CSM"), await makeUser("ACCOUNTS"), await makeUser("PASTER")];
  await addMasters({ clients: [client], media: [flex, vinyl], locations: ["Hyderabad"] });
  const m = await prisma.media.findUniqueOrThrow({ where: { name: flex } });
  await as(owner).put(`/api/production-costs/${m.id}`).send({ rate: 5 });
});

describe("the expenses on an order", () => {
  it("the Super Admin sees the cost and the profit; another admin the payments and the split alone", async () => {
    const o = await order();
    const full = await expenses(owner, o.id);
    expect(full).toMatchObject({ paid: 300, expected: 150, profit: { row: { income: 1200, production: 800, payments: 300, profit: 100 } } });
    expect(full.division.map((d: any) => [d.kind, d.sft, d.worth, d.cost])).toEqual(expect.arrayContaining([["Normal", 100, 1200, 500], ["Reprint", 40, 480, 200], ["Free of cost", 20, 240, 100]]));
    const part = await expenses(admin, o.id);
    expect(part).toMatchObject({ paid: 300, expected: 150 });
    expect(part.division.map((d: any) => d.sft).sort((a: number, b: number) => a - b)).toEqual([20, 40, 100]);
    expect(JSON.stringify(part)).not.toMatch(/"(cost|profit|production|usual|own)"/);
    for (const u of [head, csm, accounts, paster]) expect((await as(u).get(`/api/reports/order-expenses/${o.id}`)).status, u.role).toBe(403);
    expect((await as(owner).get("/api/reports/order-expenses/99999999")).status).toBe(404);
  });
});

describe("the cost of one line", () => {
  it("counts for that order only, reaches Profit & Loss, and can go back", async () => {
    const [o, other] = [await order(), await order()];
    const url = `/api/production-costs/lines/${o.ids[0]}`;
    for (const u of [admin, head, csm, accounts]) {
      expect((await as(u).put(url).send({ rate: 1, per_piece: false })).status, u.role).toBe(403);
      expect((await as(u).delete(url)).status, u.role).toBe(403);
    }
    expect((await as(owner).put(url).send({ rate: 8, per_piece: false })).status).toBe(200);
    expect((await expenses(owner, o.id)).profit.row).toMatchObject({ production: 1100, profit: -200 });
    expect((await expenses(owner, other.id)).profit.row.production).toBe(800);
    const line = (await as(owner).get(`/api/reports/profit/order/${o.id}`)).body.lines.find((l: any) => l.id === o.ids[0]);
    expect(line).toMatchObject({ own: true, usual: { rate: 5 }, cost: { cost: 800 } });
    await as(owner).put(url).send({ rate: 70, per_piece: true });
    expect((await expenses(owner, o.id)).profit.row.production).toBe(370);
    expect((await as(owner).delete(url)).status).toBe(200);
    expect((await expenses(owner, o.id)).profit.row.production).toBe(800);
  });

  it("refuses a wrong cost, a line that is gone, and square feet on a line with no size", async () => {
    const o = await order();
    const url = `/api/production-costs/lines/${o.ids[0]}`;
    expect((await as(owner).put(url).send({ rate: -1, per_piece: false })).status).toBe(400);
    expect((await as(owner).put(url).send({ rate: "x", per_piece: false })).status).toBe(400);
    expect((await as(owner).put("/api/production-costs/lines/99999999").send({ rate: 1, per_piece: false })).status).toBe(404);
    await prisma.orderItem.update({ where: { id: o.ids[0]! }, data: { total_sft: 0 } });
    expect((await as(owner).put(url).send({ rate: 5, per_piece: false })).status).toBe(400);
    expect((await as(owner).put(url).send({ rate: 5, per_piece: true })).status).toBe(200);
  });

  it("is in no reply that carries the order to anyone else", async () => {
    const o = await order();
    await as(owner).put(`/api/production-costs/lines/${o.ids[0]}`).send({ rate: 7654.32, per_piece: false });
    for (const u of [admin, head, csm, accounts]) {
      for (const url of [`/api/orders/${o.id}`, "/api/orders", "/api/admin/audit-logs"]) expect(JSON.stringify((await as(u).get(url)).body), `${u.role} ${url}`).not.toMatch(/7654/);
    }
  });

  it("goes when the line is changed to another line item, and stays on any other edit", async () => {
    const o = await order();
    await as(owner).put(`/api/production-costs/lines/${o.ids[0]}`).send({ rate: 8, per_piece: false });
    const save = async (media: string) => {
      const lines = await prisma.orderItem.findMany({ where: { order_id: o.id }, orderBy: { s_no: "asc" } });
      const res = await as(admin).put(`/api/orders/${o.id}`).send({
        items: lines.map((i) => ({ id: i.id, media: i.id === o.ids[0] ? media : i.media, width_inches: Number(i.width_inches), height_inches: Number(i.height_inches), qty: Number(i.qty), rate: Number(i.rate) })),
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return prisma.orderItemCost.count({ where: { order_item_id: o.ids[0] } });
    };
    expect(await save(flex)).toBe(1);
    expect(await save(vinyl)).toBe(0);
  });
});

describe("the holiday list", () => {
  it("an admin adds, changes and removes a day; a day twice or a wrong year is refused", async () => {
    const day = "2031-03-05";
    const made = await as(admin).post("/api/holidays").send({ day, name: "Holi" });
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
    const mine = async () => { const b = (await as(paster).get("/api/holidays")).body; return (Array.isArray(b) ? b : b.holidays ?? b.items).find((h: any) => h.day.startsWith("2031-03")); };
    const row = await mine();
    expect(row).toMatchObject({ day, name: "Holi" });
    expect((await as(admin).post("/api/holidays").send({ day, name: "Again" })).status).toBeGreaterThanOrEqual(400);
    expect((await as(admin).post("/api/holidays").send({ day: "0027-01-14", name: "Sankranti" })).status).toBe(400);
    expect((await as(csm).post("/api/holidays").send({ day: "2031-03-06", name: "Mine" })).status).toBe(403);
    expect((await as(admin).put(`/api/holidays/${row.id}`).send({ day: "2031-03-07", name: "Holi" })).status).toBe(200);
    expect((await mine()).day).toBe("2031-03-07");
    expect((await as(admin).delete(`/api/holidays/${row.id}`)).status).toBeLessThan(300);
    expect(await mine()).toBeUndefined();
  });
});
