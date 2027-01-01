import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { as, makeOrder, makeUser, prisma, sharedCash, uniq } from "./helpers";

/**
 * The owner's list of 2027-01-01: amounts beside the order counts of Client Orders with a cancelled
 * order among the closed ones at no value, and who is late to pay on the Admin's dashboard.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, csm: U, opsHead: U;

beforeAll(async () => {
  admin = await makeUser("ADMIN", { is_super_admin: true });
  csm = await makeUser("CSM");
  opsHead = await makeUser("OPERATIONS_HEAD");
  await sharedCash();
});

/** An order of ₹1,000 for this client. */
const order = async (client_name: string, data: object = {}) => {
  const { order: made } = await makeOrder(csm);
  return prisma.order.update({ where: { id: made.id }, data: { client_name, ...data } });
};
const cancelled = { status: "Completed" as const, cancelled_at: new Date(), cancel_reason: "Client changed their mind" };

interface Row { key: string; name: string; phone: string | null; orders: number; open: number; cancelled: number; amount: number; open_amount: number; all_cash: boolean }
const list = async (u: U = admin) => (await as(u).get("/api/reports/client-orders")).body.clients as Row[];
const one = (who: string, u: U = admin) => as(u).get("/api/reports/client-orders/one").query({ who });

describe("Client Orders", () => {
  it("gives the amount of all, open and closed orders, and counts a cancelled one as closed at no value", async () => {
    const name = uniq("Amounts ");
    await order(name);
    await order(name, { status: "PaymentReceived" });
    await order(name, cancelled);
    const mine = (await list()).find((c) => c.name === name)!;
    expect(mine).toMatchObject({ orders: 3, open: 1, cancelled: 1, amount: 2000, open_amount: 1000 });
    const res = await one(mine.key);
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ orders: 3, open: 1, cancelled: 1, amount: 2000, open_amount: 1000 });
  });

  it("values an order as the rest of the app does: free work out, approved extra amounts in, no tax", async () => {
    const name = uniq("Value ");
    const o = await order(name);
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: o.id } });
    await prisma.orderItem.create({
      data: { order_id: o.id, order_store_id: item.order_store_id, s_no: 2, media: "Flex", width_inches: 12, height_inches: 12, qty: 1, total_sft: 1, rate: 300, amount: 300, remarks: "FreeOfCost", remarks_confirmed: true },
    });
    const extra = { order_id: o.id, order_store_id: item.order_store_id, type: "ExtraAmount" as const, requested_amount: 250, reason: "Night work", requested_by: csm.id };
    await prisma.orderAdjustment.create({ data: { ...extra, amount: 250, status: "Approved" } });
    await prisma.orderAdjustment.create({ data: { ...extra, amount: 90, status: "Requested" } });
    expect((await list()).find((c) => c.name === name)).toMatchObject({ orders: 1, amount: 1250, open_amount: 1250 });
  });

  it("counts a cash customer alone and in the shared client, which says so", async () => {
    const phone = `9${String(Date.now()).slice(-9)}`;
    const o = await order("Cash Customer");
    await prisma.orderCashCustomer.create({ data: { order_id: o.id, name: "Ravi", phone, area: "Kukatpally" } });
    const rows = await list();
    const person = rows.find((c) => c.phone === phone)!;
    expect(person).toMatchObject({ orders: 1, amount: 1000, all_cash: false });
    expect(person.key).toMatch(/^o/);
    expect(rows.filter((c) => c.all_cash)).toHaveLength(1);
    expect((await one(person.key)).body.counts).toMatchObject({ orders: 1, amount: 1000 });
  });

  it("is open to the Admin and the Operations Head, and to nobody who may not see every amount", async () => {
    expect((await list(opsHead)).length).toBeGreaterThan(0);
    for (const role of ["CSM", "ACCOUNTS", "COST_CONTROL_MANAGER", "OPERATION_MANAGER", "PRODUCTION_MANAGER", "PRODUCTION"] as const) {
      const u = await makeUser(role);
      for (const res of [await as(u).get("/api/reports/client-orders"), await one("c1", u)]) {
        expect(res.status).toBe(403);
        expect(JSON.stringify(res.body)).not.toContain("amount");
      }
    }
    for (const who of ["", "x1", "c999999999"]) expect((await one(who)).status).toBe(400);
  });

  it("lists a cancelled order of the client with the closed ones, named as cancelled and at no amount, in Excel too", async () => {
    const name = uniq("Tagged ");
    const live = await order(name);
    const gone = await order(name, cancelled);
    const { key } = (await list()).find((c) => c.name === name)!;
    expect((await one(key)).body.cancelled_ids).toEqual([gone.id]);
    for (const view of ["simple", "detailed"]) {
      const { body, status } = await as(admin).get("/api/reports/register/orders").query({ who: key, view });
      expect(status).toBe(200);
      const rows = body.view.rows as { order_id: number; closed: string | null; amount: number }[];
      expect(rows.find((r) => r.order_id === gone.id)).toMatchObject({ amount: 0, closed: expect.any(String) });
      expect(rows.find((r) => r.order_id === live.id)).toMatchObject({ amount: 1000, closed: null });
    }
    const file = await as(admin).get("/api/reports/register/orders/export").query({ who: key }).buffer(true).parse((res, done) => {
      const parts: Buffer[] = [];
      res.on("data", (d: Buffer) => parts.push(d));
      res.on("end", () => done(null, Buffer.concat(parts)));
    });
    expect(file.status).toBe(200);
    const wb = xlsx.read(file.body, { type: "buffer" });
    const line = (no: string) => xlsx.utils.sheet_to_json<unknown[]>(wb.Sheets["Detailed View"]!, { header: 1 }).find((row) => row.includes(no))!;
    expect(line(gone.order_no)).toContain("Cancelled");
    expect(line(gone.order_no)).not.toContain(1000);
    expect(line(live.order_no)).toContain(1000);
  });
});

describe("late client payments on the dashboard", () => {
  const payments = async () => (await as(admin).get("/api/dashboard/csm")).body.stage_orders.payment as { id: number; total_amount: number; due: number; bills: string[]; person: { name: string } | null }[];

  it("say what is still due with tax, the bill numbers and who a cash order is for", async () => {
    const o = await order("Cash Customer", { status: "Pending" });
    await prisma.orderCashCustomer.create({ data: { order_id: o.id, name: "Sita", phone: "9000000123", area: "Ameerpet" } });
    const bill = uniq("B/");
    await prisma.invoice.create({ data: { order_id: o.id, invoice_no: bill, bill_amount: 1000, tax_amount: 180, amount_received: 400, billing_date: new Date() } });
    expect((await payments()).find((p) => p.id === o.id)).toMatchObject({ total_amount: 1000, due: 780, bills: [bill], person: { name: "Sita" } });
  });

  it("never include a cancelled order", async () => {
    const o = await order(uniq("Gone "), cancelled);
    const { stage_orders } = (await as(admin).get("/api/dashboard/csm")).body;
    expect(JSON.stringify(stage_orders)).not.toContain(`"id":${o.id},`);
    const { csms } = (await as(admin).get("/api/dashboard/pending-by-csm")).body as { csms: { local: { id: number }[]; non_local: { id: number }[] }[] };
    expect(csms.flatMap((g) => [...g.local, ...g.non_local]).some((r) => r.id === o.id)).toBe(false);
  });
});

describe("the Approvals count of the menu", () => {
  it("has change requests in it once, for the Admin and the Operations Head", async () => {
    const total = async (u: U) => ((await as(u).get("/api/dashboard/admin-waiting")).body.waiting as { key: string; count: number }[]).reduce((n, w) => n + w.count, 0);
    // The Operations Head is not told of pay, so the two totals can differ.
    const [before, headBefore] = [await total(admin), await total(opsHead)];
    const o = await order(uniq("Asked "));
    await prisma.changeRequest.create({ data: { order_id: o.id, kind: "OTHER", reason: "Please call the client", summary: "Other", requested_by: csm.id } });
    expect(await total(admin)).toBe(before + 1);
    expect(await total(opsHead)).toBe(headBefore + 1);
  });
});
