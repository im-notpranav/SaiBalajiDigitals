import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma } from "./helpers";

/**
 * Change list 2026-12-12, part C: the Operations Head sees everything the Admin sees, money
 * included (C3), and changes nothing (C2), apart from notes, notifications, exports and their
 * own profile (C5).
 */

let head: Awaited<ReturnType<typeof makeUser>>;
let csm: Awaited<ReturnType<typeof makeUser>>;
let admin: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  head = await makeUser("OPERATIONS_HEAD");
  csm = await makeUser("CSM");
  admin = await makeUser("ADMIN");
});

describe("Operations Head reads (C2, C3)", () => {
  it("opens Admin-only pages: audit log, admin dashboard, waiting strip, users list", async () => {
    for (const url of ["/api/admin/audit-log", "/api/dashboard/admin", "/api/dashboard/admin-waiting", "/api/users"]) {
      const res = await as(head).get(url);
      expect(res.status, `${url}: ${JSON.stringify(res.body)}`).toBe(200);
    }
  });

  it("allows report generation but keeps setup private", async()=>{
    for (const path of ["users/check","users/production-staff",`users/${csm.id}/photo`,"whatsapp/messages","masters/areas","admin/payment-settings","machines/setup","master-library","client-portal/logins"]) {
      expect((await as(head).get("/api/"+path)).status,path).toBe(403);
    }
    await makeUser("PASTER");
    const field = await as(head).get("/api/field-staff");
    expect(Object.keys(field.body.staff[0]).sort()).toEqual(["field_roles", "id", "name", "role"]);
    const directory = await as(head).get("/api/users/csm-directory");
    expect(Object.keys(directory.body.directory[0]).sort()).toEqual(["id", "name"]);
    const staff=await as(head).get("/api/users");
    expect(Object.keys(staff.body.users[0]).sort()).toEqual(["extra_roles","id","name","role"]);
    for(const fmt of ["pdf","pptx","xlsx"]) expect((await as(head).post("/api/recces/export/"+fmt).send({})).status).toBe(400);
  });

  it("sees an order with its money, like the Admin", async () => {
    const { order } = await makeOrder(csm);
    const res = await as(head).get(`/api/orders/${order.id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const items = (res.body.order ?? res.body).stores.flatMap((s: { items: { amount?: unknown }[] }) => s.items);
    expect(items[0].amount).toBeDefined();
  });

  it("keeps their own role on /auth/me", async () => {
    const res = await as(head).get("/api/auth/me");
    expect(res.status).toBe(200);
    expect((res.body.user ?? res.body).role).toBe("OPERATIONS_HEAD");
  });

  it("is still refused super-admin pages", async () => {
    const res = await as(head).get("/api/users/export");
    expect(res.status).toBe(403);
  });

  it("gets no actions on a payment request the Admin could act on", async () => {
    const res = await as(head).get("/api/payment-requests");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rows: { actions: string[] }[] = res.body.requests ?? [];
    expect(rows.every((r) => r.actions.length === 0)).toBe(true);
  });
});

describe("Operations Head writes (C2, C5)", () => {
  it("is refused creating, editing, approving and assigning", async () => {
    const { order } = await makeOrder(csm);
    const tries = [
      as(head).post("/api/orders").send({}),
      as(head).put(`/api/orders/${order.id}`).send({}),
      as(head).post("/api/change-requests/1/approve").send({}),
      as(head).post("/api/lump-sum/1/approve").send({}),
      as(head).post("/api/work-jobs").send({}),
      as(head).put("/api/admin/delay-limits").send({}),
    ];
    for (const res of await Promise.all(tries)) {
      expect(res.status, `${res.req.method} ${res.req.path}`).toBe(403);
      expect(res.body.message).toMatch(/view-only/);
    }
  });

  it("may add a note to an order, shown under their own role", async () => {
    const { order } = await makeOrder(csm);
    const res = await as(head).post(`/api/orders/${order.id}/notes`).send({ body: "Checked with the client." });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((res.body.note ?? res.body).author_role).toBe("OPERATIONS_HEAD");
  });

  it("may mark their notifications read", async () => {
    const res = await as(head).put("/api/notifications/read-all").send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });
});

describe("Notifications and overview (C4, C5)", () => {
  it("gets every alert sent to the Admins", async () => {
    const { notifyRole } = await import("../../src/services/notifications.service");
    const title = `Ops head alert ${Date.now()}`;
    await notifyRole("ADMIN", title, "body");
    const got = await prisma.notification.findMany({ where: { title }, select: { user_id: true } });
    const ids = got.map((n) => n.user_id);
    expect(ids).toContain(head.id);
    expect(ids).toContain(admin.id);
  });

  it("GET /api/dashboard/ops-head gives the pipeline, today's field work, waiting and money", async () => {
    const { order } = await makeOrder(csm);
    const today = new Date(`${new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)}T00:00:00.000Z`);
    await prisma.workJob.create({ data: { order_id: order.id, start_date: today, end_date: today, status: "STARTED" } });

    const res = await as(head).get("/api/dashboard/ops-head");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.pipeline.map((p: { status: string }) => p.status)).toEqual([
      "Active",
      "Installed",
      "Pending",
      "BillingCompleted",
      "PaymentReceived",
      "Completed",
    ]);
    expect(res.body.pipeline[0].count).toBeGreaterThan(0);
    const started = res.body.field_today.jobs.find((j: { status: string }) => j.status === "STARTED");
    expect(started.count).toBeGreaterThan(0);
    expect(res.body.field_today).toHaveProperty("on_leave");
    expect(res.body.queues.map((q: { who: string }) => q.who)).toEqual(["Admin", "Cost Control", "Accounts", "Production Manager"]);
    expect(res.body.queues[0].items).toHaveLength(13);
    expect(res.body.money).toHaveProperty("overdue_total");
  });

  it("dates each queue by its oldest item", async () => {
    const { order } = await makeOrder(csm);
    const old = new Date("2026-11-01T10:00:00.000Z");
    await prisma.order.update({ where: { id: order.id }, data: { status: "Installed", updated_at: old } });
    const res = await as(head).get("/api/dashboard/ops-head");
    const bill = res.body.queues.find((q: { who: string }) => q.who === "Accounts").items[0];
    expect(bill.count).toBeGreaterThan(0);
    expect(new Date(bill.oldest).getTime()).toBeLessThanOrEqual(old.getTime());
  });

  it("is refused to other office roles", async () => {
    const res = await as(csm).get("/api/dashboard/ops-head");
    expect(res.status).toBe(403);
  });
});
