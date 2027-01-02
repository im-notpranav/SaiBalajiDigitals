import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeUser, prisma, uniq } from "./helpers";

/** What an order cost beside its lines and payments (owner, 2027-01-02; docs/planning/JAN2_CHANGES.md part C). */

type U = Awaited<ReturnType<typeof makeUser>>;
let owner: U, admin: U, head: U, keeper: U, csm: U, paster: U, box: U;
const flex = uniq("Flex "), share = uniq("Share item "), client = uniq("Cost client ");
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const day = new Date(`${today()}T00:00:00Z`);

const order = async (media = flex, over: Record<string, unknown> = {}, line: Record<string, unknown> = {}) => {
  const o = await prisma.order.create({ data: { order_no: uniq("C"), client_name: client, creator_name: csm.name, created_by: csm.id, status: "Active", ...over, stores: { create: [{ s_no: 1, store_name: "Main", location: "Hyderabad" }] } }, include: { stores: true } });
  const i = await prisma.orderItem.create({ data: { order_id: o.id, order_store_id: o.stores[0]!.id, s_no: 1, media, width_inches: 120, height_inches: 120, qty: 1, total_sft: 100, rate: 12, amount: 1200, ...line } });
  return { id: o.id, item: i.id };
};
const general = async () => (await prisma.order.create({ data: { order_no: uniq("G"), client_name: "Office Repairs", creator_name: "Office", is_general: true } })).id;
const bill = async (over: Record<string, unknown>) => {
  const res = await as(keeper).post("/api/inventory/purchases").send({ bill_date: today(), supplier_name: "Sri Lights", bill_no: uniq("B"), amount: 400, ...over });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
};
const paidBy = (paid_mode: string, link: { petty_entry_id?: number; payment_request_id?: number } = {}) => ({ paid: { paid_on: today(), paid_mode, paid_by_id: admin.id, ...link } });
const fromPetty = (e: { id: number }, mode = "Petty Cash") => paidBy(mode, { petty_entry_id: e.id });
const fromRequest = (r: { id: number }) => paidBy("Payment Request", { payment_request_id: r.id });
const payLater = (id: number, body: Record<string, unknown>) => as(keeper).put(`/api/inventory/purchases/${id}/pay`).send((body as { paid: object }).paid);
const nameOf = async (id: number) => (await prisma.stockItem.findUniqueOrThrow({ where: { id } })).name;
const petty = (order_id: number | null, moves: [kind: "GIVEN" | "EXTRA" | "RETURNED", amount: number][], category = "Travel") =>
  prisma.pettyEntry.create({
    data: {
      user_id: box.id, branch_id: 1, day, person_name: "Ravi", order_id, category, details: "For the job",
      moves: { create: moves.map(([kind, amount]) => ({ user_id: box.id, branch_id: 1, kind, mode: "CASH" as const, amount, day })) },
    },
  });
const request = (order_id: number, amount: number, category = "MATERIAL") =>
  prisma.paymentRequest.create({ data: { order_id, requested_by: paster.id, upi_id: "test@upi", amount, paid_amount: amount, paid_at: new Date(), purpose: "Bought", category: category as never, bill_details_required: false, route: "ADMIN_THEN_CCM", status: "PAID", idempotency_key: uniq("k") } });
const item = async (cost_rate: number | null, name = uniq("Item ")) => {
  const made = await as(admin).post("/api/inventory/items").send({ name, unit: "PIECE", cost_rate });
  await as(keeper).post("/api/inventory/count").send({ item_id: made.body.id, counted: 100, reason: "Opening stock" });
  return made.body.id as number;
};
const move = async (what: "out" | "return", order_id: number, item_id: number, qty: number) => {
  const res = await as(keeper).post(`/api/inventory/${what}`).send({ order_id, person_id: paster.id, lines: [{ item_id, qty }] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
};
const expenses = async (u: U, id: number) => (await as(u).get(`/api/reports/order-expenses/${id}`)).body;
const row = async (id: number) => (await expenses(owner, id)).profit.row;
const company = async () => {
  const b = (await as(owner).get(`/api/reports/profit?from=${today()}&to=${today()}`)).body;
  const of = (kind: string) => b.company.find((c: any) => c.kind === kind).amount as number;
  return { petty: of("Petty cash"), purchases: of("Purchases"), material: of("Material given out"), general: of("General expenses"), total: b.totals.company as number };
};
/** What the office's own costs went up by. */
const added = async (run: () => Promise<unknown>) => {
  const before = await company();
  await run();
  const after = await company();
  return Object.fromEntries(Object.entries(after).map(([k, v]) => [k, Math.round((v - before[k as keyof typeof before]) * 100) / 100]));
};

beforeAll(async () => {
  [owner, admin, head, keeper, csm, paster, box] = [await makeUser("ADMIN", { is_super_admin: true }), await makeUser("ADMIN"), await makeUser("OPERATIONS_HEAD"), await makeUser("INVENTORY_EXECUTIVE"), await makeUser("CSM"), await makeUser("PASTER"), await makeUser("PETTY_CASH_EXECUTIVE")];
  await addMasters({ clients: [client], media: [flex, share], locations: ["Hyderabad"] });
  for (const [name, rate] of [[flex, 5], [share, 2]] as const) {
    const m = await prisma.media.findUniqueOrThrow({ where: { name } });
    await as(owner).put(`/api/production-costs/${m.id}`).send({ rate });
  }
});

describe("an order's costs", () => {
  it("add its purchase bills, the material it kept and its petty cash", async () => {
    const o = await order();
    const i = await item(50);
    await bill({ order_id: o.id, lines: [{ item_id: i, qty: 5 }] });
    await move("out", o.id, i, 4);
    await move("return", o.id, i, 1);
    await petty(o.id, [["GIVEN", 100], ["EXTRA", 20], ["RETURNED", 30]]);
    // 500 to make, 400 bought, 3 x 50 of material, 90 of petty cash.
    expect(await row(o.id)).toMatchObject({ production: 500, purchases: 400, material: 150, petty: 90, expenses: 1140, profit: 60 });
    const full = await expenses(owner, o.id);
    expect(full.others.map((x: any) => [x.label, x.amount])).toEqual([["Purchases", 400], ["Material given", 150], ["Petty cash", 90]]);
    expect(full.total).toBe(640);
  });

  it("show an Admin the purchases, material and petty cash, with no cost to make and no profit", async () => {
    const o = await order();
    const i = await item(50);
    await bill({ order_id: o.id });
    await move("out", o.id, i, 1);
    const seen = await expenses(admin, o.id);
    expect(seen.others).toHaveLength(2);
    expect(JSON.stringify(seen)).not.toMatch(/"(cost|profit|production|usual|own|cost_rate)"/);
    expect((await as(head).get(`/api/reports/order-expenses/${o.id}`)).status).toBe(403);
  });

  it("are not known while a stock item it used has no cost, and are once the Admin sets it", async () => {
    const o = await order();
    const i = await item(null);
    await move("out", o.id, i, 2);
    const name = (await prisma.stockItem.findUniqueOrThrow({ where: { id: i } })).name;
    expect(await row(o.id)).toMatchObject({ profit: null, missing: [`${name} (stock item)`] });
    await as(admin).put(`/api/inventory/items/${i}`).send({ cost_rate: 30 });
    expect(await row(o.id)).toMatchObject({ material: 60, missing: [] });
  });

  it("go with the order when it is joined to another, and keep it from being deleted", async () => {
    const o = await order();
    await bill({ order_id: o.id });
    const res = await as(owner).delete(`/api/orders/${o.id}`);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.body.message).toContain("Money was spent or material was given out");
    const into = await order();
    await move("out", o.id, await item(10), 3);
    await petty(o.id, [["GIVEN", 25]]);
    const ask = await as(csm).post(`/api/orders/${into.id}/change-requests`).send({ kind: "COMBINE_ORDERS", other_order_id: o.id, reason: "Same visit" });
    expect(ask.status, JSON.stringify(ask.body)).toBe(201);
    const done = await as(admin).post(`/api/change-requests/${ask.body.request.id}/approve`).send({});
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await row(into.id)).toMatchObject({ purchases: 400, material: 30, petty: 25 });
  });
});

describe("nothing is counted twice", () => {
  it("a bill paid from petty cash counts once, and what the entry was above it still counts", async () => {
    const o = await order();
    await bill({ order_id: o.id, ...fromPetty(await petty(o.id, [["GIVEN", 400]], "Purchase")) });
    expect(await row(o.id)).toMatchObject({ purchases: 400, petty: 0, expenses: 900 });
    const more = await order();
    await bill({ order_id: more.id, ...fromPetty(await petty(more.id, [["GIVEN", 450]], "Purchase")) });
    expect(await row(more.id)).toMatchObject({ purchases: 400, petty: 50, expenses: 950 });
    const less = await order();
    await bill({ order_id: less.id, ...fromPetty(await petty(less.id, [["GIVEN", 300]], "Purchase")) });
    expect(await row(less.id)).toMatchObject({ purchases: 400, petty: 0, expenses: 900 });
  });

  it("a bill on an order whose petty cash entry has no order", async () => {
    const o = await order();
    expect(await added(async () => { const e = await petty(null, [["GIVEN", 400]], "Purchase"); await bill({ order_id: o.id, ...fromPetty(e) }); })).toMatchObject({ petty: 0, total: 0 });
    expect(await row(o.id)).toMatchObject({ purchases: 400, petty: 0, expenses: 900 });
  });

  it("a bill on an order whose payment request is on a general number", async () => {
    const [o, g] = [await order(), await general()];
    expect(await added(async () => { const r = await request(g, 400); await bill({ order_id: o.id, ...fromRequest(r) }); })).toMatchObject({ general: 0, total: 0 });
    expect(await row(o.id)).toMatchObject({ purchases: 400, payments: 0, expenses: 900 });
    const own = await order();
    await bill({ order_id: own.id, ...fromRequest(await request(own.id, 400)) });
    expect(await row(own.id)).toMatchObject({ purchases: 400, payments: 0, expenses: 900 });
  });

  it("a stock bill paid by a petty cash entry on a real order costs when its material is given out", async () => {
    const [o, i] = [await order(), await item(40)];
    const e = await petty(o.id, [["GIVEN", 400]], "Purchase");
    expect(await added(() => bill({ lines: [{ item_id: i, qty: 10 }], ...fromPetty(e) }))).toMatchObject({ total: 0 });
    expect(await row(o.id)).toMatchObject({ petty: 0, expenses: 500 });
    await move("out", o.id, i, 10);
    expect(await row(o.id)).toMatchObject({ material: 400, petty: 0, expenses: 900 });
  });

  it("one entry may pay several bills, and no more once all of it is taken", async () => {
    const o = await order();
    const e = await petty(o.id, [["GIVEN", 1000]], "Purchase");
    await bill({ order_id: o.id, ...fromPetty(e) });
    await bill({ order_id: o.id, amount: 600, ...fromPetty(e, "Cash") });
    expect(await row(o.id)).toMatchObject({ purchases: 1000, petty: 0 });
    const third = await bill({ order_id: o.id });
    expect((await payLater(third.id, fromPetty(e))).status).toBe(409);
  });

  it("petty cash and payment requests need the payment picked; cash may have one", async () => {
    const o = await order();
    const b = await bill({ order_id: o.id });
    const [e, r] = [await petty(o.id, [["GIVEN", 400]], "Purchase"), await request(o.id, 400)];
    for (const wrong of [paidBy("Petty Cash"), paidBy("Payment Request"), fromPetty(e, "Payment Request"), paidBy("Cash", { petty_entry_id: e.id, payment_request_id: r.id })]) expect((await payLater(b.id, wrong)).status).toBe(400);
    await prisma.paymentRequest.update({ where: { id: r.id }, data: { status: "PAYMENT_PENDING" } });
    expect((await payLater(b.id, fromRequest(r))).status).toBe(404);
    expect((await payLater(b.id, paidBy("Cash"))).body).toMatchObject({ paid_from: null, maybe_twice: { kind: "petty", id: e.id } });
    expect((await payLater(b.id, fromPetty(e, "Cash"))).body).toMatchObject({ paid_mode: "Cash", paid_from: { kind: "petty", id: e.id, amount: 400 }, maybe_twice: null });
    // Marked paid by mistake: the link goes with it. An entry deleted leaves the bill with its full cost.
    expect((await as(keeper).delete(`/api/inventory/purchases/${b.id}/pay`)).body).toMatchObject({ paid_on: null, paid_from: null });
    await payLater(b.id, fromPetty(e));
    await prisma.pettyEntry.delete({ where: { id: e.id } });
    expect(await row(o.id)).toMatchObject({ purchases: 400, petty: 0 });
  });

  it("the likely payments come with this order's first, and what is left of each", async () => {
    const o = await order();
    const elsewhere = await petty(null, [["GIVEN", 400]], "Purchase");
    const lunch = await petty(o.id, [["GIVEN", 90]], "Lunch");
    const [e, r] = [await petty(o.id, [["GIVEN", 700]], "Purchase"), await request(o.id, 400)];
    await bill({ order_id: o.id, amount: 300, ...fromPetty(e) });
    const res = await as(keeper).get(`/api/inventory/purchases/payments?amount=400&order_id=${o.id}&day=${today()}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const list = res.body.payments as any[];
    expect(list.slice(0, 2).map((p) => [p.kind, p.id, p.left])).toEqual([["request", r.id, 400], ["petty", e.id, 400]]);
    expect(list.find((p) => p.id === elsewhere.id && p.kind === "petty")).toMatchObject({ amount: 400, order_no: null });
    expect(list.some((p) => p.id === lunch.id && p.kind === "petty")).toBe(false);
    expect((await as(csm).get(`/api/inventory/purchases/payments?amount=400&day=${today()}`)).status).toBe(403);
  });

  it("an unpaid bill beside petty cash of the same amount is flagged until it is linked, and both count", async () => {
    const o = await order();
    const e = await petty(o.id, [["GIVEN", 400]], "Purchase");
    const b = await bill({ order_id: o.id });
    expect(b.maybe_twice).toMatchObject({ kind: "petty", id: e.id });
    expect(await row(o.id)).toMatchObject({ purchases: 400, petty: 400 });
    const shown = async (u: U) => (await expenses(u, o.id)).others.find((x: any) => x.label === "Purchases");
    expect(await shown(admin)).toMatchObject({ bill_id: b.id, twice: { kind: "petty", id: e.id } });
    const register = (await as(keeper).get(`/api/inventory/purchases?order_id=${o.id}`)).body.bills;
    expect(register[0].maybe_twice).toMatchObject({ id: e.id });
    await payLater(b.id, fromPetty(e));
    expect((await shown(admin)).twice).toBeUndefined();
    expect(await row(o.id)).toMatchObject({ purchases: 400, petty: 0 });
    // A paid material request of the same amount is asked about too; other petty cash is not.
    const p = await order();
    const r = await request(p.id, 400);
    await petty(p.id, [["GIVEN", 400]], "Travel");
    expect((await bill({ order_id: p.id })).maybe_twice).toMatchObject({ kind: "request", id: r.id });
  });

  it("two real costs of the same amount are never taken for one", async () => {
    const o = await order();
    await petty(o.id, [["GIVEN", 400]], "Purchase");
    await bill({ order_id: o.id, ...paidBy("UPI") });
    expect(await row(o.id)).toMatchObject({ purchases: 400, petty: 400, expenses: 1300 });
  });
});

describe("a line whose own item was given from stock", () => {
  it("costs that material and not its making; a line without it stays as it was", async () => {
    const o = await order();
    const i = await item(30, flex.toUpperCase());
    expect(await row(o.id)).toMatchObject({ production: 500, material: 0 });
    await move("out", o.id, i, 4);
    expect(await row(o.id)).toMatchObject({ production: 0, material: 120, expenses: 120, missing: [] });
    const full = await expenses(owner, o.id);
    expect(full.profit.lines[0].cost).toMatchObject({ cost: 0, from_stock: true });
    await move("return", o.id, i, 4);
    expect(await row(o.id)).toMatchObject({ production: 500, material: 0 });
    // Material of another name is beside the line, as before.
    await move("out", o.id, await item(10), 2);
    expect(await row(o.id)).toMatchObject({ production: 500, material: 20 });
  });

  it("marked with a cost of exactly 2, costs 70% of its amount and the material is left out", async () => {
    const box2 = uniq("Floor Mat Box ");
    await addMasters({ media: [box2] });
    const i = await item(2, box2);
    const o = await order(box2);
    await move("out", o.id, i, 6);
    expect(await row(o.id)).toMatchObject({ production: 840, material: 0, expenses: 840, missing: [] });
    expect((await expenses(admin, o.id)).others).toEqual([]);
    // No line of that name: the material counts at its cost.
    const p = await order();
    await move("out", p.id, i, 6);
    expect(await row(p.id)).toMatchObject({ production: 500, material: 12 });
    expect((await expenses(owner, p.id)).others[0].what).toBe(await nameOf(i));
  });
});

describe("the office's own costs", () => {
  it("count petty cash on no order, and a purchase that is not stock", async () => {
    expect(await added(() => petty(null, [["GIVEN", 50], ["RETURNED", 10]], "Lunch"))).toMatchObject({ petty: 40, total: 40 });
    expect(await added(() => bill({ amount: 600 }))).toMatchObject({ purchases: 600, total: 600 });
    expect(await added(async () => { const e = await petty(null, [["GIVEN", 250]], "Purchase"); await bill({ amount: 250, ...fromPetty(e) }); })).toMatchObject({ petty: 0, purchases: 250, total: 250 });
  });

  it("count stock only when it is given out, on an order or for the office", async () => {
    const i = await item(50);
    expect(await added(() => bill({ amount: 5000, lines: [{ item_id: i, qty: 10 }] }))).toMatchObject({ purchases: 0, total: 0 });
    const g = await general();
    expect(await added(() => move("out", g, i, 2))).toMatchObject({ material: 100, total: 100 });
    const o = await order();
    expect(await added(() => move("out", o.id, i, 2))).toMatchObject({ total: 0 });
    expect(await row(o.id)).toMatchObject({ material: 100 });
  });

  it("leave out the money that bought stock, from either book", async () => {
    const i = await item(50);
    const lines = [{ item_id: i, qty: 3 }];
    expect(await added(async () => { const e = await petty(null, [["GIVEN", 333]], "Purchase"); await bill({ amount: 333, lines, ...fromPetty(e) }); })).toMatchObject({ petty: 0, total: 0 });
    const g = await general();
    expect(await added(async () => { const r = await request(g, 777); await bill({ amount: 777, order_id: g, lines, ...fromRequest(r) }); })).toMatchObject({ general: 0, total: 0 });
  });
});

describe("a production cost of exactly 2", () => {
  it("is 70% of the line's amount, and any other cost is units by rate", async () => {
    expect(await row((await order(share)).id)).toMatchObject({ production: 840, profit: 360 });
    expect(await row((await order(flex)).id)).toMatchObject({ production: 500 });
    const own = await order(flex);
    await as(owner).put(`/api/production-costs/lines/${own.item}`).send({ rate: 2, per_piece: false });
    expect(await row(own.id)).toMatchObject({ production: 840 });
    await as(owner).put(`/api/production-costs/lines/${own.item}`).send({ rate: 2.01, per_piece: false });
    expect(await row(own.id)).toMatchObject({ production: 201 });
  });

  it("follows the amount after Extra, Less and Revised", async () => {
    const line = (remarks: string, over: Record<string, unknown>) => order(share, {}, { remarks, remarks_confirmed: true, ...over });
    expect((await row((await line("ExtraAmount", { adjustment_amount: 300 })).id)).production).toBe(1050);
    expect((await row((await line("LessAmount", { adjustment_amount: 200 })).id)).production).toBe(700);
    expect((await row((await line("Revised", { original_amount: 900 })).id)).production).toBe(840);
  });
});
