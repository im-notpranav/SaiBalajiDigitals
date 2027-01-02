import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { as, clientData, makeOrder, makeUser, prisma, uniq } from "./helpers";

/** The owner's list of 2 January 2027, part G: closing a recce without an order, and the papers of a fuel fill. */

type U = Awaited<ReturnType<typeof makeUser>>;
const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

describe("closing a recce without an order", () => {
  let csm: U, backup: U, otherCsm: U, admin: U, head: U, paster: U;
  let clientId: number;
  const AREA = "Hanumakonda";

  beforeAll(async () => {
    [csm, backup, otherCsm, admin, head, paster] = await Promise.all([
      makeUser("CSM"), makeUser("CSM"), makeUser("CSM"), makeUser("ADMIN"), makeUser("OPERATIONS_HEAD"), makeUser("PASTER"),
    ]);
    clientId = (await prisma.client.create({ data: clientData({ name: uniq("Recce Client "), csm_user_id: csm.id, backup_csm_user_id: backup.id }) })).id;
    await prisma.area.upsert({ where: { name: AREA }, update: { is_active: true }, create: { name: AREA, base_branch_id: null } });
  });

  const recce = async (over: object = {}) =>
    (await prisma.recce.create({
      data: { recce_no: uniq("RCE"), status: "SUBMITTED", submitted_at: new Date(), created_by: paster.id, client_id: clientId, client_name: "Recce Client", store_name: "Store", area_name: AREA, ...over },
    })).id;
  const close = (u: U, id: number, body: object = { reason: "Client Not Interested" }) => as(u).post(`/api/recces/${id}/close`).send(body);
  const reopen = (u: U, id: number) => as(u).post(`/api/recces/${id}/reopen`);
  const waiting = async (u: U) => {
    const res = await as(u).get("/api/pending-tasks");
    return (res.body.groups as { key: string; count: number; tasks: { id: string }[] }[]).find((g) => g.key === "recces")!;
  };
  const listed = async (u: U, order: string) =>
    ((await as(u).get(`/api/recces?status=SUBMITTED&page_size=200&order=${order}`)).body.recces as { id: number }[]).map((r) => r.id);

  it("leaves Pending Tasks and the waiting list, says who and why, and comes back when opened again", async () => {
    const id = await recce();
    const before = await waiting(csm);
    expect(before.tasks.map((t) => t.id)).toContain(`recce${id}`);
    expect(await listed(csm, "waiting")).toContain(id);

    const res = await close(csm, id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.closed).toMatchObject({ by: csm.name, reason: "Client Not Interested" });
    expect(res.body.status).toBe("SUBMITTED");

    const after = await waiting(csm);
    expect(after.count).toBe(before.count - 1);
    expect(after.tasks.map((t) => t.id)).not.toContain(`recce${id}`);
    expect(await listed(csm, "waiting")).not.toContain(id);
    expect(await listed(csm, "closed")).toContain(id);
    const row = (await as(admin).get("/api/recces?order=closed&page_size=200")).body.recces.find((r: { id: number }) => r.id === id);
    expect(row).toMatchObject({ may_close: true, closed: { by: csm.name, reason: "Client Not Interested" } });

    const open = await reopen(csm, id);
    expect(open.status).toBe(200);
    expect(open.body.closed).toBeNull();
    expect((await waiting(csm)).count).toBe(before.count);
  });

  it("is for the client's CSM, the backup and the Admin", async () => {
    const id = await recce();
    expect((await close(otherCsm, id)).status).toBe(404);
    expect((await close(paster, id)).status).toBe(403);
    expect((await close(head, id)).status).toBe(403);
    expect((await close(backup, id)).status).toBe(200);
    expect((await reopen(otherCsm, id)).status).toBe(404);
    expect((await reopen(admin, id)).status).toBe(200);
    expect((await close(admin, id, { reason: "Other", note: "Shop is shut" })).body.closed).toMatchObject({ by: admin.name, reason: "Other: Shop is shut" });

    // Any CSM may look at a recce of a client nobody owns, but only the Admin closes it.
    const nobodys = (await prisma.client.create({ data: clientData({ name: uniq("Open Client ") }) })).id;
    const open = await recce({ client_id: nobodys });
    expect((await as(otherCsm).get(`/api/recces/${open}`)).body.may_close).toBe(false);
    expect((await close(otherCsm, open)).status).toBe(403);
    expect((await close(admin, open)).status).toBe(200);
  });

  it("needs one of the four reasons, and a submitted recce with no order", async () => {
    const id = await recce();
    expect((await close(csm, id, {})).status).toBe(400);
    expect((await close(csm, id, { reason: "Too Far" })).status).toBe(400);
    for (const reason of ["Not Required", "Done Elsewhere", "Other"]) {
      expect((await close(csm, id, { reason })).body.closed.reason).toBe(reason);
      await reopen(csm, id);
    }
    expect((await close(admin, await recce({ status: "DRAFT", recce_no: null, submitted_at: null }))).status).toBe(404);

    const { order } = await makeOrder(csm);
    const linked = await recce({ order_id: order.id });
    const no = await close(csm, linked);
    expect(no.status).toBe(409);
    expect(no.body.message).toContain(order.order_no);
    // Twice quickly: the second finds it closed already.
    expect((await Promise.all([close(csm, id), close(csm, id)])).map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it("takes an order only after it is opened again", async () => {
    const id = await recce();
    const { order } = await makeOrder(csm);
    const link = () => as(csm).put(`/api/recces/${id}/order`).send({ order_no: order.order_no });
    await close(csm, id);
    const no = await link();
    expect(no.status).toBe(409);
    expect(no.body.message).toMatch(/Open it again/);
    await reopen(csm, id);
    expect((await link()).body.order.order_no).toBe(order.order_no);
  });
});

describe("bill and voucher number of a fuel fill", () => {
  it("keeps both, needs neither, and shows them to the driver, the office and in the Excel", async () => {
    const driver = await makeUser("DRIVER");
    const admin = await makeUser("ADMIN");
    const vehicle = (await prisma.vehicle.create({ data: { reg_no: uniq("TS09"), type: "Van", usual_driver_id: driver.id } })).id;
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("fuel photo")]).toString("base64");
    const photos = { METER: jpeg, PUMP_ZERO: jpeg, PUMP_FULL: jpeg, BILL: jpeg };
    const send = (odometer_km: number, over: object) =>
      as(driver).post("/api/fuel").send({ vehicle_id: vehicle, filled_on: today(), odometer_km, litres: 20, amount: 2000, photos, ...over });

    expect((await send(1000, {})).status).toBe(201);
    expect((await send(1400, { bill_no: " B-1042 ", voucher_no: "V77" })).status).toBe(201);
    expect((await send(1800, { bill_no: "  ", voucher_no: "" })).status).toBe(201);
    expect((await send(2200, { bill_no: "x".repeat(41) })).status).toBe(400);

    const papers = (fills: { bill_no: string | null; voucher_no: string | null }[]) => fills.map((f) => [f.bill_no, f.voucher_no]);
    const expected = [[null, null], ["B-1042", "V77"], [null, null]];
    expect(papers((await as(driver).get("/api/fuel")).body.fills)).toEqual(expected);
    expect(papers((await as(admin).get(`/api/fuel?month=${today().slice(0, 7)}&vehicle_id=${vehicle}`)).body.fills)).toEqual(expected);

    const res = await as(driver).get(`/api/my/export?month=${today().slice(0, 7)}`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on("data", (c: Buffer) => chunks.push(c));
      r.on("end", () => cb(null, Buffer.concat(chunks)));
    });
    const rows = xlsx.utils.sheet_to_json<Record<string, unknown>>(xlsx.read(res.body as Buffer, { type: "buffer" }).Sheets.Fuel);
    expect(rows[1]).toMatchObject({ "Bill Number": "B-1042", "Voucher Number": "V77" });
  });
});
