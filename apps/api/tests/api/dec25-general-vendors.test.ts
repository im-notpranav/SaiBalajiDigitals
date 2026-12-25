import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { deriveYY } from "../../src/utils/order-sequence";
import { addMasters, as, makeBank, makeOrder, makeUser, onlyActiveCcm, prisma, uniq } from "./helpers";

/** General expenses, sub vendors, bulk lines, a CSM's clients and the Completed lists (owner, 2026-12-25). */

type User = Awaited<ReturnType<typeof makeUser>>;
let admin: User, om: User, ccm: User, csm: User, paster: User, pe: User, designer: User, op: User, op2: User;
const no = (n: number) => `ORD${deriveYY()}${String(n).padStart(4, "0")}`;

beforeAll(async () => {
  [admin, om, ccm, csm, paster, pe, designer, op, op2] = await Promise.all(
    (["ADMIN", "OPERATION_MANAGER", "COST_CONTROL_MANAGER", "CSM", "PASTER", "PRODUCTION_MANAGER", "DESIGNER", "PRODUCTION", "PRODUCTION"] as const).map((r) => makeUser(r)),
  ) as User[];
});

describe("general expenses", () => {
  let bank_id: number;
  let general: { id: number }[];
  beforeAll(async () => {
    bank_id = (await makeBank()).id;
    general = (await as(admin).get("/api/admin/general-expenses")).body.expenses;
  });
  beforeEach(async () => {
    await prisma.user.update({ where: { id: ccm.id }, data: { is_active: true } });
    await onlyActiveCcm(ccm);
  });
  const ask = (u: User, order_id: number, over = {}) =>
    as(u).post("/api/payment-requests").send({
      order_id, amount: 90000, purpose: "Office rent", bill_details_required: true, upi_method: "UPI_ID", upi_id: "rent@okaxis", idempotency_key: uniq("idem-key-"), ...over,
    });
  const act = (u: User, id: number, action: string, body = {}) => as(u).post(`/api/payment-requests/${id}/${action}`).send(body);

  it("keeps 20 numbers, named by the admin alone, out of every order list", async () => {
    expect(general).toHaveLength(20);
    expect((await as(admin).put(`/api/admin/general-expenses/${general[0]!.id}`).send({ name: "Rent" })).status).toBe(200);
    expect((await as(csm).put(`/api/admin/general-expenses/${general[0]!.id}`).send({ name: "Mine" })).status).toBe(403);
    expect((await as(admin).get("/api/orders?section=all&order_no=" + no(1))).body.total).toBe(0);
  });

  it("shows in the picker only when searched for", async () => {
    const options = async (q: string) => (await as(paster).get(`/api/payment-requests/order-options?q=${q}`)).body.orders.filter((o: any) => o.is_general);
    expect(await options("")).toHaveLength(0);
    expect(await options("ORD")).toHaveLength(0);
    expect((await options(no(1))).map((o: any) => o.order_no)).toEqual([no(1)]);
    expect((await options("Rent")).map((o: any) => o.order_no)).toEqual([no(1)]);
  });

  it("needs no bill, one approval from the Production Manager or the Admin, and closes once paid", async () => {
    for (const [asker, approver] of [[csm, om], [paster, admin]] as const) {
      const made = await ask(asker, general[0]!.id);
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const id = made.body.request.id;
      expect(made.body.request.status).toBe("ADMIN_REVIEW");
      expect((await act(ccm, id, "approve", { bank_id })).status).not.toBe(200);
      const ok = await act(approver, id, "approve");
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect((await prisma.paymentRequest.findUniqueOrThrow({ where: { id } })).status).toBe("PAYMENT_PENDING");
      const paid = await act(ccm, id, "mark-paid", { bank_id });
      expect(paid.status, JSON.stringify(paid.body)).toBe(200);
      expect((await prisma.paymentRequest.findUniqueOrThrow({ where: { id } })).status).toBe("CLOSED");
    }
  });

  it("shows the Production Manager general requests only", async () => {
    const { order } = await makeOrder(csm);
    const other = await ask(csm, order.id, { amount: 100 });
    expect(other.status, JSON.stringify(other.body)).toBe(201);
    expect((await as(om).get(`/api/payment-requests/${other.body.request.id}`)).status).toBe(404);
    const list = (await as(om).get("/api/payment-requests")).body.requests;
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((r: any) => r.order.is_general)).toBe(true);
  });

  it("refuses someone held for missing bills", async () => {
    const who = await makeUser("PASTER");
    for (let i = 0; i < 2; i++) {
      const { order } = await makeOrder(csm);
      await prisma.paymentRequest.create({
        data: {
          order_id: order.id, requested_by: who.id, amount: 100, paid_amount: 100, upi_id: "a@okaxis", purpose: "Travel", bill_details_required: true,
          route: "CCM_ONLY", status: "PAID", paid_at: new Date(), idempotency_key: uniq("idem-"),
        },
      });
    }
    expect((await ask(who, general[1]!.id)).status).toBe(409);
    expect((await ask(csm, general[1]!.id)).status).toBe(201);
  });
});

describe("a sub vendor's job", () => {
  const day = "2036-02-03";
  let area_name: string;
  beforeAll(async () => {
    area_name = (await prisma.area.create({ data: { name: uniq("Vendor area "), locality: "LOCAL" } })).name;
  });
  const job = (order_id: number, over = {}) => as(om).post("/api/work-jobs").send({ order_id, start_date: day, end_date: day, csm_user_id: csm.id, member_ids: [], store_ids: [], locality: "LOCAL", area_name, ...over });

  it("needs both name and number, and its CSM starts and completes it", async () => {
    const { order } = await makeOrder(csm, { produced: true });
    expect((await job(order.id, { sub_vendor_name: "Ravi Works" })).status).toBe(400);
    expect((await job(order.id, { sub_vendor_name: "Ravi Works", sub_vendor_phone: "12" })).status).toBe(400);
    const made = await job(order.id, { sub_vendor_name: "Ravi Works", sub_vendor_phone: "9876543210" });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.sub_vendor.name).toBe("Ravi Works");

    const set = (u: User, status: string) => as(u).put(`/api/csm-jobs/${made.body.id}/status`).send({ status });
    expect((await set(await makeUser("CSM"), "STARTED")).status).toBe(404);
    expect((await set(csm, "CANCELLED")).status).not.toBe(200);
    expect((await set(csm, "STARTED")).status).toBe(200);
    expect((await set(csm, "COMPLETED")).body.status).toBe("COMPLETED");
  });

  it("leaves the team's own jobs to the team", async () => {
    const { order } = await makeOrder(csm, { produced: true });
    const made = await job(order.id, { member_ids: [paster.id] });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await as(csm).put(`/api/csm-jobs/${made.body.id}/status`).send({ status: "STARTED" })).status).toBe(404);
  });
});

describe("many lines at once", () => {
  it("takes waiting lines for one operator, then completes only their own", async () => {
    const machine = await prisma.machine.create({ data: { name: uniq("Bulk ") } });
    await prisma.operatorMachine.createMany({ data: [op, op2].map((u) => ({ user_id: u.id, machine_id: machine.id })) });
    const ids: number[] = [];
    for (let i = 0; i < 3; i++) {
      const { order } = await makeOrder(csm);
      const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
      await prisma.orderItem.update({ where: { id: item.id }, data: { machine_id: machine.id, machine_assigned_at: new Date() } });
      ids.push(item.id);
    }
    await as(op2).post(`/api/production/lines/${ids[2]}/start`).send({});
    const got = await as(op).post("/api/production/lines/start-many").send({ lines: ids.map((id) => ({ id, machine_id: machine.id })) });
    expect(got.body.taken).toBe(2);
    expect(got.body.failed.map((f: any) => f.id)).toEqual([ids[2]]);
    await prisma.orderItem.update({ where: { id: ids[1]! }, data: { is_flagged: true } });
    expect((await as(op).post("/api/production/lines/complete-many").send({ item_ids: ids })).body).toEqual({ completed: 1, skipped: 2 });
    expect((await prisma.orderItem.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" } })).map((i) => i.production_completed)).toEqual([true, false, false]);
    expect((await as(op).post("/api/production/lines/complete-many").send({ item_ids: Array.from({ length: 201 }, (_, i) => i + 1) })).status).toBe(400);
  });
});

describe("a CSM's own clients", () => {
  it("archives and restores them, but not with open orders, and not another CSM's", async () => {
    const name = uniq("Archive client ");
    await addMasters({ clients: [name] });
    const client = await prisma.client.update({ where: { name }, data: { csm_user_id: csm.id } });
    const put = (u: User, archived: boolean) => as(u).put(`/api/clients/${client.id}/archived`).send({ archived });
    expect((await put(await makeUser("CSM"), true)).status).toBe(404);

    const { order } = await makeOrder(csm);
    await prisma.order.update({ where: { id: order.id }, data: { client_name: name } });
    expect((await put(csm, true)).status).toBe(409);
    await prisma.order.update({ where: { id: order.id }, data: { status: "Completed" } });
    expect((await put(csm, true)).status).toBe(200);
    expect((await as(csm).get("/api/clients/mine")).body.clients.find((c: any) => c.id === client.id).is_active).toBe(false);
    expect(await prisma.notification.count({ where: { user_id: admin.id, title: { contains: name } } })).toBe(1);
    expect((await put(csm, false)).status).toBe(200);
  });
});

describe("the Completed lists", () => {
  const has = async (u: User, section: string, id: number) =>
    (await as(u).get(`/api/orders?section=${section}&limit=100&order_id=${id}`)).body.data.some((o: any) => o.id === id);

  it("moves an order once each role's own part is done", async () => {
    const { order, store } = await makeOrder(csm);
    for (const u of [om, pe, designer, csm]) {
      expect(await has(u, "active", order.id), u.role).toBe(true);
      expect(await has(u, "completed", order.id), u.role).toBe(false);
    }
    await prisma.order.update({ where: { id: order.id }, data: { design_path: "D:/designs/1", design_set_at: new Date() } });
    await prisma.orderItem.updateMany({ where: { order_id: order.id }, data: { production_completed: true } });
    for (const u of [pe, designer]) {
      expect(await has(u, "active", order.id), u.role).toBe(false);
      expect(await has(u, "completed", order.id), u.role).toBe(true);
    }
    expect(await has(om, "active", order.id)).toBe(true);
    await prisma.orderStore.update({ where: { id: store.id }, data: { installed_at: new Date() } });
    await prisma.order.update({ where: { id: order.id }, data: { status: "Installed" } });
    expect(await has(om, "completed", order.id)).toBe(true);
    // The CSM's part ends when the order is closed.
    expect(await has(csm, "completed", order.id)).toBe(false);
    await prisma.order.update({ where: { id: order.id }, data: { status: "PaymentReceived" } });
    for (const u of [csm, om, pe, designer, admin]) expect(await has(u, "completed", order.id), u.role).toBe(true);
  });

  it("gives field staff every job they finished", async () => {
    const who = await makeUser("PASTER");
    const { order } = await makeOrder(csm);
    const day = new Date("2026-01-05");
    const made = await prisma.workJob.create({
      data: {
        order_id: order.id, start_date: day, end_date: day, status: "COMPLETED", completed_at: day,
        members: { create: { user_id: who.id, slot_role: "PASTER", start_date: day, end_date: day, blocks_calendar: false } },
      } as any,
    });
    const ids = async (q: string) => (await as(who).get(`/api/my/work-jobs${q}`)).body.jobs.map((j: any) => j.id);
    expect(await ids("?done=1")).toEqual([made.id]);
    expect(await ids("")).toEqual([]);
  });
});
