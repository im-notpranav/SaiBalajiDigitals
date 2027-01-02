import * as xlsx from "xlsx";
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/** Stock and purchases (owner, 2027-01-02; docs/planning/JAN2_CHANGES.md part C). */

type U = Awaited<ReturnType<typeof makeUser>>;
let keeper: U, admin: U, ccm: U, accounts: U, branchManager: U, csm: U, paster: U, vjaKeeper: U;
let other: number;
/** A cost no other figure in the tests has, so it can be looked for in whole replies. */
const SECRET = 7531.24;
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

const addItem = async (over: Record<string, unknown> = {}) => {
  const res = await as(admin).post("/api/inventory/items").send({ name: uniq("Item "), unit: "PIECE", cost_rate: SECRET, ...over });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: number; name: string };
};
const count = (item_id: number, counted: number, by = keeper) => as(by).post("/api/inventory/count").send({ item_id, counted, reason: "Opening stock" });
const stockOf = async (id: number, by = keeper): Promise<number> => (await as(by).get("/api/inventory/items")).body.items.find((i: any) => i.id === id).in_stock;
const give = (order_id: number, item_id: number, qty: number, over: Record<string, unknown> = {}, by = keeper) =>
  as(by).post("/api/inventory/out").send({ order_id, person_id: paster.id, lines: [{ item_id, qty }], ...over });
const back = (order_id: number, item_id: number, qty: number) => as(keeper).post("/api/inventory/return").send({ order_id, lines: [{ item_id, qty }] });
const bill = (over: Record<string, unknown> = {}) => ({ bill_date: today(), supplier_name: "Sri Lights", bill_no: uniq("B"), amount: 1180, ...over });
const addBill = (over: Record<string, unknown> = {}, by = keeper) => as(by).post("/api/inventory/purchases").send(bill(over));
const general = () => prisma.order.create({ data: { order_no: uniq("G"), client_name: "Office Repairs", creator_name: "Office", is_general: true } });

beforeAll(async () => {
  other = (await prisma.branch.update({ where: { code: "VJA" }, data: { is_active: true } })).id;
  [keeper, admin, ccm, accounts, branchManager, csm, paster, vjaKeeper] = await Promise.all([
    makeUser("INVENTORY_EXECUTIVE"), makeUser("ADMIN"), makeUser("COST_CONTROL_MANAGER"), makeUser("ACCOUNTS"), makeUser("BRANCH_MANAGER"), makeUser("CSM"), makeUser("PASTER"), makeUser("INVENTORY_EXECUTIVE"),
  ]);
  await prisma.user.update({ where: { id: vjaKeeper.id }, data: { branch_id: other } });
});
// The other files expect one open branch.
afterAll(() => prisma.branch.update({ where: { id: other }, data: { is_active: false } }));

describe("items of stock", () => {
  it("are added and renamed by the Inventory Executive, and their cost is the Admin's alone", async () => {
    const name = uniq("Power Supply ");
    const made = await as(keeper).post("/api/inventory/items").send({ name, unit: "PIECE", low_at: 5 });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await as(keeper).post("/api/inventory/items").send({ name: name.toUpperCase(), unit: "PIECE" })).status).toBe(409);
    expect((await as(keeper).put(`/api/inventory/items/${made.body.id}`).send({ name: `${name} 12V` })).status).toBe(200);
    expect((await as(keeper).put(`/api/inventory/items/${made.body.id}`).send({ cost_rate: 5 })).status).toBe(403);
    expect((await as(keeper).post("/api/inventory/items").send({ name: uniq("X "), unit: "PIECE", cost_rate: 5 })).status).toBe(403);
    expect((await as(admin).put(`/api/inventory/items/${made.body.id}`).send({ cost_rate: 450 })).status).toBe(200);
    const row = (await as(admin).get("/api/inventory/items")).body.items.find((i: any) => i.id === made.body.id);
    expect(row).toMatchObject({ name: `${name} 12V`, cost_rate: 450, low: true, in_stock: 0 });
  });

  it("are saved with their opening stock or not at all", async () => {
    const name = uniq("Opening ");
    const half = await as(keeper).post("/api/inventory/items").send({ name, unit: "PIECE", opening: { counted: 2.5 } });
    expect([half.status, half.body.message]).toEqual([400, `${name} is counted in pieces. Enter a whole number.`]);
    expect(await prisma.stockItem.count({ where: { name } })).toBe(0);
    const made = await as(keeper).post("/api/inventory/items").send({ name, unit: "PIECE", opening: { counted: 3 } });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(await stockOf(made.body.id)).toBe(3);
  });

  it("keep their unit once counted in it, and stay in use while there is stock", async () => {
    const i = await addItem();
    await count(i.id, 3);
    expect((await as(keeper).put(`/api/inventory/items/${i.id}`).send({ unit: "METER" })).status).toBe(409);
    expect((await as(keeper).put(`/api/inventory/items/${i.id}`).send({ is_active: false })).status).toBe(409);
    await count(i.id, 0);
    expect((await as(keeper).put(`/api/inventory/items/${i.id}`).send({ is_active: false })).status).toBe(200);
    expect((await as(keeper).post("/api/inventory/in").send({ lines: [{ item_id: i.id, qty: 1 }] })).status).toBe(409);
  });
});

describe("who may do what", () => {
  it("Cost Control and the Accountant look only; everyone else is refused", async () => {
    const i = await addItem();
    await count(i.id, 2);
    const o = await makeOrder(csm);
    for (const u of [ccm, accounts]) {
      for (const url of ["/items", "/moves", "/suppliers", "/purchases", "/purchases/options", "/purchases/export"]) expect((await as(u).get(`/api/inventory${url}`)).status, `${u.role} ${url}`).toBe(200);
      expect((await count(i.id, 9, u)).status).toBe(403);
      expect((await give(o.order.id, i.id, 1, {}, u)).status).toBe(403);
      expect((await addBill({}, u)).status).toBe(403);
      expect((await as(u).get(`/api/inventory/orders/${o.order.id}/material`)).status).toBe(403);
    }
    for (const u of [csm, paster]) for (const url of ["/items", "/moves", "/purchases", "/going-out", `/orders/${o.order.id}/material`]) expect((await as(u).get(`/api/inventory${url}`)).status, `${u.role} ${url}`).toBe(403);
    expect((await count(i.id, 9, branchManager)).status).toBe(403);
  });

  it("the cost of stock is in no reply to anyone but the Admin", async () => {
    const i = await addItem();
    await count(i.id, 10);
    const { order } = await makeOrder(csm);
    expect((await give(order.id, i.id, 2)).status).toBe(201);
    await back(order.id, i.id, 1);
    const b = await addBill({ lines: [{ item_id: i.id, qty: 2 }] });
    const urls = ["/api/inventory/items", "/api/inventory/moves", "/api/inventory/purchases", `/api/inventory/purchases/${b.body.id}`, "/api/inventory/suppliers", "/api/inventory/going-out", "/api/inventory/orders", `/api/inventory/orders/${order.id}/material`, "/api/pending-tasks", `/api/orders/${order.id}`, `/api/reports/order-expenses/${order.id}`, "/api/admin/audit-logs?limit=100", "/api/reports/profit"];
    const read = async (u: U, url: string) => JSON.stringify((await as(u).get(url)).body);
    for (const u of [keeper, ccm, accounts, branchManager, csm])
      for (const url of urls) expect(await read(u, url), `${u.role} ${url}`).not.toMatch(/cost_rate|7531|15062/);
    // The Admin does see it, so the words looked for are the right ones.
    expect(await read(admin, "/api/inventory/items")).toMatch(/7531.24/);
    expect(await read(admin, `/api/inventory/orders/${order.id}/material`)).toMatch(/7531.24/);
    expect(await read(admin, `/api/reports/order-expenses/${order.id}`)).toMatch(/7531.24/);
  });

  it("the Inventory Executive sees no money of an order", async () => {
    await makeOrder(csm);
    const body = JSON.stringify([(await as(keeper).get("/api/inventory/orders")).body, (await as(keeper).get("/api/inventory/going-out")).body]);
    expect(body).not.toMatch(/"(amount|rate|total|value|bill_amount)"/);
  });
});

describe("in, out and back", () => {
  it("counts metres by the size of each, and pieces whole", async () => {
    const pipe = await addItem({ unit: "METER" });
    expect((await as(keeper).post("/api/inventory/in").send({ note: "Left from a job", lines: [{ item_id: pipe.id, qty: 3, size: 6.5 }] })).status).toBe(201);
    expect(await stockOf(pipe.id)).toBe(19.5);
    const led = await addItem();
    expect((await as(keeper).post("/api/inventory/in").send({ lines: [{ item_id: led.id, qty: 1.5 }] })).status).toBe(400);
    expect((await as(keeper).post("/api/inventory/in").send({ lines: [{ item_id: led.id, qty: 4, size: 9 }] })).status).toBe(201);
    expect(await stockOf(led.id)).toBe(4);
  });

  it("never gives more than is there, on one line or over several", async () => {
    const i = await addItem();
    await count(i.id, 5);
    const { order } = await makeOrder(csm);
    const res = await give(order.id, i.id, 6);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe(`Only 5 pieces of ${i.name} are in stock.`);
    expect((await give(order.id, i.id, 0, { lines: [{ item_id: i.id, qty: 3 }, { item_id: i.id, qty: 3 }] })).status).toBe(409);
    expect((await give(order.id, i.id, 5)).status).toBe(201);
    expect(await stockOf(i.id)).toBe(0);
    expect((await give(order.id, i.id, 1)).body.message).toBe(`${i.name} is not in stock.`);
  });

  it("two people giving the last piece: one gets it", async () => {
    const i = await addItem();
    await count(i.id, 1);
    const { order } = await makeOrder(csm);
    const done = await Promise.all(Array.from({ length: 5 }, (_, n) => give(order.id, i.id, 1, {}, n % 2 ? keeper : admin)));
    expect(done.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    expect(await stockOf(i.id)).toBe(0);
  });

  it("needs who takes it, and an order that is going on", async () => {
    const i = await addItem();
    await count(i.id, 5);
    const { order } = await makeOrder(csm);
    expect((await give(order.id, i.id, 1, { person_id: null })).status).toBe(400);
    expect((await give(order.id, i.id, 1, { person_id: null, person_name: "Ravi, electrician" })).status).toBe(201);
    await prisma.order.update({ where: { id: order.id }, data: { cancelled_at: new Date() } });
    expect((await give(order.id, i.id, 1)).status).toBe(409);
    expect((await give(99999999, i.id, 1)).status).toBe(404);
  });

  it("takes back no more than the order has, at the cost it went out at", async () => {
    const i = await addItem({ cost_rate: 100 });
    await count(i.id, 20);
    const { order } = await makeOrder(csm);
    await give(order.id, i.id, 4);
    await as(admin).put(`/api/inventory/items/${i.id}`).send({ cost_rate: 250 });
    await give(order.id, i.id, 2);
    const material = async () => (await as(admin).get(`/api/inventory/orders/${order.id}/material`)).body.items[0];
    expect(await material()).toMatchObject({ given: 6, returned: 0, left: 6, amount: 900 });
    expect((await back(order.id, i.id, 7)).status).toBe(409);
    // Three back: the two given last at 250, and one of the first at 100.
    expect((await back(order.id, i.id, 3)).status).toBe(201);
    expect(await material()).toMatchObject({ given: 6, returned: 3, left: 3, amount: 300 });
    expect(await stockOf(i.id)).toBe(17);
    expect((await back(order.id, i.id, 3)).status).toBe(201);
    expect(await material()).toMatchObject({ left: 0, amount: 0 });
    expect((await back(order.id, i.id, 1)).status).toBe(409);
  });

  it("corrects a count with a reason, and only when it differs", async () => {
    const i = await addItem();
    expect((await as(keeper).post("/api/inventory/count").send({ item_id: i.id, counted: 8 })).status).toBe(400);
    expect((await count(i.id, 8)).body).toEqual({ before: 0, after: 8 });
    expect((await count(i.id, 8)).status).toBe(409);
    expect((await count(i.id, 6)).status).toBe(201);
    const { rows } = (await as(keeper).get(`/api/inventory/moves?item_id=${i.id}`)).body;
    expect(rows.map((r: any) => [r.kind, r.total])).toEqual([["ADJUST", -2], ["ADJUST", 8]]);
  });

  it("shows who goes out today first, with the order", async () => {
    const { order } = await makeOrder(csm);
    const goer = await makeUser("HELPER");
    const day = new Date(`${today()}T00:00:00Z`);
    await prisma.workJob.create({ data: { order_id: order.id, start_date: day, end_date: day, created_by: admin.id, members: { create: { user_id: goer.id, slot_role: "HELPER", start_date: day, end_date: day } } } });
    const { people } = (await as(keeper).get("/api/inventory/going-out")).body;
    const at = people.findIndex((p: any) => p.id === goer.id);
    expect(people[at].today[0].order).toMatchObject({ id: order.id, order_no: order.order_no });
    expect(at).toBeLessThan(people.findIndex((p: any) => p.id === paster.id));
  });
});

describe("each branch keeps its own stock", () => {
  it("one branch neither sees nor gives what the other has", async () => {
    const i = await addItem();
    expect((await count(i.id, 7)).status).toBe(201);
    expect((await count(i.id, 2, vjaKeeper)).status).toBe(201);
    expect(await stockOf(i.id, vjaKeeper)).toBe(2);
    expect(await stockOf(i.id, admin)).toBe(9);
    const { order } = await makeOrder(csm);
    await prisma.order.update({ where: { id: order.id }, data: { branch_id: other } });
    const who = { person_id: null, person_name: "Suresh" };
    // People of another branch are not theirs to pick.
    expect((await give(order.id, i.id, 1, {}, vjaKeeper)).status).toBe(400);
    expect((await give(order.id, i.id, 3, who, vjaKeeper)).status).toBe(409);
    expect((await give(order.id, i.id, 3, { ...who, branch_id: 1 }, vjaKeeper)).status).toBe(403);
    expect((await give(order.id, i.id, 2, who, vjaKeeper)).status).toBe(201);
    expect(await stockOf(i.id, admin)).toBe(7);
    const mine = await addBill({}, vjaKeeper);
    expect(mine.body.branch_id).toBe(other);
    const branchless = (await as(vjaKeeper).get("/api/inventory/purchases")).body.bills;
    expect(branchless.every((b: any) => b.branch_id === other)).toBe(true);
  });
});

describe("with a branch picked in the top bar", () => {
  it("the items still come with every branch's own quantity, so a count is never set against another store's", async () => {
    const i = await addItem();
    await count(i.id, 7);
    await count(i.id, 2, vjaKeeper);
    const item = (await as(admin).get("/api/inventory/items").set("X-Branch", String(other))).body.items.find((x: any) => x.id === i.id);
    expect(item.in_stock).toBe(9);
    expect(item.by_branch).toEqual(expect.arrayContaining([{ branch_id: 1, qty: 7 }, { branch_id: other, qty: 2 }]));
    const done = await as(admin).post("/api/inventory/count").set("X-Branch", String(other)).send({ item_id: i.id, counted: 5, branch_id: other, reason: "Counted again" });
    expect(done.body).toEqual({ before: 2, after: 5 });
    expect([await stockOf(i.id, vjaKeeper), await stockOf(i.id)]).toEqual([5, 12]);
  });
});

describe("bringing material back", () => {
  it("finds a cancelled order with material out, and no order without any", async () => {
    const i = await addItem();
    await count(i.id, 5);
    const [{ order }, none] = [await makeOrder(csm), await makeOrder(csm)];
    await give(order.id, i.id, 2);
    await prisma.order.update({ where: { id: order.id }, data: { cancelled_at: new Date() } });
    const find = async (no: string, back = "&back=1") => (await as(keeper).get(`/api/inventory/orders?q=${encodeURIComponent(no)}${back}`)).body.orders.map((o: any) => o.id);
    expect(await find(order.order_no)).toEqual([order.id]);
    expect(await find(order.order_no, "")).toEqual([]);
    expect(await find(none.order.order_no)).toEqual([]);
    expect((await back(order.id, i.id, 2)).status).toBe(201);
    expect(await find(order.order_no)).toEqual([]);
  });
});

describe("purchase bills", () => {
  it("on a real order move no stock; on a general number or on none they fill it", async () => {
    const i = await addItem();
    const { order } = await makeOrder(csm);
    const line = { lines: [{ item_id: i.id, qty: 5 }] };
    expect((await addBill({ order_id: order.id, ...line })).body).toMatchObject({ to_stock: false });
    expect(await stockOf(i.id)).toBe(0);
    expect((await addBill({ order_id: (await general()).id, ...line })).body).toMatchObject({ to_stock: true });
    expect(await stockOf(i.id)).toBe(5);
    expect((await addBill(line)).status).toBe(201);
    expect(await stockOf(i.id)).toBe(10);
  });

  it("keep the stock in step when changed or removed, and are refused once it has gone out", async () => {
    const [i, j] = [await addItem(), await addItem()];
    const made = (await addBill({ lines: [{ item_id: i.id, qty: 5 }] })).body;
    const url = `/api/inventory/purchases/${made.id}`;
    const edit = (over: Record<string, unknown>) => as(keeper).put(url).send(bill({ supplier_name: undefined, supplier_id: made.supplier.id, bill_no: made.bill_no, ...over }));
    expect((await edit({ lines: [{ item_id: i.id, qty: 8 }, { item_id: j.id, qty: 2 }] })).status).toBe(200);
    expect([await stockOf(i.id), await stockOf(j.id)]).toEqual([8, 2]);
    const { order } = await makeOrder(csm);
    await give(order.id, i.id, 6);
    const less = await edit({ lines: [{ item_id: i.id, qty: 5 }] });
    expect(less.status).toBe(409);
    expect(less.body.message).toContain("already been given out");
    expect((await as(keeper).delete(url)).status).toBe(409);
    expect((await edit({ order_id: order.id, lines: [{ item_id: i.id, qty: 8 }] })).status).toBe(409);
    expect([await stockOf(i.id), await stockOf(j.id)]).toEqual([2, 2]);
    expect((await edit({ lines: [{ item_id: i.id, qty: 6 }] })).status).toBe(200);
    expect([await stockOf(i.id), await stockOf(j.id)]).toEqual([0, 0]);
    await back(order.id, i.id, 6);
    expect((await as(keeper).delete(url)).status).toBe(200);
    expect(await stockOf(i.id)).toBe(0);
    expect((await as(keeper).get(url)).status).toBe(404);
  });

  it("changed and deleted at once take turns", async () => {
    const [i, j] = [await addItem(), await addItem()];
    for (let n = 0; n < 8; n++) {
      const made = (await addBill({ lines: [{ item_id: i.id, qty: 1 }, { item_id: j.id, qty: 1 }] })).body;
      const url = `/api/inventory/purchases/${made.id}`;
      const edit = () => as(keeper).put(url).send(bill({ lines: [{ item_id: j.id, qty: 2 }, { item_id: i.id, qty: 2 }] }));
      const done = await Promise.all([edit(), as(admin).delete(url), edit()]);
      for (const r of done) expect([200, 404], JSON.stringify(r.body)).toContain(r.status);
      expect(done[1].status).toBe(200);
    }
    expect([await stockOf(i.id), await stockOf(j.id)]).toEqual([0, 0]);
  });

  it("mark the same supplier and number in red, and refuse neither", async () => {
    const no = uniq("DUP-");
    const supplier_name = uniq("Supplier ");
    const one = (await addBill({ bill_no: no, supplier_name })).body;
    expect(one.repeated).toBe(false);
    const two = await addBill({ bill_no: ` ${no.toLowerCase()} `, supplier_name: supplier_name.toUpperCase() });
    expect(two.status).toBe(201);
    expect(two.body).toMatchObject({ repeated: true, supplier: { id: one.supplier.id } });
    const { bills } = (await as(keeper).get(`/api/inventory/purchases?supplier_id=${one.supplier.id}`)).body;
    expect(bills.map((b: any) => b.repeated)).toEqual([true, true]);
    expect((await addBill({ bill_no: no, supplier_name: uniq("Another ") })).body.repeated).toBe(false);
  });

  it("are paid with a day, a way and a name, and told apart as paid and unpaid", async () => {
    const b = (await addBill({ amount: 500.5 })).body;
    const pay = `/api/inventory/purchases/${b.id}/pay`;
    expect((await as(keeper).put(pay).send({ paid_on: today(), paid_mode: "UPI" })).status).toBe(400);
    expect((await as(keeper).put(pay).send({ paid_on: "2099-01-01", paid_mode: "UPI", paid_by_id: admin.id })).status).toBe(400);
    expect((await as(accounts).put(pay).send({ paid_on: today(), paid_mode: "UPI", paid_by_id: admin.id })).status).toBe(403);
    expect((await as(keeper).put(pay).send({ paid_on: today(), paid_mode: "UPI", paid_ref: "UTR1", paid_by_id: admin.id })).body).toMatchObject({ paid_on: today(), paid_mode: "UPI", paid_ref: "UTR1", paid_by_name: admin.name });
    const list = async (paid: string) => (await as(accounts).get(`/api/inventory/purchases?supplier_id=${b.supplier.id}&paid=${paid}`)).body;
    expect((await list("paid")).bills.map((x: any) => x.id)).toContain(b.id);
    expect((await list("unpaid")).bills.map((x: any) => x.id)).not.toContain(b.id);
    expect((await list("unpaid")).totals.paid).toBe(0);
    expect((await as(keeper).delete(pay)).body.paid_on).toBeNull();
    expect((await as(keeper).put(`/api/inventory/purchases/${b.id}/gst`).send({ ok: true })).body.gst2b_ok).toBe(true);
  });

  it("take the bill as a photo or PDF, and nothing else", async () => {
    const b = (await addBill()).body;
    const url = `/api/inventory/purchases/${b.id}/files`;
    const pdf = Buffer.from("%PDF-1.4 a bill");
    const up = await as(keeper).post(`${url}?name=bill.pdf`).set("Content-Type", "application/octet-stream").send(pdf);
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect((await as(keeper).post(`${url}?name=x.exe`).set("Content-Type", "application/octet-stream").send(Buffer.from("MZ not a bill"))).status).toBe(415);
    const got = await as(accounts).get(`${url}/${up.body.id}`);
    expect([got.status, got.headers["content-type"]]).toEqual([200, "application/pdf"]);
    expect((await as(csm).get(`${url}/${up.body.id}`)).status).toBe(403);
    expect((await as(accounts).delete(`${url}/${up.body.id}`)).status).toBe(403);
    expect((await as(keeper).delete(`${url}/${up.body.id}`)).status).toBe(200);
  });

  it("go to Excel as the owner keeps them", async () => {
    const supplier_name = uniq("Excel Supplier ");
    const { order } = await makeOrder(csm);
    const first = (await addBill({ supplier_name, bill_no: "77", inward_no: "IW 9", order_id: order.id, amount: 1234.5, bought_by_id: admin.id, remarks: "LED strips", gst2b_ok: true })).body;
    await addBill({ supplier_name, bill_no: "77", amount: 100 });
    const res = await as(accounts).get(`/api/inventory/purchases/export?supplier_id=${first.supplier.id}`).buffer().parse((r, done) => { const c: Buffer[] = []; r.on("data", (d) => c.push(d)); r.on("end", () => done(null, Buffer.concat(c))); });
    expect(res.status).toBe(200);
    const rows = xlsx.utils.sheet_to_json<any[]>(xlsx.read(res.body).Sheets["Purchase File"]!, { header: 1 });
    expect(rows[0]![0]).toMatch(/^Sai Balaji Digitals Pvt Ltd \( \d{4}-\d{2} \) Purchase File$/);
    expect(rows[1]).toEqual(["S.No", "Date", "Supplier Name", "In. No", "IW No", "Order No", "Branch", "Amount", "Payment", "Remarks", "Admin", "Paid By", "GST2"]);
    expect([rows[2]![3], rows[2]![4], rows[2]![5], rows[2]![7], rows[2]![8], rows[2]![12]]).toEqual(["77", "IW 9", order.order_no, 1234.5, "Not Paid", "Yes"]);
    expect(rows[4]![7]).toBe(1334.5);
    const zip = await JSZip.loadAsync(res.body);
    const styles = await zip.file("xl/styles.xml")!.async("string");
    for (const color of ["FF0066FF", "FFFFFF00", "FFFF0000", "FFFFC7CE"]) expect(styles).toContain(color);
  });
});

describe("what waits for the Inventory Executive", () => {
  it("is low stock and unpaid bills; the Admin is told of items with no cost", async () => {
    const i = await addItem({ low_at: 3, cost_rate: null });
    await addBill();
    const tasks = async (u: U) => { const b = (await as(u).get("/api/pending-tasks")).body; return (Array.isArray(b) ? b : b.groups) as any[]; };
    const mine = await tasks(keeper);
    expect(mine.find((g) => g.key === "stock_low").count).toBeGreaterThan(0);
    expect(mine.find((g) => g.key === "purchases_unpaid").count).toBeGreaterThan(0);
    expect((await tasks(admin)).find((g) => g.key === "stock_costs").count).toBeGreaterThan(0);
    await count(i.id, 10);
    const { order } = await makeOrder(csm);
    expect((await give(order.id, i.id, 7)).body.low).toEqual([`${i.name}: 3 pieces left`]);
    expect(await prisma.notification.count({ where: { user_id: keeper.id, body: { contains: i.name } } })).toBe(1);
    expect((await give(order.id, i.id, 1)).body.low).toEqual([]);
  });
});
