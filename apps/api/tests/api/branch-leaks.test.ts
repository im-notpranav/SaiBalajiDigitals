import * as db from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import express from "express";
import request from "supertest";
import app from "../../src/app";
import { rawUpload } from "../../src/middlewares/raw-upload";
import { currentBranch, inBranch } from "../../src/utils/branch-scope";
import { BRANCH_ROLES } from "../../src/utils/branches";
import { generateOrderId } from "../../src/utils/order-sequence";
import { notifyRole } from "../../src/services/notifications.service";
import { notifyApprovers } from "../../src/services/approval-alerts";
import { as, makeBank, makeOrder, makeUser, prisma, uniq, setCsm } from "./helpers";

/**
 * Branch staff reach only their own branch (owner, 2026-12-29). Vijayawada gets one record of every
 * kind, all with the same id and the same mark in their words. Each branch role of Hyderabad then
 * calls every route the app has with that id: no reply may carry the mark, and no record may change.
 * A new route is covered without touching this file.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
const ID = 900001;
const MARK = "ZZOTHERBRANCH";
const first = <T extends object>(e: T) => Object.values(e)[0] as T[keyof T];

interface Route { method: string; path: string }
function routesOf(stack: any[], base = ""): Route[] {
  return stack.flatMap((l): Route[] => {
    if (l.route) return [l.route.path].flat().flatMap((p: string) => Object.keys(l.route.methods).map((method) => ({ method, path: base + (p === "/" ? "" : p) })));
    if (!l.handle?.stack) return [];
    const at = l.regexp.fast_slash ? "" : l.regexp.source.replace("^", "").replace("\\/?(?=\\/|$)", "").replace(/\\\//g, "/");
    return routesOf(l.handle.stack, base + at);
  });
}
const routes = routesOf((app as any)._router.stack).filter((r) => r.path.startsWith("/api/") && !/^\/api\/(auth|webhooks|health|track)\b/.test(r.path));
const at = (path: string) => path.replace(/:[a-zA-Z_]+(\([^)]*\))?\??/g, String(ID));

let hyd: number, vja: number;
let boss: U, vjaCsm: U, vjaPm: U;
/** The branch roles, and the Branch Head, who sees the most of one branch. */
const ROLES = [...BRANCH_ROLES, "OPERATIONS_HEAD"] as const;
const staff = {} as Record<(typeof ROLES)[number], U>;
/** What the pages send along: without these a route answers 400 and shows nothing either way. */
let query = "";
const there = (u: { id: number }) => prisma.user.update({ where: { id: u.id }, data: { branch_id: vja } });

/** Every record of the other branch, as it stands. */
const snapshot = async () =>
  JSON.stringify(
    await Promise.all([
      prisma.order.findUnique({ where: { id: ID }, include: { items: true, stores: true, adjustments: true, invoices: true, payments: true, changeRequests: true, closeRequests: true, billRequests: true, notes: true, workJobs: true, paymentRequests: true, paymentClaims: true, changeLogs: true, cashCustomer: true } }),
      prisma.orderItem.findUnique({ where: { id: ID }, include: { assignments: true, parts: true, ownCost: true } }),
      prisma.workJob.findUnique({ where: { id: ID }, include: { members: true, stores: true, remarksLog: true } }),
      prisma.recce.findUnique({ where: { id: ID }, include: { works: true, shots: true, files: true } }),
      prisma.leaveRecord.findUnique({ where: { id: ID } }),
      prisma.overtimeEntry.findUnique({ where: { id: ID } }),
      prisma.customJobRequest.findUnique({ where: { id: ID } }),
      prisma.attendance.findUnique({ where: { id: ID } }),
      prisma.paymentRequest.findUnique({ where: { id: ID }, include: { events: true } }),
      prisma.fuelFill.findUnique({ where: { id: ID } }),
      prisma.vehicle.findUnique({ where: { id: ID } }),
      prisma.machine.findUnique({ where: { id: ID } }),
      prisma.lead.findUnique({ where: { id: ID }, include: { messages: true, followUps: true } }),
      prisma.clientTicket.findUnique({ where: { id: ID }, include: { messages: true } }),
      prisma.quotation.findUnique({ where: { id: ID }, include: { items: true } }),
      prisma.daySheetEntry.findUnique({ where: { id: ID } }),
      prisma.lumpSumRequest.findUnique({ where: { id: ID } }),
      prisma.routePlan.findUnique({ where: { id: ID } }),
      prisma.clientPaymentClaim.findUnique({ where: { id: ID } }),
    ]),
    (_k, v) => (typeof v === "bigint" ? String(v) : v),
  );

beforeAll(async () => {
  hyd = (await prisma.branch.findUniqueOrThrow({ where: { code: "HYD" } })).id;
  vja = (await prisma.branch.findUniqueOrThrow({ where: { code: "VJA" } })).id;
  await prisma.branch.update({ where: { id: vja }, data: { is_active: true } });
  boss = await makeUser("ADMIN", { is_super_admin: true });
  for (const role of ROLES) staff[role] = await makeUser(role);
  await prisma.user.update({ where: { id: staff.OPERATIONS_HEAD.id }, data: { branch_id: hyd } });

  const now = new Date();
  const day = new Date(now.toISOString().slice(0, 10));
  const id = ID;
  const person = (n: number, role: db.Role) =>
    prisma.user.create({ data: { id: ID + n, name: `${MARK} ${role}`, username: `${MARK}${n}`, password: "x", role, branch_id: vja, phone: "+919999999999" } });
  vjaCsm = await person(0, "CSM");
  vjaPm = await person(1, "OPERATION_MANAGER");
  const paster = await person(2, "PASTER");
  await person(3, "PRODUCTION_MANAGER");
  const csm = vjaCsm.id;
  const area = await prisma.area.create({ data: { name: uniq("Leak area "), base_branch_id: 1 } });
  // The client is shared, so its own name carries no mark.
  const client = await prisma.client.create({ data: { name: uniq("Shared client ") } });
  const month = day.toISOString().slice(0, 7);
  const today = day.toISOString().slice(0, 10);
  query = `?${new URLSearchParams({ client: client.name, client_id: String(client.id), client_name: client.name, user_id: String(ID + 2), user: String(ID + 2), order_id: String(ID), ids: String(ID), recce_ids: String(ID), day: today, date: today, month, from: "2000-01-01", to: "2100-01-01" })}`;
  const machine = await prisma.machine.create({ data: { id, name: `${MARK} machine`, branch_id: vja } });
  await prisma.vehicle.create({ data: { id, reg_no: `${MARK}V`, type: "Van", branch_id: vja } });
  await prisma.order.create({
    data: {
      id, order_no: `${MARK}O`, client_name: client.name, client_id: client.id, creator_name: vjaCsm.name, created_by: csm, status: "Active",
      stores: { create: { id, s_no: 1, store_name: `${MARK} store`, location: area.name } },
    },
  });
  await prisma.orderItem.create({
    data: { id, order_id: id, order_store_id: id, s_no: 1, media: "Flex", width_inches: 12, height_inches: 12, qty: 1, total_sft: 1, rate: 10, amount: 10, machine_id: machine.id, remarks: "Sample", remarks_set_by: csm, remarks_set_at: now, remarks_other_text: MARK },
  });
  await prisma.orderAdjustment.create({ data: { id, order_id: id, order_store_id: id, type: "LessAmount", amount: 1, reason: MARK, requested_by: csm } });
  await prisma.invoice.create({ data: { id, order_id: id, invoice_no: `${MARK}I`, bill_amount: 5, billing_date: new Date(Date.now() - 200 * 86400_000) } });
  await prisma.orderPayment.create({ data: { id, order_id: id, amount: 1, paid_on: day } });
  await prisma.changeRequest.create({ data: { id, order_id: id, kind: first(db.ChangeRequestKind), reason: MARK, summary: MARK, requested_by: csm } as any });
  await prisma.closeRequest.create({ data: { id, order_id: id, reason: MARK, short_amount: 1, requested_by: csm } as any });
  await prisma.billRequest.create({ data: { id, order_id: id, asked_by: csm } as any });
  await prisma.orderNote.create({ data: { id, order_id: id, body: MARK, author_name: MARK, author_role: "CSM" } });
  await prisma.clientPaymentClaim.create({ data: { id, order_id: id, kind: first(db.PaymentClaimKind), amount: 1, paid_on: day, remarks: MARK, photo_name: `${MARK}.jpg`, photo_mime: "image/jpeg", photo_size: 1, submitted_by: csm } as any });
  await prisma.paymentRequest.create({ data: { id, order_id: id, requested_by: csm, amount: 1, purpose: MARK, bill_details_required: false, route: first(db.PaymentRoute), status: "CCM_REVIEW", idempotency_key: MARK, upi_id: "a@b" } as any });
  await prisma.workJob.create({ data: { id, order_id: id, custom_name: `${MARK} job`, csm_user_id: csm, area_id: area.id, vehicle_id: id, start_date: day, end_date: day, created_by: vjaPm.id, members: { create: { user_id: paster.id, slot_role: "PASTER", start_date: day, end_date: day } as any }, stores: { create: { order_store_id: id } } } });
  await prisma.routePlan.create({ data: { id, day, created_by: vjaPm.id } });
  await prisma.recce.create({ data: { id, recce_no: `${MARK}R`, created_by: paster.id, assigned_by: csm, client_id: client.id, client_name: client.name, store_name: MARK } as any });
  await prisma.leaveRecord.create({ data: { id, user_id: paster.id, from_date: day, to_date: day, reason: MARK, created_by: paster.id } as any });
  await prisma.overtimeEntry.create({ data: { id, user_id: paster.id, work_date: day, start_time: "19:00", end_time: "20:00", minutes: 60, start_minute: 1140, remarks: MARK } as any });
  await prisma.customJobRequest.create({ data: { id, user_id: paster.id, name: MARK, area_id: area.id, work_date: day } });
  await prisma.attendance.create({ data: { id, user_id: paster.id, day, in_lat: 16.5, in_lng: 80.6 } });
  await prisma.fuelFill.create({ data: { id, vehicle_id: id, filled_on: day, odometer_km: 1, litres: 1, amount: 1 } as any });
  await prisma.daySheetEntry.create({ data: { id, user_id: csm, day, note: MARK } });
  await prisma.lumpSumRequest.create({ data: { id, client_name: client.name, csm_user_id: csm, requested_by: csm, store_name: MARK, location: area.name, description: MARK, amount: 1 } });
  await prisma.lead.create({ data: { id, lead_no: `${MARK}L`, company_name: MARK, contact_name: MARK, mobile: "9999999999", area_name: area.name, source: "OTHER", requirements: MARK, created_by: csm, csm_user_id: csm, status: "ASSIGNED" } as any });
  await prisma.clientTicket.create({ data: { id, ticket_no: `${MARK}T`, kind: first(db.ClientTicketKind), client_id: client.id, created_by: csm, csm_user_id: csm, description: MARK } as any });
  await prisma.quotation.create({ data: { id, quote_no: `${MARK}Q`, client_name: client.name, quote_date: day, created_by: csm, items: { create: { s_no: 1, store_name: MARK, area_name: area.name, description: MARK, width_in: 1, height_in: 1, qty: 1, total_sft: 1, rate: 1, amount: 1 } } } });
}, 120_000);
afterAll(() => prisma.branch.update({ where: { id: vja }, data: { is_active: false } }));

/** All a reply says, with a workbook opened up: its cells are zipped, so the mark cannot be read off its bytes. */
const text = (res: { body?: unknown }) => {
  const b = Buffer.isBuffer(res.body) ? res.body : Buffer.from(JSON.stringify(res.body ?? ""));
  if (b.subarray(0, 2).toString() !== "PK") return b.toString("latin1");
  const book = xlsx.read(b, { type: "buffer" });
  return book.SheetNames.map((n) => xlsx.utils.sheet_to_csv(book.Sheets[n]!)).join("\n");
};
const download = (u: U, url: string) =>
  as(u).get(url).timeout(20_000).buffer(true).parse((r, done) => {
    const parts: Buffer[] = [];
    r.on("data", (c: Buffer) => parts.push(c));
    r.on("end", () => done(null, Buffer.concat(parts)));
  });
/** Names the old order or unpaid bill behind a client's hold, in any branch: a hold counts them all (owner, 2026-12-29). */
const HOLD = "/api/order-blocks/check";
/** The bell's stream never ends. */
const LIVE = "/api/notifications/live";
/** Every way a page names a record in what it sends. */
const naming = () => {
  const one = ["order_id", "orderId", "item_id", "store_id", "order_store_id", "job_id", "recce_id", "machine_id", "vehicle_id", "driver_id", "lead_id", "request_id", "quotation_id", "area_id", "ref_id", "id"];
  const many = ["ids", "order_ids", "item_ids", "store_ids", "recce_ids", "job_ids", "machine_ids", "order_store_ids"];
  const today = new Date().toISOString().slice(0, 10);
  return {
    ...Object.fromEntries(one.map((k) => [k, ID])), ...Object.fromEntries(many.map((k) => [k, [ID]])),
    user_id: ID + 2, user_ids: [ID + 2], members: [{ user_id: ID + 2, slot_role: "PASTER" }],
    orders: [{ id: ID, order_id: ID, item_ids: [ID] }], stores: [ID], work_date: today, start_date: today, end_date: today, date: today, due_date: today,
    reason: "leak test", confirmation_reason: "leak test", note: "leak test", notes: "leak test", message: "leak test", body: "leak test", remarks: "leak test", purpose: "leak test",
    status: "APPROVED", decision: "APPROVE", action: "APPROVE", completed: true, approve: true, amount: 1, kind: "ORDER", idempotency_key: uniq("leak-test-key-"), route: "ADVANCE", upi_id: "a@b",
  };
};

describe("another branch's records", () => {
  it("finds the app's routes", () => {
    expect(routes.length).toBeGreaterThan(250);
    expect(routes.some((r) => r.path === "/api/orders/:id" && r.method === "get")).toBe(true);
  });

  it("are seen by their own branch and by head office, so the mark is worth looking for", async () => {
    expect(text(await as(vjaCsm).get(`/api/orders/${ID}`))).toContain(MARK);
    expect(text(await as(vjaPm).get("/api/work-jobs?from=2000-01-01&to=2100-01-01"))).toBeTruthy();
    expect(text(await as(boss).get("/api/orders"))).toContain(MARK);
    expect(text(await download(vjaCsm, `/api/orders/export${query}`))).toContain(MARK);
  });

  for (const role of ROLES) {
    it(`never reach a Hyderabad ${role}`, async () => {
      const leaks: string[] = [];
      for (const r of routes.filter((x) => x.method === "get" && x.path !== LIVE)) {
        for (const url of [at(r.path), at(r.path) + query]) {
          const res = await download(staff[role], url);
          if (r.path !== HOLD && text(res).includes(MARK)) leaks.push(url);
          if (res.status === 500) leaks.push(`500 ${url}`);
        }
      }
      expect(leaks).toEqual([]);
    }, 300_000);

    it(`cannot be changed by a Hyderabad ${role}`, async () => {
      const before = await snapshot();
      const done: string[] = [];
      for (const r of routes.filter((x) => ["post", "put", "patch", "delete"].includes(x.method))) {
        const res = await as(staff[role])[r.method as "post"](at(r.path)).send(naming()).timeout(20_000);
        if (text(res).includes(MARK) || res.status === 500) done.push(`${res.status} ${r.method} ${r.path}`);
      }
      expect(done).toEqual([]);
      expect(await snapshot()).toBe(before);
    }, 300_000);
  }
});

describe("the rule itself", () => {
  it("narrows lists, single records, counts, changes and loaded lists", async () => {
    await inBranch(hyd, async () => {
      expect(await prisma.order.findUnique({ where: { id: ID } })).toBeNull();
      expect(await prisma.order.count({ where: { id: ID } })).toBe(0);
      expect(await prisma.orderItem.findMany({ where: { order_id: ID } })).toEqual([]);
      expect((await prisma.order.updateMany({ where: { id: ID }, data: { order_remark: "x" } })).count).toBe(0);
      await expect(prisma.order.update({ where: { id: ID }, data: { order_remark: "x" } })).rejects.toThrow();
      const client = await prisma.client.findFirstOrThrow({ where: { linkedOrders: { some: { id: ID } } }, include: { linkedOrders: true, _count: { select: { linkedOrders: true } } } });
      expect(client.linkedOrders).toEqual([]);
      expect(client._count.linkedOrders).toBe(0);
      expect(await prisma.$transaction((tx) => tx.order.findUnique({ where: { id: ID } }))).toBeNull();
    });
    expect(await prisma.order.findUnique({ where: { id: ID } })).not.toBeNull();
  });

  it("gives no order a number that another branch holds", async () => {
    const next = await generateOrderId();
    const ahead = `${next.slice(0, -4)}${String(Number(next.slice(-4)) + 1).padStart(4, "0")}`;
    await prisma.order.create({ data: { order_no: ahead, client_name: "Any", created_by: vjaCsm.id, creator_name: vjaCsm.name, status: "Active" } });
    expect(await inBranch(hyd, async () => await generateOrderId())).not.toBe(ahead);
  });

  it("holds a client in every branch for one branch's unpaid bill", async () => {
    const { client_name } = await prisma.order.findUniqueOrThrow({ where: { id: ID } });
    await prisma.client.updateMany({ where: { name: client_name }, data: { block_orders: true, payment_block_days: 120 } });
    await setCsm({ name: client_name }, { csm_user_id: staff.CSM.id });
    const res = await as(staff.CSM).get(`/api/order-blocks/check?client=${encodeURIComponent(client_name)}`);
    expect(res.status).toBe(200);
    expect(res.body.blocked).toBe(true);
    expect(res.body.reasons.map((r: { branch?: string }) => r.branch)).toEqual(["Vijayawada"]);
  });

  it("tells the order's branch and head office, not another branch", async () => {
    const title = uniq("Alert ");
    await notifyRole("OPERATION_MANAGER", title, "x", "info", ID);
    const told = async () => (await prisma.notification.findMany({ where: { title }, select: { user_id: true } })).map((n) => n.user_id);
    expect(await told()).toContain(vjaPm.id);
    expect(await told()).not.toContain(staff.OPERATION_MANAGER.id);

    const heads = [await makeUser("OPERATIONS_HEAD"), await makeUser("OPERATIONS_HEAD"), await makeUser("OPERATIONS_HEAD")] as const;
    await prisma.user.update({ where: { id: heads[0].id }, data: { branch_id: hyd } });
    await there(heads[1]);
    const { approvers } = await notifyApprovers({ kinds: ["REPRINT"], title: uniq("Approve "), body: "x", orderId: ID });
    expect(approvers).toEqual(expect.arrayContaining([heads[1].id, heads[2].id]));
    expect(approvers).not.toContain(heads[0].id);
    await prisma.user.updateMany({ where: { id: { in: heads.map((h) => h.id) } }, data: { is_active: false } });
  });

  it("keeps a payment's alerts to its branch when head office moves it", async () => {
    const heads = [await makeUser("OPERATIONS_HEAD"), await makeUser("OPERATIONS_HEAD")] as const;
    await prisma.user.update({ where: { id: heads[0].id }, data: { branch_id: hyd } });
    await there(heads[1]);
    const id = ID + 1;
    await prisma.paymentRequest.create({ data: { id, order_id: ID, requested_by: vjaCsm.id, amount: 1, purpose: MARK, bill_details_required: false, route: first(db.PaymentRoute), status: "CCM_REVIEW", idempotency_key: uniq("alerts-"), upi_id: "a@b" } as any });
    await prisma.user.updateMany({ where: { role: "COST_CONTROL_MANAGER" }, data: { is_active: false } });
    const bank = await makeBank();
    const res = await as(boss).post(`/api/payment-requests/${id}/approve`).send({ note: "Cost Control is away today", bank_id: bank.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const told = (await prisma.notification.findMany({ where: { link: `pr/${id}` }, select: { user_id: true } })).map((n) => n.user_id);
    expect(told).toContain(heads[1].id);
    expect(told).not.toContain(heads[0].id);
    await prisma.user.updateMany({ where: { id: { in: heads.map((h) => h.id) } }, data: { is_active: false } });
  });

  it("holds through an uploaded file, whose bytes arrive later", async () => {
    const seen: (number | null)[] = [];
    const small = express();
    small.use((_q, _s, next) => inBranch(vja, next));
    small.post("/", rawUpload(5_000_000, "5 MB"), async (q, s) => {
      await new Promise((r) => setTimeout(r, 5));
      seen.push(currentBranch(), (q.body as Buffer).length);
      s.json({});
    });
    await request(small).post("/").set("Content-Type", "application/octet-stream").send(Buffer.alloc(3_000_000, 1));
    expect(seen).toEqual([vja, 3_000_000]);
  });

  it("lets someone see every branch while they act in a head office role", async () => {
    const both = await makeUser("CSM");
    await prisma.user.update({ where: { id: both.id }, data: { extra_roles: ["ACCOUNTS"] } });
    expect((await as(both).get(`/api/orders/${ID}`)).status).toBe(404);
    const jwt = (await import("jsonwebtoken")).default;
    const cookie = `token=${jwt.sign({ id: both.id, active_role: "ACCOUNTS" }, process.env.JWT_SECRET!)}`;
    expect((await request(app).get(`/api/orders/${ID}`).set("Cookie", cookie)).status).toBe(200);
  });

  it("tags orders with their branch for head office alone, once a second branch is open", async () => {
    const { order } = await makeOrder(staff.CSM);
    expect((await as(boss).get(`/api/orders/${ID}`)).body.branch).toEqual({ name: "Vijayawada", code: "VJA" });
    expect((await as(staff.CSM).get(`/api/orders/${order.id}`)).body.branch).toBeUndefined();
    await prisma.branch.update({ where: { id: vja }, data: { is_active: false } });
    expect((await as(boss).get(`/api/orders/${ID}`)).body.branch).toBeUndefined();
    await prisma.branch.update({ where: { id: vja }, data: { is_active: true } });
  });
});
