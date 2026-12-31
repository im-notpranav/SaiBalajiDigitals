import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addMasters, as, CLIENT_DETAILS, makeOrder, makeUser, onlyActiveCcm, prisma, testBill, uniq, reprintOf } from "./helpers";

/**
 * Owner, 2026-12-27: the Operations Head approves the main requests, the Admin is backup, and the
 * super admin gives any other person a kind in Master Library > Permission.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let boss: U, admin: U, head: U, csm: U, csm2: U, pm: U, exec: U, operator: U, paster: U, ccm: U;

beforeAll(async () => {
  boss = await makeUser("ADMIN", { is_super_admin: true });
  admin = await makeUser("ADMIN");
  head = await makeUser("OPERATIONS_HEAD");
  csm = await makeUser("CSM");
  csm2 = await makeUser("CSM");
  pm = await makeUser("OPERATION_MANAGER");
  exec = await makeUser("PRODUCTION_MANAGER");
  operator = await makeUser("PRODUCTION");
  paster = await makeUser("PASTER");
  ccm = await makeUser("COST_CONTROL_MANAGER");
  await onlyActiveCcm(ccm);
});
beforeEach(async () => {
  await prisma.approvalPermission.deleteMany({});
  await as(admin).put("/api/admin/approval-alerts").send({ admin_approval_alerts: true });
});

const give = (u: U, kinds: string[], allowed = true) => as(boss).put("/api/approvals/permissions").send({ user_id: u.id, kinds, allowed });
const alertsOf = (u: U, title: string) => prisma.notification.findMany({ where: { user_id: u.id, title: { contains: title } } });
async function askRemark(type: string, by = csm) {
  const { order } = await makeOrder(by);
  const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
  const r = await as(by).post(`/api/orders/${order.id}/items/${item.id}/adjustment-request`).send({ type, reason: "Client asked for it", ...(type === "Reprint" && { reprint_item: await reprintOf(item.id) }) });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  // A reprint or warranty job is a new line, and the request sits on it (2026-12-29).
  return { order, item: r.body.redo_state ? await prisma.orderItem.findUniqueOrThrow({ where: { id: r.body.id } }) : item, old: item };
}
async function askAmount(type: "LessAmount" | "ExtraAmount", amount = 200) {
  const { order, store } = await makeOrder(csm);
  const r = await as(csm).post(`/api/orders/${order.id}/adjustments`).send({ order_store_id: store.id, type, amount, reason: "Agreed with the client" });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { order, id: r.body.id as number };
}
async function askPayment(by: U, bill_details_required: boolean, amount: number) {
  const { order } = await makeOrder(by, { produced: true, installed: true });
  const r = await as(by).post("/api/payment-requests").send({
    order_id: order.id, amount, upi_method: "UPI_ID", upi_id: "someone@okbank", purpose: "Transport to site", bill_details_required,
    idempotency_key: crypto.randomUUID(), ...(bill_details_required ? {} : { bill: testBill() }),
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.request as { id: number; status: string };
}

describe("The Permission menu", () => {
  it("gives the Operations Head the twelve main kinds, and nobody else anything", async () => {
    const mine = await as(head).get("/api/approvals/mine");
    expect(mine.body.kinds.map((k: { key: string }) => k.key)).toEqual([
      "AREA_NAME", "LINE_ITEM", "NEW_CLIENT", "RATE_CARD", "PAYMENT_NO_DETAILS", "LESS_AMOUNT", "EXTRA_AMOUNT", "UNDER_WARRANTY", "FREE_OF_COST", "REPRINT", "SAMPLE", "RECCE_ORDER",
    ]);
    for (const u of [csm, pm, exec, operator, paster, ccm]) expect((await as(u).get("/api/approvals/mine")).body).toEqual({ kinds: [], total: 0 });
  });

  it("is read by Admins, changed by the super admin alone, and leaves an audit row", async () => {
    expect((await as(admin).get("/api/approvals/permissions")).status).toBe(200);
    for (const u of [head, csm, pm]) expect((await as(u).get("/api/approvals/permissions")).status).toBe(403);
    for (const u of [admin, head, csm]) expect((await as(u).put("/api/approvals/permissions").send({ user_id: csm.id, kinds: ["REPRINT"], allowed: true })).status).toBe(403);
    const r = await give(csm2, ["REPRINT"]);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.kinds.REPRINT.allowed).toBe(true);
    expect(await prisma.auditLog.count({ where: { table_name: "ApprovalPermission", record_id: csm2.id, changed_by: boss.id } })).toBe(1);
    await give(csm2, ["REPRINT"], false);
    expect(await prisma.approvalPermission.count({ where: { user_id: csm2.id } })).toBe(0);
  });

  it("gives money approvals to the Production Manager but not to roles that see no money", async () => {
    expect((await give(pm, ["LESS_AMOUNT", "RATE_CARD", "PAYMENT_NO_DETAILS"])).status).toBe(200);
    for (const u of [exec, operator, paster]) {
      for (const k of ["LESS_AMOUNT", "EXTRA_AMOUNT", "RATE_CARD", "PAYMENT_NO_DETAILS", "LUMP_SUM", "ORDER_CHANGE"]) expect((await give(u, [k])).status, `${u.role} ${k}`).toBe(400);
      expect((await give(u, ["REPRINT"])).status).toBe(200);
    }
    expect((await give(ccm, ["PAYMENT_NO_DETAILS"])).status).toBe(400);
    // A saved row does not outlive a move to a role that may not hold it.
    await prisma.approvalPermission.create({ data: { user_id: operator.id, kind: "LESS_AMOUNT", allowed: true } });
    expect((await as(operator).get("/api/approvals/mine")).body.kinds.map((k: { key: string }) => k.key)).toEqual(["REPRINT"]);
  });

  it("takes a kind away from the Operations Head", async () => {
    await give(head, ["REPRINT"], false);
    const { item } = await askRemark("Reprint");
    expect((await as(head).post(`/api/approvals/line_remark/${item.id}/approve`).send({})).status).toBe(404);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } })).redo_state).toBe("PENDING");
  });
});

describe("Deciding", () => {
  it.each(["Reprint", "Sample", "UnderWarranty", "FreeOfCost", "Recce"])("the Head approves %s, keeping the CSM's reason", async (type) => {
    const { item, old } = await askRemark(type);
    const r = await as(head).post(`/api/approvals/line_remark/${item.id}/approve`).send({});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({ ok: true });
    // An approved reprint makes the old line the loss; the others mark the line asked about.
    const row = await prisma.orderItem.findUniqueOrThrow({ where: { id: type === "Reprint" ? old.id : item.id } });
    expect([row.remarks, row.remarks_confirmed, row.remarks_confirmed_by, row.remarks_other_text]).toEqual([type, true, head.id, "Client asked for it"]);
    expect((await as(head).post(`/api/approvals/line_remark/${item.id}/reject`).send({ note: "Changed my mind" })).status).toBe(409);
  });

  it("the Head approves an amount at another figure, and an Admin's stale screen cannot undo it", async () => {
    const { order, id } = await askAmount("LessAmount");
    expect((await as(head).post(`/api/approvals/adjustment/${id}/approve`).send({ amount: 150 })).status).toBe(200);
    const row = await prisma.orderAdjustment.findUniqueOrThrow({ where: { id } });
    expect([row.status, Number(row.amount), row.decided_by]).toEqual(["Approved", 150, head.id]);
    const stale = await as(admin).patch(`/api/orders/${order.id}/adjustments/${id}`).send({ action: "reject", note: "No", only_waiting: true });
    expect(stale.status).toBe(409);
  });

  it("needs a reason to reject, and tells the CSM", async () => {
    const { id } = await askAmount("ExtraAmount");
    expect((await as(head).post(`/api/approvals/adjustment/${id}/reject`).send({})).status).toBe(400);
    expect((await as(head).post(`/api/approvals/adjustment/${id}/reject`).send({ note: "Not agreed" })).status).toBe(200);
    expect((await prisma.orderAdjustment.findUniqueOrThrow({ where: { id } })).status).toBe("Rejected");
  });

  it("refuses kinds not given, and never lets someone decide their own request", async () => {
    const { id } = await askAmount("LessAmount");
    expect((await as(pm).post(`/api/approvals/adjustment/${id}/approve`).send({})).status).toBe(403);
    await give(csm, ["LESS_AMOUNT"]);
    const own = await as(csm).post(`/api/approvals/adjustment/${id}/approve`).send({});
    expect(own.status).toBe(403);
    await give(csm2, ["REPRINT"]);
    expect((await as(csm2).post(`/api/approvals/adjustment/${id}/approve`).send({})).status).toBe(404);
    expect((await prisma.orderAdjustment.findUniqueOrThrow({ where: { id } })).status).toBe("Requested");
  });

  it("lets a paster approve a reprint without showing its amount", async () => {
    await give(paster, ["REPRINT"]);
    const { item } = await askRemark("Reprint");
    const q = await as(paster).get("/api/approvals/queue");
    const row = q.body.requests.find((r: { id: number }) => r.id === item.id);
    expect(row.summary).toContain("Flex");
    expect(JSON.stringify(q.body)).not.toContain("₹");
    expect(row).toMatchObject({ kind: "REPRINT", amount: null });
    expect(JSON.stringify(row)).not.toMatch(/"(rate|total_amount)"/);
    expect((await as(paster).post(`/api/approvals/line_remark/${item.id}/approve`).send({})).status).toBe(200);
  });

  it("the Head adds an area, a line item and a client; the asker is told", async () => {
    const area = await as(csm).post("/api/master-library/requests").send({ kind: "LOCATION", name: uniq("Area "), details: { locality: "LOCAL", district: "Hyderabad", state: "Telangana" } });
    const media = await as(csm).post("/api/master-library/requests").send({ kind: "MEDIA", name: uniq("Vinyl ") });
    const client = await as(csm).post("/api/master-library/requests").send({ kind: "CLIENT", name: uniq("Client "), details: CLIENT_DETAILS });
    for (const r of [area, media, client]) {
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      const ok = await as(head).post(`/api/approvals/name/${r.body.request.id}/approve`).send({});
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect((await prisma.masterNameRequest.findUniqueOrThrow({ where: { id: r.body.request.id } })).decided_by).toBe(head.id);
    }
    expect((await as(head).get("/api/approvals/names/clients")).body.entries.length).toBeGreaterThan(0);
    expect((await as(csm2).get("/api/approvals/names/clients")).status).toBe(403);
  });

  it("the Head approves a rate card, not one with their own rates in it", async () => {
    const name = uniq("Rate client "), item = uniq("Rate item ");
    await addMasters({ clients: [name], media: [item] });
    const c = await prisma.client.findUniqueOrThrow({ where: { name } });
    const m = await prisma.media.findUniqueOrThrow({ where: { name: item } });
    const rate = await prisma.rateCard.create({ data: { client_id: c.id, media_id: m.id, rate: 9, effective_from: new Date("2026-12-01"), status: "PENDING", created_by: csm.id } });
    await give(csm, ["RATE_CARD"]);
    expect((await as(csm).post(`/api/approvals/rate_card/${c.id}/approve`).send({})).status).toBe(403);
    const r = await as(head).post(`/api/approvals/rate_card/${c.id}/approve`).send({ rates: [{ id: rate.id, rate: 10 }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const now = await prisma.rateCard.findUniqueOrThrow({ where: { id: rate.id } });
    expect([now.status, Number(now.rate), now.decided_by]).toEqual(["ACTIVE", 10, head.id]);
  });

  it("the Head makes only the first check of a payment, under their own role", async () => {
    const p = await askPayment(csm, false, 500);
    expect(p.status).toBe("ADMIN_REVIEW");
    const row = (await as(head).get("/api/approvals/queue")).body.requests.find((r: { source: string; id: number }) => r.source === "payment" && r.id === p.id);
    expect(row.kind).toBe("PAYMENT_NO_DETAILS");
    expect((await as(head).get(`/api${row.data.files[0].url}`)).status).toBe(200);
    expect((await as(csm2).get(`/api${row.data.files[0].url}`)).status).toBe(404);
    expect((await as(head).post(`/api/approvals/payment/${p.id}/approve`).send({})).status).toBe(200);
    expect((await prisma.paymentRequest.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("CCM_REVIEW");
    const ev = await prisma.paymentRequestEvent.findFirstOrThrow({ where: { request_id: p.id, action: "APPROVE" } });
    expect([ev.actor_id, ev.actor_role]).toEqual([head.id, "OPERATIONS_HEAD"]);
    expect((await as(head).post(`/api/approvals/payment/${p.id}/approve`).send({ note: "Again" })).status).toBe(409);
  });

  it("keeps a payment over the limit with the Admin until it is given", async () => {
    const p = await askPayment(csm, true, 9000);
    expect(p.status).toBe("ADMIN_REVIEW");
    expect((await as(head).post(`/api/approvals/payment/${p.id}/approve`).send({})).status).toBe(404);
    await give(head, ["PAYMENT_OVER_LIMIT"]);
    expect((await as(head).post(`/api/approvals/payment/${p.id}/approve`).send({})).status).toBe(200);
  });

  it("gives the other kinds one by one", async () => {
    const { order } = await makeOrder(csm);
    const asked = await as(csm).post(`/api/orders/${order.id}/change-requests`).send({ kind: "OTHER", reason: "Please call the client" });
    const hold = await prisma.orderBlockException.create({ data: { client_name: "Test client", reason: "Urgent", requested_by: csm.id } });
    const lump = await prisma.lumpSumRequest.create({ data: { client_name: "Test client", csm_user_id: csm.id, store_name: "S", location: "L", description: "Work", amount: 100, requested_by: csm.id } });
    const close = await prisma.closeRequest.create({ data: { order_id: order.id, reason: "Client will not pay", short_amount: 10, requested_by: csm.id } });
    const calls: [string, string][] = [["OTHER_REQUEST", `change/${asked.body.request.id}`], ["CLIENT_HOLD", `order_block/${hold.id}`], ["LUMP_SUM", `lump_sum/${lump.id}`], ["CLOSE_SHORT", `close_short/${close.id}`]];
    for (const [kind, path] of calls) {
      expect((await as(head).post(`/api/approvals/${path}/reject`).send({ note: "Not now" })).status, kind).toBe(404);
      await give(csm2, [kind]);
      const r = await as(csm2).post(`/api/approvals/${path}/reject`).send({ note: "Not now" });
      expect(r.status, `${kind}: ${JSON.stringify(r.body)}`).toBe(200);
    }
  });

  it("opens nothing else to an approver", async () => {
    const { order, id } = await askAmount("LessAmount");
    await give(csm2, ["LESS_AMOUNT"]);
    expect((await as(csm2).patch(`/api/orders/${order.id}/adjustments/${id}`).send({ action: "approve" })).status).toBe(403);
    expect((await as(head).patch(`/api/orders/${order.id}/adjustments/${id}`).send({ action: "approve" })).status).toBe(403);
    expect((await as(csm2).get("/api/change-requests")).status).toBe(403);
  });
});

describe("Alerts", () => {
  it("go to the approvers and the Admins, until the Admins are turned off, and back on", async () => {
    await give(csm2, ["SAMPLE"]);
    const a = await askRemark("Sample");
    for (const u of [head, csm2, admin]) expect(await alertsOf(u, a.order.order_no), u.role).toHaveLength(1);
    expect((await alertsOf(csm2, a.order.order_no))[0]!.link).toBe(`approvals/line_remark/${a.item.id}`);
    expect((await alertsOf(admin, a.order.order_no))[0]!.link).toBe(`review/line_remark/${a.item.id}`);

    expect((await as(admin).put("/api/admin/approval-alerts").send({ admin_approval_alerts: false })).status).toBe(200);
    const b = await askRemark("Sample");
    expect(await alertsOf(head, b.order.order_no)).toHaveLength(1);
    expect(await alertsOf(admin, b.order.order_no)).toHaveLength(0);
    // The Admin can still decide it.
    expect((await as(admin).put(`/api/orders/${b.order.id}/items/${b.item.id}/remark`).send({ remarks: "Sample", remarks_other_text: "Fine", only_waiting: true })).status).toBe(200);

    await as(admin).put("/api/admin/approval-alerts").send({ admin_approval_alerts: true });
    const c = await askRemark("Sample");
    expect(await alertsOf(admin, c.order.order_no)).toHaveLength(1);
  });

  it("still reach the Admins when nobody else can decide", async () => {
    await as(admin).put("/api/admin/approval-alerts").send({ admin_approval_alerts: false });
    for (const h of await prisma.user.findMany({ where: { role: "OPERATIONS_HEAD" } })) await prisma.approvalPermission.create({ data: { user_id: h.id, kind: "REPRINT", allowed: false } });
    const a = await askRemark("Reprint");
    expect(await alertsOf(admin, a.order.order_no)).toHaveLength(1);
  });

  it("for a payment follow the same switch", async () => {
    await as(admin).put("/api/admin/approval-alerts").send({ admin_approval_alerts: false });
    const p = await askPayment(csm, false, 400);
    const got = await prisma.notification.findMany({ where: { link: { in: [`pr/${p.id}`, `approvals/payment/${p.id}`] } } });
    expect(got.map((n) => n.user_id)).toContain(head.id);
    expect(got.map((n) => n.user_id)).not.toContain(admin.id);
  });

  it("are switched by Admins only", async () => {
    for (const u of [head, csm, pm]) expect((await as(u).put("/api/admin/approval-alerts").send({ admin_approval_alerts: false })).status).toBe(403);
    expect((await as(admin).put("/api/admin/approval-alerts").send({ admin_approval_alerts: "no" })).status).toBe(400);
  });
});
