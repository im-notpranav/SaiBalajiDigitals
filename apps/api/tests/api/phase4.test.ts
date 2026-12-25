import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addMasters, as, makeOrder, makeUser, onlyActiveCcm, prisma, uniq, testBill } from "./helpers";
import { autoInstallDue } from "../../src/services/auto-install";

/**
 * Role review phase 4 (2026-12-11): lump-sum orders (D17), the payment bill block (D11) and
 * auto-install after 48 hours (D18). Rate cards (D9/D10) are in nov17-batch3.
 */

let admin: Awaited<ReturnType<typeof makeUser>>;
let csm: Awaited<ReturnType<typeof makeUser>>;
let accounts: Awaited<ReturnType<typeof makeUser>>;
let ccm: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  admin = await makeUser("ADMIN");
  csm = await makeUser("CSM");
  accounts = await makeUser("ACCOUNTS");
  ccm = await makeUser("COST_CONTROL_MANAGER");
  const year_code = String(new Date().getFullYear() % 100).padStart(2, "0");
  await prisma.orderSequence.upsert({ where: { id: 1 }, update: {}, create: { id: 1, year_code, last_number: 12 } });
});

const HOUR = 3_600_000;

describe("lump-sum orders (D17)", () => {
  const ask = (by: typeof csm, client: string, extra: Record<string, unknown> = {}) =>
    as(by).post("/api/lump-sum").send({ client_name: client, store_name: "Site office", location: "Hyderabad", description: "Signage already installed", amount: 25000, ...extra });

  it("a CSM asks; there is no order until the admin approves; then it goes straight to billing", async () => {
    const client = uniq("Lump client ");
    await addMasters({ clients: [client] });
    const res = await ask(csm, client);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.request.status).toBe("Requested");
    expect(res.body.request.order).toBeNull();
    expect(await prisma.notification.findFirst({ where: { user_id: admin.id, title: { contains: "Lump-sum order asked" } } })).not.toBeNull();

    const id = res.body.request.id;
    expect((await as(csm).post(`/api/lump-sum/${id}/approve`).send({})).status).toBe(403);
    const ok = await as(admin).post(`/api/lump-sum/${id}/approve`).send({});
    expect(ok.status).toBe(200);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: ok.body.request.order.id }, include: { stores: true, items: true } });
    expect(order.is_lump_sum).toBe(true);
    expect(order.created_by).toBe(csm.id);
    expect(order.status).toBe("Installed");
    expect(order.stores).toHaveLength(1);
    expect(order.stores[0]!.installed_at).not.toBeNull();
    expect(order.items).toHaveLength(1);
    expect(Number(order.items[0]!.amount)).toBe(25000);

    const got = await as(accounts).get(`/api/orders/${order.id}`);
    expect(got.body.billing.value).toBe(25000);
    expect(await prisma.notification.findFirst({ where: { user_id: accounts.id, order_id: order.id } })).not.toBeNull();
    expect((await as(admin).post(`/api/lump-sum/${id}/approve`).send({})).status).toBe(409);

    // One line, amount only: no stores or line items to edit.
    const edit = await as(csm).put(`/api/orders/${order.id}`).send({ client_name: client, stores: [] });
    expect(edit.status).toBe(400);
  });

  it("an admin's request makes the order at once", async () => {
    const client = uniq("Lump admin ");
    await addMasters({ clients: [client] });
    expect((await ask(admin, client)).status).toBe(400); // no CSM picked
    expect((await ask(admin, client, { csm_user_id: csm.id })).status).toBe(400);
    const res = await ask(admin, client, { csm_user_id: csm.id, reason: "Completed at site" });
    expect(res.status).toBe(201);
    expect(res.body.request.status).toBe("Approved");
    expect(res.body.request.order.order_no).toMatch(/^ORD/);
  });

  it("requires a separate hold release even for direct Admin creation", async () => {
    const client = await prisma.client.create({ data: { name: uniq("Hold lump "), block_orders: true, pending_block_days: 1 } });
    const { order } = await makeOrder(csm);
    await prisma.order.update({ where: { id: order.id }, data: { client_name: client.name, date: new Date(Date.now() - 96 * HOUR) } });
    const create = () => ask(admin, client.name, { csm_user_id: csm.id, reason: "Earlier work" });
    expect((await create()).status).toBe(409);
    await prisma.client.update({ where: { id: client.id }, data: { hold_release_orders: 1 } });
    expect((await create()).status).toBe(201);
    expect((await create()).status).toBe(409);
  });

  it("a rejection needs a note and makes no order", async () => {
    const client = uniq("Lump reject ");
    await addMasters({ clients: [client] });
    const res = await ask(csm, client);
    const id = res.body.request.id;
    expect((await as(admin).post(`/api/lump-sum/${id}/reject`).send({})).status).toBe(400);
    const no = await as(admin).post(`/api/lump-sum/${id}/reject`).send({ note: "Raise it as a normal order" });
    expect(no.status).toBe(200);
    expect(no.body.request.order).toBeNull();
    const mine = await as(csm).get("/api/lump-sum");
    expect(mine.body.requests.find((r: any) => r.id === id)?.status).toBe("Rejected");
  });

  it("refuses a client not in the Master Library", async () => {
    expect((await ask(csm, uniq("Nobody "))).status).toBe(400);
  });
});

describe("payment bill block (D11)", () => {
  beforeEach(async () => {
    await prisma.user.update({ where: { id: ccm.id }, data: { is_active: true } });
    await onlyActiveCcm(ccm);
  });

  /** A paid request still waiting on its bill, paid `daysAgo` days ago. */
  const paidWithoutBill = async (by: typeof csm, daysAgo: number) => {
    const { order } = await makeOrder(csm);
    return prisma.paymentRequest.create({
      data: {
        order_id: order.id,
        requested_by: by.id,
        amount: 300,
        paid_amount: 300,
        payment_reference: "UTR123",
        upi_id: "test@okaxis",
        purpose: "Material",
        bill_details_required: true,
        route: "CCM_ONLY",
        status: "PAID",
        paid_at: new Date(Date.now() - daysAgo * 24 * HOUR),
        idempotency_key: uniq("idem-"),
      },
    });
  };
  /** The CSM asks for this person: the limit is on who is paid (2026-12-25). */
  const raise = async (who: typeof csm) => {
    const { order } = await makeOrder(csm);
    return as(csm)
      .post("/api/payment-requests")
      .send({ upi_method: "UPI_ID", upi_id: "test@okaxis", purpose: "Travel", order_id: order.id, amount: 200, payee_id: who.id, bill_details_required: false, bill: testBill(), idempotency_key: uniq("idem-key-") });
  };

  it("blocks a person at two orders waiting on bills; the admin can allow one more", async () => {
    const who = await makeUser("PASTER");
    const first = await paidWithoutBill(who, 1);
    // A second request on the same order is still one order.
    await prisma.paymentRequest.create({ data: { ...(({ id: _id, ...rest }) => rest)(first), idempotency_key: uniq("idem-") } as any });
    expect((await raise(who)).status).toBe(201);
    await paidWithoutBill(who, 1);

    const blocked = await raise(who);
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toMatch(/Bills are not submitted yet for 2 orders/);
    expect(blocked.body.bill_block.waiting).toHaveLength(3);
    expect((await as(who).get("/api/payment-requests/bill-block")).body.blocked).toBe(true);

    const list = await as(admin).get("/api/payment-requests/bill-block/users");
    expect(list.body.users.some((u: any) => u.user.id === who.id)).toBe(true);
    expect((await as(admin).post(`/api/payment-requests/bill-block/${who.id}/allow`).send({})).status).toBe(200);
    expect((await as(admin).post(`/api/payment-requests/bill-block/${who.id}/allow`).send({})).status).toBe(409);

    expect((await raise(who)).status).toBe(201);
    // The pass is spent.
    expect((await raise(who)).status).toBe(409);
  });

  it("blocks when one has waited over 21 days since it was paid", async () => {
    const who = await makeUser("HELPER");
    await paidWithoutBill(who, 20);
    expect((await raise(who)).status).toBe(201);
    await paidWithoutBill(who, 22);
    const blocked = await raise(who);
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toMatch(/22 days/);
  });

  it("never holds a CSM, however many are waiting", async () => {
    const who = await makeUser("CSM");
    for (let i = 0; i < 4; i++) await paidWithoutBill(who, 30);
    expect((await as(who).get("/api/payment-requests/bill-block")).body.blocked).toBe(false);
  });

  it("an uploaded bill clears it", async () => {
    const who = await makeUser("PASTER");
    const old = await paidWithoutBill(who, 30);
    expect((await raise(who)).status).toBe(409);
    await prisma.paymentAttachment.create({
      data: { request_id: old.id, order_id: old.order_id, kind: "BILL", original_name: "bill.pdf", mime: "application/pdf", size_bytes: 100, sha256: uniq("sha"), uploaded_by: who.id },
    });
    expect((await raise(who)).status).toBe(201);
  });
});

describe("auto-install after 48 hours (D18)", () => {
  /** An order whose one store's line is produced, with a field job completed `hoursAgo`. */
  async function producedWithJob(hoursAgo: number, linkStore = true) {
    const { order, store } = await makeOrder(csm);
    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
    const worker = await makeUser("PRODUCTION");
    await prisma.orderItemAssignment.create({ data: { order_item_id: item.id, user_id: worker.id, completed: true, completed_at: new Date() } });
    await prisma.orderItem.update({ where: { id: item.id }, data: { production_completed: true } });
    const day = new Date();
    const job = await prisma.workJob.create({
      data: {
        order_id: order.id,
        start_date: day,
        end_date: day,
        status: "COMPLETED",
        completed_at: new Date(Date.now() - hoursAgo * HOUR),
        ...(linkStore ? { stores: { create: [{ order_store_id: store.id }] } } : {}),
      },
    });
    return { order, store, job };
  }
  const storeOf = (id: number) => prisma.orderStore.findUniqueOrThrow({ where: { id } });

  it("installs 48 hours after the job, tells the CSM, and the CSM can undo until the first bill", async () => {
    const early = await producedWithJob(47);
    const due = await producedWithJob(49);
    await autoInstallDue();
    expect((await storeOf(early.store.id)).installed_at).toBeNull();
    const done = await storeOf(due.store.id);
    expect(done.installed_at).not.toBeNull();
    expect(done.installed_auto).toBe(true);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: due.order.id } })).status).toBe("Installed");
    expect(await prisma.notification.findFirst({ where: { user_id: csm.id, order_id: due.order.id, title: { contains: "Marked installed" } } })).not.toBeNull();

    const other = await makeUser("CSM");
    expect((await as(other).post(`/api/orders/${due.order.id}/stores/${due.store.id}/undo-auto-install`).send({})).status).toBe(403);
    const undo = await as(csm).post(`/api/orders/${due.order.id}/stores/${due.store.id}/undo-auto-install`).send({});
    expect(undo.status).toBe(200);
    expect(undo.body.status).toBe("Active");
    // Not installed again by the same job.
    await autoInstallDue();
    expect((await storeOf(due.store.id)).installed_at).toBeNull();
  });

  it("cannot be undone if bills lose coverage, and a hand install is not undoable", async () => {
    const { order, store } = await producedWithJob(50);
    await autoInstallDue();
    await prisma.invoice.create({ data: { order_id: order.id, invoice_no: uniq("INV-"), bill_amount: 100 } });
    expect((await as(csm).post(`/api/orders/${order.id}/stores/${store.id}/undo-auto-install`).send({})).status).toBe(409);

    const hand = await producedWithJob(1);
    expect((await as(csm).put(`/api/orders/${hand.order.id}/stores/${hand.store.id}/install`).send({})).status).toBe(200);
    expect((await as(csm).post(`/api/orders/${hand.order.id}/stores/${hand.store.id}/undo-auto-install`).send({})).status).toBe(400);
  });

  it("leaves alone production not done, very old jobs, and unlinked jobs on multi-store orders", async () => {
    const unfinished = await producedWithJob(60);
    await prisma.orderItem.updateMany({ where: { order_id: unfinished.order.id }, data: { production_completed: false } });
    const old = await producedWithJob(24 * 20);
    const multi = await producedWithJob(60, false);
    await prisma.orderStore.create({ data: { order_id: multi.order.id, s_no: 2, store_name: uniq("Second "), location: "Hyderabad" } });
    const single = await producedWithJob(60, false);
    await autoInstallDue();
    expect((await storeOf(unfinished.store.id)).installed_at).toBeNull();
    expect((await storeOf(old.store.id)).installed_at).toBeNull();
    expect((await storeOf(multi.store.id)).installed_at).toBeNull();
    expect((await storeOf(single.store.id)).installed_at).not.toBeNull();
  });
});
