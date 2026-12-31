import * as xlsx from "xlsx";
import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, CLIENT_DETAILS, makeOrder, makeUser, prisma, uniq, clientData } from "./helpers";
import { ORDER_TEMPLATE_HEADER, buildOrderTemplate, parseOrderTemplate } from "../../src/utils/order-template";

/** Part A of the change list of 2026-12-29: reprints, warranty work, transportation, recce lines and force close. */

type U = Awaited<ReturnType<typeof makeUser>>;
let boss: U, admin: U, csm: U, head: U, exec: U, operator: U;
const far = uniq("Far Town ");
const near = uniq("Near Town ");
const client = uniq("Line Client ");

beforeAll(async () => {
  boss = await makeUser("ADMIN", { is_super_admin: true });
  admin = await makeUser("ADMIN");
  csm = await makeUser("CSM");
  head = await makeUser("OPERATION_MANAGER");
  operator = await makeUser("PRODUCTION");
  exec = await makeUser("PRODUCTION_MANAGER");
  await addMasters({ media: ["Flex", "Recce Visit"], locations: [near, "Hyderabad"] });
  await prisma.area.create({ data: { name: far, base_branch_id: null } });
  await prisma.client.create({ data: clientData({ name: client, ...CLIENT_DETAILS, short_name: uniq("LC"), csm_user_id: csm.id }) as never });
});

const value = async (id: number) => (await as(admin).get(`/api/orders/${id}`)).body;
const items = (id: number) => prisma.orderItem.findMany({ where: { order_id: id }, orderBy: { s_no: "asc" } });
const ask = (orderId: number, itemId: number, type: string, more = {}) =>
  as(csm).post(`/api/orders/${orderId}/items/${itemId}/adjustment-request`).send({ type, reason: "Colour came out wrong", ...more });
const decide = (orderId: number, itemId: number, remarks: string | null) =>
  as(admin).put(`/api/orders/${orderId}/items/${itemId}/remark`).send({ remarks, decision_note: "Checked" });

describe("reprint", () => {
  it("keeps the order value the same before, while waiting and after approval", async () => {
    const { order } = await makeOrder(csm, { produced: true });
    const [old] = await items(order.id);
    expect((await value(order.id)).total_amount).toBe(1000);

    const made = await ask(order.id, old!.id, "Reprint");
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body).toMatchObject({ redo_of_id: old!.id, redo_kind: "REPRINT", redo_state: "PENDING", amount: 1000, remarks: null });
    expect(made.body.id).not.toBe(old!.id);
    const waiting = await value(order.id);
    expect(waiting).toMatchObject({ total_amount: 1000, loss_amount: 0 });

    expect((await decide(order.id, made.body.id, "Reprint")).status).toBe(200);
    const done = await value(order.id);
    expect(done).toMatchObject({ total_amount: 1000, loss_amount: 1000 });
    const [a, b] = await items(order.id);
    expect(a).toMatchObject({ remarks: "Reprint", remarks_confirmed: true });
    expect(b).toMatchObject({ redo_state: "APPROVED", remarks: null, production_completed: false });
    // It is decided once.
    const again = await as(admin).put(`/api/orders/${order.id}/items/${b!.id}/remark`).send({ remarks: "Reprint", only_waiting: true });
    expect(again.status).toBe(409);
  });

  it("removes a rejected line, and keeps it as wasted once its printing began", async () => {
    for (const begun of [false, true]) {
      const { order } = await makeOrder(csm, { produced: true });
      const [old] = await items(order.id);
      const made = await ask(order.id, old!.id, "Reprint", { urgent: begun });
      expect(made.status).toBe(200);
      if (begun) await prisma.orderItem.update({ where: { id: made.body.id }, data: { started_at: new Date() } });
      expect((await decide(order.id, made.body.id, null)).status).toBe(200);
      expect(await value(order.id)).toMatchObject({ total_amount: 1000, loss_amount: 0 });
      const left = await items(order.id);
      expect(left).toHaveLength(begun ? 2 : 1);
      expect(left[0]).toMatchObject({ remarks: null, production_completed: true });
      if (begun) expect(left[1]).toMatchObject({ redo_state: "REJECTED", redo_kind: "URGENT_REPRINT" });
    }
  });

  it("prints an urgent one before approval; a normal one waits", async () => {
    const { order } = await makeOrder(csm, { produced: true });
    const [old] = await items(order.id);
    const normal = await ask(order.id, old!.id, "Reprint");
    const finish = (id: number) => as(exec).post("/api/orders/production/complete").send({ confirmation_reason: "Seen done", unassigned_worker_id: operator.id, orders: [{ order_id: order.id, item_ids: [id] }] });
    expect((await finish(normal.body.id)).status).toBe(400);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: normal.body.id } })).production_completed).toBe(false);
    // Only one can wait on a line.
    expect((await ask(order.id, old!.id, "Reprint", { urgent: true })).status).toBe(409);
    await decide(order.id, normal.body.id, null);
    const urgent = await ask(order.id, old!.id, "Reprint", { urgent: true });
    expect(urgent.body.redo_kind).toBe("URGENT_REPRINT");
    await finish(urgent.body.id);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: urgent.body.id } })).production_completed).toBe(true);
    expect((await value(order.id)).total_amount).toBe(1000);
  });

  it("is approved in the same step when an admin chooses it", async () => {
    const { order } = await makeOrder(csm, { produced: true });
    const [old] = await items(order.id);
    const res = await as(admin).put(`/api/orders/${order.id}/items/${old!.id}/remark`).send({ remarks: "Reprint", remarks_other_text: "Torn" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ redo_of_id: old!.id, redo_state: "APPROVED" });
    expect((await value(order.id)).total_amount).toBe(1000);
  });

  it("holds the store back only once approved", async () => {
    const { order, store } = await makeOrder(csm, { produced: true });
    const [old] = await items(order.id);
    const made = await ask(order.id, old!.id, "Reprint");
    await decide(order.id, made.body.id, "Reprint");
    const early = await as(head).put(`/api/orders/${order.id}/stores/${store!.id}/install`).send({});
    const oldLine = await as(csm).put(`/api/orders/${order.id}/items/${old!.id}/install`).send({});
    expect(oldLine.status).toBe(400);
    expect(oldLine.body.message).toMatch(/was reprinted/);
    await prisma.orderItem.update({ where: { id: made.body.id }, data: { production_completed: true, assignments: { create: { user_id: exec.id, completed: true } } } });
    const fitted = await as(csm).put(`/api/orders/${order.id}/stores/${store!.id}/install`).send({});
    expect(early.status).toBe(400);
    expect(fitted.status, JSON.stringify(fitted.body)).toBe(200);
    const now = await value(order.id);
    expect(now).toMatchObject({ status: "Installed", total_amount: 1000 });
  });

  it("still decides a request made on the old line itself", async () => {
    const { order } = await makeOrder(csm, { produced: true });
    const [old] = await items(order.id);
    await prisma.orderItem.update({ where: { id: old!.id }, data: { remarks: "Reprint", remarks_other_text: "Old form", remarks_set_by: csm.id, remarks_set_at: new Date() } });
    const queue = await as(admin).get("/api/change-requests");
    expect(queue.body.requests.find((r: any) => r.source === "line_remark" && r.id === old!.id)).toMatchObject({ kind: "Reprint", redo: null });
    expect((await decide(order.id, old!.id, "Reprint")).status).toBe(200);
    expect(await items(order.id)).toHaveLength(1);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: old!.id } })).remarks_confirmed).toBe(true);
  });

  it("shows in Change Requests, on its compare page and in the approvals queue", async () => {
    const { order } = await makeOrder(csm, { produced: true });
    const [old] = await items(order.id);
    const made = await ask(order.id, old!.id, "Reprint", { urgent: true });
    const mine = (r: any) => r.source === "line_remark" && r.id === made.body.id;
    const queue = await as(admin).get("/api/change-requests");
    expect(queue.body.requests.filter(mine)).toHaveLength(1);
    expect(queue.body.requests.find(mine)).toMatchObject({ label: "Urgent Reprint", status: "PENDING", requester: { id: csm.id }, redo: { of_id: old!.id } });
    const view = await as(admin).get(`/api/change-requests/view/line_remark/${made.body.id}`);
    expect(view.body.request).toMatchObject({ label: "Urgent Reprint", item_id: made.body.id });
    await prisma.approvalPermission.create({ data: { user_id: head.id, kind: "REPRINT", allowed: true } });
    const approvals = await as(head).get("/api/approvals/queue");
    expect(approvals.status).toBe(200);
    expect(approvals.body.requests.find(mine)).toMatchObject({ kind: "REPRINT" });
    const yes = await as(head).post(`/api/approvals/line_remark/${made.body.id}/approve`).send({});
    expect(yes.status, JSON.stringify(yes.body)).toBeLessThan(300);
    expect((await value(order.id)).total_amount).toBe(1000);
  });
});

describe("warranty", () => {
  /** A closed order: billed and part paid, the rest written off with a closing remark. */
  const closed = async () => {
    const { order, store } = await makeOrder(csm, { installed: true, produced: true });
    const invoice = await prisma.invoice.create({ data: { order_id: order.id, invoice_no: uniq("INV"), bill_amount: 1000, tax_amount: 0, amount_received: 600, billing_date: new Date() } as never });
    await prisma.orderStore.update({ where: { id: store!.id }, data: { invoice_id: invoice.id } });
    await prisma.order.update({ where: { id: order.id }, data: { status: "Completed", remarks: "Other", remarks_other_text: "Balance let go", closed_at: new Date() } });
    return { order, store: store! };
  };
  const frozen = async (id: number) => {
    const o = await prisma.order.findUniqueOrThrow({ where: { id }, include: { invoices: true, payments: true, stores: true, closeRequests: true } as never });
    const { updated_at: _u, stores, ...rest } = o as any;
    const b = await value(id);
    return JSON.parse(JSON.stringify({ ...rest, stores: stores.map((s: any) => [s.installed_at, s.invoice_id]), total: b.total_amount, billing: b.billing ?? null }));
  };

  it("leaves a closed order untouched from the request to the fitting", async () => {
    const { order } = await closed();
    const [old] = await items(order.id);
    const before = await frozen(order.id);

    const made = await ask(order.id, old!.id, "UnderWarranty");
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(await frozen(order.id)).toEqual(before);

    expect((await decide(order.id, made.body.id, "UnderWarranty")).status).toBe(200);
    expect(await frozen(order.id)).toEqual(before);
    expect(await prisma.orderItem.findUniqueOrThrow({ where: { id: made.body.id } })).toMatchObject({ remarks: "UnderWarranty", remarks_confirmed: true, redo_state: "APPROVED" });
    expect((await items(order.id))[0]).toMatchObject({ remarks: null });
    expect((await value(order.id)).warranty_open).toBeTruthy();

    // The Production Executive moves it to a machine and completes it, on the closed order.
    const machine = await prisma.machine.create({ data: { name: uniq("Printer ") } });
    const put = await as(exec).patch(`/api/orders/${order.id}/items/machine`).send({ item_ids: [made.body.id], machine_id: machine.id });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.updated).toBe(1);
    expect((await as(exec).patch(`/api/orders/${order.id}/items/machine`).send({ item_ids: [old!.id], machine_id: machine.id })).status).toBe(400);
    expect(await frozen(order.id)).toEqual(before);
    const printed = await as(exec).post("/api/orders/production/complete").send({ confirmation_reason: "Seen done", unassigned_worker_id: operator.id, orders: [{ order_id: order.id, item_ids: [made.body.id] }] });
    expect(printed.status, JSON.stringify(printed.body)).toBe(200);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: made.body.id } })).production_completed).toBe(true);
    expect(await frozen(order.id)).toEqual(before);

    // A team may be sent for it.
    const pick = await as(head).get(`/api/work-jobs/order-options?q=${order.order_no}`);
    expect(pick.status, JSON.stringify(pick.body)).toBe(200);
    expect(pick.body.orders[0].stores[0]).toMatchObject({ installed: false, ready: true, again: 1 });

    const fitted = await as(csm).put(`/api/orders/${order.id}/items/${made.body.id}/install`).send({});
    expect(fitted.status, JSON.stringify(fitted.body)).toBe(200);
    expect(await frozen(order.id)).toEqual(before);
    expect((await value(order.id)).warranty_open).toBeFalsy();

    // Taken back, it is only the line that goes back.
    const back = await as(csm).post(`/api/orders/${order.id}/stores/${made.body.order_store_id}/reject-install`).send({ item_id: made.body.id, reason: "Fell off" });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(await frozen(order.id)).toEqual(before);
  });

  it("does not move an installed order, and a closed one takes no reprint", async () => {
    const { order } = await makeOrder(csm, { installed: true, produced: true });
    const [old] = await items(order.id);
    const made = await ask(order.id, old!.id, "UnderWarranty");
    await decide(order.id, made.body.id, "UnderWarranty");
    expect(await value(order.id)).toMatchObject({ status: "Installed", total_amount: 1000 });
    const shut = await closed();
    expect((await ask(shut.order.id, (await items(shut.order.id))[0]!.id, "Reprint")).status).toBe(400);
  });
});

const line = (more = {}) => ({ media: "Flex", width_inches: 12, height_inches: 12, qty: 10, rate: 10, ...more });
const newOrder = (stores: unknown[], more = {}) =>
  as(csm).post("/api/orders").send({ client_name: client, date: new Date().toISOString(), stores, low_rate_reason: "Test order", ...more });

describe("transportation", () => {
  const trip = { km: 40, rate: 12 };

  it("refuses an Out of Base City order without exactly one line with a rate", async () => {
    const far1 = { store_name: "Far one", location: far, items: [line()] };
    const none = await newOrder([far1]);
    expect(none.status).toBe(400);
    expect(none.body.needs_transport).toBe(true);
    const typed = (rate: number) => line({ media: "Transportation", is_transport: true, transport_km: 40, qty: 40, rate, width_inches: 0, height_inches: 0 });
    expect((await newOrder([{ ...far1, items: [line(), typed(0)] }])).status).toBe(400);
    expect((await newOrder([{ ...far1, items: [line(), typed(12), typed(5)] }])).status).toBe(400);
  });

  it("puts one line on the first such store, billed, never printed or fitted", async () => {
    const res = await newOrder([{ store_name: "Near", location: near, items: [line()] }, { store_name: "Far", location: far, items: [line()] }], { transport: trip });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = res.body.id ?? res.body.order.id;
    const all = await prisma.orderItem.findMany({ where: { order_id: id }, include: { orderStore: true } });
    const trips = all.filter((i) => i.is_transport);
    expect(trips).toHaveLength(1);
    expect(trips[0]).toMatchObject({ machine_id: null, low_rate_state: null, orderStore: { store_name: "Far" } });
    expect([Number(trips[0]!.transport_km), Number(trips[0]!.amount)]).toEqual([40, 480]);
    expect((await value(id)).total_amount).toBe(680);
    // No second one.
    const again = await as(csm).put(`/api/orders/${id}`).send({ items: [...all.map((i) => ({ ...JSON.parse(JSON.stringify(i)), width_inches: Number(i.width_inches), height_inches: Number(i.height_inches), qty: Number(i.qty), rate: Number(i.rate), orderStore: undefined })), line({ media: "Transportation", is_transport: true, transport_km: 5, qty: 5 })] });
    expect(again.status).toBe(400);
    // It cannot go while a store is Out of Base City, nor does it hold the store back.
    expect((await as(admin).delete(`/api/orders/${id}/transport`)).status).toBeGreaterThanOrEqual(400);
    await prisma.orderItem.updateMany({ where: { order_id: id, is_transport: false }, data: { production_completed: true, machine_id: null } });
    for (const i of all.filter((x) => !x.is_transport)) await prisma.orderItemAssignment.create({ data: { order_item_id: i.id, user_id: exec.id, completed: true } });
    for (const s of new Set(all.map((i) => i.order_store_id))) {
      const done = await as(csm).put(`/api/orders/${id}/stores/${s}/install`).send({});
      expect(done.status, JSON.stringify(done.body)).toBe(200);
    }
    expect((await value(id)).status).toBe("Installed");
  });

  it("asks for it when a store is added or moved, and lets it go when none is far", async () => {
    const res = await newOrder([{ store_name: "Near", location: near, items: [line()] }]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = res.body.id ?? res.body.order.id;
    const add = (more = {}) => as(admin).post(`/api/orders/${id}/stores`).send({ store_name: "Late", location: far, ...more });
    const first = await add();
    expect(first.status).toBe(400);
    expect(first.body.needs_transport).toBe(true);
    const ok = await add({ transport: trip });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(await prisma.orderItem.count({ where: { order_id: id, is_transport: true } })).toBe(1);
    const moved = await as(admin).patch(`/api/orders/${id}/stores/${ok.body.id}`).send({ location: near });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const gone = await as(admin).delete(`/api/orders/${id}/transport`);
    expect(gone.status, JSON.stringify(gone.body)).toBeLessThan(300);
    expect((await value(id)).total_amount).toBe(100);
    const store = (await prisma.orderStore.findFirstOrThrow({ where: { order_id: id }, orderBy: { s_no: "asc" } })).id;
    expect((await as(admin).patch(`/api/orders/${id}/stores/${store}`).send({ location: far })).body.needs_transport).toBe(true);
    expect((await as(admin).patch(`/api/orders/${id}/stores/${store}`).send({ location: far, transport: trip })).status).toBe(200);
    expect((await value(id)).total_amount).toBe(580);
  });

  it("is charged by the kilometre when the CSM picks it with no store Out of Base City", async () => {
    const made = await newOrder([{ store_name: "Near", location: near, items: [line()] }], { transport: trip });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const first = await items(made.body.id ?? made.body.order.id);
    expect(first.filter((i) => i.is_transport).map((i) => [Number(i.transport_km), Number(i.rate), Number(i.amount), i.low_rate_state])).toEqual([[40, 12, 480, null]]);

    // On a saved order it is one more new line, sent beside the saved ones.
    const { order, store } = await makeOrder(csm);
    const [old] = await items(order.id);
    const known = { id: old!.id, media: old!.media, width_inches: Number(old!.width_inches), height_inches: Number(old!.height_inches), qty: Number(old!.qty), rate: Number(old!.rate) };
    const picked = (km: number) => ({ store_id: store!.id, media: "Transportation", width_inches: 0, height_inches: 0, qty: km, rate: 12, is_transport: true, transport_km: km });
    expect((await as(csm).put(`/api/orders/${order.id}`).send({ items: [known, picked(0)] })).status).toBe(400);
    const saved = await as(csm).put(`/api/orders/${order.id}`).send({ items: [known, picked(25)] });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await items(order.id)).find((i) => i.is_transport)).toMatchObject({ machine_id: null, low_rate_state: null, per_piece: true });
    expect((await value(order.id)).total_amount).toBe(1300);
  });
});

describe("what the order form asks for", () => {
  it("names the locations Out of Base City", async () => {
    const res = await as(csm).post("/api/orders/out-of-base-city").send({ locations: [near, far.toUpperCase(), "Nowhere"] });
    expect(res.status).toBe(200);
    expect(res.body.locations).toEqual([far.toUpperCase()]);
    expect((await as(operator).post("/api/orders/out-of-base-city").send({ locations: [far] })).status).toBe(403);
  });

  it("lets the CSM add a far store and then its lines, and an admin correct the kilometres", async () => {
    const { order } = await makeOrder(csm);
    const [old] = await items(order.id);
    const store = await as(csm).post(`/api/orders/${order.id}/stores`).send({ store_name: "Late", location: far, transport: { km: 40, rate: 12 } });
    expect(store.status, JSON.stringify(store.body)).toBe(201);
    // The form sends the lines it knew, without the transportation line made a moment ago.
    const known = { id: old!.id, media: old!.media, width_inches: Number(old!.width_inches), height_inches: Number(old!.height_inches), qty: Number(old!.qty), rate: Number(old!.rate) };
    const saved = await as(csm).put(`/api/orders/${order.id}`).send({ items: [known, line({ store_id: store.body.id, media: "Recce Visit", remarks: "Recce", remarks_other_text: "Recce line item" })] });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const now = await items(order.id);
    expect(now.find((i) => i.media === "Recce Visit")).toMatchObject({ remarks: "Recce", remarks_confirmed: false });
    const trip = now.find((i) => i.is_transport)!;
    expect(Number(trip.amount)).toBe(480);

    const fixed = await as(admin).put(`/api/orders/${order.id}`).send({
      items: [{ id: trip.id, media: trip.media, width_inches: 0, height_inches: 0, qty: 50, transport_km: 50, is_transport: true, rate: 12, store_id: trip.order_store_id, remarks: "Revised", remarks_other_text: "Transportation kilometres or rate changed" }],
    });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    const after = await prisma.orderItem.findUniqueOrThrow({ where: { id: trip.id } });
    expect([Number(after.transport_km), Number(after.amount), after.is_transport]).toEqual([50, 600, true]);
  });

  it("takes the transportation with an approval, when the request never had it", async () => {
    const { order, store } = await makeOrder(csm);
    const cr = await prisma.changeRequest.create({ data: { order_id: order.id, kind: "LINE_EDIT", reason: "Moved", summary: "Moved", requested_by: csm.id, payload: { stores: [{ id: store!.id, location: far }] } } });
    const bare = await as(admin).post(`/api/change-requests/${cr.id}/approve`).send({});
    expect(bare.status).toBe(400);
    expect(bare.body.needs_transport).toBe(true);
    const ok = await as(admin).post(`/api/change-requests/${cr.id}/approve`).send({ transport: { km: 10, rate: 5 } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await value(order.id)).total_amount).toBe(1050);
  });
});

describe("the order sheet", () => {
  const sheet = (rows: unknown[][], head: string[] = [...ORDER_TEMPLATE_HEADER, "Remark", "Reason", "Transport Km", "Transport Rate"]) => {
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([head, ...rows]), "Orders");
    return xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  };
  const row = (location: string, media: string, km: unknown = "", rate: unknown = "") => [1, "01/04/2026", client, location, "Shop", "", media, 12, 12, 10, "", 10, "", "", "", km, rate];
  const preview = (rows: unknown[][]) => as(csm).post("/api/orders/bulk/preview").set("Content-Type", "application/octet-stream").send(sheet(rows));

  it("names a missing kilometres in Fix this, and saves the line when it is there", async () => {
    const bad = await preview([row(far, "Flex")]);
    expect(bad.status).toBe(200);
    expect(bad.body.errors).toHaveLength(1);
    expect(bad.body.errors[0]).toMatchObject({ row: 2, col: bad.body.cols.km });
    const good = await preview([row(near, "Flex"), row(far, "Flex", 30, 10)]);
    expect(good.body.errors).toEqual([]);
    expect(good.body.orders[0].transport).toEqual({ km: 30, rate: 10 });
    const saved = await as(csm).post("/api/orders/bulk").send({ orders: good.body.orders, low_rate_reason: "Test sheet" });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    expect((await value(saved.body.orders[0].id)).total_amount).toBe(500);
    const { transport: _t, ...without } = good.body.orders[0];
    expect((await as(csm).post("/api/orders/bulk").send({ orders: [without], low_rate_reason: "Test sheet" })).body.needs_transport).toBe(true);
  });

  it("still names the missing transportation on a sheet from before the two columns", async () => {
    const old = await as(csm).post("/api/orders/bulk/preview").set("Content-Type", "application/octet-stream").send(sheet([row(far, "Flex").slice(0, 15)], [...ORDER_TEMPLATE_HEADER, "Remark", "Reason"]));
    expect(old.body.cols.km ?? -1).toBe(-1);
    expect(old.body.errors[0].message).toMatch(/^This store is Out of Base City/);
  });

  it("marks a recce line item as a Recce order by itself", () => {
    const { orders, errors } = parseOrderTemplate(sheet([row(near, "Recce Visit"), row(near, "Flex")]), undefined, true);
    expect(errors).toEqual([]);
    expect(orders[0]!.stores[0]!.items.map((i) => i.remarks ?? null)).toEqual(["Recce", null]);
  });

  it("offers the two columns in the template", () => {
    const wb = xlsx.read(buildOrderTemplate(), { type: "buffer" });
    expect([wb.Sheets.Orders!.P1!.v, wb.Sheets.Orders!.Q1!.v]).toEqual(["Transport Km", "Transport Rate"]);
  });
});

describe("lines nobody may print", () => {
  it("refuses them a machine and a completion", async () => {
    const { order } = await makeOrder(csm, { produced: true });
    const [old] = await items(order.id);
    const machine = await prisma.machine.create({ data: { name: uniq("Printer ") } });
    const { id } = (await ask(order.id, old!.id, "Reprint")).body;
    const tries = async () => {
      expect((await as(exec).patch(`/api/orders/${order.id}/items/machine`).send({ item_ids: [id], machine_id: machine.id })).status).toBe(400);
      expect((await as(exec).patch(`/api/orders/${order.id}/items/${id}/complete`).send({ production_completed: true, confirmation_reason: "Seen" })).status).toBe(400);
      expect((await as(exec).post("/api/orders/production/complete").send({ confirmation_reason: "Seen", unassigned_worker_id: operator.id, orders: [{ order_id: order.id, item_ids: [id] }] })).status).toBe(400);
    };
    await tries();
    await prisma.orderItem.update({ where: { id }, data: { redo_state: "REJECTED" } });
    await tries();
    await prisma.orderItem.update({ where: { id }, data: { redo_state: null, redo_kind: null, redo_of_id: null, is_transport: true } });
    await tries();
  });
});

describe("deleting an order", () => {
  it("is refused while a client payment sent by the CSM waits or was approved", async () => {
    const { order } = await makeOrder(csm);
    const claim = await prisma.clientPaymentClaim.create({
      data: { order_id: order.id, kind: "ADVANCE", amount: 100, paid_on: new Date(), remarks: "Paid by UPI", photo_name: "p.jpg", photo_mime: "image/jpeg", photo_size: 1, submitted_by: csm.id },
    });
    for (const status of ["PENDING", "APPROVED"] as const) {
      await prisma.clientPaymentClaim.update({ where: { id: claim.id }, data: { status } });
      expect((await as(boss).delete(`/api/orders/${order.id}`)).status).toBe(409);
    }
    await prisma.clientPaymentClaim.update({ where: { id: claim.id }, data: { status: "REJECTED" } });
    expect((await as(boss).delete(`/api/orders/${order.id}`)).status).toBe(200);
  });
});

describe("force close", () => {
  it("is the Super Admin's alone, and needs the order number typed", async () => {
    const { order } = await makeOrder(csm, { produced: true });
    const body = { remarks: "Other", remarks_other_text: "Client left" };
    const send = (u: U, more = {}) => as(u).put(`/api/orders/${order.id}/force-close`).send({ ...body, ...more });
    expect((await send(admin, { confirm_order_no: order.order_no })).status).toBe(403);
    expect((await send(boss)).status).toBe(400);
    expect((await send(boss, { confirm_order_no: "ORD-WRONG" })).status).toBe(400);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("Active");
    const ok = await send(boss, { confirm_order_no: ` ${order.order_no.toLowerCase()} ` });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("Completed");
  });
});
