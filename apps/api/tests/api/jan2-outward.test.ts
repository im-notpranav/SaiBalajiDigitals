import * as xlsx from "xlsx";
import { beforeAll, describe, expect, it } from "vitest";
import { ORDER_TEMPLATE_HEADER } from "../../src/utils/order-template";
import { addMasters, as, clientData, makeUser, prisma, reprintOf, uniq } from "./helpers";

/** Outward line items are not for a CSM's order (owner, 2027-01-02; docs/planning/JAN2_CHANGES.md part C). */

type U = Awaited<ReturnType<typeof makeUser>>;
let csm: U, admin: U, paster: U;
let clientId: number, outId: number, flexId: number;
const flex = uniq("Flex "), out = uniq("Power Supply "), client = uniq("Outward client "), place = uniq("Ameerpet ");
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const line = (media: string) => ({ media, width_inches: 120, height_inches: 120, qty: 1, rate: 50 });
const body = (...media: string[]) => ({ client_name: client, date: today(), stores: [{ store_name: "Main", location: place, items: media.map(line) }] });
const refused = (res: { status: number; body: any }) => {
  expect(res.status, JSON.stringify(res.body)).toBe(400);
  expect(JSON.stringify(res.body)).toContain(`${out} is given out from stock, so it cannot be put on an order.`);
};
const order = async (by: U, ...media: string[]) => {
  const res = await as(by).post("/api/orders").send(body(...media));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return prisma.order.findUniqueOrThrow({ where: { id: res.body.id }, include: { items: true, stores: true } });
};
const bytes = (r: any, done: any) => { const c: Buffer[] = []; r.on("data", (d: Buffer) => c.push(d)); r.on("end", () => done(null, Buffer.concat(c))); };

beforeAll(async () => {
  [csm, admin, paster] = [await makeUser("CSM"), await makeUser("ADMIN", { is_super_admin: true }), await makeUser("PASTER")];
  await addMasters({ media: [flex, out], locations: [place] });
  clientId = (await prisma.client.create({ data: clientData({ name: client, csm_user_id: csm.id }) })).id;
  const machine = await prisma.machine.create({ data: { name: uniq("Outward "), is_outward: true } });
  outId = (await prisma.media.update({ where: { name: out }, data: { default_machine_id: machine.id, per_piece: true } })).id;
  flexId = (await prisma.media.findUniqueOrThrow({ where: { name: flex } })).id;
});

describe("the lists to pick from", () => {
  it("leave outward items out for a CSM, and keep them for the Admin", async () => {
    const urls = [`/api/media?q=${encodeURIComponent(out.trim())}`, "/api/quotations/options", "/api/rate-cards/standards", `/api/rate-cards/line-items?client=${encodeURIComponent(client)}`];
    for (const url of urls) {
      // The Admin first: a reply kept for them must never reach a CSM.
      const [a, c] = [await as(admin).get(url), await as(csm).get(url)];
      expect([a.status, c.status], url).toEqual([200, 200]);
      expect(JSON.stringify(a.body), url).toContain(out);
      expect(JSON.stringify(c.body), url).not.toContain(out);
    }
    expect(JSON.stringify((await as(csm).get("/api/media")).body)).toContain(flex);
    const recce = await as(paster).get("/api/recces/options");
    expect(recce.status).toBe(200);
    expect(JSON.stringify(recce.body)).toContain(flex);
    expect(JSON.stringify(recce.body)).not.toContain(out);
  });

  it("leave them out of a CSM's Excel templates too", async () => {
    for (const url of ["/api/orders/template", `/api/quotations/lines-template?client_id=${clientId}`]) {
      const has = async (u: U) => {
        const res = await as(u).get(url).buffer().parse(bytes);
        expect(res.status, url).toBe(200);
        const wb = xlsx.read(res.body);
        return Object.values(wb.Sheets).some((s) => JSON.stringify(xlsx.utils.sheet_to_json(s, { header: 1 })).includes(out));
      };
      expect(await has(csm), url).toBe(false);
      expect(await has(admin), url).toBe(true);
    }
  });
});

describe("a CSM's order with an outward item", () => {
  it("is refused in plain words, and the Admin may still make one", async () => {
    refused(await as(csm).post("/api/orders").send(body(flex, out)));
    expect(await prisma.order.count({ where: { client_name: client } })).toBe(0);
    expect((await order(admin, flex, out)).items).toHaveLength(2);
  });

  it("is refused in a bulk upload, and named on its row in the check before it", async () => {
    refused(await as(csm).post("/api/orders/bulk").send({ orders: [body(out)] }));
    const sheet = xlsx.utils.aoa_to_sheet([[...ORDER_TEMPLATE_HEADER], ...[out, flex].map((media) => {
      const v: Record<string, unknown> = { Date: today().split("-").reverse().join("/"), "Client Name": client, Location: place, "Store Name": "Main", Media: media, "Size (W) Inches": 12, "Size (H) Inches": 12, Qty: 2, Rate: 50 };
      return ORDER_TEMPLATE_HEADER.map((h) => v[h] ?? "");
    })]);
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, sheet, "Orders");
    const file = xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const preview = await as(csm).post("/api/orders/bulk/preview").set("Content-Type", "application/octet-stream").send(file);
    expect(JSON.stringify(preview.body), String(preview.status)).toContain(`${out} is given out from stock`);
  });

  it("already on an order stays there, and the order can still be edited", async () => {
    const o = await order(admin, flex, out);
    await prisma.order.update({ where: { id: o.id }, data: { created_by: csm.id } });
    const items = o.items.map((i) => ({ id: i.id, media: i.media, width_inches: Number(i.width_inches), height_inches: Number(i.height_inches), qty: Number(i.qty), rate: Number(i.rate) }));
    const add = (media: string) => as(csm).put(`/api/orders/${o.id}`).send({ items: [...items, { ...line(media), store_id: o.stores[0]!.id }] });
    refused(await add(out));
    const more = await add(flex);
    expect(more.status, JSON.stringify(more.body)).toBe(200);
    // The one that is there may be asked to change, too.
    const ask = await as(csm).post(`/api/orders/${o.id}/change-requests`).send({ kind: "LINE_EDIT", reason: "Two of them", payload: { items: [{ ...items.find((i) => i.media === out)!, qty: 2 }] } });
    expect(ask.status, JSON.stringify(ask.body)).toBe(201);
  });

  it("is refused in a change request and as the new line of a reprint", async () => {
    const o = await order(csm, flex);
    const i = o.items[0]!;
    const changed = { id: i.id, media: out, width_inches: 120, height_inches: 120, qty: 1, rate: 50 };
    refused(await as(csm).post(`/api/orders/${o.id}/change-requests`).send({ kind: "LINE_EDIT", reason: "The client wants this", payload: { items: [changed] } }));
    refused(await as(csm).post(`/api/orders/${o.id}/items/${i.id}/adjustment-request`).send({ type: "Reprint", reason: "Torn", urgent: false, reprint_item: await reprintOf(i.id, { media: out }) }));
  });
});

describe("before an order", () => {
  it("a quotation with one is refused, and one it has already may stay", async () => {
    const quote = (...names: string[]) => ({ client_id: clientId, subject: "Boards", items: names.map((description) => ({ store_name: "Main", area_name: place, description, width_in: 10, height_in: 10, qty: 1, rate: 5 })) });
    const res = await as(csm).post("/api/quotations").send(quote(flex, out));
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(JSON.stringify(res.body)).toContain("is given out from stock");
    const made = await as(csm).post("/api/quotations").send(quote(flex));
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    await prisma.quotationItem.updateMany({ where: { quotation_id: made.body.id }, data: { description: out } });
    expect((await as(csm).put(`/api/quotations/${made.body.id}`).send(quote(out))).status).toBe(200);
  });

  it("a rate card takes no rate for one from a CSM", async () => {
    const res = await as(csm).post("/api/rate-cards").send({ client_name: client, media: out, rate: 5, effective_from: today() });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("given out from stock");
  });

  it("a rate card sent back does not come again with one", async () => {
    const was = uniq("Strip Light ");
    await addMasters({ media: [was] });
    await prisma.media.update({ where: { name: was }, data: { standard_rate: 100 } });
    expect((await as(csm).post("/api/rate-cards").send({ client_name: client, media: was, rate: 40 })).status).toBe(201);
    expect((await as(admin).post(`/api/rate-cards/clients/${clientId}/reject`).send({ note: "Use the agreed rate", send_back: true })).status).toBe(200);
    // It becomes an outward item while the card is with the CSM.
    const { default_machine_id } = await prisma.media.findUniqueOrThrow({ where: { id: outId } });
    await prisma.media.update({ where: { name: was }, data: { default_machine_id } });
    const back = ((await as(csm).get("/api/my-requests/returns")).body.returns as any[]).find((r) => r.source === "rate_card");
    const again = await as(csm).post(`/api/my-requests/returns/${back.id}/again`).send({ rates: [{ media: was, rate: 45 }] });
    expect([again.status, again.body.message]).toEqual([400, expect.stringContaining(`${was}: It is given out from stock`)]);
    expect(await prisma.rateCard.count({ where: { media: { name: was }, status: { not: "REJECTED" } } })).toBe(0);
  });

  it("the Admin marks a machine as outward, and its line items are hidden from CSMs at once", async () => {
    const [name, media] = [uniq("Store room "), uniq("Adapter ")];
    await addMasters({ media: [media] });
    const made = await as(admin).post("/api/machines").send({ name });
    expect(made.body.machine.is_outward).toBe(false);
    const id = made.body.machine.id as number;
    await prisma.media.update({ where: { name: media }, data: { default_machine_id: id } });
    const sees = async () => JSON.stringify((await as(csm).get(`/api/media?q=${encodeURIComponent(media.trim())}`)).body).includes(media);
    expect(await sees()).toBe(true);
    expect((await as(csm).patch(`/api/machines/${id}`).send({ is_outward: true })).status).toBe(403);
    expect((await as(admin).patch(`/api/machines/${id}`).send({ is_outward: true })).status).toBe(200);
    expect((await as(admin).get("/api/machines/setup")).body.machines.find((m: any) => m.id === id).is_outward).toBe(true);
    expect((await as(admin).get("/api/machines")).body.machines.find((m: any) => m.id === id).is_outward).toBe(true);
    expect(await sees()).toBe(false);
  });

  it("a Recce task cannot plan one", async () => {
    const task = (planned_media: string[]) => ({ client_id: clientId, rows: [{ store_name: "Main", area_name: place, address: "1 Main Road", manager_name: "", manager_phone: "", planned_media, paster_id: paster.id, due_date: today() }] });
    const res = await as(csm).post("/api/recces/tasks/assign").send(task([out]));
    expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).toContain("not in the media list");
    expect(await prisma.media.count({ where: { id: { in: [outId, flexId] } } })).toBe(2);
  });
});
