import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import * as xlsx from "xlsx";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import app from "../../src/app";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";
import { KEEP_DAYS, purgeRecceMedia, recceQueueIdle } from "../../src/services/recce/job";
import { monthReport, previousIstMonth, sendMonthlyRecces } from "../../src/services/recce/monthly";
import * as email from "../../src/services/email.service";
import { loadReportData } from "../../src/services/recce/report-data";
import { jpegSize, missingForSubmit, reportBaseName, sftOf } from "../../src/utils/recce";

/**
 * Recce module (owner, 2026-12-12): pasters fill in and submit recces; the server makes the PDF
 * and PPT, then deletes the photos. The Admin and the client's CSM read, link and export.
 */

const LAND = readFileSync(path.join(__dirname, "fixtures/recce-land.jpg"));
const PORT = readFileSync(path.join(__dirname, "fixtures/recce-port.jpg"));

type U = Awaited<ReturnType<typeof makeUser>>;
let paster: U;
let otherPaster: U;
let admin: U;
let csm: U;
let otherCsm: U;
let head: U;
let clientId: number;
let mediaId: number;

beforeAll(async () => {
  [paster, otherPaster, admin, csm, otherCsm, head] = await Promise.all([
    makeUser("PASTER"),
    makeUser("PASTER"),
    makeUser("ADMIN"),
    makeUser("CSM"),
    makeUser("CSM"),
    makeUser("OPERATIONS_HEAD"),
  ]);
  const client = await prisma.client.create({ data: { name: uniq("Oppo Mobiles "), short_name: "OPPO", csm_user_id: csm.id } });
  clientId = client.id;
  mediaId = (await prisma.media.create({ data: { name: uniq("Glow Sign Board ") } })).id;
  await prisma.area.upsert({ where: { name: "Hanumakonda" }, update: { is_active: true }, create: { name: "Hanumakonda", locality: "NON_LOCAL" } });
});

const binary = (res: NodeJS.ReadableStream, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on("data", (c: Buffer) => chunks.push(c));
  res.on("end", () => cb(null, Buffer.concat(chunks)));
};

const upload = (u: U, id: number, slot: string, data: Buffer) =>
  as(u).put(`/api/recces/${id}/photos/${slot}`).set("Content-Type", "image/jpeg").send(data);

/** A complete draft by `u`, ready to submit. */
async function readyDraft(u: U = paster, area = "Hanumakonda") {
  const res = await as(u)
    .post("/api/recces")
    .send({ client_id: clientId, store_name: "Celekt Mobiles", area_name: area, address: "Main Road", lat: 18.01, lng: 79.55, accuracy_m: 8 });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const id = res.body.id as number;
  for (const [slot, data] of [["outside", LAND], ["inside1", PORT], ["inside2", LAND]] as const) {
    expect((await upload(u, id, slot, data)).status).toBe(200);
  }
  const w = await as(u).post(`/api/recces/${id}/works`).send({ media_id: mediaId, placement: "Main fascia", width_in: 120, height_in: 36, qty: 1 });
  expect(w.status, JSON.stringify(w.body)).toBe(201);
  expect((await upload(u, id, `work-${w.body.work_id}`, PORT)).status).toBe(200);
  return id;
}

describe("recce rules", () => {
  it("reads JPEG sizes, SFT and file names", () => {
    expect(jpegSize(LAND)).toEqual({ width: 160, height: 100 });
    expect(jpegSize(PORT)).toEqual({ width: 100, height: 160 });
    expect(jpegSize(Buffer.from("not a jpeg at all"))).toBeNull();
    expect(sftOf(120, 36, 1)).toBe(30);
    expect(sftOf(60, 36, 2)).toBe(30);
    expect(
      reportBaseName({ recce_no: "RCE260042", client_name: "Oppo Mobiles India", store_name: "Celekt Mobiles", area_name: "Hanumakonda", submitted_at: new Date("2026-12-12T06:12:00Z") }, "OPPO"),
    ).toBe("RCE260042 Celekt Mobiles Hanumakonda");
    expect(reportBaseName({ recce_no: "RCE260001", client_name: "big bazaar", store_name: "A/B: C", area_name: "X", submitted_at: new Date("2026-12-12T06:12:00Z") })).toBe(
      "RCE260001 AB C X",
    );
  });

  it("uses only report pictures and fonts that are in git, so the server has them too", () => {
    // 2026-12-14: the map button used an icon that was only on one PC, and every PDF/PPT failed
    // on the server with a 500.
    const root = path.resolve(__dirname, "../../../..");
    let tracked: string;
    try {
      tracked = execSync("git ls-files apps/api/assets/recce", { cwd: root, encoding: "utf8" });
    } catch {
      return; // no git here (a copied build): nothing to compare
    }
    // The quotation PDF draws from the same folder (its letterhead outlines too).
    const src = ["recce/deck.ts", "recce/pdf.ts", "recce/pptx.ts", "quotation/pdf.ts"].map((n) => readFileSync(path.join(root, "apps/api/src/services", n), "utf8")).join("\n");
    const used = [...src.matchAll(/asset\("([^"]+)"\)/g)].map((m) => m[1]);
    used.push(...["instagram", "x", "linkedin", "youtube", "facebook"].map((k) => `social_${k}.png`));
    expect(used.length).toBeGreaterThan(4);
    for (const name of used) expect(tracked, `${name} is not in git`).toContain(`apps/api/assets/recce/${name}`);
  });

  it("lists what is missing before submit", () => {
    expect(missingForSubmit({ client_id: null, store_name: "", area_name: "", lat: null, shots: [], works: [] })).toHaveLength(8);
    expect(
      missingForSubmit({
        client_id: 1, store_name: "S", area_name: "A", lat: 1,
        shots: [{ kind: "OUTSIDE", work_id: null }, { kind: "INSIDE1", work_id: null }, { kind: "INSIDE2", work_id: null }],
        works: [{ id: 5 }],
      }),
    ).toEqual(["Add the photo for work 1."]);
  });
});

describe("paster draft, review and submit", () => {
  it("refuses an incomplete draft and a file that is not a JPEG", async () => {
    const res = await as(paster).post("/api/recces").send({ store_name: "Only a name" });
    expect(res.status).toBe(201);
    expect(res.body.can_edit).toBe(true);
    expect(res.body.missing.length).toBeGreaterThan(3);
    const sub = await as(paster).post(`/api/recces/${res.body.id}/submit`);
    expect(sub.status).toBe(400);
    expect(sub.body.missing).toContain("Pick the client.");
    const bad = await upload(paster, res.body.id, "outside", Buffer.from("%PDF-1.4 this is not a photo"));
    expect(bad.status).toBe(400);
  });

  it("only pasters and helpers create recces, and only the owner edits a draft", async () => {
    expect((await as(csm).post("/api/recces").send({})).status).toBe(403);
    expect((await as(admin).post("/api/recces").send({})).status).toBe(403);
    // A Helper works exactly as a Paster, recces included (owner, 2026-12-20); a Driver does not.
    const helper = await makeUser("HELPER");
    const helped = await as(helper).post("/api/recces").send({});
    expect(helped.status).toBe(201);
    expect((await as(helper).get("/api/recces")).body.recces?.some?.((r: { id: number }) => r.id === helped.body.id) ?? true).toBe(true);
    expect((await as(paster).get(`/api/recces/${helped.body.id}`)).status).toBe(404);
    const driverUser = await makeUser("DRIVER");
    expect((await as(driverUser).get("/api/recces")).status).toBe(403);
    const mine = await as(paster).post("/api/recces").send({});
    expect((await as(otherPaster).put(`/api/recces/${mine.body.id}`).send({ store_name: "x" })).status).toBe(404);
    expect((await as(otherPaster).get(`/api/recces/${mine.body.id}`)).status).toBe(404);
  });

  it("edits every part on review, replaces photos and renumbers works", async () => {
    const id = await readyDraft();
    const w2 = await as(paster).post(`/api/recces/${id}/works`).send({ media_id: mediaId, width_in: 18, height_in: 18, qty: 2 });
    expect(w2.body.recce.works.map((w: { seq: number }) => w.seq)).toEqual([1, 2]);
    const first = w2.body.recce.works[0].id;
    const upd = await as(paster).put(`/api/recces/${id}/works/${first}`).send({ width_in: 60, qty: 2 });
    expect(upd.body.works[0].sft).toBe(30);
    const before = upd.body.photos.outside.id;
    const again = await upload(paster, id, "outside", PORT);
    expect(again.body.photos.outside.id).not.toBe(before);
    expect(again.body.photos.outside).toMatchObject({ width: 100, height: 160 });
    expect(await prisma.recceShot.count({ where: { recce_id: id, kind: "OUTSIDE" } })).toBe(1);
    const del = await as(paster).delete(`/api/recces/${id}/works/${first}`);
    expect(del.body.works).toHaveLength(1);
    expect(del.body.works[0].seq).toBe(1);
    // the work just left has no photo, so submit says so
    expect(del.body.missing).toEqual(["Add the photo for work 1."]);
    // Sizes take at most two decimal places (owner, 2026-12-13).
    const three = await as(paster).post(`/api/recces/${id}/works`).send({ media_id: mediaId, width_in: 12.345, height_in: 10, qty: 1 });
    expect(three.status).toBe(400);
    const two = await as(paster).post(`/api/recces/${id}/works`).send({ media_id: mediaId, width_in: 12.35, height_in: 10.1, qty: 1 });
    expect(two.status, JSON.stringify(two.body)).toBe(201);
  });

  it("submits and locks; the PDF and PPT are made on tap and kept 60 days", async () => {
    const id = await readyDraft();
    const sub = await as(paster).post(`/api/recces/${id}/submit`);
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    expect(sub.body.recce_no).toMatch(/^RCE\d{6}$/);
    expect(sub.body.can_edit).toBe(false);
    expect(sub.body.can_make).toBe(true);
    const keep = new Date(sub.body.clears_at).getTime() - new Date(sub.body.submitted_at).getTime();
    expect(keep).toBe(KEEP_DAYS * 86_400_000);
    await recceQueueIdle();
    // Nothing is made at submit (no hidden address set).
    expect(await prisma.recceFile.count({ where: { recce_id: id } })).toBe(0);

    const pdf = await as(paster).get(`/api/recces/${id}/files/pdf`).buffer(true).parse(binary);
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toContain("application/pdf");
    expect(pdf.headers["content-disposition"]).toContain(`${sub.body.recce_no} Celekt Mobiles Hanumakonda`);
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe("%PDF-");
    const ppt = await as(csm).get(`/api/recces/${id}/files/pptx`).buffer(true).parse(binary);
    expect(ppt.status).toBe(200);
    expect((ppt.body as Buffer).subarray(0, 2).toString()).toBe("PK");
    expect((await prisma.recceFile.findMany({ where: { recce_id: id } })).map((f) => f.kind).sort()).toEqual(["PDF", "PPTX"]);
    // The photos stay for 60 days, so the files can be made again.
    expect(await prisma.recceShot.count({ where: { recce_id: id } })).toBe(4);

    expect((await as(paster).put(`/api/recces/${id}`).send({ store_name: "Changed" })).status).toBe(409);
    expect((await upload(paster, id, "outside", LAND)).status).toBe(409);
    expect((await as(paster).post(`/api/recces/${id}/submit`)).status).toBe(409);
    expect((await as(paster).delete(`/api/recces/${id}`)).status).toBe(409);
  });

  it("midnight clears the made files; the photos stay until 60 days after submit", async () => {
    const id = await readyDraft();
    await as(paster).post(`/api/recces/${id}/submit`);
    await as(paster).get(`/api/recces/${id}/files/pdf`);
    const draft = await readyDraft();
    // The next night: the made PDF goes, the photos stay and it can be made again.
    await purgeRecceMedia(new Date(Date.now() + 86_400_000));
    expect(await prisma.recceFile.count({ where: { recce_id: id } })).toBe(0);
    expect(await prisma.recceShot.count({ where: { recce_id: { in: [id, draft] } } })).toBe(8);
    expect((await as(paster).get(`/api/recces/${id}`)).body.can_make).toBe(true);
    await as(paster).get(`/api/recces/${id}/files/pdf`);
    // 61 days on: the photos are gone too.
    const out = await purgeRecceMedia(new Date(Date.now() + 61 * 86_400_000));
    expect(out.photos).toBeGreaterThanOrEqual(8);
    expect(await prisma.recceShot.count({ where: { recce_id: { in: [id, draft] } } })).toBe(0);
    expect(await prisma.recceFile.count({ where: { recce_id: id } })).toBe(0);
    const r = await as(paster).get(`/api/recces/${id}`);
    expect(r.body.can_make).toBe(false);
    expect(r.body.purged_at).toBeTruthy();
    expect(r.body.works).toHaveLength(1);
    const gone = await as(paster).get(`/api/recces/${id}/files/pdf`);
    expect(gone.status).toBe(410);
    expect(gone.body.message).toMatch(/cleared 60 days after/);
    // The unfinished draft keeps its details but needs its photos again.
    const d = await as(paster).get(`/api/recces/${draft}`);
    expect(d.body.missing).toContain("Add the outside photo.");
  });

  it("numbers recces one after another", async () => {
    const a = await readyDraft();
    const b = await readyDraft();
    const ra = await as(paster).post(`/api/recces/${a}/submit`);
    const rb = await as(paster).post(`/api/recces/${b}/submit`);
    await recceQueueIdle();
    expect(Number(rb.body.recce_no.slice(5))).toBe(Number(ra.body.recce_no.slice(5)) + 1);
  });
});

describe("office: who sees, link, export, settings", () => {
  let id: number;
  beforeAll(async () => {
    id = await readyDraft();
    await as(paster).post(`/api/recces/${id}/submit`);
    await recceQueueIdle();
  });

  it("the client's CSM and the admin see it; another CSM and drafts stay hidden", async () => {
    expect((await as(csm).get(`/api/recces/${id}`)).status).toBe(200);
    expect((await as(admin).get(`/api/recces/${id}`)).status).toBe(200);
    expect((await as(head).get(`/api/recces/${id}`)).status).toBe(200);
    expect((await as(otherCsm).get(`/api/recces/${id}`)).status).toBe(404);
    const list = await as(csm).get("/api/recces");
    expect(list.body.recces.every((r: { status: string }) => r.status !== "DRAFT")).toBe(true);
    expect(list.body.recces.some((r: { id: number }) => r.id === id)).toBe(true);
  });

  it("a new area typed by the paster needs the Admin's approval before an order is linked", async () => {
    const area = uniq("New Colony ");
    const nid = await readyDraft(paster, area);
    await as(paster).post(`/api/recces/${nid}/submit`);
    expect((await as(admin).get(`/api/recces/${nid}`)).body.area_is_new).toBe(true);
    const { order } = await makeOrder(csm);
    const res = await as(csm).put(`/api/recces/${nid}/order`).send({ order_no: order.order_no });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/sent to the Admin for approval/);
    expect(await prisma.masterNameRequest.count({ where: { kind: "LOCATION", name: area, status: "PENDING" } })).toBe(1);
    // asking again does not file a second request
    await as(csm).put(`/api/recces/${nid}/order`).send({ order_no: order.order_no });
    expect(await prisma.masterNameRequest.count({ where: { kind: "LOCATION", name: area } })).toBe(1);
    await prisma.area.create({ data: { name: area, locality: "NON_LOCAL" } });
    expect((await as(csm).put(`/api/recces/${nid}/order`).send({ order_no: order.order_no })).status).toBe(200);
  });

  it("links to an order, and the CSM only to orders they may open", async () => {
    const { order } = await makeOrder(csm);
    const res = await as(csm).put(`/api/recces/${id}/order`).send({ order_no: order.order_no });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.order.order_no).toBe(order.order_no);
    expect((await as(admin).put(`/api/recces/${id}/order`).send({ order_no: "NOPE-1" })).status).toBe(404);
    const un = await as(admin).put(`/api/recces/${id}/order`).send({ order_no: null });
    expect(un.body.order).toBeNull();
    expect((await as(paster).put(`/api/recces/${id}/order`).send({ order_no: order.order_no })).status).toBe(403);
  });

  it("shares the PPT as a signed link that downloads without signing in", async () => {
    const res = await as(paster).post(`/api/recces/${id}/share-link/pptx`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const token = String(res.body.url).split("/api/recce-share/")[1];
    expect(token).toMatch(/^[0-9a-z]+-p-[0-9a-z]+-[A-Za-z0-9_-]{22}$/);
    const file = await request(app).get(`/api/recce-share/${token}`).buffer(true).parse(binary);
    expect(file.status).toBe(200);
    expect(file.headers["content-type"]).toContain("presentationml");
    expect((file.body as Buffer).subarray(0, 2).toString()).toBe("PK");
    // A changed letter, or another Recce's number, opens nothing.
    const forged = token.replace(/^[0-9a-z]+/, (n) => (parseInt(n, 36) + 1).toString(36));
    expect((await request(app).get(`/api/recce-share/${forged}`)).status).toBe(404);
    expect((await request(app).get("/api/recce-share/nonsense")).status).toBe(404);
    expect((await as(otherCsm).post(`/api/recces/${id}/share-link/pptx`)).status).toBe(404);
  });

  it("exports the picked recces as one PDF and as Excel", async () => {
    const pdf = await as(admin).post("/api/recces/export/pdf").send({ ids: [id] });
    expect(pdf.status, JSON.stringify(pdf.body)).toBe(200);
    expect(pdf.headers["content-disposition"]).toMatch(/Recce-Export_1-recce_\d{2}-\d{2}-\d{4}\.pdf/);
    const xl = await as(csm).post("/api/recces/export/xlsx").send({ ids: [id] });
    expect(xl.status).toBe(200);
    expect(xl.headers["content-type"]).toContain("spreadsheetml");
    // The order upload template's 13 columns first, one row per measurement (owner, 2026-12-13).
    const book = await as(csm).post("/api/recces/export/xlsx").send({ ids: [id] }).buffer(true).parse(binary);
    const sheet = xlsx.read(book.body as Buffer, { type: "buffer" });
    const rows = xlsx.utils.sheet_to_json<unknown[]>(sheet.Sheets[sheet.SheetNames[0]], { header: 1 });
    expect((rows[0] as string[]).slice(0, 14)).toEqual([
      "S.No", "Date", "Client Name", "Location", "Store Name", "Order No", "Media",
      "Size (W) Inches", "Size (H) Inches", "Qty", "Total SFT", "Rate", "Amount", "Placement / Remark",
    ]);
    expect(rows[1]).toEqual(expect.arrayContaining([1, "Celekt Mobiles"]));
    expect(String((rows[1] as unknown[])[1])).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    // One combined PPT, like the PDF.
    const ppt = await as(admin).post("/api/recces/export/pptx").send({ ids: [id] }).buffer(true).parse(binary);
    expect(ppt.status).toBe(200);
    expect(ppt.headers["content-disposition"]).toMatch(/Recce-Export_1-recce_\d{2}-\d{2}-\d{4}\.pptx/);
    expect((ppt.body as Buffer).subarray(0, 2).toString()).toBe("PK");
    expect((await as(paster).post("/api/recces/export/pptx").send({ ids: [id] })).status).toBe(403);
    // The Measurement No follows the remark: RCE260042-01 (owner, 2026-12-14).
    expect((rows[0] as string[])[14]).toBe("Measurement No");
    expect(String((rows[1] as unknown[])[14])).toMatch(/^RCE\d{6}-01$/);
    expect((await as(otherCsm).post("/api/recces/export/pdf").send({ ids: [id] })).status).toBe(404);
    expect((await as(admin).post("/api/recces/export/pdf").send({ ids: [] })).status).toBe(400);
  });

  it("keeps the hidden copy address admin-only", async () => {
    expect((await as(paster).get("/api/recces/settings")).status).toBe(403);
    expect((await as(csm).get("/api/recces/settings")).status).toBe(403);
    expect((await as(admin).put("/api/recces/settings").send({ copy_email: "not-an-email" })).status).toBe(400);
    expect((await as(admin).put("/api/recces/settings").send({ copy_email: "copy@example.com" })).body.copy_email).toBe("copy@example.com");
    expect((await as(admin).get("/api/recces/settings")).body.copy_email).toBe("copy@example.com");
    await as(admin).put("/api/recces/settings").send({ copy_email: "" });
  });

  it("lets the admin set the contact details on the reports' last page", async () => {
    const start = (await as(admin).get("/api/recces/settings")).body;
    expect(start.contacts.company).toBeTruthy();
    const contacts = { company: "Sai Balaji Digitals Pvt Ltd", phone: "+91 90000 00000", email: "hello@example.com", website: "example.com", address: "Hanumakonda" };
    expect((await as(csm).put("/api/recces/settings").send({ contacts })).status).toBe(403);
    expect((await as(admin).put("/api/recces/settings").send({ contacts: { ...contacts, email: "bad" } })).status).toBe(400);
    expect((await as(admin).put("/api/recces/settings").send({ contacts: { ...contacts, company: "" } })).status).toBe(400);
    const ok = await as(admin).put("/api/recces/settings").send({ contacts });
    expect(ok.status).toBe(200);
    expect(ok.body.contacts).toEqual(contacts);
    // The copy address is left as it was.
    expect(ok.body.copy_email).toBe(start.copy_email);
    // The PPT is made with them.
    const ppt = await as(admin).get(`/api/recces/${id}/files/pptx`).buffer(true).parse(binary);
    expect(ppt.status).toBe(200);
    await as(admin).put("/api/recces/settings").send({ contacts: start.contacts });
  });

  it("lets the admin set the social links shown as icons on the last page", async () => {
    const start = (await as(admin).get("/api/recces/settings")).body;
    // Defaults are the company website's own links.
    expect(start.social.instagram).toMatch(/^https:\/\/www\.instagram\.com\//);
    const social = { instagram: "instagram.com/sbd", x: "", linkedin: "http://linkedin.com/company/sbd", youtube: "https://youtube.com/@sbd", facebook: "" };
    expect((await as(csm).put("/api/recces/settings").send({ social })).status).toBe(403);
    expect((await as(admin).put("/api/recces/settings").send({ social: { ...social, x: "not a link" } })).status).toBe(400);
    expect((await as(admin).put("/api/recces/settings").send({ social: { ...social, x: "javascript:alert(1)" } })).status).toBe(400);
    const ok = await as(admin).put("/api/recces/settings").send({ social });
    expect(ok.status).toBe(200);
    // Bare and http:// links are saved as https://; empty ones stay empty (no icon).
    expect(ok.body.social).toEqual({ instagram: "https://instagram.com/sbd", x: "", linkedin: "https://linkedin.com/company/sbd", youtube: "https://youtube.com/@sbd", facebook: "" });
    expect(ok.body.contacts).toEqual(start.contacts);
    const pdf = await as(admin).get(`/api/recces/${id}/files/pdf`).buffer(true).parse(binary);
    expect(pdf.status).toBe(200);
    expect(pdf.body.toString("latin1")).toContain("https://instagram.com/sbd");
    await as(admin).put("/api/recces/settings").send({ social: start.social });
  });

  it("puts the Admin picked in Settings in the CSM's place for a client with no CSM", async () => {
    const start = (await as(admin).get("/api/recces/settings")).body;
    expect(start.house_admin_id).toBe(0);
    expect(start.admins.some((a: { id: number }) => a.id === admin.id)).toBe(true);
    expect((await as(csm).put("/api/recces/settings").send({ house_admin_id: admin.id })).status).toBe(403);
    // Only an active Admin may be picked.
    expect((await as(admin).put("/api/recces/settings").send({ house_admin_id: csm.id })).status).toBe(400);
    expect((await as(admin).put("/api/recces/settings").send({ house_admin_id: "x" })).status).toBe(400);
    const ok = await as(admin).put("/api/recces/settings").send({ house_admin_id: admin.id });
    expect(ok.status).toBe(200);
    expect(ok.body.house_admin_id).toBe(admin.id);
    const me = await prisma.user.findUniqueOrThrow({ where: { id: admin.id }, select: { name: true } });
    // The client's own CSM still wins.
    expect((await loadReportData(id)).csm?.name).not.toBe(me.name);
    // A client with no CSM of its own (CSM "Sai Balaji Digitals") gets the picked Admin.
    await prisma.client.update({ where: { id: clientId }, data: { csm_user_id: null } });
    try {
      expect((await loadReportData(id)).csm?.name).toBe(me.name);
      await as(admin).put("/api/recces/settings").send({ house_admin_id: 0 });
      expect((await loadReportData(id)).csm).toBeNull();
    } finally {
      await prisma.client.update({ where: { id: clientId }, data: { csm_user_id: csm.id } });
      await as(admin).put("/api/recces/settings").send({ house_admin_id: 0 });
    }
  });

  it("the Operations Head changes nothing", async () => {
    expect((await as(head).put(`/api/recces/${id}/order`).send({ order_no: null })).status).toBe(403);
    expect((await as(head).delete(`/api/recces/${id}`)).status).toBe(403);
  });

  it("the admin may delete a submitted recce with its files", async () => {
    const del = await as(admin).delete(`/api/recces/${id}`);
    expect(del.status).toBe(200);
    expect(await prisma.recceFile.count({ where: { recce_id: id } })).toBe(0);
  });
});

describe("recce address from location", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.GOOGLE_MAPS_API_KEY;
  });

  it("is off without a Google key, and only for pasters", async () => {
    const off = await as(paster).get("/api/recces/address?lat=17.98&lng=79.53");
    expect(off.status).toBe(503);
    expect((await as(admin).get("/api/recces/address?lat=17.98&lng=79.53")).status).toBe(403);
    expect((await as(paster).get("/api/recces/address?lat=200&lng=79.53")).status).toBe(400);
  });

  it("fills the address and area from Google, skipping plus codes", async () => {
    process.env.GOOGLE_MAPS_API_KEY = "test-key";
    const google = vi.fn(async (url: URL | string) => {
      expect(String(url)).toContain("latlng=17.9812%2C79.5301");
      return new Response(
        JSON.stringify({
          status: "OK",
          results: [
            { formatted_address: "XW9J+H2 Hanumakonda", types: ["plus_code"], address_components: [] },
            {
              formatted_address: "12-3-45, Main Rd, Hanumakonda, Telangana 506001, India",
              types: ["street_address"],
              address_components: [
                { long_name: "Main Rd", types: ["route"] },
                { long_name: "Hanumakonda", types: ["locality", "political"] },
              ],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", google);
    const res = await as(paster).get("/api/recces/address?lat=17.9812&lng=79.5301");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      address: "12-3-45, Main Rd, Hanumakonda, Telangana 506001, India",
      area: "Hanumakonda",
    });
    // The same spot again comes from the cache.
    await as(paster).get("/api/recces/address?lat=17.9812&lng=79.5301");
    expect(google).toHaveBeenCalledTimes(1);
  });

  it("answers 502 when Google refuses the key", async () => {
    process.env.GOOGLE_MAPS_API_KEY = "bad-key";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ status: "REQUEST_DENIED", error_message: "bad key" }), { status: 200 })),
    );
    const res = await as(paster).get("/api/recces/address?lat=18.5&lng=79.1");
    expect(res.status).toBe(502);
  });
});

describe("recce address typed with Google's suggestions", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.GOOGLE_MAPS_API_KEY;
  });
  const session = "test-session-1234";

  it("is off without a Google key, only for pasters, and needs 3 letters", async () => {
    expect((await as(paster).get(`/api/recces/places?q=Hanuma&session=${session}`)).status).toBe(503);
    expect((await as(admin).get(`/api/recces/places?q=Hanuma&session=${session}`)).status).toBe(403);
    expect((await as(paster).get(`/api/recces/places?q=Ha&session=${session}`)).status).toBe(400);
  });

  it("suggests addresses and gives the picked one's address, area and map point", async () => {
    process.env.GOOGLE_MAPS_API_KEY = "test-key";
    const google = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("places:autocomplete")) {
        const body = JSON.parse(String(init?.body));
        expect(body).toMatchObject({ input: "Celekt", sessionToken: session, includedRegionCodes: ["in"] });
        return new Response(JSON.stringify({
          suggestions: [{ placePrediction: { placeId: "ChIJabc123xyz", structuredFormat: { mainText: { text: "Celekt Mobiles" }, secondaryText: { text: "Hanumakonda, Telangana" } } } }],
        }));
      }
      expect(u).toContain("/places/ChIJabc123xyz?sessionToken=test-session-1234");
      expect((init?.headers as Record<string, string>)["X-Goog-FieldMask"]).toBe("formattedAddress,location,addressComponents");
      return new Response(JSON.stringify({
        formattedAddress: "Main Rd, Nakkalagutta, Hanumakonda, Telangana 506001, India",
        location: { latitude: 18.0113, longitude: 79.5582 },
        // Google leaves "types" out of some parts (seen live, 2026-12-21).
        addressComponents: [{ longText: "Beside SBI" }, { longText: "Nakkalagutta", types: ["sublocality_level_1", "sublocality"] }],
      }));
    });
    vi.stubGlobal("fetch", google);
    const found = await as(paster).get(`/api/recces/places?q=Celekt&session=${session}`);
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(found.body.places).toEqual([{ id: "ChIJabc123xyz", main: "Celekt Mobiles", secondary: "Hanumakonda, Telangana" }]);
    const picked = await as(paster).get(`/api/recces/places/ChIJabc123xyz?session=${session}`);
    expect(picked.body).toEqual({ address: "Main Rd, Nakkalagutta, Hanumakonda, Telangana 506001, India", area: "Nakkalagutta", lat: 18.0113, lng: 79.5582 });
  });

  it("answers 502 when Google refuses (Places API not switched on)", async () => {
    process.env.GOOGLE_MAPS_API_KEY = "test-key";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { status: "PERMISSION_DENIED", message: "Places API (New) has not been used" } }), { status: 403 })));
    expect((await as(paster).get(`/api/recces/places?q=Celekt&session=${session}`)).status).toBe(502);
  });
});

describe("monthly email to the hidden copy address", () => {
  afterEach(() => vi.restoreAllMocks());

  it("finds last month in India time", () => {
    // 1 Jan 2027, 00:30 IST is still 31 Dec in UTC.
    const m = previousIstMonth(new Date("2026-12-31T19:00:00Z"));
    expect(m).toMatchObject({ key: "2026-12", name: "December 2026" });
    expect(m.from.toISOString()).toBe("2026-11-30T18:30:00.000Z");
    expect(m.to.toISOString()).toBe("2026-12-31T18:30:00.000Z");
    expect(previousIstMonth(new Date("2026-03-15T06:00:00Z")).key).toBe("2026-02");
  });

  it("sends the month's Excel and summary PDF once, only when the address is set", async () => {
    const id = await readyDraft();
    await as(paster).post(`/api/recces/${id}/submit`);
    await recceQueueIdle();
    const nextMonth = new Date(Date.now() + 32 * 86_400_000);
    const month = previousIstMonth(nextMonth);
    await prisma.recce.update({ where: { id }, data: { submitted_at: new Date(month.from.getTime() + 3_600_000) } });
    const report = await monthReport(month);
    expect(report!.recces).toBeGreaterThanOrEqual(1);
    expect(report!.pdf.data.subarray(0, 5).toString()).toBe("%PDF-");
    expect(report!.xlsx.data.subarray(0, 2).toString()).toBe("PK");

    const send = vi.spyOn(email, "sendRecceMonthlyEmail").mockResolvedValue();
    await prisma.appSetting.deleteMany({ where: { key: "recce_monthly_sent" } });
    await as(admin).put("/api/recces/settings").send({ copy_email: "" });
    expect(await sendMonthlyRecces(nextMonth)).toBe("off");
    await as(admin).put("/api/recces/settings").send({ copy_email: "copy@example.com" });
    expect(await sendMonthlyRecces(nextMonth)).toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBe("copy@example.com");
    expect(send.mock.calls[0][2].map((f) => f.name)).toEqual([`Recces_${month.tag}.xlsx`, `Recces_${month.tag}_summary.pdf`]);
    expect(await sendMonthlyRecces(nextMonth)).toBe("done");
    expect(send).toHaveBeenCalledTimes(1);
    await as(admin).put("/api/recces/settings").send({ copy_email: "" });
    await prisma.appSetting.deleteMany({ where: { key: "recce_monthly_sent" } });
  });
});
