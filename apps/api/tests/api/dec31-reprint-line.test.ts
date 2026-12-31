import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeOrder, makeUser, prisma, reprintOf, uniq } from "./helpers";

/** A reprint is asked with its own replacement line, even on a closed order (2026-12-31). */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, csm: U, head: U, exec: U, operator: U, accounts: U;
const vinyl = uniq("Vinyl ");
const board = uniq("Board ");
const retired = uniq("Retired ");

beforeAll(async () => {
  admin = await makeUser("ADMIN");
  csm = await makeUser("CSM");
  head = await makeUser("OPERATION_MANAGER");
  exec = await makeUser("PRODUCTION_MANAGER");
  operator = await makeUser("PRODUCTION");
  accounts = await makeUser("ACCOUNTS");
  await addMasters({ media: ["Flex", vinyl, board, retired], locations: ["Hyderabad"] });
  await prisma.media.update({ where: { name: vinyl }, data: { standard_rate: 20 } });
  await prisma.media.update({ where: { name: board }, data: { per_piece: true } });
  await prisma.media.update({ where: { name: retired }, data: { is_active: false } });
});

const items = (id: number) => prisma.orderItem.findMany({ where: { order_id: id }, orderBy: { s_no: "asc" } });
const value = async (id: number) => (await as(admin).get(`/api/orders/${id}`)).body;
const ask = async (orderId: number, itemId: number, changes: Record<string, unknown> = {}, more = {}) =>
  as(csm).post(`/api/orders/${orderId}/items/${itemId}/adjustment-request`)
    .send({ type: "Reprint", reason: "Client changed the board", reprint_item: await reprintOf(itemId, changes), ...more });
const approve = (orderId: number, itemId: number) => as(admin).put(`/api/orders/${orderId}/items/${itemId}/remark`).send({ remarks: "Reprint", decision_note: "Checked" });
const toAccounts = (orderId: number) => prisma.notification.findMany({ where: { user_id: accounts.id, order_id: orderId, title: { startsWith: "Reprint on" } } });

/** A billed order of ₹1,000: closed by hand with ₹600 in, or paid in full. */
async function billed(status: "BillingCompleted" | "Completed" | "PaymentReceived") {
  const { order, store } = await makeOrder(csm, { installed: true, produced: true });
  const received = status === "PaymentReceived" ? 1000 : status === "Completed" ? 600 : 0;
  const invoice = await prisma.invoice.create({ data: { order_id: order.id, invoice_no: uniq("INV"), bill_amount: 1000, tax_amount: 0, amount_received: received, billing_date: new Date() } as never });
  await prisma.orderStore.update({ where: { id: store!.id }, data: { invoice_id: invoice.id } });
  await prisma.order.update({
    where: { id: order.id },
    data: { status, ...(status === "Completed" && { remarks: "Other", remarks_other_text: "Balance let go", closed_at: new Date(), write_off_amount: 400 }) },
  });
  const [old] = await items(order.id);
  return { order, store: store!, old: old!, invoice };
}

describe("the replacement line", () => {
  it("has its own item, size, quantity and rate, and is billed at them once approved", async () => {
    const { order } = await makeOrder(csm, { produced: true });
    const [old] = await items(order.id);
    const made = await ask(order.id, old!.id, { media: vinyl, width_inches: 60, height_inches: 120, qty: 2, rate: 30 });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body).toMatchObject({ media: vinyl, width_inches: 60, qty: 2, total_sft: 100, rate: 30, amount: 3000, redo_state: "PENDING", redo_of_id: old!.id });
    expect(await value(order.id)).toMatchObject({ total_amount: 1000, loss_amount: 0 });

    expect((await approve(order.id, made.body.id)).status).toBe(200);
    expect(await value(order.id)).toMatchObject({ total_amount: 3000, loss_amount: 1000, status: "Active" });
    const [a, b] = await items(order.id);
    expect(a).toMatchObject({ remarks: "Reprint", remarks_confirmed: true });
    expect(b).toMatchObject({ media: vinyl, redo_state: "APPROVED", low_rate_state: null });
  });

  it("must be sent with a reprint, and with nothing else", async () => {
    const { order } = await makeOrder(csm);
    const [old] = await items(order.id);
    expect((await ask(order.id, old!.id, {}, { reprint_item: undefined })).status).toBe(400);
    expect((await ask(order.id, old!.id, {}, { type: "Sample" })).status).toBe(400);
    expect(await items(order.id)).toHaveLength(1);
  });

  it.each([
    ["an item no longer in use", () => ({ media: retired })],
    ["an unknown item", () => ({ media: "No Such Item" })],
    ["no size, by the square foot", () => ({ width_inches: 0, height_inches: 0 })],
    ["half a size", () => ({ media: board, width_inches: 10, height_inches: 0 })],
    ["no quantity", () => ({ qty: 0 })],
    ["no rate", () => ({ rate: 0 })],
    ["an amount too large to save", () => ({ qty: 99_999_999, rate: 99_999_999 })],
  ])("is refused with %s", async (_what, changes) => {
    const { order } = await makeOrder(csm);
    const [old] = await items(order.id);
    expect((await ask(order.id, old!.id, changes())).status).toBe(400);
    expect(await items(order.id)).toHaveLength(1);
  });

  it("needs no size when charged by the piece", async () => {
    const { order } = await makeOrder(csm);
    const [old] = await items(order.id);
    const made = await ask(order.id, old!.id, { media: board, width_inches: 0, height_inches: 0, qty: 3, rate: 250 });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body).toMatchObject({ media: board, per_piece: true, amount: 750 });
  });

  it("waits for the rate approval when its rate is below the standard", async () => {
    const { order } = await makeOrder(csm, { produced: true });
    const [old] = await items(order.id);
    const made = await ask(order.id, old!.id, { media: vinyl, rate: 15 });
    expect((await approve(order.id, made.body.id)).status).toBe(200);
    const row = (await items(order.id))[1]!;
    expect(row).toMatchObject({ low_rate_state: "PENDING", low_rate_by: csm.id });
    expect(Number(row.low_rate_asked)).toBe(15);
  });

  it("shows the reviewer both charges on the request", async () => {
    const { order } = await makeOrder(csm);
    const [old] = await items(order.id);
    const made = await ask(order.id, old!.id, { rate: 12 });
    const queue = await as(admin).get("/api/change-requests");
    const row = queue.body.requests.find((r: any) => r.source === "line_remark" && r.id === made.body.id);
    expect(row.redo).toMatchObject({ of_id: old!.id, original_charge: 1000 });
    expect(row.summary).toMatch(/1,?000/);
    expect(row.summary).toMatch(/1,?200/);
  });
});

describe("an admin's own reprint of a line", () => {
  it("keeps an amount change already approved on it, so the order value does not move", async () => {
    const { order } = await makeOrder(csm, { produced: true });
    const [old] = await items(order.id);
    await prisma.orderItem.update({ where: { id: old!.id }, data: { remarks: "ExtraAmount", adjustment_amount: 200, remarks_other_text: "Night work", remarks_confirmed: true, remarks_set_at: new Date() } });
    expect((await value(order.id)).total_amount).toBe(1200);
    const res = await as(admin).put(`/api/orders/${order.id}/items/${old!.id}/remark`).send({ remarks: "Reprint", remarks_other_text: "Torn" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await value(order.id)).total_amount).toBe(1200);
  });
});

describe("a billed order", () => {
  it("goes to Pending and tells Accounts the difference", async () => {
    const { order, old, invoice } = await billed("BillingCompleted");
    const made = await ask(order.id, old.id, { rate: 15 });
    expect((await approve(order.id, made.body.id)).status).toBe(200);
    expect(await value(order.id)).toMatchObject({ status: "Pending", total_amount: 1500 });
    // The bill already raised is left for Accounts.
    expect(Number((await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).bill_amount)).toBe(1000);
    const told = await toAccounts(order.id);
    expect(told).toHaveLength(1);
    expect(told[0]!.title).toContain("+₹500.00");
    expect(told[0]!.body).not.toContain("Order reopened");
  });

  it("stays as it is, and tells nobody, when the price is the same", async () => {
    const { order, old } = await billed("BillingCompleted");
    const made = await ask(order.id, old.id);
    expect((await approve(order.id, made.body.id)).status).toBe(200);
    expect(await value(order.id)).toMatchObject({ status: "BillingCompleted", total_amount: 1000 });
    expect(await toAccounts(order.id)).toHaveLength(0);
  });
});

describe.each(["Completed", "PaymentReceived"] as const)("a closed order (%s)", (status) => {
  it("stays closed when the price is the same, and the new line is still made and fitted", async () => {
    const { order, store, old } = await billed(status);
    const made = await ask(order.id, old.id);
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    // Not printed before its approval.
    const finish = () => as(exec).post("/api/orders/production/complete").send({ confirmation_reason: "Seen done", unassigned_worker_id: operator.id, orders: [{ order_id: order.id, item_ids: [made.body.id] }] });
    expect((await finish()).status).toBe(400);
    expect((await approve(order.id, made.body.id)).status).toBe(200);
    expect(await value(order.id)).toMatchObject({ status, total_amount: 1000 });
    expect(await toAccounts(order.id)).toHaveLength(0);

    const machine = await prisma.machine.create({ data: { name: uniq("Printer ") } });
    const put = await as(exec).patch(`/api/orders/${order.id}/items/machine`).send({ item_ids: [made.body.id], machine_id: machine.id });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const printed = await finish();
    expect(printed.status, JSON.stringify(printed.body)).toBe(200);
    const pick = await as(head).get(`/api/work-jobs/order-options?q=${order.order_no}`);
    expect(pick.body.orders[0]?.stores[0]).toMatchObject({ id: store.id, again: 1, ready: true });
    const fitted = await as(csm).put(`/api/orders/${order.id}/items/${made.body.id}/install`).send({});
    expect(fitted.status, JSON.stringify(fitted.body)).toBe(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(status);
  });

  it.each([[15, 1500, "+₹500.00"], [8, 800, "-₹200.00"]])("reopens for Accounts at a rate of %i", async (rate, total, change) => {
    const { order, old, invoice } = await billed(status);
    const made = await ask(order.id, old.id, { rate });
    // Asking alone changes nothing.
    expect(await value(order.id)).toMatchObject({ status, total_amount: 1000 });
    const yes = await approve(order.id, made.body.id);
    expect(yes.status, JSON.stringify(yes.body)).toBe(200);
    expect(await value(order.id)).toMatchObject({ status: "Pending", total_amount: total });
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row).toMatchObject({ closed_at: null, remarks: null, write_off_amount: null });
    expect(await prisma.invoice.count({ where: { order_id: order.id } })).toBe(1);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).updated_at).toEqual(invoice.updated_at);
    const told = await toAccounts(order.id);
    expect(told).toHaveLength(1);
    expect(told[0]!.title).toContain(change);
    expect(told[0]!.body).toContain("Order reopened");
  });

  it("is untouched by a rejected request", async () => {
    const { order, old } = await billed(status);
    const made = await ask(order.id, old.id, { rate: 15 });
    expect((await as(admin).put(`/api/orders/${order.id}/items/${made.body.id}/remark`).send({ remarks: null, decision_note: "No" })).status).toBe(200);
    expect(await items(order.id)).toHaveLength(1);
    expect(await value(order.id)).toMatchObject({ status, total_amount: 1000 });
  });
});
