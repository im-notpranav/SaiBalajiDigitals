import { createHash } from "node:crypto";
import JSZip from "jszip";
import * as xlsx from "xlsx";
import { beforeAll, describe, expect, it } from "vitest";
import type { OrderStatus, PaymentRequestStatus } from "@prisma/client";
import { as, makeUser, prisma, uniq } from "./helpers";
import { archivableYears, filesClearing, mailDueArchives } from "../../src/services/fy-archive";
import { objectStore } from "../../src/utils/object-store";

/**
 * The financial-year archive (owner, 2026-12-12): the software keeps the current FY and the
 * previous one. Older years go to the admin as Excel, and the super admin removes them once the
 * full backup is saved, and can put them back from it (owner, 2026-12-27).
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

/** What the browser works out from the file: SHA-256 over the SHA-256 of each 16 MB piece. */
const digestOf = (file: Buffer) => {
  const all = createHash("sha256");
  for (let i = 0; i < file.length; i += 16 * 1024 * 1024) all.update(createHash("sha256").update(file.subarray(i, i + 16 * 1024 * 1024)).digest());
  return all.digest("hex");
};

/** Waits for the running backup or restore, and gives how it ended. */
async function jobEnd() {
  for (let i = 0; i < 300; i++) {
    const { job } = (await as(superAdmin).get("/api/fy-archive/job")).body;
    if (job?.state !== "running") return job;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("The job did not end");
}

async function fullBackup(): Promise<Buffer> {
  const res = await as(superAdmin).post(`/api/fy-archive/${YEAR}/backup`);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  expect(await jobEnd()).toMatchObject({ kind: "backup", state: "done" });
  const file = await as(superAdmin).get(`/api/fy-archive/${YEAR}/backup/file`).buffer(true).parse(binary);
  expect(file.status).toBe(200);
  expect(file.headers["content-disposition"]).toContain("SBD-CRM-FY-2024-25-full-backup.zip");
  return file.body as Buffer;
}

const remove = (file: Buffer, confirm = LABEL) => as(superAdmin).post(`/api/fy-archive/${YEAR}/remove`).send({ confirm, digest: digestOf(file) });

async function putBack(file: Buffer) {
  const open = await as(superAdmin).post(`/api/fy-archive/${YEAR}/restore`).send({ digest: digestOf(file), size: file.length });
  expect(open.status, JSON.stringify(open.body)).toBe(200);
  const at = `/api/fy-archive/${YEAR}/restore/${open.body.upload_id}`;
  // In two pieces, the first one sent twice as after a lost reply.
  const half = Math.floor(file.length / 2);
  const send = (from: number, to: number) => as(superAdmin).post(`${at}/piece?at=${from}`).set("Content-Type", "application/octet-stream").send(file.subarray(from, to));
  expect((await send(0, half)).body.got).toBe(half);
  expect((await send(0, half)).body.got).toBe(half);
  expect((await as(superAdmin).post(`${at}/start`)).status).toBe(400);
  expect((await send(half, file.length)).body.got).toBe(file.length);
  expect((await as(superAdmin).post(`${at}/start`)).status).toBe(202);
  return jobEnd();
}

/** Every row of every table but the archive's own log and state, as the database writes them. */
async function everything() {
  const tables = await prisma.$queryRaw<{ t: string }[]>`SELECT relname::text AS t FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace ORDER BY 1`;
  const out: Record<string, string[]> = {};
  for (const { t } of tables) {
    if (["AuditLog", "AppSetting", "_prisma_migrations"].includes(t)) continue;
    out[t] = (await prisma.$queryRawUnsafe<{ j: string }[]>(`SELECT to_jsonb(x)::text AS j FROM "${t}" x ORDER BY 1`)).map((r) => r.j);
  }
  return out;
}

const PHOTO = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("a petrol bill photo")]);
const PDF = Buffer.from("%PDF-1.4 a hotel bill");
const FACE = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("a login photo")]);

/** The parts of the year added on 2026-12-27, with files in both stores and links both ways. */
async function newerRecords(orderId: number, paymentId: number) {
  const add = (over: { original_name: string; mime: string; data: Buffer; storage: string; storage_key?: string }) =>
    prisma.paymentAttachment.create({
      data: {
        request_id: paymentId,
        order_id: orderId,
        kind: "BILL",
        original_name: over.original_name,
        mime: over.mime,
        size_bytes: over.data.length,
        sha256: createHash("sha256").update(over.data).digest("hex"),
        storage: over.storage,
        storage_key: over.storage_key,
        ...(over.storage === "db" ? { blob: { create: { data: over.data } } } : {}),
      },
    });
  await objectStore!.put("payments/old/photo", PHOTO, "image/jpeg");
  await objectStore!.put("attendance/old/face", FACE, "image/jpeg");
  await add({ original_name: "petrol: june?.jpg", mime: "image/jpeg", data: PHOTO, storage: "r2", storage_key: "payments/old/photo" });
  ids.dbFile = (await add({ original_name: "hotel.pdf", mime: "application/pdf", data: PDF, storage: "db" })).id;
  await prisma.paymentRequestEvent.create({ data: { request_id: paymentId, action: "SUBMIT", to_status: "ADMIN_REVIEW", actor_id: csm.id, actor_role: "CSM" } });

  const bank = await prisma.bankAccount.create({ data: { short_name: uniq("B"), account_name: "SBD", account_number: "1", bank_name: "Bank", ifsc: "X", status: "ACTIVE", balance: "1000.50" } });
  ids.bankEntry = (await prisma.bankEntry.create({ data: { bank_id: bank.id, kind: "PAYMENT", amount: "-500.00", request_id: paymentId } })).id;

  const general = await prisma.order.create({ data: { order_no: `ORD24${uniq("G")}`, client_name: "Rent", creator_name: "Office", is_general: true } });
  ids.general = general.id;
  ids.generalPayment = (await askPayment(general.id, "REJECTED")).id;

  ids.attendance = (
    await prisma.attendance.create({
      data: {
        user_id: paster.id,
        day: new Date("2024-08-01"),
        status: "DONE",
        in_at: new Date("2024-08-01T03:30:00.123Z"),
        in_lat: 17.385044,
        in_lng: 78.486671,
        photos: { create: { kind: "IN", mime: "image/jpeg", size_bytes: FACE.length, storage: "r2", storage_key: "attendance/old/face" } },
      },
    })
  ).id;

  // A client request and its order point at each other.
  const client = await prisma.client.create({ data: { name: uniq("Old client ") } });
  ids.ticket = (
    await prisma.clientTicket.create({
      data: { ticket_no: uniq("CR"), kind: "REPAIR", status: "RESOLVED", client_id: client.id, created_by: csm.id, about_order_id: orderId, description: "Loose board", closed_at: new Date("2024-12-01") },
    })
  ).id;
  await prisma.order.update({ where: { id: orderId }, data: { request_id: ids.ticket } });

  const recce = (order_id: number) =>
    prisma.recce.create({ data: { recce_no: uniq("RC"), status: "SUBMITTED", created_by: paster.id, order_id, submitted_at: new Date("2024-05-01"), works: { create: { seq: 1, media_name: "Flex", width_in: 10, height_in: 12.5 } } } });
  ids.recce = (await recce(orderId)).id;
  ids.recceOfOpen = (await recce(ids.open)).id;
  const quote = (status: "CONVERTED" | "SENT") =>
    prisma.quotation.create({
      data: {
        quote_no: uniq("Q"), status, client_name: "Old client", quote_date: new Date("2024-05-02"), created_by: csm.id,
        items: { create: { s_no: 1, store_name: "S", area_name: "A", description: "=SUM(1)", width_in: 1, height_in: 1, qty: 1, total_sft: 1, rate: 1, amount: 1, order_id: orderId } },
      },
    });
  ids.quote = (await quote("CONVERTED")).id;
  ids.openQuote = (await quote("SENT")).id;

  const vehicle = await prisma.vehicle.create({ data: { reg_no: uniq("TS"), type: "Van" } });
  const fill = (odometer_km: number) => prisma.fuelFill.create({ data: { vehicle_id: vehicle.id, filled_on: new Date("2024-06-01"), odometer_km, litres: 10, amount: 1000 } });
  ids.fill = (await fill(100)).id;
  ids.lastFill = (await fill(500)).id;
}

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
  await newerRecords(closed.id, ids.closedPayment);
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
    expect(row.preview).toMatchObject({ orders: 3, orders_removed: 1, orders_kept: 2, payment_requests: 2, field_jobs: 1, client_requests: 1 });
    expect(row.preview.leave).toBeGreaterThanOrEqual(1);
  });

  it("will not remove a year before its full backup is made", async () => {
    const res = await as(superAdmin).post(`/api/fy-archive/${YEAR}/remove`).send({ confirm: LABEL });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/full backup first/);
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
    expect((await as(superAdmin).post(`/api/fy-archive/${current}/backup`)).status).toBe(400);
    expect((await as(admin).post(`/api/fy-archive/${YEAR}/backup`)).status).toBe(403);
    expect((await as(admin).get(`/api/fy-archive/${YEAR}/backup/file`)).status).toBe(403);
    expect((await as(admin).post(`/api/fy-archive/${YEAR}/restore`).send({})).status).toBe(403);
  });

  it("makes one ZIP with the Excel file, every record and every bill and photo", async () => {
    const zip = await JSZip.loadAsync(await fullBackup());
    const names = Object.keys(zip.files);
    const bill = names.find((n) => /^Files\/Payment requests\/ORD24.*petrol june\.jpg$/.test(n));
    const pdf = names.find((n) => /^Files\/Payment requests\/ORD24.*hotel\.pdf$/.test(n));
    const face = names.find((n) => /^Files\/Attendance photos\/2024-08-01\/PASTER.* IN \d+\.jpg$/.test(n));
    expect([bill, pdf, face].every(Boolean), names.join("\n")).toBe(true);
    expect((await zip.file(bill!)!.async("nodebuffer")).equals(PHOTO)).toBe(true);
    expect((await zip.file(pdf!)!.async("nodebuffer")).equals(PDF)).toBe(true);
    expect(await zip.file("All records (CSV)/QuotationItem.csv")!.async("string")).toContain("'=SUM(1)");

    const wb = xlsx.read(await zip.file("SBD-CRM-FY-2024-25.xlsx")!.async("nodebuffer"));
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
    // Three client orders, and the general expense number money was asked on.
    expect(orders).toHaveLength(4);
    expect(orders.filter((o) => o["In Software"] === "Kept (still open)")).toHaveLength(2);
    expect(xlsx.utils.sheet_to_json(wb.Sheets["Field jobs"])).toHaveLength(1);
    expect(xlsx.utils.sheet_to_json(wb.Sheets["Day sheets"])).toHaveLength(1);
  });

  it("removes the year only with its own backup and its name, and keeps what is open", async () => {
    const file = await fullBackup();
    expect((await as(admin).post(`/api/fy-archive/${YEAR}/remove`).send({ confirm: LABEL, digest: digestOf(file) })).status).toBe(403);
    expect((await remove(file, "yes")).status).toBe(400);
    const damaged = Buffer.from(file);
    damaged[1000] ^= 1;
    expect((await remove(damaged)).body.message).toMatch(/damaged/);

    // A change after the backup is not in the file, so the year stays until a new one is made.
    await prisma.paymentRequest.update({ where: { id: ids.closedPayment }, data: { remarks: "Added later" } });
    const stale = await remove(file);
    expect(stale.status).toBe(409);
    expect(stale.body.message).toMatch(/changed after this backup/);
    expect(await prisma.order.count({ where: { id: ids.closed } })).toBe(1);

    const before = await everything();
    const good = await fullBackup();
    const res = await remove(good, "fy 2024-25");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.removed).toMatchObject({ orders: 1, field_jobs: 1, payment_requests: 2, leave: 1, overtime: 1, day_sheets: 1, attendance: 1, recces: 1, quotations: 1, files: 3 });

    expect(await prisma.order.count({ where: { id: ids.closed } })).toBe(0);
    expect(await prisma.order.findUnique({ where: { id: ids.general } })).toBeNull();
    expect(await prisma.workJob.count({ where: { id: ids.job } })).toBe(0);
    expect(await prisma.paymentRequest.count({ where: { id: { in: [ids.closedPayment, ids.generalPayment] } } })).toBe(0);
    expect(await prisma.order.count({ where: { id: { in: [ids.open, ids.waitingPayment, ids.thisYear] } } })).toBe(3);
    expect(await prisma.leaveRecord.count({ where: { id: ids.leave } })).toBe(0);
    expect(await prisma.overtimeEntry.count({ where: { id: ids.overtime } })).toBe(0);
    expect(await prisma.daySheetEntry.count({ where: { id: ids.daySheet } })).toBe(0);
    expect(await prisma.attendance.count({ where: { id: ids.attendance } })).toBe(0);
    expect((await prisma.recce.findMany({ where: { id: { in: [ids.recce, ids.recceOfOpen] } } })).map((r) => r.id)).toEqual([ids.recceOfOpen]);
    expect((await prisma.quotation.findMany({ where: { id: { in: [ids.quote, ids.openQuote] } } })).map((r) => r.id)).toEqual([ids.openQuote]);
    // The last reading stays: the next year's first mileage starts from it.
    expect((await prisma.fuelFill.findMany({ where: { id: { in: [ids.fill, ids.lastFill] } } })).map((r) => r.id)).toEqual([ids.lastFill]);
    // The bank keeps its entry, without the request.
    expect((await prisma.bankEntry.findUniqueOrThrow({ where: { id: ids.bankEntry } })).request_id).toBeNull();
    await filesClearing();
    expect(await objectStore!.get("payments/old/photo")).toBeNull();
    expect(await objectStore!.get("attendance/old/face")).toBeNull();

    // One summary row in the audit log, not a copy of every deleted row.
    expect(await prisma.auditLog.count({ where: { table_name: "Order", record_id: ids.closed, action: "DELETE" } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { table_name: "FinancialYear", record_id: YEAR, action: "ARCHIVE_REMOVE" } })).toBe(1);

    expect((await as(csm).get("/api/fy-archive/years")).body.purged).toContain(YEAR);
    expect((await remove(good)).status).toBe(409);
    expect((await as(superAdmin).post(`/api/fy-archive/${YEAR}/backup`)).status).toBe(409);

    // The old backup is a real file of this year, but not the one it was removed with.
    const wrong = await as(superAdmin).post(`/api/fy-archive/${YEAR}/restore`).send({ digest: digestOf(file), size: file.length });
    expect(wrong.status).toBe(400);

    // The same ZIP brings back every row of every table exactly, and the files.
    expect(await putBack(good)).toMatchObject({ kind: "restore", state: "done" });
    expect(await everything()).toEqual(before);
    expect((await objectStore!.get("payments/old/photo"))!.equals(PHOTO)).toBe(true);
    expect((await objectStore!.get("attendance/old/face"))!.equals(FACE)).toBe(true);
    expect(Buffer.from((await prisma.paymentAttachmentBlob.findUniqueOrThrow({ where: { attachment_id: ids.dbFile } })).data).equals(PDF)).toBe(true);
    expect((await as(csm).get("/api/fy-archive/years")).body.purged).not.toContain(YEAR);

    // Nothing changed, so the same file serves for removing it again.
    expect((await remove(good)).status).toBe(200);
    expect((await as(superAdmin).post(`/api/fy-archive/${YEAR}/restore`).send({ digest: "x", size: 1 })).status).toBe(400);
    expect(await putBack(good)).toMatchObject({ state: "done" });
    expect(await everything()).toEqual(before);
  }, 60_000);

  it("still logs ordinary deletes", async () => {
    const order = await oldOrder("Active", "T");
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(superAdmin.id)}, true)`;
      await tx.order.delete({ where: { id: order.id } });
    });
    expect(await prisma.auditLog.count({ where: { table_name: "Order", record_id: order.id, action: "DELETE" } })).toBe(1);
  });
});
