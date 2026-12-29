import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma } from "./helpers";

/** Free orders close by themselves, the admin reopens them, and every ask carries its reason (owner, 2026-12-23). */

type User = Awaited<ReturnType<typeof makeUser>>;
let csm: User, other: User, admin: User;

async function fresh(installed: boolean) {
  const { order } = await makeOrder(csm);
  const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
  if (installed) {
    await prisma.orderItem.update({ where: { id: item.id }, data: { production_completed: true, installed_at: new Date() } });
    await prisma.orderStore.updateMany({ where: { order_id: order.id }, data: { installed_at: new Date(), installed_by: csm.id } });
    await prisma.order.update({ where: { id: order.id }, data: { status: "Installed" } });
  }
  return { order, item };
}
const ask = (o: { id: number }, i: { id: number }, reason?: string) =>
  as(csm).post(`/api/orders/${o.id}/items/${i.id}/adjustment-request`).send({ type: "FreeOfCost", reason });
const approve = (o: { id: number }, i: { id: number }) => as(admin).put(`/api/orders/${o.id}/items/${i.id}/remark`).send({ remarks: "FreeOfCost" });
const now = (id: number) => prisma.order.findUniqueOrThrow({ where: { id } });

beforeAll(async () => {
  [csm, other, admin] = await Promise.all([makeUser("CSM"), makeUser("CSM"), makeUser("ADMIN", { is_super_admin: true })]);
});

describe("an order with nothing to bill", () => {
  it("closes at the approval when the work is already done, keeps the CSM's reason, and tells them", async () => {
    const { order, item } = await fresh(true);
    expect((await ask(order, item)).status).toBe(400);
    expect((await ask(order, item, "Print was faded, client gets it again")).status).toBe(200);
    expect((await approve(order, item)).status).toBe(200);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } })).remarks_other_text).toBe("Print was faded, client gets it again");
    expect(await now(order.id)).toMatchObject({ status: "Completed", closed_auto: true, closed_by: null, remarks: "FreeOfCost" });
    expect(await prisma.notification.count({ where: { user_id: csm.id, order_id: order.id, link: `order/${order.id}`, title: { contains: "is closed" } } })).toBe(1);
  });

  it("waits for the installation when the work is not done, then closes by itself", async () => {
    const { order, item } = await fresh(false);
    await ask(order, item, "Sample for the client");
    await approve(order, item);
    expect((await now(order.id)).status).toBe("Active");
    await prisma.orderItem.update({ where: { id: item.id }, data: { production_completed: true } });
    const res = await as(admin).put(`/api/orders/${order.id}/items/${item.id}/install`).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await now(order.id)).toMatchObject({ status: "Completed", closed_auto: true });
  });

  it("stays open while the CSM has another request waiting, and closes once it is answered", async () => {
    const { order, item } = await fresh(true);
    const cr = await as(csm).post(`/api/orders/${order.id}/change-requests`).send({ kind: "OTHER", reason: "Please check the PO" });
    await ask(order, item, "Sent under warranty by mistake");
    await approve(order, item);
    expect((await now(order.id)).status).toBe("Installed");
    expect((await as(admin).post(`/api/change-requests/${cr.body.request.id}/approve`).send({})).status).toBe(200);
    expect((await now(order.id)).status).toBe("Completed");
  });
});

describe("reopening", () => {
  it("is the admin's; the CSM asks with a reason, and the reopened order stays open", async () => {
    const { order, item } = await fresh(true);
    const early = await as(csm).post(`/api/orders/${order.id}/change-requests`).send({ kind: "REOPEN", reason: "Need another line" });
    expect(early.status).toBe(409);
    await ask(order, item, "Free for the client");
    await approve(order, item);

    expect((await as(csm).post(`/api/orders/${order.id}/reopen`).send({ reason: "Need another line" })).status).toBe(403);
    expect((await as(csm).post(`/api/orders/${order.id}/change-requests`).send({ kind: "REOPEN", reason: "" })).status).toBe(400);
    expect((await as(other).post(`/api/orders/${order.id}/change-requests`).send({ kind: "REOPEN", reason: "Not my order" })).status).toBe(403);
    expect((await as(csm).post(`/api/orders/${order.id}/change-requests`).send({ kind: "OTHER", reason: "Closed already" })).status).toBe(409);
    const asked = await as(csm).post(`/api/orders/${order.id}/change-requests`).send({ kind: "REOPEN", reason: "Client wants one more board" });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    expect((await as(csm).post(`/api/orders/${order.id}/change-requests`).send({ kind: "REOPEN", reason: "Again" })).status).toBe(409);

    const ok = await as(admin).post(`/api/change-requests/${asked.body.request.id}/approve`).send({});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await now(order.id)).toMatchObject({ status: "Installed", closed_auto: false, closed_at: null, hold_auto_close: true });

    // Billed after all: the hold ends, and approving it as free again closes it again.
    await as(admin).put(`/api/orders/${order.id}/items/${item.id}/remark`).send({ remarks: null });
    expect((await now(order.id)).hold_auto_close).toBe(false);
    await approve(order, item);
    expect((await now(order.id)).status).toBe("Completed");
  });

  it("works on an order closed by hand, and refuses paid and merged ones", async () => {
    const { order } = await fresh(true);
    await as(admin).put(`/api/orders/${order.id}/force-close`).send({ confirm_order_no: order.order_no, remarks: "Other", remarks_other_text: "Client went away" });
    const res = await as(admin).post(`/api/orders/${order.id}/reopen`).send({ reason: "Client came back" });
    expect(res.body).toEqual({ status: "Installed" });
    expect(await now(order.id)).toMatchObject({ remarks: null, write_off_amount: null, hold_auto_close: false });

    await prisma.order.update({ where: { id: order.id }, data: { status: "PaymentReceived" } });
    expect((await as(admin).post(`/api/orders/${order.id}/reopen`).send({ reason: "Try anyway" })).status).toBe(409);
    await prisma.order.update({ where: { id: order.id }, data: { status: "Completed", merged_into_id: order.id, merged_into_no: "X" } });
    expect((await as(admin).post(`/api/orders/${order.id}/reopen`).send({ reason: "Try anyway" })).body.message).toContain("merged");
  });
});
