import * as xlsx from "xlsx";
import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq, clientData, setCsm } from "./helpers";
import { totals } from "../../src/utils/quotation";
import { lineMoney } from "../../src/utils/line-money";

/**
 * Quotations / estimations (owner, 2026-12-14): a CSM quotes the clients they look after, the
 * Admin any client; numbers run SBDYYMMDD001; 18 % GST; Recce measurements become lines; ticked
 * lines are recorded against the order made from them.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U;
let csm: U;
let otherCsm: U;
let head: U;
let clientId: number;
let clientName: string;

beforeAll(async () => {
  [admin, csm, otherCsm, head] = await Promise.all([makeUser("ADMIN"), makeUser("CSM"), makeUser("CSM"), makeUser("OPERATIONS_HEAD")]);
  await prisma.user.update({ where: { id: csm.id }, data: { phone: "9123456780" } });
  clientName = uniq("Samsung India Electronics ");
  const client = await prisma.client.create({
    data: clientData({ name: clientName, short_name: "SAMSUNG", csm_user_id: csm.id, address: "Plot 1, Hitech City\nHyderabad 500081", gstin: "36ABCDE1234F1Z5", contact_person: "Ravi" }),
  });
  clientId = client.id;
  // Line areas must be among the Locations (owner, 2026-12-15).
  for (const [name, locality] of [["Warangal", "NON_LOCAL"], ["Amberpet", "LOCAL"]] as const)
    await prisma.area.upsert({ where: { name }, update: { is_active: true }, create: { name, base_branch_id: locality === "LOCAL" ? 1 : null } });
});

const line = (over: Record<string, unknown> = {}) => ({
  store_name: "Big C Mobiles",
  area_name: "Warangal",
  description: "ACP Led Sign Board",
  width_in: 120,
  height_in: 48,
  qty: 1,
  rate: 750,
  ...over,
});

const body = (over: Record<string, unknown> = {}) => ({
  client_id: clientId,
  to_address: "Plot 1, Hitech City\nHyderabad 500081",
  to_gstin: "36abcde1234f1z5",
  attn_title: "Mr.",
  attn_name: "Ravi",
  subject: "Samsung Install Branding Estimation",
  items: [line(), line({ store_name: "Select Mobiles", description: "Ecosolvent with Lam on 3mm", width_in: 128, height_in: 78, qty: 2, rate: 75 })],
  ...over,
});

const binary = (res: NodeJS.ReadableStream, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on("data", (c: Buffer) => chunks.push(c));
  res.on("end", () => cb(null, Buffer.concat(chunks)));
};

describe("quotation money", () => {
  it("works SFT, amount and 18% GST to 2 decimals", () => {
    expect(lineMoney({ width: 128, height: 78, qty: 2, rate: 75 })).toEqual({ total_sft: 138.67, amount: 10400.25 });
    expect(totals([30000, 10400.25])).toEqual({ total: 40400.25, gst: 7272.05, grand_total: 47672.3 });
  });
});

describe("quotations", () => {
  it("numbers SBDYYMMDD001 in order, prices the lines, and keeps the whole client name", async () => {
    const a = await as(csm).post("/api/quotations").send(body());
    expect(a.status).toBe(201);
    expect(a.body.quote_no).toMatch(/^SBD\d{6}\d{3}$/);
    expect(a.body.client_name).toBe(clientName);
    expect(a.body.to_gstin).toBe("36ABCDE1234F1Z5");
    expect(a.body.items.map((i: { amount: number }) => i.amount)).toEqual([30000, 10400.25]);
    expect([a.body.total, a.body.gst, a.body.grand_total]).toEqual([40400.25, 7272.05, 47672.3]);
    expect(a.body.status).toBe("DRAFT");
    const b = await as(admin).post("/api/quotations").send(body());
    expect(b.status).toBe(201);
    expect(b.body.quote_no.slice(0, 9)).toBe(a.body.quote_no.slice(0, 9));
    expect(Number(b.body.quote_no.slice(9))).toBe(Number(a.body.quote_no.slice(9)) + 1);
  });

  it("refuses more than 2 decimals, an empty quotation and another CSM's client", async () => {
    const r1 = await as(csm).post("/api/quotations").send(body({ items: [line({ width_in: 12.345 })] }));
    expect(r1.status).toBe(400);
    expect(r1.body.message).toMatch(/2 decimal/);
    expect((await as(csm).post("/api/quotations").send(body({ items: [] }))).status).toBe(400);
    expect((await as(otherCsm).post("/api/quotations").send(body())).status).toBe(403);
  });

  it("takes line areas from the Locations only, in their spelling", async () => {
    const bad = await as(csm).post("/api/quotations").send(body({ items: [line(), line({ area_name: uniq("Nowhere ") })] }));
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/^Line 2: .*not in Locations/);
    const ok = await as(csm).post("/api/quotations").send(body({ items: [line({ area_name: " warangal " })] }));
    expect(ok.status).toBe(201);
    expect(ok.body.items[0].area_name).toBe("Warangal");
    const opts = await as(csm).get("/api/quotations/options");
    expect(opts.body.areas).toEqual(expect.arrayContaining(["Warangal", "Amberpet"]));
  });

  it("shows a CSM only their clients' quotations; the Operations Head reads all and changes none", async () => {
    const q = (await as(csm).post("/api/quotations").send(body())).body;
    expect((await as(otherCsm).get(`/api/quotations/${q.id}`)).status).toBe(404);
    const mine = await as(otherCsm).get("/api/quotations");
    expect(mine.body.quotations.some((r: { id: number }) => r.id === q.id)).toBe(false);
    expect((await as(head).get(`/api/quotations/${q.id}`)).status).toBe(200);
    expect((await as(head).put(`/api/quotations/${q.id}/status`).send({ status: "SENT" })).status).toBe(403);
    const opts = await as(otherCsm).get("/api/quotations/options");
    expect(opts.body.clients.some((c: { id: number }) => c.id === clientId)).toBe(false);
    const own = await as(csm).get("/api/quotations/options");
    expect(own.body.clients.find((c: { id: number }) => c.id === clientId)).toMatchObject({ gstin: "36ABCDE1234F1Z5", contact_person: "Ravi" });
  });

  it("edits a draft, then goes Sent, Approved; an edit after that is Rev 1 and Sent again", async () => {
    const q = (await as(csm).post("/api/quotations").send(body())).body;
    const edited = await as(csm).put(`/api/quotations/${q.id}`).send(body({ items: [line({ qty: 3 })] }));
    expect(edited.status).toBe(200);
    expect(edited.body.items).toHaveLength(1);
    expect(edited.body.total).toBe(90000);
    expect(edited.body.quote_no).toBe(q.quote_no);
    expect((await as(csm).put(`/api/quotations/${q.id}/status`).send({ status: "APPROVED" })).status).toBe(409);
    expect((await as(csm).put(`/api/quotations/${q.id}/status`).send({ status: "SENT" })).body.status).toBe("SENT");
    expect((await as(csm).put(`/api/quotations/${q.id}/status`).send({ status: "APPROVED" })).body.status).toBe("APPROVED");
    const rev = await as(csm).put(`/api/quotations/${q.id}`).send(body());
    expect(rev.status).toBe(200);
    expect(rev.body).toMatchObject({ revision: 1, status: "SENT", quote_no: q.quote_no });
    expect((await as(csm).put(`/api/quotations/${q.id}`).send(body())).body.revision).toBe(2);
    expect((await as(csm).delete(`/api/quotations/${q.id}`)).status).toBe(409);
  });

  it("records ticked lines against an order of the same client and marks it Converted", async () => {
    const q = (await as(csm).post("/api/quotations").send(body())).body;
    await as(csm).put(`/api/quotations/${q.id}/status`).send({ status: "SENT" });
    await as(csm).put(`/api/quotations/${q.id}/status`).send({ status: "APPROVED" });
    const { order } = await makeOrder(csm);
    expect((await as(csm).post(`/api/quotations/${q.id}/converted`).send({ order_id: order.id, item_ids: [q.items[0].id] })).status).toBe(400);
    await prisma.order.update({ where: { id: order.id }, data: { client_name: clientName, client_id: clientId } });
    const done = await as(csm).post(`/api/quotations/${q.id}/converted`).send({ order_id: order.id, item_ids: [q.items[0].id] });
    expect(done.status).toBe(200);
    expect(done.body.status).toBe("CONVERTED");
    expect(done.body.items[0].order_no).toBe(order.order_no);
    expect(done.body.items[1].order_no).toBeNull();
    expect((await as(csm).post(`/api/quotations/${q.id}/converted`).send({ order_id: order.id, item_ids: [q.items[0].id] })).status).toBe(409);
  });

  it("converts for the client's CSM and a ticked backup, never an unticked one", async () => {
    const backup = await makeUser("CSM");
    const c = await prisma.client.create({ data: clientData({ name: uniq("Backed "), csm_user_id: csm.id, backup_csm_user_id: backup.id }) });
    const q = (await as(csm).post("/api/quotations").send(body({ client_id: c.id }))).body;
    await as(csm).put(`/api/quotations/${q.id}/status`).send({ status: "SENT" });
    await as(csm).put(`/api/quotations/${q.id}/status`).send({ status: "APPROVED" });
    // The backup's own order: raising it does not stand in for the tick.
    const { order } = await makeOrder(backup);
    await prisma.order.update({ where: { id: order.id }, data: { client_name: c.name, client_id: c.id } });
    const convert = (u: U, line: number) => as(u).post(`/api/quotations/${q.id}/converted`).send({ order_id: order.id, item_ids: [q.items[line].id] });
    const canConvert = async (u: U) => (await as(u).get(`/api/quotations/${q.id}`)).body.can_convert;
    expect(await canConvert(backup)).toBe(false);
    expect((await convert(backup, 0)).status).toBe(403);
    expect(await canConvert(csm)).toBe(true);
    expect((await convert(csm, 0)).status).toBe(200);
    await setCsm({ id: c.id }, { backup_conversion: true });
    expect(await canConvert(backup)).toBe(true);
    expect((await convert(backup, 1)).status).toBe(200);
  });

  it("makes lines from Recce measurements with their numbers, one client only", async () => {
    const recce = await prisma.recce.create({
      data: {
        recce_no: uniq("RCE"),
        status: "SUBMITTED",
        created_by: admin.id,
        client_id: clientId,
        client_name: clientName,
        store_name: "Hello Mobiles",
        area_name: "Amberpet",
        submitted_at: new Date(),
        works: { create: [{ seq: 1, media_name: "Flex", width_in: 60, height_in: 36, qty: 2 }, { seq: 2, media_name: "Vinyl", width_in: 24, height_in: 24 }] },
      },
    });
    const res = await as(csm).get(`/api/quotations/recce-lines?ids=${recce.id}`);
    expect(res.status).toBe(200);
    expect(res.body.client_id).toBe(clientId);
    expect(res.body.lines.map((l: { measurement_no: string }) => l.measurement_no)).toEqual([`${recce.recce_no}-01`, `${recce.recce_no}-02`]);
    expect(res.body.lines[0]).toMatchObject({ store_name: "Hello Mobiles", area_name: "Amberpet", description: "Flex", width_in: 60, height_in: 36, qty: 2 });
    const other = await prisma.client.create({ data: clientData({ name: uniq("Vivo "), csm_user_id: csm.id }) });
    const r2 = await prisma.recce.create({ data: { recce_no: uniq("RCE"), status: "SUBMITTED", created_by: admin.id, client_id: other.id, submitted_at: new Date() } });
    expect((await as(csm).get(`/api/quotations/recce-lines?ids=${recce.id},${r2.id}`)).status).toBe(400);
  });

  it("gives the PDF and the Excel in the order template's layout", async () => {
    const q = (await as(csm).post("/api/quotations").send(body())).body;
    const pdf = await as(csm).get(`/api/quotations/${q.id}/pdf`).buffer(true).parse(binary);
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toContain("application/pdf");
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe("%PDF-");
    const x = await as(csm).get(`/api/quotations/${q.id}/xlsx`).buffer(true).parse(binary);
    expect(x.status).toBe(200);
    const rows = xlsx.utils.sheet_to_json<unknown[]>(xlsx.read(x.body).Sheets.Quotation, { header: 1 });
    expect(rows[0].slice(0, 13)).toEqual(["S.No", "Date", "Client Name", "Location", "Store Name", "Order No", "Media", "Size (W) Inches", "Size (H) Inches", "Qty", "Total SFT", "Rate", "Amount"]);
    expect(rows[1].slice(2, 13)).toEqual([clientName, "Warangal", "Big C Mobiles", "", "ACP Led Sign Board", 120, 48, 1, 40, 750, 30000]);
    expect(rows[0][13]).toBe("Quote No");
    expect(rows[1][13]).toBe(q.quote_no);
  });

  it("reads uploaded lines and lists the bad rows", async () => {
    const ws = xlsx.utils.aoa_to_sheet([
      ["Store Name", "Area Name", "Description", "Size (W) Inches", "Size (H) Inches", "Qty", "Rate"],
      ["Big C", "Warangal", "Flex", 120, 48, 1, ""],
      ["Bad row", "Warangal", "Flex", 0, 48, 1, 10],
    ]);
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, ws, "Lines");
    const buf = xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const res = await as(csm).post("/api/quotations/import-lines").set("Content-Type", "application/octet-stream").send(buf);
    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual([{ row: 2, store_name: "Big C", area_name: "Warangal", description: "Flex", width_in: 120, height_in: 48, qty: 1, rate: null }]);
    expect(res.body.problems).toEqual(["Row 3: check the width."]);
  });

  it("lets only the Admin change the quotation text", async () => {
    const cur = (await as(admin).get("/api/quotations/settings/text")).body;
    expect(cur.from_gstin).toBe("36ABDCS4276M1ZT");
    expect((await as(csm).put("/api/quotations/settings/text").send(cur)).status).toBe(403);
    const saved = await as(admin).put("/api/quotations/settings/text").send({ ...cur, validity_days: 15 });
    expect(saved.status).toBe(200);
    expect(saved.body.validity_days).toBe(15);
    await as(admin).put("/api/quotations/settings/text").send(cur);
  });
});
