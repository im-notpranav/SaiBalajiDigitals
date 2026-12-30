import { readFileSync } from "node:fs";
import path from "node:path";
import * as xlsx from "xlsx";
import { beforeAll, describe, expect, it } from "vitest";
import { as, makeUser, prisma, uniq, clientData } from "./helpers";
import { loadReportData } from "../../src/services/recce/report-data";
import { purgeRecceMedia } from "../../src/services/recce/job";

/**
 * 2026-12-27: installations on a submitted recce. The CSM picks Pasters or Helpers, they send an
 * after photo for each measurement, and it fills the After box of the PDF and PPT.
 */

const LAND = readFileSync(path.join(__dirname, "fixtures/recce-land.jpg"));
const PORT = readFileSync(path.join(__dirname, "fixtures/recce-port.jpg"));
type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, csm: U, otherCsm: U, head: U, paster: U, helper: U, stranger: U, driver: U;
let clientId: number;
let mediaId: number;
const day = (n: number) => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  [admin, csm, otherCsm, head, paster, helper, stranger, driver] = await Promise.all(
    (["ADMIN", "CSM", "CSM", "OPERATIONS_HEAD", "PASTER", "HELPER", "PASTER", "DRIVER"] as const).map((r) => makeUser(r)),
  );
  clientId = (await prisma.client.create({ data: clientData({ name: uniq("Install Client "), csm_user_id: csm.id }) })).id;
  mediaId = (await prisma.media.create({ data: { name: uniq("Install Board ") } })).id;
  await prisma.area.upsert({ where: { name: "Hanumakonda" }, update: { is_active: true }, create: { name: "Hanumakonda", base_branch_id: null } });
});

const jpeg = (u: U, url: string, data: Buffer) => as(u).put(url).set("Content-Type", "image/jpeg").send(data);
const after = (u: U, id: number, work: number, data = LAND) => jpeg(u, `/api/recces/${id}/works/${work}/after`, data);
const ask = (u: U, id: number, over: Record<string, unknown> = {}) =>
  as(u).put(`/api/recces/${id}/install`).send({ user_ids: [helper.id], due_date: day(3), notes: "Carry a ladder", ...over });
const notes = (u: U, title: string) => prisma.notification.count({ where: { user_id: u.id, title } });

/** A recce by `paster` with two measurements; submitted unless told not to. */
async function recce(submit = true) {
  const made = await as(paster).post("/api/recces").send({ client_id: clientId, store_name: uniq("Store "), area_name: "Hanumakonda", address: "Main Road", lat: 18.01, lng: 79.55, accuracy_m: 8 });
  const id = made.body.id as number;
  for (const slot of ["outside", "inside1", "inside2"]) await jpeg(paster, `/api/recces/${id}/photos/${slot}`, LAND);
  const works: number[] = [];
  for (const placement of ["Front", "Side"]) {
    const w = await as(paster).post(`/api/recces/${id}/works`).send({ media_id: mediaId, placement, width_in: 120, height_in: 36, qty: 1 });
    works.push(w.body.work_id);
    await jpeg(paster, `/api/recces/${id}/photos/work-${w.body.work_id}`, PORT);
  }
  if (submit) expect((await as(paster).post(`/api/recces/${id}/submit`)).status).toBe(200);
  return { id, works };
}
/** Pictures in the PPT, and how many empty After boxes are left in it. */
async function ppt(u: U, id: number) {
  const res = await as(u).get(`/api/recces/${id}/files/pptx`).buffer(true).parse((r, done) => {
    const parts: Buffer[] = [];
    r.on("data", (d: Buffer) => parts.push(d));
    r.on("end", () => done(null, Buffer.concat(parts)));
  });
  expect(res.status).toBe(200);
  const zip = xlsx.CFB.read(res.body as Buffer, { type: "buffer" });
  const slides = zip.FullPaths.flatMap((p, i) => (/\/ppt\/slides\/slide\d+\.xml$/.test(p) ? [Buffer.from(zip.FileIndex[i].content as Uint8Array).toString("utf8")] : []));
  return { pics: slides.join("").match(/<p:pic>/g)?.length ?? 0, empty: slides.join("").match(/type="pic"/g)?.length ?? 0 };
}

describe("asking for an installation", () => {
  it("only on a submitted recce, by its CSM or the Admin, for active Pasters and Helpers", async () => {
    const draft = await recce(false);
    expect((await ask(admin, draft.id)).status).toBe(409);
    const { id } = await recce();
    expect((await ask(otherCsm, id)).status).toBe(404);
    expect((await ask(paster, id)).status).toBe(403);
    expect((await ask(head, id)).status).toBe(403);
    expect((await ask(csm, id, { user_ids: [] })).status).toBe(400);
    expect((await ask(csm, id, { user_ids: [driver.id] })).status).toBe(400);
    expect((await ask(csm, id, { due_date: day(-1) })).status).toBe(400);
    expect((await as(helper).get(`/api/recces/${id}`)).status).toBe(404);

    const res = await ask(csm, id);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.install).toMatchObject({ due_date: day(3), notes: "Carry a ladder", finished_at: null, people: [{ id: helper.id }], requested_by: { id: csm.id } });
    expect(await prisma.notification.count({ where: { user_id: helper.id, title: "New installation to do", link: `installs/${id}` } })).toBe(1);
    // It opens for the helper, but is not one of their own recces.
    expect((await as(helper).get(`/api/recces/${id}`)).status).toBe(200);
    expect((await as(helper).get("/api/recces")).body.recces.some((r: { id: number }) => r.id === id)).toBe(false);
    expect((await as(csm).get("/api/recces/install-people")).body.map((p: { id: number }) => p.id)).toEqual(expect.arrayContaining([paster.id, helper.id]));
  });

  it("lists it for its people and its office only", async () => {
    const { id } = await recce();
    const waiting = async () => (await as(csm).get("/api/recces?install=none&page_size=200")).body.recces.some((r: { id: number }) => r.id === id);
    expect(await waiting()).toBe(true);
    await ask(csm, id);
    expect(await waiting()).toBe(false);
    const has = async (u: U) => (await as(u).get("/api/recces/installs?page_size=100")).body.installs.some((i: { id: number }) => i.id === id);
    expect(await Promise.all([admin, csm, head, helper, otherCsm, paster, stranger].map(has))).toEqual([true, true, true, true, false, false, false]);
  });

  it("is given to someone else, and cancelled until a photo is in", async () => {
    const { id, works } = await recce();
    await ask(csm, id);
    const before = await notes(helper, "Installation given to someone else");
    expect((await ask(csm, id, { user_ids: [paster.id] })).status).toBe(200);
    expect(await notes(helper, "Installation given to someone else")).toBe(before + 1);
    expect((await after(helper, id, works[0])).status).toBe(404);
    expect((await as(csm).delete(`/api/recces/${id}/install`)).body.install).toBeNull();
    expect(await notes(paster, "Installation cancelled")).toBe(1);

    await ask(csm, id);
    expect((await after(helper, id, works[0])).status).toBe(200);
    expect((await as(csm).delete(`/api/recces/${id}/install`)).status).toBe(409);
  });
});

describe("after photos", () => {
  it("fill the report, finish the installation, and can be sent back", async () => {
    const { id, works } = await recce();
    await ask(csm, id);
    const start = await ppt(csm, id);
    expect(start.empty).toBe(2);

    expect((await after(stranger, id, works[0])).status).toBe(404);
    // The recce's own paster is not on this installation.
    expect((await after(paster, id, works[0])).status).toBe(404);
    expect((await after(helper, id, works[0], Buffer.from("not a photo"))).status).toBe(400);
    const other = await recce();
    expect((await after(helper, id, other.works[0])).status).toBe(404);

    const one = await after(helper, id, works[0]);
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(one.body.works[0]).toMatchObject({ after: { width: 160, height: 100 }, after_by: helper.name, redo_reason: null });
    expect(one.body.install.finished_at).toBeNull();
    // The PPT made before the photo came in is not given again; the helper may download it.
    expect(await ppt(helper, id)).toEqual({ pics: start.pics + 1, empty: 1 });

    const two = await after(helper, id, works[1], PORT);
    expect(two.body.install.finished_at).toBeTruthy();
    expect(await prisma.notification.count({ where: { user_id: csm.id, title: "Installation finished", link: { contains: `installs/${id}` } } })).toBe(1);
    expect((await after(helper, id, works[1])).status).toBe(409);
    expect((await ask(csm, id)).status).toBe(409);
    expect((await as(csm).get("/api/recces/installs?state=done&page_size=100")).body.installs.find((i: { id: number }) => i.id === id)).toMatchObject({ works: 2, done: 2 });

    const redo = (u: U, reason: string) => as(u).post(`/api/recces/${id}/works/${works[1]}/redo`).send({ reason });
    expect((await redo(helper, "Board is tilted")).status).toBe(403);
    expect((await redo(csm, "")).status).toBe(400);
    const back = await redo(csm, "Board is tilted");
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.works[1]).toMatchObject({ after_at: null, redo_reason: "Board is tilted" });
    expect(back.body.works[1].after).toBeTruthy();
    expect(back.body.install.finished_at).toBeNull();
    expect((await redo(csm, "Board is tilted")).status).toBe(409);
    expect(await notes(helper, "Installation photo sent back")).toBe(1);
    // A photo sent back is not in the report.
    expect((await loadReportData(id)).works.map((w) => !!w.after)).toEqual([true, false]);

    const again = await after(helper, id, works[1]);
    expect(again.body.works[1].redo_reason).toBeNull();
    expect(again.body.install.finished_at).toBeTruthy();
    expect((await ppt(csm, id)).empty).toBe(0);
    const pdf = await as(csm).get(`/api/recces/${id}/files/pdf`);
    expect(pdf.status).toBe(200);
  });

  it("finishes once when the last two photos arrive together", async () => {
    const { id, works } = await recce();
    await ask(csm, id, { user_ids: [helper.id, stranger.id] });
    const res = await Promise.all([after(helper, id, works[0]), after(stranger, id, works[1])]);
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    expect((await prisma.recceInstall.findUniqueOrThrow({ where: { recce_id: id } })).finished_at).toBeTruthy();
    expect(await prisma.notification.count({ where: { user_id: csm.id, title: "Installation finished", link: { contains: `installs/${id}` } } })).toBe(1);
  });

  it("go with the recce's photos after 60 days, when no new installation can be asked for", async () => {
    const { id, works } = await recce();
    const late = await recce();
    await ask(csm, id);
    await after(helper, id, works[0]);
    await prisma.recce.updateMany({ where: { id: { in: [id, late.id] } }, data: { submitted_at: new Date(Date.now() - 61 * 86_400_000) } });
    await purgeRecceMedia();
    const r = (await as(csm).get(`/api/recces/${id}`)).body;
    expect(r.works[0].after).toBeNull();
    expect(r.works[0].after_at).toBeTruthy();
    expect((await ask(csm, late.id)).status).toBe(409);
    // One already asked for can still be finished.
    expect((await after(helper, id, works[1])).body.install.finished_at).toBeTruthy();
  });
});
