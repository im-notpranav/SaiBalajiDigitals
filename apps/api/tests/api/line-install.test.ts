import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/**
 * Change list 2026-12-20 G: lines are installed one by one and a store with them; only installed
 * stores bill, printed or not; the CSM sends an installation back with a reason until the store
 * is on a bill; an order holds up to 250 stores.
 */

let csm: Awaited<ReturnType<typeof makeUser>>;
let otherCsm: Awaited<ReturnType<typeof makeUser>>;
let pm: Awaited<ReturnType<typeof makeUser>>;
let accounts: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  csm = await makeUser("CSM");
  otherCsm = await makeUser("CSM");
  pm = await makeUser("OPERATION_MANAGER");
  accounts = await makeUser("ACCOUNTS");
  await addMasters({ media: ["Flex"], locations: ["Hyderabad"] });
  const year_code = String(new Date().getFullYear() % 100).padStart(2, "0");
  await prisma.orderSequence.upsert({ where: { id: 1 }, update: {}, create: { id: 1, year_code, last_number: 12 } });
});

const today = () => new Date().toISOString().slice(0, 10);
const bill = (orderId: number, bill_amount: number, store_ids: number[] = []) =>
  as(accounts).post(`/api/orders/${orderId}/invoices`).send({ invoice_no: uniq("INV-"), bill_amount, billing_date: today(), store_ids });

/** A second line on the order's store. */
async function secondLine(orderId: number, storeId: number) {
  return prisma.orderItem.create({
    data: { order_id: orderId, order_store_id: storeId, s_no: 2, media: "Flex", width_inches: 12, height_inches: 12, qty: 1, total_sft: 1, rate: 500, amount: 500 },
  });
}

const storeOf = (id: number) => prisma.orderStore.findUniqueOrThrow({ where: { id } });
const statusOf = async (id: number) => (await prisma.order.findUniqueOrThrow({ where: { id } })).status;

describe("installing line by line", () => {
  it("installs the store with its last line, and the order with its last store", async () => {
    const { order, store } = await makeOrder(csm);
    const first = await prisma.orderItem.findFirstOrThrow({ where: { order_store_id: store.id } });
    const second = await secondLine(order.id, store.id);

    const one = await as(pm).put(`/api/orders/${order.id}/items/${first.id}/install`);
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(one.body.store_installed).toBe(false);
    expect((await storeOf(store.id)).installed_at).toBeNull();
    expect(await statusOf(order.id)).toBe("Active");

    const two = await as(csm).put(`/api/orders/${order.id}/items/${second.id}/install`);
    expect(two.status).toBe(200);
    expect(two.body.store_installed).toBe(true);
    expect((await storeOf(store.id)).installed_at).not.toBeNull();
    expect(await statusOf(order.id)).toBe("Installed");
  });

  it("is for the order's CSM, the Production Manager or an admin", async () => {
    const { order } = await makeOrder(csm);
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
    expect((await as(otherCsm).put(`/api/orders/${order.id}/items/${item.id}/install`)).status).toBe(403);
    expect((await as(accounts).put(`/api/orders/${order.id}/items/${item.id}/install`)).status).toBe(403);
  });

  it("installs several stores together and leaves the ones still being printed", async () => {
    const { order, store } = await makeOrder(csm);
    const more = await Promise.all(
      [2, 3].map((s_no) =>
        prisma.orderStore.create({
          data: {
            order_id: order.id, s_no, store_name: uniq("Bulk "), location: "Hyderabad",
            items: { create: { order: { connect: { id: order.id } }, s_no: 1, media: "Flex", width_inches: 12, height_inches: 12, qty: 1, total_sft: 1, rate: 500, amount: 500 } },
          } as never,
          include: { items: true },
        }),
      ),
    );
    const operator = await makeUser("PRODUCTION");
    await prisma.orderItemAssignment.create({ data: { order_item_id: (more[1] as any).items[0].id, user_id: operator.id } });
    const ids = [store.id, ...more.map((s) => s.id)];
    const put = (u: typeof csm, store_ids: number[]) => as(u).put(`/api/orders/${order.id}/stores/install`).send({ store_ids });

    expect((await put(otherCsm, ids)).status).toBe(403);
    expect((await put(csm, [])).status).toBe(400);
    expect((await put(csm, [store.id, 999999])).status).toBe(409);
    expect((await storeOf(store.id)).installed_at).toBeNull();

    // The Production Manager waits for the print; the CSM need not (owner, 2026-12-25).
    const res = await put(pm, ids);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ installed: 2, status: "Active", skipped: [{ store_id: more[1]!.id }] });

    expect((await put(csm, ids)).body).toMatchObject({ installed: 1, status: "Installed" });
    // The operator's work on it is closed as finished.
    const line = await prisma.orderItem.findFirstOrThrow({ where: { order_store_id: more[1]!.id }, include: { assignments: true } });
    expect(line.production_completed).toBe(true);
    expect(line.assignments.every((a) => a.completed)).toBe(true);
  });

  it("marks every line when the whole store is marked, by the Production Manager too", async () => {
    const { order, store } = await makeOrder(csm);
    await secondLine(order.id, store.id);
    const res = await as(pm).put(`/api/orders/${order.id}/stores/${store.id}/install`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await prisma.orderItem.count({ where: { order_store_id: store.id, installed_at: null } })).toBe(0);
  });
});

describe("only installed stores bill", () => {
  it("refuses a bill on a store with nothing printed until it is installed", async () => {
    const { order, store } = await makeOrder(csm);
    const refused = await bill(order.id, 1000, [store.id]);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/not marked installed/);

    await as(csm).put(`/api/orders/${order.id}/stores/${store.id}/install`);
    expect((await bill(order.id, 1000, [store.id])).status).toBe(201);
  });

  it("leaves an order with nothing installed off the accountant's ready list", async () => {
    const { order } = await makeOrder(csm);
    const res = await as(accounts).get("/api/dashboard/accountant");
    expect(res.status).toBe(200);
    expect(res.body.ready_to_bill.some((r: { id: number }) => r.id === order.id)).toBe(false);
  });
});

describe("the CSM sends an installation back", () => {
  it("takes one line back with a reason, and tells the Production Manager", async () => {
    const { order, store } = await makeOrder(csm, { installed: true });
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_store_id: store.id } });
    const url = `/api/orders/${order.id}/stores/${store.id}/reject-install`;

    expect((await as(csm).post(url).send({})).status).toBe(400);
    expect((await as(otherCsm).post(url).send({ reason: "No" })).status).toBe(403);

    const res = await as(csm).post(url).send({ reason: "Flex torn at the top", item_id: item.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = await storeOf(store.id);
    expect(after.installed_at).toBeNull();
    expect(after.install_reject_reason).toBe("Flex torn at the top");
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } })).installed_at).toBeNull();
    expect(await statusOf(order.id)).toBe("Active");
    expect(await prisma.notification.count({ where: { user_id: pm.id, order_id: order.id } })).toBeGreaterThan(0);

    // Installed again: the reason clears.
    await as(pm).put(`/api/orders/${order.id}/items/${item.id}/install`);
    expect((await storeOf(store.id)).install_reject_reason).toBeNull();
  });

  it("cannot take back a store that is on a bill", async () => {
    const { order, store } = await makeOrder(csm, { installed: true });
    expect((await bill(order.id, 1000, [store.id])).status).toBe(201);
    const res = await as(csm).post(`/api/orders/${order.id}/stores/${store.id}/reject-install`).send({ reason: "Late check" });
    expect(res.status).toBe(400);
  });
});

describe("up to 250 stores per order", () => {
  const body = (n: number) => ({
    client_name: uniq("Big client "),
    date: today(),
    stores: Array.from({ length: n }, (_, i) => ({
      store_name: `Store ${i + 1}`,
      location: "Hyderabad",
      items: [{ media: "Flex", width_inches: 12, height_inches: 12, qty: 1, rate: 10 }],
    })),
  });

  it("takes 250 stores and refuses 251", async () => {
    const tooMany = body(251);
    await prisma.client.create({ data: { name: tooMany.client_name } });
    expect((await as(csm).post("/api/orders").send(tooMany)).status).toBe(400);

    const ok = body(250);
    await prisma.client.create({ data: { name: ok.client_name } });
    const res = await as(csm).post("/api/orders").send(ok);
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(201);
    expect(await prisma.orderStore.count({ where: { order_id: res.body.id } })).toBe(250);
  }, 60_000);
});
