import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, reprintOf, uniq } from "./helpers";

/** A CSM asks the admin to cancel an order (owner, 2027-01-01). The rules of a cancelled order are in utils/order-cancel. */
type U = Awaited<ReturnType<typeof makeUser>>;
let boss: U, admin: U, head: U, csm: U, csm2: U, accounts: U;
const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

beforeAll(async () => {
  [boss, admin, head, csm, csm2, accounts] = await Promise.all([makeUser("ADMIN", { is_super_admin: true }), makeUser("ADMIN"), makeUser("OPERATIONS_HEAD"), makeUser("CSM"), makeUser("CSM"), makeUser("ACCOUNTS")]);
});
beforeEach(() => prisma.approvalPermission.deleteMany({}));

const ask = (u: U, id: number, extra: object = {}) => as(u).post(`/api/orders/${id}/change-requests`).send({ kind: "CANCEL_ORDER", reason: "The client closed the shop", ...extra });
const order = (id: number) => prisma.order.findUniqueOrThrow({ where: { id } });
const bill = (id: number, store: number) => as(accounts).post(`/api/orders/${id}/invoices`).send({ invoice_no: uniq("C"), bill_amount: 1000, billing_date: today, store_ids: [store] });

describe("Asking to cancel an order", () => {
  it("is for the order's own CSM, with a reason, once at a time", async () => {
    const { order: o } = await makeOrder(csm);
    expect((await ask(csm, o.id, { reason: "" })).status).toBe(400);
    for (const u of [csm2, head, accounts]) expect((await ask(u, o.id)).status, u.role).toBe(403);
    expect((await ask(admin, o.id)).status).toBe(403);
    const two = await Promise.all([ask(csm, o.id), ask(csm, o.id)]);
    expect(two.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(two.find((r) => r.status === 409)!.body.message).toBe("The admin has already been asked to cancel this order.");
    expect((await order(o.id)).cancelled_at).toBeNull();
  });

  it("is refused in plain words once there is a bill, or when the order is closed", async () => {
    const { order: o, store } = await makeOrder(csm, { installed: true, produced: true });
    expect((await bill(o.id, store.id)).status).toBe(201);
    const no = await ask(csm, o.id);
    expect([no.status, no.body.message]).toEqual([409, expect.stringContaining("cannot be cancelled")]);
    const { order: closed } = await makeOrder(csm);
    await prisma.order.update({ where: { id: closed.id }, data: { status: "Completed" } });
    expect((await ask(csm, closed.id)).body.message).toBe("This order is already closed.");
  });

  it("cancels the order when the admin approves, with the CSM's reason, and tells the CSM", async () => {
    const { order: o } = await makeOrder(csm);
    const id = (await ask(csm, o.id)).body.request.id;
    const r = await as(admin).post(`/api/change-requests/${id}/approve`).send({});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await order(o.id)).toMatchObject({ status: "Completed", cancelled_by: admin.id });
    expect((await order(o.id)).cancelled_at).not.toBeNull();
    expect((await prisma.changeRequest.findUniqueOrThrow({ where: { id } })).status).toBe("APPROVED");
    expect(await prisma.notification.count({ where: { user_id: csm.id, body: { contains: o.order_no } } })).toBeGreaterThan(0);
    expect((await as(admin).post(`/api/change-requests/${id}/approve`).send({})).status).toBe(409);
  });

  it("stays waiting when a bill was made after it was asked", async () => {
    const { order: o, store } = await makeOrder(csm, { installed: true, produced: true });
    const id = (await ask(csm, o.id)).body.request.id;
    expect((await bill(o.id, store.id)).status).toBe(201);
    const no = await as(admin).post(`/api/change-requests/${id}/approve`).send({});
    expect([no.status, no.body.message]).toEqual([409, expect.stringContaining("cannot be cancelled")]);
    expect(await prisma.changeRequest.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "PENDING", decided_at: null });
    expect((await order(o.id)).cancelled_at).toBeNull();
  });

  it("is a permission of its own: whoever reopens orders does not cancel them until given it", async () => {
    const { order: o } = await makeOrder(csm);
    const id = (await ask(csm, o.id)).body.request.id;
    const give = (kinds: string[]) => as(boss).put("/api/approvals/permissions").send({ user_id: head.id, kinds, allowed: true });
    expect((await give(["REOPEN_ORDER", "OTHER_REQUEST"])).status).toBe(200);
    expect((await as(head).post(`/api/approvals/change/${id}/approve`).send({})).status).toBe(404);
    expect((await give(["CANCEL_ORDER"])).status).toBe(200);
    const row = (await as(head).get("/api/approvals/queue")).body.requests.find((r: any) => r.source === "change" && r.id === id);
    expect(row).toBeTruthy();
    const ok = await as(head).post(`/api/approvals/change/${id}/approve`).send({});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await order(o.id)).cancelled_by).toBe(head.id);
  });

  it("is not undone by a combine approved at the same moment", async () => {
    for (let round = 0; round < 3; round++) {
      const client = uniq("Two ");
      const [a, b] = [await makeOrder(csm), await makeOrder(csm)];
      await prisma.order.updateMany({ where: { id: { in: [a.order.id, b.order.id] } }, data: { client_name: client } });
      const join = await as(csm).post(`/api/orders/${a.order.id}/change-requests`).send({ kind: "COMBINE_ORDERS", other_order_id: b.order.id, reason: "One shop, one bill" });
      expect(join.status, JSON.stringify(join.body)).toBe(201);
      const id = (await ask(csm, b.order.id)).body.request.id;
      const [c, j] = await Promise.all([
        as(admin).post(`/api/change-requests/${id}/approve`).send({}),
        as(boss).post(`/api/change-requests/${join.body.request.id}/approve`).send({}),
      ]);
      // Whichever came first stands alone: never an order both cancelled and merged.
      const end = await order(b.order.id);
      expect([c.status, j.status].filter((s) => s === 200), JSON.stringify([c.body, j.body])).toHaveLength(1);
      expect([end.cancelled_at !== null, end.merged_into_id !== null].filter(Boolean)).toHaveLength(1);
    }
  });

  it("takes its waiting low rate out of the pending tasks", async () => {
    const { order: o } = await makeOrder(csm);
    await prisma.orderItem.updateMany({ where: { order_id: o.id }, data: { low_rate_state: "PENDING", low_rate_at: new Date(), low_rate_reason: "Agreed" } });
    const shown = async () => JSON.stringify((await as(admin).get("/api/pending-tasks")).body).includes(`low${o.id}"`);
    expect(await shown()).toBe(true);
    await prisma.order.update({ where: { id: o.id }, data: { cancelled_at: new Date() } });
    expect(await shown()).toBe(false);
  });

  it("ends what was sent back on the order and not corrected yet", async () => {
    const { order: o, store } = await makeOrder(csm);
    const { order: other } = await makeOrder(csm);
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: o.id } });
    const send = async (id: number) => {
      const r = await as(csm).post(`/api/orders/${id}/change-requests`).send({ kind: "OTHER", reason: "Move the board" });
      expect((await as(admin).post(`/api/change-requests/${r.body.request.id}/reject`).send({ note: "Which wall?", send_back: true })).status).toBe(200);
      return { source: "change", ref_id: r.body.request.id as number };
    };
    const amount = await as(csm).post(`/api/orders/${o.id}/adjustments`).send({ order_store_id: store.id, type: "ExtraAmount", amount: 200, reason: "Agreed with the client" });
    expect((await as(admin).post(`/api/change-requests/adjustment/${amount.body.id}/send-back`).send({ note: "Too much" })).status).toBe(200);
    // Its own line is gone once it is sent back.
    const redo = await as(csm).post(`/api/orders/${o.id}/items/${item.id}/adjustment-request`).send({ type: "Reprint", reason: "Colour is wrong", reprint_item: await reprintOf(item.id) });
    expect((await as(admin).post(`/api/change-requests/line_remark/${redo.body.id}/send-back`).send({ note: "Send a photo" })).status).toBe(200);
    const mine = [await send(o.id), { source: "adjustment", ref_id: amount.body.id }, { source: "line_remark", ref_id: redo.body.id }];
    const kept = await send(other.id);
    const open = (refs: { source: string; ref_id: number }[]) => prisma.approvalReturn.count({ where: { resolved_at: null, OR: refs } });
    expect(await open(mine)).toBe(3);
    const id = (await ask(csm, o.id)).body.request.id;
    expect((await as(admin).post(`/api/change-requests/${id}/approve`).send({})).status).toBe(200);
    expect(await open(mine)).toBe(0);
    expect(await open([kept]), "another order's stays").toBe(1);
  });

  it("can be sent back and asked again", async () => {
    const { order: o } = await makeOrder(csm);
    const id = (await ask(csm, o.id)).body.request.id;
    expect((await as(admin).post(`/api/change-requests/${id}/reject`).send({ note: "Write who at the client said so", send_back: true })).status).toBe(200);
    const back = await prisma.approvalReturn.findUniqueOrThrow({ where: { source_ref_id: { source: "change", ref_id: id } } });
    const again = await ask(csm, o.id, { reason: "The client's manager closed the shop", return_id: back.id });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect((await prisma.approvalReturn.findUniqueOrThrow({ where: { id: back.id } })).new_ref_id).toBe(again.body.request.id);
  });
});
