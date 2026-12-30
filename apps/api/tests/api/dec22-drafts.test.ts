import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { addMasters, as, makeUser, prisma, uniq, clientData } from "./helpers";

/** Drafts (change list 2026-12-22): an upload that waits for a name is kept and finishes by itself. */

type U = Awaited<ReturnType<typeof makeUser>>;
let owner: U, csm: U, other: U;
let client: string, media: string, place: string;

beforeAll(async () => {
  owner = await makeUser("ADMIN", { is_super_admin: true });
  [csm, other] = [await makeUser("CSM"), await makeUser("CSM")];
  await prisma.orderSequence.upsert({ where: { id: 1 }, update: {}, create: { id: 1, year_code: "26", last_number: 12 } });
  [client, media, place] = [uniq("Draft Client "), uniq("Draft Media "), uniq("Draft Place ")];
  await addMasters({ clients: [client], media: [media], locations: [place] });
});

const store = (location: string, m = media) => ({ store_name: uniq("Store "), location, items: [{ media: m, width_inches: 12, height_inches: 12, qty: 2, rate: 50 }] });
const sheetOrder = (...stores: object[]) => ({ client_name: client, date: "2026-12-01", stores });
const ask = (kind: string, name: string) =>
  as(csm).post("/api/master-library/requests").send({ kind, name, details: kind === "LOCATION" ? { locality: "LOCAL", district: "Warangal", state: "Telangana" } : {} });
const decide = async (name: string, how: "approve" | "reject", body: object) => {
  const r = await prisma.masterNameRequest.findFirstOrThrow({ where: { name, status: "PENDING" } });
  const res = await as(owner).post(`/api/master-library/requests/${r.id}/${how}`).send(body);
  expect(res.status).toBe(200);
};
const save = (body: object, u = csm) => as(u).post("/api/drafts").send(body);
const draftOf = (id: number) => prisma.uploadDraft.findUniqueOrThrow({ where: { id }, include: { order: { include: { stores: true, items: true } } } });

describe("order drafts", () => {
  it("holds a client's whole order, then creates it with the admin's spelling", async () => {
    const asked = uniq("New Plce ");
    const fixed = uniq("New Place ");
    const made = await save({ orders: [sheetOrder(store(place), store(asked))], file_name: "a.xlsx" });
    expect(made.status).toBe(201);
    const d = made.body.drafts[0];
    expect(d).toMatchObject({ status: "WAITING", title: client, auto_create: true, counts: { stores: 2, items: 2, amount: 200 } });
    expect(d.missing).toEqual([{ kind: "LOCATION", name: asked, state: "NEW" }]);

    expect((await ask("LOCATION", asked)).status).toBe(201);
    await decide(asked, "approve", { name: fixed });
    const after = await draftOf(d.id);
    expect(after.status).toBe("CREATED");
    expect(after.order).toMatchObject({ client_name: client, created_by: csm.id });
    expect(after.order!.stores.map((s) => s.location).sort()).toEqual([place, fixed].sort());
    expect(after.order!.items).toHaveLength(2);
    expect(await prisma.notification.count({ where: { user_id: csm.id, order_id: after.order_id, title: { contains: "from your draft" } } })).toBe(1);
  });

  it("a rejected name keeps the draft with its reason until the CSM picks another", async () => {
    const bad = uniq("Bad Item ");
    const d = (await save({ orders: [sheetOrder(store(place, bad))] })).body.drafts[0];
    await ask("MEDIA", bad);
    await decide(bad, "reject", { reason: "Use the usual item" });
    const list = await as(csm).get("/api/drafts");
    expect(list.body.drafts.find((x: any) => x.id === d.id)).toMatchObject({ status: "NEEDS_FIX", missing: [{ state: "REJECTED", reason: "Use the usual item" }] });

    const change = (to: string, u = csm) => as(u).patch(`/api/drafts/${d.id}`).send({ replace: { kind: "MEDIA", from: bad, to } });
    expect((await change(uniq("Nowhere "))).status).toBe(400);
    expect((await change(media, other)).status).toBe(404);
    expect((await change(media)).body.draft.status).toBe("CREATED");
    expect((await draftOf(d.id)).order!.items[0]!.media).toBe(media);
  });

  it("unticked, it waits for the CSM's press and is created once", async () => {
    const asked = uniq("Press Place ");
    const d = (await save({ orders: [sheetOrder(store(asked))], auto_create: false })).body.drafts[0];
    // The same order sent again is the same draft.
    const again = sheetOrder(store(asked));
    const twice = [(await save({ orders: [again], auto_create: false })).body.drafts[0].id, (await save({ orders: [again], auto_create: false })).body.drafts[0].id];
    expect(twice[0]).toBe(twice[1]);
    expect((await as(csm).delete(`/api/drafts/${twice[0]}`)).status).toBe(200);

    expect((await as(csm).post(`/api/drafts/${d.id}/create`)).status).toBe(409);
    // Added straight in the Master Library, without a request.
    expect((await as(owner).post("/api/master-library/locations").send({ name: asked, locality: "LOCAL", district: "Warangal", state: "Telangana" })).status).toBe(201);
    expect(await draftOf(d.id)).toMatchObject({ status: "READY", order_id: null });
    const both = await Promise.all([as(csm).post(`/api/drafts/${d.id}/create`), as(csm).post(`/api/drafts/${d.id}/create`)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma.order.count({ where: { stores: { some: { location: asked } } } })).toBe(1);
    expect((await draftOf(twice[0]!)).status).toBe("CANCELLED");
  });

  it("the New Order form is kept the same way", async () => {
    const asked = uniq("Form Place ");
    const form = { client_name: client, date: "2026-12-01", stores: [{ store_name: "Main", location: asked, items: [{ media, width_inches: 24, height_inches: 12, qty: 1, rate: 40 }] }] };
    expect((await as(csm).post("/api/orders").send(form)).status).toBe(400);
    const d = (await save({ form })).body.drafts[0];
    await ask("LOCATION", asked);
    await decide(asked, "approve", {});
    const after = await draftOf(d.id);
    expect(after.status).toBe("CREATED");
    expect(Number(after.order!.items[0]!.amount)).toBe(80);
  });

  it("a refusal on creating stays on the draft", async () => {
    const theirs = uniq("Their Client ");
    const d = (await save({ orders: [{ ...sheetOrder(store(place)), client_name: theirs }] })).body.drafts[0];
    await prisma.client.create({ data: clientData({ name: theirs, csm_user_id: other.id }) });
    await ask("LOCATION", uniq("Any "));
    await as(owner).post("/api/master-library/locations").send({ name: uniq("Any2 "), locality: "LOCAL", district: "W", state: "T" });
    const after = await draftOf(d.id);
    expect(after).toMatchObject({ status: "READY", order_id: null });
    expect(after.problem).toBeTruthy();
    expect((await save({ orders: [{ ...sheetOrder(store(place)), client_name: theirs }] })).status).toBe(403);
  });
});

describe("the sheets", () => {
  it("the order preview holds the whole client back, not only the row", async () => {
    const strange = uniq("Strange ");
    const free = uniq("Free Client ");
    await addMasters({ clients: [free] });
    const row = (c: string, loc: string) => ["", 46000, c, loc, "Shop", "", media, 12, 12, 1, "", 10, ""];
    const { ORDER_TEMPLATE_HEADER } = await import("../../src/utils/order-template");
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([[...ORDER_TEMPLATE_HEADER], row(client, place), row(client, strange), row(free, place)]), "Orders");
    const res = await as(csm).post("/api/orders/bulk/preview").set("Content-Type", "application/octet-stream").send(xlsx.write(wb, { type: "buffer", bookType: "xlsx" }));
    expect(res.status).toBe(200);
    expect(res.body.orders.map((o: any) => o.client_name)).toEqual([free]);
    expect(res.body.held).toHaveLength(1);
    expect(res.body.held[0]).toMatchObject({ client_name: client, missing: [{ kind: "LOCATION", name: strange }] });
    expect(res.body.held[0].stores).toHaveLength(2);
    expect((await save({ orders: res.body.held })).status).toBe(201);
  });

  it("a rate card with a new line item waits whole, and the other client's is saved", async () => {
    const [a, b, item] = [uniq("Rate A "), uniq("Rate B "), uniq("New Item ")];
    for (const name of [a, b]) await prisma.client.create({ data: clientData({ name, csm_user_id: csm.id }) });
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([["Client", "Line item", "Rate"], [a, media, 30], [a, item, 45], [b, media, 35]]), "Rates");
    const file = xlsx.write(wb, { type: "buffer", bookType: "xlsx" });
    const upload = (q: string) => as(csm).post(`/api/rate-cards/import${q}`).set("Content-Type", "application/octet-stream").send(file);
    expect((await upload("")).status).toBe(400);
    expect((await upload("?preview=1&drafts=1")).body).toMatchObject({ error_count: 0, row_count: 1, held: [{ client: a, rows: 2, missing: [{ kind: "MEDIA", name: item }] }] });
    const done = await upload("?drafts=1");
    expect(done.body.drafts).toHaveLength(1);
    const count = (name: string) => prisma.rateCard.count({ where: { client: { name } } });
    expect([await count(a), await count(b)]).toEqual([0, 1]);
    await ask("MEDIA", item);
    await decide(item, "approve", { standard_rate: 45 });
    expect((await draftOf(done.body.drafts[0])).status).toBe("CREATED");
    expect(await count(a)).toBe(2);
  });
});
