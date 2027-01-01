import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { cancelOrder } from "../../src/utils/order-cancel";
import { recomputeOrderStatus } from "../../src/utils/order-derive";
import { addMasters, as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/** Cancelling an order that has no bill and no money from the client (owner, 2027-01-01). */

type U = Awaited<ReturnType<typeof makeUser>>;
let owner: U, admin: U, head: U, csm: U, accounts: U, pm: U, operator: U, paster: U;
const day = (n = 0) => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  [owner, admin, head, csm, accounts, pm, operator, paster] = [
    await makeUser("ADMIN", { is_super_admin: true }), await makeUser("ADMIN"), await makeUser("OPERATIONS_HEAD"), await makeUser("CSM"), await makeUser("ACCOUNTS"),
    await makeUser("OPERATION_MANAGER"), await makeUser("PRODUCTION"), await makeUser("PASTER"),
  ];
  await addMasters({ locations: ["Hyderabad"] });
});

const cancel = (id: number, by = owner, reason = "the client dropped the campaign") => as(by).post(`/api/orders/${id}/cancel`).send({ reason });
const ask = (id: number, by = csm) => as(by).post(`/api/orders/${id}/change-requests`).send({ kind: "CANCEL_ORDER", reason: "Client does not want it" });
const read = (id: number) => prisma.order.findUniqueOrThrow({ where: { id } });
const billIt = (order_id: number, more: object = {}) =>
  prisma.invoice.create({ data: { order_id, invoice_no: uniq("INV"), bill_amount: 1000, billing_date: new Date(), ...more } });
/** An order of a client of its own, so the reports can be asked about it alone. */
async function ownOrder(opts: Parameters<typeof makeOrder>[1] = {}) {
  const client = await prisma.client.create({ data: { name: uniq("Cancel client ") } });
  const made = await makeOrder(csm, opts);
  await prisma.order.update({ where: { id: made.order.id }, data: { client_id: client.id, client_name: client.name } });
  return { ...made, client, item: await prisma.orderItem.findFirstOrThrow({ where: { order_id: made.order.id } }) };
}

describe("who may cancel, and when", () => {
  it("is any Admin's, with a reason", async () => {
    const { order } = await makeOrder(csm);
    for (const u of [csm, head, accounts, pm]) expect((await cancel(order.id, u)).status, u.role).toBe(403);
    expect((await cancel(order.id, owner, " ")).status).toBe(400);
    expect((await cancel(999_999_999)).status).toBe(404);
    expect((await cancel(order.id)).status).toBe(200);
    expect(await read(order.id)).toMatchObject({ status: "Completed", cancelled_by: owner.id, cancel_reason: "the client dropped the campaign", closed_by: owner.id, closed_auto: false, remarks: null });
    expect(Number((await read(order.id)).write_off_amount)).toBe(0);
    expect(await prisma.orderChangeLog.count({ where: { order_id: order.id, field_changed: "Cancelled", changed_by: owner.id } })).toBe(1);

    const other = (await makeOrder(csm)).order;
    expect((await as(admin).get(`/api/orders/${other.id}`)).body.cancel_problem).toBeNull();
    expect((await cancel(other.id, admin)).status).toBe(200);
    // Force close stays with the Super Admin.
    expect((await as(admin).put(`/api/orders/${(await makeOrder(csm)).order.id}/force-close`).send({})).status).toBe(403);
  });

  it("works after printing and installing, while nothing is billed", async () => {
    const { order } = await makeOrder(csm, { installed: true, produced: true });
    expect((await cancel(order.id)).status).toBe(200);
  });

  it("is refused once there is a bill, money from the client, or a payment waiting to be checked", async () => {
    const billed = (await makeOrder(csm, { installed: true })).order;
    const bill = await billIt(billed.id);
    const no = await cancel(billed.id);
    expect(no.status).toBe(409);
    expect(no.body.message).toContain(bill.invoice_no);
    expect(no.body.message).toMatch(/credit note/i);

    const paid = (await makeOrder(csm)).order;
    await prisma.orderPayment.create({ data: { order_id: paid.id, amount: 500, paid_on: new Date() } });
    expect((await cancel(paid.id)).body.message).toMatch(/₹500 is received.*refunded first/);
    expect((await read(paid.id)).cancelled_at).toBeNull();

    const claimed = (await makeOrder(csm)).order;
    await prisma.clientPaymentClaim.create({ data: { order_id: claimed.id, kind: "ADVANCE", amount: 200, paid_on: new Date(), remarks: "Cheque", photo_name: "p.jpg", photo_mime: "image/jpeg", photo_size: 1 } });
    expect((await cancel(claimed.id)).body.message).toMatch(/waiting for Accounts to check/);

    // The order page carries the same words, for the people with the button only.
    expect((await as(owner).get(`/api/orders/${paid.id}`)).body.cancel_problem).toMatch(/refunded first/);
    expect((await as(csm).get(`/api/orders/${billed.id}`)).body.cancel_problem).toContain(bill.invoice_no);
    expect((await as(accounts).get(`/api/orders/${billed.id}`)).body.cancel_problem).toBeUndefined();
  });

  it("is refused for an order already closed, already cancelled or combined into another", async () => {
    const closed = (await makeOrder(csm)).order;
    await prisma.order.update({ where: { id: closed.id }, data: { status: "Completed" } });
    expect((await cancel(closed.id)).body.message).toBe("This order is already closed.");
    const twice = (await makeOrder(csm)).order;
    const both = await Promise.all([cancel(twice.id), cancel(twice.id)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await cancel(twice.id)).body.message).toBe("This order is already cancelled.");
    const into = (await makeOrder(csm)).order;
    const merged = (await makeOrder(csm)).order;
    await prisma.order.update({ where: { id: merged.id }, data: { status: "Completed", merged_into_id: into.id, merged_into_no: into.order_no } });
    expect((await cancel(merged.id)).body.message).toContain(into.order_no);
  });
});

describe("the CSM asks", () => {
  it("for their own order once, and the approval cancels it", async () => {
    const { order } = await makeOrder(csm);
    expect((await ask(order.id, await makeUser("CSM"))).status).not.toBe(201);
    const asked = await ask(order.id);
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    expect((await ask(order.id)).status).toBe(409);
    expect((await read(order.id)).cancelled_at).toBeNull();
    const done = await as(owner).post(`/api/change-requests/${asked.body.request.id}/approve`).send({});
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await read(order.id)).toMatchObject({ status: "Completed", cancelled_by: owner.id, cancel_reason: "Client does not want it" });
  });

  it("is refused at once when it has a bill, and again at the approval when one came later", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    const asked = await ask(order.id);
    await billIt(order.id);
    expect((await as(owner).post(`/api/change-requests/${asked.body.request.id}/approve`).send({})).status).toBe(409);
    expect((await read(order.id)).cancelled_at).toBeNull();
    const other = (await makeOrder(csm, { installed: true })).order;
    await billIt(other.id);
    expect((await ask(other.id)).status).toBe(409);
  });

  it("a waiting ask is settled when the Admin cancels first", async () => {
    const { order } = await makeOrder(csm);
    const asked = await ask(order.id);
    const other = await as(csm).post(`/api/orders/${order.id}/change-requests`).send({ kind: "OTHER", reason: "Change the vendor" });
    expect((await cancel(order.id)).status).toBe(200);
    expect(await prisma.changeRequest.findUniqueOrThrow({ where: { id: asked.body.request.id } })).toMatchObject({ status: "APPROVED", decided_by: owner.id });
    expect((await prisma.changeRequest.findUniqueOrThrow({ where: { id: other.body.request.id } })).status).toBe("CANCELLED");
  });
});

describe("what cancelling stops", () => {
  it("ends the field job, takes the line off the operator and tells them, the CSM and the Production Manager", async () => {
    const { order, store } = await makeOrder(csm);
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
    await prisma.orderItemAssignment.create({ data: { order_item_id: item.id, user_id: operator.id } });
    const at = new Date(`${day(1)}T00:00:00Z`);
    const job = await prisma.workJob.create({
      data: { order_id: order.id, csm_user_id: csm.id, start_date: at, end_date: at, created_by: pm.id, members: { create: { user_id: paster.id, slot_role: "PASTER", start_date: at, end_date: at } as any }, stores: { create: { order_store_id: store.id } } },
    });
    const mine = async () => (await as(operator).get("/api/orders?section=active")).body.data.some((o: { id: number }) => o.id === order.id);
    expect(await mine()).toBe(true);
    expect((await cancel(order.id)).status).toBe(200);
    expect(await mine()).toBe(false);
    expect(await prisma.workJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "CANCELLED" });
    expect(await prisma.workJobMember.count({ where: { job_id: job.id, blocks_calendar: true } })).toBe(0);
    for (const u of [csm, operator, pm]) expect(await prisma.notification.count({ where: { user_id: u.id, order_id: order.id, title: { contains: "cancelled" } } }), u.role).toBe(1);
    expect(await prisma.notification.count({ where: { user_id: paster.id, title: { contains: order.order_no } } })).toBe(1);
  });

  it("leaves staff payment requests as they are, and says so in the history", async () => {
    const { order } = await makeOrder(csm);
    const pay = await prisma.paymentRequest.create({ data: { order_id: order.id, requested_by: paster.id, upi_id: "test@upi", amount: 300, purpose: "Travel", bill_details_required: false, route: "ADMIN_THEN_CCM", status: "PAYMENT_PENDING", idempotency_key: uniq("k") } });
    expect((await cancel(order.id)).status).toBe(200);
    expect((await prisma.paymentRequest.findUniqueOrThrow({ where: { id: pay.id } })).status).toBe("PAYMENT_PENDING");
    expect((await prisma.orderChangeLog.findFirstOrThrow({ where: { order_id: order.id, field_changed: "Cancelled" } })).new_value).toContain("1 payment request");
  });

  it("takes no field job, and is in no list to book one from", async () => {
    const { order, store } = await makeOrder(csm);
    const { order: open } = await makeOrder(csm);
    const at = new Date(`${day(3)}T00:00:00Z`);
    const base = { csm_user_id: csm.id, created_by: pm.id, start_date: at, end_date: at };
    const free = await prisma.workJob.create({ data: base });
    const done = await prisma.workJob.create({ data: { ...base, order_id: order.id, status: "COMPLETED", completed_at: new Date() } });
    const listed = async (u: U, url: string, no: string) => (await as(u).get(`${url}?q=${no}`)).body.orders.length;
    const LISTS: [U, string][] = [[pm, "/api/work-jobs/order-options"], [csm, "/api/csm-jobs/order-options"]];
    for (const [u, url] of LISTS) expect(await listed(u, url, order.order_no), url).toBe(1);
    await cancel(order.id);
    for (const [u, url] of LISTS) {
      expect(await listed(u, url, order.order_no), url).toBe(0);
      expect(await listed(u, url, open.order_no), url).toBe(1);
    }

    const stop = { order_id: order.id, store_ids: [store.id], area_name: "Hyderabad", locality: "LOCAL", work_details: "Fix" };
    const refusals = [
      await as(pm).post("/api/work-jobs").send({ ...stop, start_date: day(3), member_ids: [] }),
      await as(pm).post("/api/work-jobs/route-plan").send({ date: day(3), member_ids: [paster.id], stops: [{ ...stop, order_id: open.id, store_ids: [] }, stop] }),
      await as(csm).patch(`/api/csm-jobs/${free.id}`).send({ order_id: order.id }),
      await as(pm).put(`/api/work-jobs/${done.id}/status`).send({ status: "STARTED" }),
      await as(pm).post(`/api/work-jobs/${done.id}/send-back`).send({ reason: "Do it again", date: day(3) }),
    ];
    for (const [i, r] of refusals.entries()) {
      expect(r.status, `${i}: ${JSON.stringify(r.body)}`).toBe(400);
      expect(r.body.message, String(i)).toContain("is cancelled, so no field job can be booked on it");
    }
    expect(await prisma.workJob.count({ where: { order_id: { in: [order.id, open.id] } } })).toBe(1);
  });

  it("stays cancelled when an install or a fresh status comes in at the same moment", async () => {
    const { order, store } = await makeOrder(csm, { produced: true });
    const line = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
    let late: Promise<{ status: number }[]> | undefined;
    await prisma.$transaction(async (tx) => {
      await cancelOrder(tx, order.id, owner.id, "Not wanted");
      // Both read the order as still active, then wait for the lock.
      late = Promise.all([as(pm).put(`/api/orders/${order.id}/stores/${store.id}/install`), as(pm).put(`/api/orders/${order.id}/items/${line.id}/install`)]);
      late.catch(() => {});
      await new Promise((r) => setTimeout(r, 1500));
    }, { timeout: 20_000 });
    expect((await late!).map((r) => r.status)).toEqual([409, 409]);
    expect((await prisma.orderStore.findUniqueOrThrow({ where: { id: store.id } })).installed_at).toBeNull();
    expect(await read(order.id)).toMatchObject({ status: "Completed", cancelled_by: owner.id });

    // A status worked out from what was read before the cancel is not written over it.
    const second = (await makeOrder(csm, { installed: true })).order;
    await prisma.order.update({ where: { id: second.id }, data: { status: "Active" } });
    await prisma.$transaction(async (tx) => {
      const db = new Proxy(tx, {
        get: (t: any, key) => key !== "order" ? t[key] : new Proxy(t.order, {
          get: (o: any, k) => k !== "findUnique" ? o[k] : async (args: any) => {
            const seen = await o.findUnique(args);
            await o.update({ where: { id: second.id }, data: { status: "Completed", cancelled_at: new Date() } });
            return seen;
          },
        }),
      });
      expect(await recomputeOrderStatus(db, second.id)).toBe("Completed");
    });
    expect((await read(second.id)).status).toBe("Completed");
  });

  it("does not come back with later work, and Reopen clears the mark", async () => {
    const { order, store } = await makeOrder(csm, { produced: true });
    await cancel(order.id);
    await as(pm).put(`/api/orders/${order.id}/stores/${store.id}/install`);
    expect(await read(order.id)).toMatchObject({ status: "Completed", cancelled_by: owner.id });
    expect((await as(accounts).post(`/api/orders/${order.id}/invoices`).send({ invoice_no: uniq("INV-"), bill_amount: 100, billing_date: day(), store_ids: [] })).status).toBeGreaterThanOrEqual(400);

    const back = await as(admin).post(`/api/orders/${order.id}/reopen`).send({ reason: "The client wants it again" });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    const now = await read(order.id);
    expect(now).toMatchObject({ cancelled_at: null, cancelled_by: null, cancel_reason: null });
    expect(now.status).not.toBe("Completed");
  });
});

describe("a cancelled order is listed, and its value counts nowhere", () => {
  it("in the lists and on its page", async () => {
    const { order, client } = await ownOrder();
    await cancel(order.id);
    const list = (section: string) => as(owner).get(`/api/orders?section=${section}&q=${order.order_no}`);
    expect((await list("active")).body.data).toHaveLength(0);
    const [row] = (await list("completed")).body.data;
    expect(row).toMatchObject({ id: order.id, cancel_reason: "the client dropped the campaign", client_name: client.name });
    expect(row.cancelled_at).toBeTruthy();
    expect((await as(csm).get(`/api/orders/${order.id}`)).body).toMatchObject({ canceller: { id: owner.id, name: owner.name }, cancel_reason: "the client dropped the campaign" });
  });

  it("in the dashboards, reports, registers and Profit & Loss", async () => {
    const { order, client } = await ownOrder({ installed: true, produced: true });
    const q = `client=${encodeURIComponent(client.name)}&from=${day()}&to=${day()}`;
    const get = async (u: U, url: string) => {
      const res = await as(u).get(url);
      expect(res.status, url).toBe(200);
      return res.body;
    };
    const figures = async () => ({
      orders: (await get(owner, `/api/reports/orders?${q}`)).kpis,
      csm: (await get(owner, `/api/reports/csm?from=${day()}&to=${day()}`)).rows.find((r: any) => r.user_id === csm.id)?.value ?? 0,
      toBill: (await get(accounts, "/api/billing/to-bill")).orders.some((o: any) => o.id === order.id),
      unbilled: (await get(owner, `/api/reports/register/unbilled?${q}`)).rows.length,
      profit: (await get(owner, `/api/reports/profit?${q}`)).totals,
      dashboard: (await get(owner, "/api/dashboard")).completed_orders,
    });
    const before = await figures();
    expect(before.orders.created_value).toBe(1000);
    expect([before.toBill, before.unbilled]).toEqual([true, 1]);

    expect((await cancel(order.id)).status).toBe(200);
    const after = await figures();
    expect(after.orders).toMatchObject({ created: 0, created_value: 0, open: 0 });
    expect(before.csm - after.csm).toBe(1000);
    expect([after.toBill, after.unbilled]).toEqual([false, 0]);
    expect(before.dashboard).toBeTypeOf("number");
    expect(after.dashboard).toBe(before.dashboard);
    expect(after.profit).toMatchObject({ income: 0, write_off: 0 });

    const closed = await get(owner, `/api/reports/register/closed?${q}`);
    expect(closed.rows.find((r: any) => r.order_id === order.id)).toMatchObject({ how: "Cancelled", value: 0 });
    expect(closed.totals.value).toBe(0);
    const all = await get(owner, `/api/reports/register/orders?${q}`);
    expect(all.rows.find((r: any) => r.order_id === order.id)).toMatchObject({ value: 0, left_to_bill: 0 });
  });

  it("counts in Total Orders as its list does, but not in the amount or the open ones", async () => {
    const own = await makeUser("CSM");
    const orders = [(await makeOrder(own)).order, (await makeOrder(own)).order];
    await cancel(orders[0]!.id);
    const { summary, stages } = (await as(own).get("/api/dashboard/csm")).body;
    expect(summary).toMatchObject({ total_orders: 2, cancelled_orders: 1, total_amount: 1000 });
    expect(stages).toMatchObject({ unassigned: { count: 1 }, completed: { count: 0, amount: 0 } });
    expect((await as(own).get("/api/orders")).body.total).toBe(summary.total_orders);
  });

  it("is worth nothing beside a payment request and in the Excel file", async () => {
    const { order } = await makeOrder(csm);
    const pay = await prisma.paymentRequest.create({ data: { order_id: order.id, requested_by: paster.id, upi_id: "test@upi", amount: 300, purpose: "Travel", bill_details_required: false, route: "ADMIN_THEN_CCM", status: "ADMIN_REVIEW", idempotency_key: uniq("k") } });
    const money = async () => (await as(admin).get(`/api/payment-requests/${pay.id}`)).body.request.order_money;
    expect(await money()).toMatchObject({ order_value: 1000 });
    await cancel(order.id);
    expect(await money()).toMatchObject({ order_value: 0, requested: 300, over_value: false });

    const res = await as(admin).get(`/api/orders/export?section=completed&q=${order.order_no}`).buffer(true).parse((r, done) => {
      const parts: Buffer[] = [];
      r.on("data", (c: Buffer) => parts.push(c));
      r.on("end", () => done(null, Buffer.concat(parts)));
    });
    const [row] = xlsx.utils.sheet_to_json<Record<string, unknown>>(xlsx.read(res.body, { type: "buffer" }).Sheets.Orders!);
    expect(row).toMatchObject({ "Order No": order.order_no, Amount: 0, "Billed Amount": 0, Remark: "Order cancelled" });
  });

  it("shows the client Cancelled, not completed", async () => {
    const { order, client } = await ownOrder({ installed: true });
    const login = await makeUser("CLIENT");
    await prisma.user.update({ where: { id: login.id }, data: { client_id: client.id } });
    await cancel(order.id);
    expect((await as(login).get(`/api/client-portal/orders/${order.id}`)).body).toMatchObject({ stage: "Cancelled", state: "cancelled", can_rate: false, order_amount: null });
    const list = (await as(login).get(`/api/client-portal/orders/status?from=${day(-5)}&to=${day()}&page=1`)).body;
    expect(list.figures.total).toMatchObject({ orders: 0, amount: 0 });
    expect(list.figures.states.cancelled.orders).toBe(1);
    expect(list.figures.states.completed.orders).toBe(0);
  });
});
