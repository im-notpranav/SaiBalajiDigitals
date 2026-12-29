import { beforeAll, describe, expect, it } from "vitest";
import { CLIENT_DETAILS, as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/**
 * Role review phase 3 (2026-12-11): bills belong to the order (D13), the three ways to close
 * short (D14), overdue by client credit days (D15) and the accountant dashboard (D5).
 */

let admin: Awaited<ReturnType<typeof makeUser>>;
let csm: Awaited<ReturnType<typeof makeUser>>;
let accounts: Awaited<ReturnType<typeof makeUser>>;
let superAdmin: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  admin = await makeUser("ADMIN");
  csm = await makeUser("CSM");
  accounts = await makeUser("ACCOUNTS");
  superAdmin = await makeUser("ADMIN", { is_super_admin: true });
});

// The app's day is IST; the UTC day is yesterday until 5:30 AM.
const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
const statusOf = async (id: number) => (await prisma.order.findUniqueOrThrow({ where: { id } })).status;
const bill = (orderId: number, bill_amount: number, store_ids: number[] = []) =>
  as(accounts).post(`/api/orders/${orderId}/invoices`).send({ invoice_no: uniq("INV-"), bill_amount, billing_date: today(), store_ids });
const pay = (orderId: number, invoiceId: number, amount_received: number) =>
  as(accounts).put(`/api/orders/${orderId}/invoices/${invoiceId}/payment`).send({ amount_received, payment_date: today() });

/** An installed ₹1,000 order with no production work: ready to bill. */
const readyOrder = () => makeOrder(csm, { installed: true });

describe("bills belong to the order (D13)", () => {
  it("takes several bills naming no store, up to the order value", async () => {
    const { order } = await readyOrder();
    const a = await bill(order.id, 600);
    expect(a.status).toBe(201);
    expect(a.body.left_to_bill).toBe(400);
    expect(await statusOf(order.id)).toBe("Pending");

    const over = await bill(order.id, 401);
    expect(over.status).toBe(400);
    expect(over.body.message).toContain("400.00 left to bill");

    const b = await bill(order.id, 400);
    expect(b.status).toBe(201);
    expect(b.body.left_to_bill).toBe(0);
    expect(await statusOf(order.id)).toBe("BillingCompleted");
    const stamped = await prisma.invoice.findMany({ where: { order_id: order.id } });
    expect(stamped.every((i) => i.billing_completed_at != null)).toBe(true);

    expect((await bill(order.id, 1)).status).toBe(400);
  });

  it("a bill may still name its stores", async () => {
    const { order, store } = await readyOrder();
    const res = await bill(order.id, 1000, [store.id]);
    expect(res.status).toBe(201);
    expect((await prisma.orderStore.findUniqueOrThrow({ where: { id: store.id } })).invoice_id).toBe(res.body.id);
    expect(await statusOf(order.id)).toBe("BillingCompleted");
  });

  it("closes by itself once billed and paid in full", async () => {
    const { order } = await readyOrder();
    const a = await bill(order.id, 700);
    const b = await bill(order.id, 300);
    await pay(order.id, a.body.id, 700);
    // Billed in full, one bill still unpaid: awaiting payment.
    expect(await statusOf(order.id)).toBe("BillingCompleted");
    await pay(order.id, b.body.id, 300);
    expect(await statusOf(order.id)).toBe("PaymentReceived");
  });

  it("caps an edited bill at what the other bills leave", async () => {
    const { order } = await readyOrder();
    const a = await bill(order.id, 500);
    await bill(order.id, 300);
    const tooMuch = await as(accounts).patch(`/api/orders/${order.id}/invoices/${a.body.id}/billing`).send({ bill_amount: 701 });
    expect(tooMuch.status).toBe(400);
    const ok = await as(accounts).patch(`/api/orders/${order.id}/invoices/${a.body.id}/billing`).send({ bill_amount: 700 });
    expect(ok.status).toBe(200);
    expect(await statusOf(order.id)).toBe("BillingCompleted");
  });

  it("returns the billing figures on the order", async () => {
    const { order } = await readyOrder();
    await bill(order.id, 250);
    const got = await as(accounts).get(`/api/orders/${order.id}`);
    expect(got.body.billing).toMatchObject({ value: 1000, billed: 250, left_to_bill: 750, received: 0, short: 1000, fully_billed: false });
  });
});

describe("close short (D14)", () => {
  it("a: force close records who closed it and writes off what was not received", async () => {
    const { order } = await readyOrder();
    const a = await bill(order.id, 1000);
    await pay(order.id, a.body.id, 800);
    const res = await as(superAdmin).put(`/api/orders/${order.id}/force-close`).send({ confirm_order_no: order.order_no, remarks: "Other", remarks_other_text: "Client paid less" });
    expect(res.status).toBe(200);
    const now = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(now.status).toBe("Completed");
    expect(now.closed_by).toBe(superAdmin.id);
    expect(Number(now.write_off_amount)).toBe(200);
  });

  it("b: Accounts asks, the admin approves; the order closes with the short written off", async () => {
    const { order } = await readyOrder();
    const a = await bill(order.id, 900);
    await pay(order.id, a.body.id, 900);

    expect((await as(accounts).post(`/api/orders/${order.id}/close-requests`).send({ reason: "no" })).status).toBe(400);
    const asked = await as(accounts).post(`/api/orders/${order.id}/close-requests`).send({ reason: "Client agreed a discount" });
    expect(asked.status).toBe(201);
    expect(asked.body.request.short_amount).toBe(100);
    expect((await as(accounts).post(`/api/orders/${order.id}/close-requests`).send({ reason: "Asking again" })).status).toBe(409);
    expect(await prisma.notification.findFirst({ where: { user_id: admin.id, order_id: order.id, title: { contains: "Close short" } } })).not.toBeNull();

    const listed = await as(admin).get("/api/billing/close-requests");
    expect(listed.body.requests.some((r: any) => r.id === asked.body.request.id)).toBe(true);

    expect((await as(accounts).post(`/api/billing/close-requests/${asked.body.request.id}/approve`).send({})).status).toBe(403);
    const ok = await as(admin).post(`/api/billing/close-requests/${asked.body.request.id}/approve`).send({});
    expect(ok.status).toBe(200);
    const now = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(now.status).toBe("Completed");
    expect(Number(now.write_off_amount)).toBe(100);
    expect(now.remarks_other_text).toContain("Client agreed a discount");
    expect(await prisma.notification.findFirst({ where: { user_id: accounts.id, order_id: order.id, title: { contains: "closed short" } } })).not.toBeNull();
    expect((await as(admin).post(`/api/billing/close-requests/${asked.body.request.id}/approve`).send({})).status).toBe(409);
  });

  it("b: a rejection needs a note and leaves the order open", async () => {
    const { order } = await readyOrder();
    await bill(order.id, 500);
    const asked = await as(accounts).post(`/api/orders/${order.id}/close-requests`).send({ reason: "Rest will never be billed" });
    const id = asked.body.request.id;
    expect((await as(admin).post(`/api/billing/close-requests/${id}/reject`).send({})).status).toBe(400);
    expect((await as(admin).post(`/api/billing/close-requests/${id}/reject`).send({ note: "Bill the rest" })).status).toBe(200);
    expect(await statusOf(order.id)).toBe("Pending");
    // Decided, so Accounts may ask again.
    expect((await as(accounts).post(`/api/orders/${order.id}/close-requests`).send({ reason: "Asking once more" })).status).toBe(201);
  });

  it("b: cannot be asked before any bill", async () => {
    const { order } = await readyOrder();
    expect((await as(accounts).post(`/api/orders/${order.id}/close-requests`).send({ reason: "Nothing billed" })).status).toBe(400);
  });

  it("c: the admin lowers the value to what was billed and paid, and the order closes by itself", async () => {
    const { order } = await readyOrder();
    const a = await bill(order.id, 800);
    await pay(order.id, a.body.id, 800);
    expect((await as(accounts).post(`/api/orders/${order.id}/value`).send({ value: 800, reason: "Agreed" })).status).toBe(403);
    expect((await as(admin).post(`/api/orders/${order.id}/value`).send({ value: 700, reason: "Below billed" })).status).toBe(400);
    const res = await as(admin).post(`/api/orders/${order.id}/value`).send({ value: 800, reason: "Discount agreed" });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("PaymentReceived");
    expect(res.body.billing).toMatchObject({ value: 800, billed: 800, fully_billed: true });
    const adj = await prisma.orderAdjustment.findFirstOrThrow({ where: { order_id: order.id } });
    expect(adj.type).toBe("LessAmount");
    expect(Number(adj.amount)).toBe(200);
    expect(adj.status).toBe("Approved");
    expect(await prisma.orderChangeLog.findFirst({ where: { order_id: order.id, field_changed: "Order Value" } })).not.toBeNull();
  });

  it("c: raising the value opens room for another bill", async () => {
    const { order } = await readyOrder();
    await bill(order.id, 1000);
    expect(await statusOf(order.id)).toBe("BillingCompleted");
    const res = await as(admin).post(`/api/orders/${order.id}/value`).send({ value: 1200, reason: "Extra panel" });
    expect(res.body.billing.left_to_bill).toBe(200);
    expect(await statusOf(order.id)).toBe("Pending");
    expect((await bill(order.id, 200)).status).toBe(201);
    expect(await statusOf(order.id)).toBe("BillingCompleted");
  });
});

describe("overdue by client credit days (D15)", () => {
  it("lists a bill unpaid past the client's credit days, and not before", async () => {
    const client = uniq("Credit client ");
    await prisma.client.create({ data: { name: client, credit_days: 10 } });
    const { order } = await readyOrder();
    await prisma.order.update({ where: { id: order.id }, data: { client_name: client } });
    const early = await bill(order.id, 400);
    const late = await bill(order.id, 600);
    await prisma.invoice.update({ where: { id: early.body.id }, data: { billing_date: daysAgo(5) } });
    await prisma.invoice.update({ where: { id: late.body.id }, data: { billing_date: daysAgo(15) } });

    const res = await as(accounts).get("/api/billing/overdue");
    expect(res.status).toBe(200);
    const mine = res.body.bills.filter((b: any) => b.order_id === order.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ invoice_id: late.body.id, credit_days: 10, outstanding: 600 });
    expect(mine[0].days_overdue).toBeGreaterThanOrEqual(4);
    expect(res.body.clients.find((c: any) => c.client_name === client)?.outstanding).toBe(600);

    // Paid in full: off the list.
    await pay(order.id, late.body.id, 600);
    const after = await as(accounts).get("/api/billing/overdue");
    expect(after.body.bills.some((b: any) => b.order_id === order.id)).toBe(false);
  });

  it("defaults to 30 days for a client not in the library", async () => {
    const { order } = await readyOrder();
    await prisma.order.update({ where: { id: order.id }, data: { client_name: uniq("Unknown client ") } });
    const a = await bill(order.id, 1000);
    await prisma.invoice.update({ where: { id: a.body.id }, data: { billing_date: daysAgo(20) } });
    const res = await as(accounts).get("/api/billing/overdue");
    expect(res.body.bills.some((b: any) => b.order_id === order.id)).toBe(false);
    await prisma.invoice.update({ where: { id: a.body.id }, data: { billing_date: daysAgo(40) } });
    const later = await as(accounts).get("/api/billing/overdue");
    expect(later.body.bills.find((b: any) => b.order_id === order.id)?.credit_days).toBe(30);
  });

  it("the admin sets credit days in the Master Library", async () => {
    const created = await as(superAdmin).post("/api/master-library/clients").send({ name: uniq("ML client "), credit_days: 45, ...CLIENT_DETAILS });
    expect(created.status).toBe(201);
    expect(created.body.entry?.credit_days ?? created.body.credit_days).toBe(45);
    expect((await as(superAdmin).post("/api/master-library/clients").send({ name: uniq("ML bad "), credit_days: 400, ...CLIENT_DETAILS })).status).toBe(400);
  });
});

describe("accountant dashboard (D5)", () => {
  it("shows ready to bill, short-billed, overdue and today's collections", async () => {
    const viewer = await makeUser("ACCOUNTS");
    const { order: ready } = await readyOrder();
    const { order: short } = await readyOrder();
    const s = await bill(short.id, 300);
    await pay(short.id, s.body.id, 300);

    const res = await as(viewer).get("/api/dashboard/accountant");
    expect(res.status).toBe(200);
    expect(res.body.ready_to_bill.find((r: any) => r.id === ready.id)?.total_amount).toBe(1000);
    expect(res.body.short_billed.find((r: any) => r.id === short.id)).toMatchObject({ billed: 300, left_to_bill: 700 });
    expect(res.body.today.some((t: any) => t.order_id === short.id && t.amount === 300)).toBe(true);
    expect(res.body.summary.today_amount).toBeGreaterThanOrEqual(300);
    expect(Array.isArray(res.body.overdue)).toBe(true);
  });
});
