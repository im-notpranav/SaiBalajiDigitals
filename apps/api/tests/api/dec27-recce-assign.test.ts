import * as xlsx from "xlsx";
import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq, clientData } from "./helpers";

/**
 * 2026-12-27: Recces given out with a date and the media to measure, corrected, reassigned or
 * cancelled until submitted; templates in the client's name with pick-lists; and the store's place
 * and manager on the installation job.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U;
let csm: U;
let paster: U;
let helper: U;
let client: { id: number; name: string };
const MEDIA = "Recce Test Board";
const day = (n: number) => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  [admin, csm, paster, helper] = await Promise.all([makeUser("ADMIN"), makeUser("CSM"), makeUser("PASTER"), makeUser("HELPER")]);
  client = await prisma.client.create({ data: clientData({ name: uniq("Recce Client "), csm_user_id: csm.id }) });
  await prisma.area.upsert({ where: { name: "Warangal" }, update: { is_active: true }, create: { name: "Warangal", base_branch_id: null } });
  await prisma.media.upsert({ where: { name: MEDIA }, update: { is_active: true }, create: { name: MEDIA } });
});

const row = (over: Record<string, unknown> = {}) => ({
  store_name: uniq("Store "), area_name: "Warangal", address: "Main Road", manager_name: "Ravi", manager_phone: "9876543210",
  paster_id: paster.id, notes: "", due_date: day(2), planned_media: [MEDIA], ...over,
});
const assign = (u: U, rows: unknown[]) => as(u).post("/api/recces/tasks/assign").send({ client_id: client.id, rows });
async function given(over: Record<string, unknown> = {}) {
  const r = row(over);
  const res = await assign(csm, [r]);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { task: r, id: (await prisma.recce.findFirstOrThrow({ where: { store_name: r.store_name } })).id };
}
const download = async (u: U, url: string) => {
  const res = await as(u).get(url).buffer(true).parse((r, done) => {
    const parts: Buffer[] = [];
    r.on("data", (d: Buffer) => parts.push(d));
    r.on("end", () => done(null, Buffer.concat(parts)));
  });
  return { status: res.status, buf: res.body as Buffer };
};
const sheetXml = (buf: Buffer) => {
  const zip = xlsx.CFB.read(buf, { type: "buffer" });
  const at = zip.FullPaths.findIndex((p) => p.endsWith("/xl/worksheets/sheet1.xml"));
  return Buffer.from(zip.FileIndex[at].content as Uint8Array).toString("utf8");
};

describe("templates", () => {
  it("gives the Recce sheet in the client's name with pick-lists, and reads it back", async () => {
    expect((await as(csm).get("/api/recces/tasks-template")).status).toBe(400);
    const { status, buf } = await download(csm, `/api/recces/tasks-template?client_id=${client.id}`);
    expect(status).toBe(200);
    expect(sheetXml(buf).match(/<dataValidation /g)).toHaveLength(5);
    const wb = xlsx.read(buf);
    const ws = wb.Sheets["Recce List"];
    expect(ws.B2.v).toBe(client.name);
    const upload = (b: Buffer) => as(csm).post(`/api/recces/tasks/preview?client_id=${client.id}`).set("Content-Type", "application/octet-stream").send(b);
    // As downloaded it has no store.
    expect((await upload(buf)).status).toBe(400);

    // 46387 is 31/12/2026 as Excel stores it.
    xlsx.utils.sheet_add_aoa(ws, [["Shop 1", "warangal", "Ravi", "9876543210", "Main Road", MEDIA.toLowerCase(), "Unknown board", "", 46387, paster.name, "Front"]], { origin: "C2" });
    xlsx.utils.sheet_add_aoa(ws, [["Shop 2", "Warangal", "", "", "", "", "", "", "someday", "", ""]], { origin: "C3" });
    const res = await upload(xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.rows).toHaveLength(2);
    expect(res.body.rows[0]).toMatchObject({ row: 2, store_name: "Shop 1", area_name: "Warangal", paster_id: paster.id, due_date: "2026-12-31", planned_media: [MEDIA, "Unknown board"] });
    expect(res.body.rows[1]).toMatchObject({ row: 3, store_name: "Shop 2", due_date: "someday", planned_media: [] });
  });

  it("gives the quotation sheet in the client's name and skips its example row", async () => {
    expect((await as(csm).get("/api/quotations/lines-template")).status).toBe(400);
    const { status, buf } = await download(csm, `/api/quotations/lines-template?client_id=${client.id}`);
    expect(status).toBe(200);
    expect(sheetXml(buf).match(/<dataValidation /g)).toHaveLength(2);
    const wb = xlsx.read(buf);
    expect(wb.Sheets.Lines.A3.v).toBe(client.name);
    xlsx.utils.sheet_add_aoa(wb.Sheets.Lines, [["Shop 1", "Warangal", MEDIA, 120, 48, 1, 75]], { origin: "B3" });
    const res = await as(csm).post("/api/quotations/import-lines").set("Content-Type", "application/octet-stream").send(xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.problems).toEqual([]);
    expect(res.body.lines.map((l: { store_name: string }) => l.store_name)).toEqual(["Shop 1"]);
  });

  it("refuses another CSM's client", async () => {
    const other = await makeUser("CSM");
    expect((await as(other).get(`/api/recces/tasks-template?client_id=${client.id}`)).status).toBe(404);
    expect((await as(other).get(`/api/recces/tasks/stores?client_id=${client.id}`)).status).toBe(404);
  });
});

describe("Recces given out", () => {
  it("refuses a past or wrong date and unknown media", async () => {
    const res = await assign(csm, [row({ due_date: day(-1) }), row({ due_date: "2026-02-31" }), row({ planned_media: ["No such board"] })]);
    expect(res.status).toBe(400);
    expect(res.body.problems.map((p: { row: number; field: string }) => [p.row, p.field])).toEqual([[0, "due_date"], [1, "due_date"], [2, "planned_media"]]);
  });

  it("reaches the paster filled in, the client locked, and shows the CSM what was corrected", async () => {
    const { id } = await given();
    const mine = await as(paster).get(`/api/recces/${id}`);
    expect(mine.body).toMatchObject({ client_id: client.id, address: "Main Road", manager_phone: "9876543210", due_date: day(2), planned_media: [MEDIA], assigned_by: csm.name, changes: [] });
    expect(mine.body).toHaveProperty("assigned_by_phone");
    const other = await prisma.client.create({ data: { name: uniq("Other ") } });
    const saved = await as(paster).put(`/api/recces/${id}`).send({ client_id: other.id, manager_phone: "9000000001" });
    expect(saved.status).toBe(200);
    expect(saved.body.client_id).toBe(client.id);
    const list = await as(csm).get("/api/recces").query({ assigned: "1" });
    expect(list.body.recces.find((r: { id: number }) => r.id === id).changes).toEqual([{ field: "manager_phone", label: "Phone", from: "9876543210", to: "9000000001" }]);
  });

  it("is corrected and given to someone else by its CSM only", async () => {
    const { id, task } = await given();
    await as(paster).put(`/api/recces/${id}`).send({ manager_name: "Kiran" });
    expect((await as(await makeUser("CSM")).put(`/api/recces/tasks/${id}`).send(task)).status).toBe(404);
    expect((await as(paster).put(`/api/recces/tasks/${id}`).send(task)).status).toBe(403);
    const res = await as(csm).put(`/api/recces/tasks/${id}`).send({ ...task, manager_name: "Kiran", address: "Ring Road", paster_id: helper.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await as(paster).get(`/api/recces/${id}`)).status).toBe(404);
    const now = await as(helper).get(`/api/recces/${id}`);
    // The paster's correction stays marked; the CSM's own change does not count as one.
    expect(now.body).toMatchObject({ address: "Ring Road", manager_name: "Kiran", changes: [{ field: "manager_name", from: "Ravi", to: "Kiran" }] });
    expect(await prisma.notification.count({ where: { user_id: helper.id, title: "New Recce to do", link: `/field/recce/${id}` } })).toBe(1);
    expect(await prisma.notification.count({ where: { user_id: paster.id, title: "Recce given to someone else" } })).toBe(1);
  });

  it("is cancelled until submitted, not after", async () => {
    const { id } = await given();
    expect((await as(csm).delete(`/api/recces/tasks/${id}`)).status).toBe(200);
    expect(await prisma.recce.findUnique({ where: { id } })).toBeNull();
    expect(await prisma.notification.count({ where: { user_id: paster.id, title: "Recce cancelled" } })).toBe(1);
    const done = await given();
    await prisma.recce.update({ where: { id: done.id }, data: { status: "SUBMITTED", submitted_at: new Date() } });
    expect((await as(csm).delete(`/api/recces/tasks/${done.id}`)).status).toBe(409);
    expect((await as(csm).put(`/api/recces/tasks/${done.id}`).send(done.task)).status).toBe(409);
  });

  it("does not let another office user touch a paster's own draft", async () => {
    const own = await as(paster).post("/api/recces").send({ client_id: client.id, store_name: uniq("Own ") });
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    expect((await as(admin).delete(`/api/recces/tasks/${own.body.id}`)).status).toBe(404);
    const stores = await as(csm).get("/api/recces/tasks/stores").query({ client_id: client.id });
    expect(stores.body.stores.map((s: { store_name: string }) => s.store_name)).not.toContain(own.body.store_name);
  });

  it("offers the client's earlier stores once each, with the newest details", async () => {
    const { task } = await given({ manager_phone: "9111111111" });
    await assign(csm, [row({ store_name: task.store_name, address: "", manager_name: "Newer", manager_phone: "9222222222" })]);
    const res = await as(csm).get("/api/recces/tasks/stores").query({ client_id: client.id });
    expect(res.body.stores.filter((s: { store_name: string }) => s.store_name === task.store_name)).toEqual([
      { store_name: task.store_name, area_name: "Warangal", address: "Main Road", manager_name: "Newer", manager_phone: "9222222222" },
    ]);
  });

  it("lists the paster's Recces by the day they are wanted", async () => {
    const late = await makeUser("PASTER");
    const [b, none, a] = [await given({ paster_id: late.id, due_date: day(5) }), await given({ paster_id: late.id, due_date: null }), await given({ paster_id: late.id, due_date: day(1) })];
    const list = await as(late).get("/api/recces").query({ status: "DRAFT" });
    expect(list.body.recces.map((r: { id: number }) => r.id)).toEqual([a.id, b.id, none.id]);
  });
});

describe("installation job", () => {
  it("shows where the store is and whom to call, from the order's Recce", async () => {
    const { order } = await makeOrder(csm);
    const store = await prisma.orderStore.findFirstOrThrow({ where: { order_id: order.id } });
    await prisma.recce.create({
      data: { created_by: paster.id, status: "SUBMITTED", submitted_at: new Date(), order_id: order.id, store_name: store.store_name, area_name: store.location, address: "12 Ring Road", lat: 17.9, lng: 79.6, manager_name: "Ravi", manager_phone: "9876543210" },
    });
    const today = new Date(day(0));
    await prisma.workJob.create({
      data: { order_id: order.id, start_date: today, end_date: today, members: { create: { user_id: paster.id, slot_role: "PASTER", start_date: today, end_date: today } }, stores: { create: { order_store_id: store.id } } },
    });
    const res = await as(paster).get("/api/my/work-jobs");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const job = res.body.jobs.find((j: { order: { id: number } | null }) => j.order?.id === order.id);
    expect(job.stores[0]).toMatchObject({ id: store.id, address: "12 Ring Road", lat: 17.9, lng: 79.6, manager_name: "Ravi", manager_phone: "9876543210" });
  });
});
