import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/**
 * Change list 2026-12-20 H and I: a partial bill is an amount with no store picked, capped by
 * the installed work not yet billed; the accountant's Request Bill and Requested Bills lists;
 * a cash customer's order is billed by itself on the CASH series once installed.
 */

let csm: Awaited<ReturnType<typeof makeUser>>;
let accounts: Awaited<ReturnType<typeof makeUser>>;
let pm: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  csm = await makeUser("CSM");
  accounts = await makeUser("ACCOUNTS");
  pm = await makeUser("OPERATION_MANAGER");
});

const today = () => new Date().toISOString().slice(0, 10);
const bill = (orderId: number, bill_amount: number, store_ids: number[] = []) =>
  as(accounts).post(`/api/orders/${orderId}/invoices`).send({ invoice_no: uniq("INV-"), bill_amount, billing_date: today(), store_ids });

/** An order with two ₹1,000 stores, the first installed. */
async function halfInstalled() {
  const { order, store } = await makeOrder(csm, { installed: true });
  await prisma.order.update({ where: { id: order.id }, data: { status: "Active" } });
  const second = await prisma.orderStore.create({ data: { order_id: order.id, s_no: 2, store_name: uniq("Store "), location: "Hyderabad" } });
  await prisma.orderItem.create({
    data: { order_id: order.id, order_store_id: second.id, s_no: 2, media: "Flex", width_inches: 120, height_inches: 120, qty: 1, total_sft: 100, rate: 10, amount: 1000 },
  });
  return { order, first: store, second };
}

describe("partial bill by amount", () => {
  it("bills up to the installed work, and no more", async () => {
    const { order } = await halfInstalled();
    const tooMuch = await bill(order.id, 1500);
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.message).toMatch(/Only ₹1000\.00 of installed work/);

    expect((await bill(order.id, 600)).status).toBe(201);
    expect((await bill(order.id, 400)).status).toBe(201);
    const none = await bill(order.id, 1);
    expect(none.status).toBe(400);
    expect(none.body.message).toMatch(/Nothing installed is left to bill/);
  });

  it("refuses any bill while nothing is installed", async () => {
    const { order } = await makeOrder(csm);
    expect((await bill(order.id, 100)).status).toBe(400);
  });
});

describe("Request Bill and Requested Bills", () => {
  it("lists installed work not yet billed, then the bill raised for it", async () => {
    const { order } = await halfInstalled();
    const toBill = await as(accounts).get("/api/billing/to-bill");
    expect(toBill.status).toBe(200);
    const row = toBill.body.orders.find((r: { id: number }) => r.id === order.id);
    expect(row).toMatchObject({ can_bill_now: 1000, installed_value: 1000, order_value: 2000, stores_installed: 1, store_count: 2 });

    const raised = await bill(order.id, 1000);
    expect(raised.status).toBe(201);
    const after = await as(accounts).get("/api/billing/to-bill");
    expect(after.body.orders.some((r: { id: number }) => r.id === order.id)).toBe(false);

    const bills = await as(accounts).get("/api/billing/bills?view=collect");
    expect(bills.status).toBe(200);
    const b = bills.body.bills.find((r: { invoice_id: number }) => r.invoice_id === raised.body.id);
    expect(b).toMatchObject({ order_id: order.id, outstanding: 1000, state: "unpaid", is_cash: false });
    expect(bills.body.counts.collect).toBeGreaterThan(0);
  });

  it("is for the accountant and the admin, with a CSM seeing only the work whose bills are theirs to ask for", async () => {
    const { order: mine } = await makeOrder(csm, { installed: true });
    const { order: theirs } = await makeOrder(await makeUser("CSM"), { installed: true });
    const ids = (await as(csm).get("/api/billing/to-bill")).body.orders.map((o: { id: number }) => o.id);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(theirs.id);
    expect((await as(csm).get("/api/billing/bills")).status).toBe(403);
  });
});

describe("cash customer", () => {
  it("is billed on the CASH series when the order is installed, and waits for payment", async () => {
    const client = uniq("Cash Customer ");
    await prisma.client.create({ data: { name: client, is_cash: true } });
    const { order, store } = await makeOrder(csm);
    await prisma.order.update({ where: { id: order.id }, data: { client_name: client } });

    const before = await as(accounts).get("/api/billing/to-bill");
    expect(before.body.orders.some((r: { id: number }) => r.id === order.id)).toBe(false);

    const res = await as(pm).put(`/api/orders/${order.id}/stores/${store.id}/install`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    const invoices = await prisma.invoice.findMany({ where: { order_id: order.id } });
    expect(invoices).toHaveLength(1);
    expect(invoices[0].is_cash).toBe(true);
    expect(invoices[0].invoice_no).toMatch(/^CASH\/\d{2}-\d{2}\/\d{4}$/);
    expect(Number(invoices[0].bill_amount)).toBe(1000);
    expect((await prisma.orderStore.findUniqueOrThrow({ where: { id: store.id } })).invoice_id).toBe(invoices[0].id);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("BillingCompleted");

    const told = await prisma.notification.count({ where: { user_id: accounts.id, order_id: order.id } });
    expect(told).toBe(1);

    const bills = await as(accounts).get("/api/billing/bills?view=collect");
    const row = bills.body.bills.find((r: { order_id: number }) => r.order_id === order.id);
    expect(row).toMatchObject({ is_cash: true, outstanding: 1000 });
  });

  it("numbers cash bills one after another", async () => {
    const client = uniq("Cash Customer ");
    await prisma.client.create({ data: { name: client, is_cash: true } });
    const nos: number[] = [];
    for (let k = 0; k < 2; k++) {
      const { order, store } = await makeOrder(csm);
      await prisma.order.update({ where: { id: order.id }, data: { client_name: client } });
      await as(csm).put(`/api/orders/${order.id}/stores/${store.id}/install`);
      const inv = await prisma.invoice.findFirstOrThrow({ where: { order_id: order.id } });
      nos.push(Number(inv.invoice_no.split("/")[2]));
    }
    expect(nos[1]).toBe(nos[0] + 1);
  });

  it("still lists a cash order installed before cash bills existed, so it can be billed", async () => {
    const client = uniq("Cash Customer ");
    await prisma.client.create({ data: { name: client, is_cash: true } });
    const { order } = await makeOrder(csm, { installed: true });
    await prisma.order.update({ where: { id: order.id }, data: { client_name: client } });
    const list = await as(accounts).get("/api/billing/to-bill");
    expect(list.body.orders.some((r: { id: number }) => r.id === order.id)).toBe(true);
  });
});
