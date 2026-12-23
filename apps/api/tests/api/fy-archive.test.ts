import * as xlsx from "xlsx";
import { beforeAll, describe, expect, it } from "vitest";
import type { OrderStatus, PaymentRequestStatus } from "@prisma/client";
import { as, makeUser, prisma, uniq } from "./helpers";
import { archivableYears, mailDueArchives } from "../../src/services/fy-archive";

/**
 * The financial-year archive (owner, 2026-12-12): the software keeps the current FY and the
 * previous one. Older years go to the admin as Excel and are then removed by the super admin.
 * FY 2024-25 is older than the previous FY from today on, so the tests use it.
 */

const YEAR = 2024;
const LABEL = "FY 2024-25";

type U = Awaited<ReturnType<typeof makeUser>>;
let superAdmin: U;
let admin: U;
let csm: U;
let paster: U;
const ids: Record<string, number> = {};

/** An FY 2024-25 order (by its ORD24 number) with one store and one line. */
async function oldOrder(status: OrderStatus, prefix = "ORD24") {
  const order = await prisma.order.create({
    data: {
      order_no: `${prefix}${uniq("")}`,
      client_name: "Old client",
      creator_name: csm.name,
      created_by: csm.id,
      status,
      date: new Date("2024-06-10T06:00:00Z"),
      stores: { create: [{ s_no: 1, store_name: uniq("Old store "), location: "Hyderabad" }] },
    },
    include: { stores: true },
  });
  await prisma.orderItem.create({
    data: {
      order_id: order.id,
      order_store_id: order.stores[0].id,
      s_no: 1,
      media: "Flex",
      width_inches: 10,
      height_inches: 10,
      qty: 1,
      total_sft: 1,
      rate: 100,
      amount: 100,
      production_completed: true,
    },
  });
  return order;
}

const askPayment = (orderId: number, status: PaymentRequestStatus) =>
  prisma.paymentRequest.create({
    data: {
      order_id: orderId,
      requested_by: csm.id,
      amount: 500,
      upi_id: "old@upi",
      purpose: "Transport",
      bill_details_required: false,
      route: "ADMIN_THEN_CCM",
      status,
      idempotency_key: uniq("fy-"),
    },
  });

/** Reads a downloaded file as bytes. */
const binary = (res: NodeJS.ReadableStream, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on("data", (c: Buffer) => chunks.push(c));
  res.on("end", () => cb(null, Buffer.concat(chunks)));
};

beforeAll(async () => {
  superAdmin = await makeUser("ADMIN", { is_super_admin: true });
  admin = await makeUser("ADMIN");
  csm = await makeUser("CSM");
  paster = await makeUser("PASTER");
  await prisma.appSetting.deleteMany({ where: { key: "fy_archive" } });

  const closed = await oldOrder("Completed");
  ids.closed = closed.id;
  // A request that is over (paid ones need paid figures; a rejected one is simplest).
  ids.closedPayment = (await askPayment(closed.id, "REJECTED")).id;
  ids.job = (
    await prisma.workJob.create({
      data: {
        order_id: closed.id,
        start_date: new Date("2024-07-01"),
        end_date: new Date("2024-07-01"),
        csm_user_id: csm.id,
        status: "COMPLETED",
        members: {
          create: { user_id: paster.id, slot_role: "PASTER", start_date: new Date("2024-07-01"), end_date: new Date("2024-07-01"), blocks_calendar: false },
        },
      },
    })
  ).id;
  ids.open = (await oldOrder("Active")).id;
  const waiting = await oldOrder("PaymentReceived");
  ids.waitingPayment = waiting.id;
  await askPayment(waiting.id, "PAYMENT_PENDING");
  ids.thisYear = (await oldOrder("Completed", "ORD26")).id;

  ids.leave = (
    await prisma.leaveRecord.create({ data: { user_id: paster.id, from_date: new Date("2024-09-02"), to_date: new Date("2024-09-03") } })
  ).id;
  ids.overtime = (
    await prisma.overtimeEntry.create({
      data: { user_id: paster.id, work_date: new Date("2024-10-05"), start_time: "19:00", end_time: "21:00", minutes: 120, start_minute: 1140 },
    })
  ).id;
  ids.daySheet = (await prisma.daySheetEntry.create({ data: { user_id: csm.id, day: new Date("2025-01-15"), note: "Old visit" } })).id;
});

describe("which years leave the software", () => {
  it("keeps the current FY and the previous one", () => {
    expect(archivableYears(new Date("2027-04-02T06:00:00Z"))).toEqual([2025, 2024]);
    expect(archivableYears(new Date("2027-03-31T06:00:00Z"))).toEqual([2024]);
    expect(archivableYears(new Date("2025-12-01T06:00:00Z"))).toEqual([]);
  });

  it("mails only in April", async () => {
    expect(await mailDueArchives(new Date("2026-12-12T06:00:00Z"))).toEqual([]);
  });
});

describe("/api/fy-archive", () => {
  it("is the super admin's alone", async () => {
    expect((await as(admin).get("/api/fy-archive")).status).toBe(403);
    expect((await as(csm).get("/api/fy-archive")).status).toBe(403);
    const res = await as(superAdmin).get("/api/fy-archive");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const row = res.body.years.find((y: { year: number }) => y.year === YEAR);
    expect(row.label).toBe(LABEL);
    expect(row.preview).toMatchObject({ orders: 3, orders_removed: 1, orders_kept: 2, payment_requests: 1, field_jobs: 1 });
    expect(row.preview.leave).toBeGreaterThanOrEqual(1);
  });

  it("will not remove a year before its file is mailed or downloaded", async () => {
    const res = await as(superAdmin).post(`/api/fy-archive/${YEAR}/remove`).send({ confirm: LABEL });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Mail or download/);
  });

  it("records a failed mail when email is not set up", async () => {
    const res = await as(superAdmin).post(`/api/fy-archive/${YEAR}/mail`);
    expect(res.status).toBe(502);
    const row = (await as(superAdmin).get("/api/fy-archive")).body.years.find((y: { year: number }) => y.year === YEAR);
    expect(row.record.mail_error).toMatch(/not set up/);
    expect(row.record.mailed_at).toBeUndefined();
  });

  it("refuses a year still kept", async () => {
    const current = new Date().getUTCFullYear();
    expect((await as(superAdmin).get(`/api/fy-archive/${current}/download`)).status).toBe(400);
  });

  it("downloads every record of the year as one workbook", async () => {
    const res = await as(superAdmin).get(`/api/fy-archive/${YEAR}/download`).buffer(true).parse(binary);
    expect(res.status).toBe(200);
    expect(res.headers["content-disposition"]).toContain("SBD-CRM-FY-2024-25.xlsx");
    const wb = xlsx.read(res.body as Buffer);
    expect(wb.SheetNames).toEqual([
      "Summary",
      "Orders",
      "Line items",
      "Stores",
      "Bills",
      "Payments received",
      "Field jobs",
      "Payment requests",
      "Leave",
      "Overtime",
      "Day sheets",
    ]);
    const orders = xlsx.utils.sheet_to_json<Record<string, string>>(wb.Sheets.Orders);
    expect(orders).toHaveLength(3);
    const kept = orders.filter((o) => o["In Software"] === "Kept (still open)");
    expect(kept).toHaveLength(2);
    expect(xlsx.utils.sheet_to_json(wb.Sheets["Field jobs"])).toHaveLength(1);
    expect(xlsx.utils.sheet_to_json(wb.Sheets["Day sheets"])).toHaveLength(1);
  });

  it("removes the year only when its name is typed, and keeps open orders", async () => {
    expect((await as(admin).post(`/api/fy-archive/${YEAR}/remove`).send({ confirm: LABEL })).status).toBe(403);
    const wrong = await as(superAdmin).post(`/api/fy-archive/${YEAR}/remove`).send({ confirm: "yes" });
    expect(wrong.status).toBe(400);
    expect(await prisma.order.count({ where: { id: ids.closed } })).toBe(1);

    const res = await as(superAdmin).post(`/api/fy-archive/${YEAR}/remove`).send({ confirm: "fy 2024-25" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.removed).toMatchObject({ orders: 1, field_jobs: 1, payment_requests: 1, leave: 1, overtime: 1, day_sheets: 1 });

    expect(await prisma.order.count({ where: { id: ids.closed } })).toBe(0);
    expect(await prisma.workJob.count({ where: { id: ids.job } })).toBe(0);
    expect(await prisma.paymentRequest.count({ where: { id: ids.closedPayment } })).toBe(0);
    expect(await prisma.order.count({ where: { id: { in: [ids.open, ids.waitingPayment, ids.thisYear] } } })).toBe(3);
    expect(await prisma.leaveRecord.count({ where: { id: ids.leave } })).toBe(0);
    expect(await prisma.overtimeEntry.count({ where: { id: ids.overtime } })).toBe(0);
    expect(await prisma.daySheetEntry.count({ where: { id: ids.daySheet } })).toBe(0);

    // One summary row in the audit log, not a copy of every deleted row.
    expect(await prisma.auditLog.count({ where: { table_name: "Order", record_id: ids.closed, action: "DELETE" } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { table_name: "FinancialYear", record_id: YEAR, action: "ARCHIVE_REMOVE" } })).toBe(1);

    expect((await as(csm).get("/api/fy-archive/years")).body.purged).toContain(YEAR);
    expect((await as(superAdmin).post(`/api/fy-archive/${YEAR}/remove`).send({ confirm: LABEL })).status).toBe(409);
    expect((await as(superAdmin).get(`/api/fy-archive/${YEAR}/download`)).status).toBe(409);
  });

  it("still logs ordinary deletes", async () => {
    const order = await oldOrder("Active", "T");
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(superAdmin.id)}, true)`;
      await tx.order.delete({ where: { id: order.id } });
    });
    expect(await prisma.auditLog.count({ where: { table_name: "Order", record_id: order.id, action: "DELETE" } })).toBe(1);
  });
});
