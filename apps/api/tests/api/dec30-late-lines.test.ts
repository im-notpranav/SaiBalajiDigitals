import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeOrder, makeUser, prisma } from "./helpers";

/** A CSM adds line items until the order is closed, with no approval (owner, 2026-12-30). */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, csm: U, other: U, accounts: U;

beforeAll(async () => {
  admin = await makeUser("ADMIN");
  csm = await makeUser("CSM");
  other = await makeUser("CSM");
  accounts = await makeUser("ACCOUNTS");
  await addMasters({ media: ["Flex", "Vinyl"], locations: ["Hyderabad"] });
});

const fresh = (store_id: number) => ({ store_id, media: "Vinyl", width_inches: 12, height_inches: 12, qty: 1, rate: 50 });
/** The saved lines as the edit page sends them back, untouched. */
const saved = async (orderId: number) =>
  (await prisma.orderItem.findMany({ where: { order_id: orderId }, orderBy: { id: "asc" } })).map((i) => ({
    id: i.id, media: i.media, width_inches: Number(i.width_inches), height_inches: Number(i.height_inches), qty: Number(i.qty), rate: Number(i.rate),
    remarks: i.remarks, remarks_other_text: i.remarks_other_text, adjustment_amount: i.adjustment_amount == null ? null : Number(i.adjustment_amount),
  }));
const put = (who: U, orderId: number, items: unknown[]) => as(who).put(`/api/orders/${orderId}`).send({ items });
const orderOf = (id: number) => prisma.order.findUniqueOrThrow({ where: { id }, include: { stores: true, invoices: true, items: { orderBy: { id: "asc" } } } });

async function billed() {
  const { order, store } = await makeOrder(csm, { installed: true });
  const bill = await as(accounts).post(`/api/orders/${order.id}/invoices`).send({ invoice_no: `L-${order.id}`, bill_amount: 1000, tax_amount: 0, billing_date: new Date().toISOString().slice(0, 10), store_ids: [store.id] });
  expect(bill.status, JSON.stringify(bill.body)).toBe(201);
  expect((await orderOf(order.id)).status).toBe("BillingCompleted");
  return { order, store };
}

describe("a CSM adds lines beside a line the admin revised", () => {
  it("saves the new line and keeps the revised one as it was", async () => {
    const { order, store } = await makeOrder(csm);
    const [line] = await saved(order.id);
    expect((await put(admin, order.id, [{ ...line, rate: 12, remarks: "Revised", remarks_other_text: "Agreed at 12" }])).status).toBe(200);
    const res = await put(csm, order.id, [...(await saved(order.id)), fresh(store.id)]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [a, b] = (await orderOf(order.id)).items;
    expect(a).toMatchObject({ remarks: "Revised", remarks_confirmed: true, remarks_other_text: "Agreed at 12" });
    expect(Number(a!.original_amount)).toBe(1000);
    expect(b).toMatchObject({ media: "Vinyl", remarks: null });
    expect(await prisma.changeRequest.count({ where: { order_id: order.id } })).toBe(0);
  });

  it("still refuses a CSM's own change, removal or Revised", async () => {
    const { order } = await makeOrder(csm);
    const [line] = await saved(order.id);
    expect((await put(csm, order.id, [{ ...line, rate: 12 }])).status).toBe(403);
    expect((await put(csm, order.id, [{ ...line, remarks: "Revised", remarks_other_text: "x" }])).status).toBe(403);
    expect((await put(csm, order.id, [fresh(order.stores[0]!.id)])).status).toBe(403);
  });
});

describe("after billing", () => {
  it("a late line opens the store again, and only the new amount is left to bill once it is fitted", async () => {
    const { order, store } = await billed();
    const res = await put(csm, order.id, [...(await saved(order.id)), fresh(store.id)]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    let now = await orderOf(order.id);
    expect(now.status).toBe("Active");
    expect(now.stores[0]).toMatchObject({ installed_at: null, invoice_id: now.invoices[0]!.id });
    expect(now.invoices[0]!.billing_completed_at).toBeNull();
    expect(now.items[0]!.installed_at).not.toBeNull();
    expect(now.items[1]!.installed_at).toBeNull();

    const second = { invoice_no: `L2-${order.id}`, bill_amount: 50, tax_amount: 0, billing_date: new Date().toISOString().slice(0, 10), store_ids: [] };
    expect((await as(accounts).post(`/api/orders/${order.id}/invoices`).send(second)).status).toBe(400);

    const fitted = await as(csm).put(`/api/orders/${order.id}/stores/install`).send({ store_ids: [store.id] });
    expect(fitted.body, JSON.stringify(fitted.body)).toMatchObject({ installed: 1, status: "Pending" });
    expect((await as(accounts).post(`/api/orders/${order.id}/invoices`).send(second)).status).toBe(201);
    now = await orderOf(order.id);
    expect(now.status).toBe("BillingCompleted");
  });

  it("a new store can be added too, and only by the order's CSM", async () => {
    const { order, store } = await billed();
    const body = { store_name: "Late Store", location: "Hyderabad" };
    expect((await as(other).post(`/api/orders/${order.id}/stores`).send(body)).status).toBe(403);
    expect((await put(other, order.id, [...(await saved(order.id)), fresh(store.id)])).status).toBe(403);
    expect((await as(csm).post(`/api/orders/${order.id}/stores`).send(body)).status).toBe(201);
  });

  it("is refused once the order is paid or closed", async () => {
    for (const status of ["PaymentReceived", "Completed"] as const) {
      const { order, store } = await billed();
      await prisma.order.update({ where: { id: order.id }, data: { status } });
      const res = await put(csm, order.id, [...(await saved(order.id)), fresh(store.id)]);
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/until the order is closed/);
      expect((await as(csm).post(`/api/orders/${order.id}/stores`).send({ store_name: "X", location: "Hyderabad" })).status).toBe(403);
    }
  });
});
