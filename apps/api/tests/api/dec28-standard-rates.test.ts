import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { ORDER_TEMPLATE_HEADER, parseOrderTemplate } from "../../src/utils/order-template";
import { LINES_HEADER, readLines } from "../../src/services/quotation/excel";
import { addMasters, as, CLIENT_DETAILS, makeUser, prisma, uniq, clientData } from "./helpers";

/**
 * Owner, 2026-12-28: a rate below the standard still makes the order and holds only its bill; line
 * items are charged by the square foot or by the piece; a requested client that exists is compared;
 * a wrong line item is reassigned on every order.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, owner: U, csm: U, accounts: U, head: U;
let client: { id: number; name: string };
const flex = uniq("Flex "), adaptor = uniq("Adaptor "), open = uniq("Install ");

const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const line = (media: string, rate: number, over: object = {}) => ({ media, width_inches: 120, height_inches: 12, qty: 1, rate, ...over });
const send = (u: U, items: object[], name = client.name) =>
  as(u).post("/api/orders").send({ client_name: name, date: today(), low_rate_reason: "Agreed with the client", stores: [{ store_name: uniq("Store "), location: "Hyderabad", items }] });
async function make(u: U, items: object[]) {
  const res = await send(u, items);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const order = await prisma.order.findFirstOrThrow({ where: { created_by: u.id }, orderBy: { id: "desc" }, include: { items: { orderBy: { id: "asc" } }, stores: true } });
  return order;
}
async function install(id: number) {
  await prisma.orderItem.updateMany({ where: { order_id: id }, data: { installed_at: new Date(), production_completed: true } });
  await prisma.orderStore.updateMany({ where: { order_id: id }, data: { installed_at: new Date() } });
}
const bill = (id: number, amount: number) =>
  as(accounts).post(`/api/orders/${id}/invoices`).send({ invoice_no: uniq("INV-"), bill_amount: amount, billing_date: today(), store_ids: [] });

beforeAll(async () => {
  [admin, owner, csm, accounts, head] = [await makeUser("ADMIN"), await makeUser("ADMIN", { is_super_admin: true }), await makeUser("CSM"), await makeUser("ACCOUNTS"), await makeUser("OPERATIONS_HEAD")];
  await addMasters({ media: [flex, adaptor, open], locations: ["Hyderabad"] });
  await prisma.media.update({ where: { name: flex }, data: { standard_rate: 60 } });
  await prisma.media.update({ where: { name: adaptor }, data: { standard_rate: 1250, per_piece: true } });
  await prisma.media.update({ where: { name: open }, data: { standard_rate: 1 } });
  client = await prisma.client.create({ data: clientData({ name: uniq("Rates "), csm_user_id: csm.id }) });
});

describe("a rate below the standard", () => {
  it("makes the order at the typed rate and holds only the bill, until it is approved", async () => {
    const o = await make(csm, [line(flex, 50), line(flex, 60), line(open, 5)]);
    expect(o.order_no).toBeTruthy();
    expect(o.items.map((i) => i.low_rate_state)).toEqual(["PENDING", null, null]);
    expect(Number(o.items[0]!.amount)).toBe(500);
    await install(o.id);
    const held = await bill(o.id, 100);
    expect(held.status).toBe(409);
    expect(held.body.message).toMatch(/below the allowed rate/);

    const list = await as(admin).get("/api/rate-cards/low-rates");
    const row = list.body.orders.find((x: any) => x.order.id === o.id);
    expect(row.lines).toMatchObject([{ rate: 50, standard: null, amount: 500, card: null }]);
    expect((await as(csm).post(`/api/rate-cards/low-rates/${o.id}/approve`).send({})).status).toBe(403);
    expect((await as(admin).post(`/api/rate-cards/low-rates/${o.id}/approve`).send({})).body).toEqual({ approved: 1, changed: 0 });
    expect((await as(admin).post(`/api/rate-cards/low-rates/${o.id}/approve`).send({})).status).toBe(409);
    expect((await bill(o.id, 100)).status).toBe(201);
  });

  it("the approver may set another rate, or the standard one, and the amount follows", async () => {
    const a = await make(csm, [line(flex, 40)]);
    await as(admin).post(`/api/rate-cards/low-rates/${a.id}/approve`).send({ rates: [{ id: a.items[0]!.id, rate: 55 }] });
    const changed = await prisma.orderItem.findUniqueOrThrow({ where: { id: a.items[0]!.id } });
    expect([Number(changed.rate), Number(changed.amount), changed.low_rate_state, Number(changed.low_rate_asked)]).toEqual([55, 550, "CHANGED", 40]);
    expect(await prisma.notification.count({ where: { user_id: csm.id, order_id: a.id, title: { startsWith: "Rate changed" } } })).toBe(1);

    const b = await make(csm, [line(flex, 40)]);
    expect((await as(admin).post(`/api/rate-cards/low-rates/${b.id}/reject`).send({})).status).toBe(400);
    await as(admin).post(`/api/rate-cards/low-rates/${b.id}/reject`).send({ note: "Too low" });
    expect(Number((await prisma.orderItem.findUniqueOrThrow({ where: { id: b.items[0]!.id } })).rate)).toBe(60);
  });

  it("the Operations Head sees and decides it; an Admin's own rate is never held", async () => {
    const o = await make(csm, [line(flex, 45)]);
    const queue = await as(head).get("/api/approvals/queue");
    expect(queue.body.requests.some((r: any) => r.source === "low_rate" && r.id === o.id)).toBe(true);
    const res = await as(head).post(`/api/approvals/low_rate/${o.id}/approve`).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: o.items[0]!.id } })).low_rate_state).toBe("APPROVED");
    expect((await make(admin, [line(flex, 10)])).items[0]!.low_rate_state).toBeNull();
  });

  it("a client's approved rate stands, and approving the card frees the lines it allows", async () => {
    const theirs = await prisma.client.create({ data: clientData({ name: uniq("Carded "), csm_user_id: csm.id }) });
    const first = await send(csm, [line(flex, 50)], theirs.name);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const held = () => prisma.orderItem.count({ where: { low_rate_state: "PENDING", order: { client_name: theirs.name } } });
    expect(await held()).toBe(1);
    // The order's first rate went to the client's card as well: one approval settles both.
    expect((await as(admin).post(`/api/rate-cards/clients/${theirs.id}/approve`).send({})).status).toBe(200);
    expect(await held()).toBe(0);
    await send(csm, [line(flex, 50)], theirs.name);
    expect(await held()).toBe(0);
    await send(csm, [line(flex, 49)], theirs.name);
    expect(await held()).toBe(1);
  });

  it("a line saved before the rule is left alone", async () => {
    const o = await make(csm, [line(flex, 60)]);
    await prisma.orderItem.update({ where: { id: o.items[0]!.id }, data: { rate: 5, amount: 50 } });
    await install(o.id);
    expect((await bill(o.id, 50)).status).toBe(201);
  });
});

describe("charged by the piece", () => {
  it("takes quantity x rate, with or without a size", async () => {
    const o = await make(csm, [line(adaptor, 1250, { width_inches: 0, height_inches: 0, qty: 3 }), line(adaptor, 1300, { qty: 2 })]);
    expect(o.items.map((i) => [Number(i.amount), Number(i.total_sft), i.per_piece])).toEqual([[3750, 0, true], [2600, 20, true]]);
    // Making it a square-foot item later moves no old line.
    await prisma.media.update({ where: { name: adaptor }, data: { per_piece: false } });
    await as(admin).put(`/api/orders/${o.id}`).send({ items: o.items.map((i) => ({ id: i.id, media: i.media, width_inches: Number(i.width_inches), height_inches: Number(i.height_inches), qty: Number(i.qty), rate: Number(i.rate) })) });
    expect(Number((await prisma.orderItem.findUniqueOrThrow({ where: { id: o.items[0]!.id } })).amount)).toBe(3750);
    await prisma.media.update({ where: { name: adaptor }, data: { per_piece: true } });
  });

  it("an order sheet and a quotation sheet may leave its size empty, but not a square-foot item's", async () => {
    const byPiece = (n: string) => n === adaptor;
    const sheet = (rows: unknown[][]) => {
      const wb = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(rows), "Lines");
      return xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    };
    const order = (media: string) => [1, "28/12/2026", client.name, "Hyderabad", "Main", "", media, "", "", 3, "", 1300, ""];
    const read = (media: string) => parseOrderTemplate(sheet([[...ORDER_TEMPLATE_HEADER], order(media)]), undefined, false, byPiece);
    expect(read(adaptor).errors).toEqual([]);
    expect(read(adaptor).orders[0]!.stores[0]!.items[0]).toMatchObject({ width_inches: 0, height_inches: 0, total_sft: 0, amount: 3900 });
    expect(read(flex).errors.length).toBe(2);
    const quote = (media: string) => readLines(sheet([LINES_HEADER, ["Main", "Hyderabad", media, "", "", 3, 1300]]), byPiece);
    expect(quote(adaptor).lines).toMatchObject([{ width_in: 0, height_in: 0, qty: 3 }]);
    expect(quote(flex).lines).toEqual([]);
  });

  it("a change request shows the piece amount the order then takes", async () => {
    const o = await make(csm, [line(adaptor, 1250, { width_inches: 0, height_inches: 0, qty: 2 })]);
    const i = o.items[0]!;
    const res = await as(csm).post(`/api/orders/${o.id}/change-requests`).send({ kind: "LINE_EDIT", reason: "One more piece", payload: { items: [{ id: i.id, media: adaptor, width_inches: 0, height_inches: 0, qty: 3, rate: 1250 }] } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.request.summary).toMatch(/3,?750/);
    const ok = await as(admin).post(`/api/change-requests/${res.body.request.id}/approve`).send({});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(Number((await prisma.orderItem.findUniqueOrThrow({ where: { id: i.id } })).amount)).toBe(3750);
  });

  it("a square-foot item still needs its size", async () => {
    const res = await send(csm, [line(flex, 60, { width_inches: 0, height_inches: 0 })]);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/square foot/);
    expect((await send(csm, [line(adaptor, 1250, { height_inches: 0 })])).status).toBe(400);
  });
});

describe("a requested client that is already there", () => {
  it("is compared, and only the picked details change", async () => {
    const name = uniq("Same ");
    const there = await prisma.client.create({ data: { name, address: "Old road", contact_person: "Old person" } });
    const body = { kind: "CLIENT", name, details: { ...CLIENT_DETAILS, address: "New road", contact_person: "New person" } };
    const refused = await as(csm).post("/api/master-library/requests").send(body);
    expect(refused.status).toBe(409);
    expect(refused.body.can_compare).toBe(true);
    const asked = await as(csm).post("/api/master-library/requests").send({ ...body, compare: true });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    expect(asked.body.request.same_as_id).toBe(there.id);
    const res = await as(admin).post(`/api/master-library/requests/${asked.body.request.id}/approve`).send({ same_as_id: there.id, take: ["address"] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const now = await prisma.client.findUniqueOrThrow({ where: { id: there.id } });
    expect([now.address, now.contact_person]).toEqual(["New road", "Old person"]);
    expect(await prisma.client.count({ where: { name } })).toBe(1);
  });
});

describe("a wrong line item", () => {
  it("is reassigned on every order, with the amounts kept, and archived", async () => {
    const wrong = uniq("Wrong "), right = uniq("Right ");
    await addMasters({ media: [wrong, right] });
    const o = await make(csm, [line(wrong, 75)]);
    const [from, to] = await Promise.all([wrong, right].map((name) => prisma.media.findUniqueOrThrow({ where: { name } })));
    expect((await as(admin).post(`/api/master-library/media/${from!.id}/reassign`).send({ to_id: to!.id })).status).toBe(403);
    const res = await as(owner).post(`/api/master-library/media/${from!.id}/reassign`).send({ to_id: to!.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ to: right, items: 1 });
    const item = await prisma.orderItem.findUniqueOrThrow({ where: { id: o.items[0]!.id } });
    expect([item.media, Number(item.rate), Number(item.amount)]).toEqual([right, 75, 750]);
    expect((await prisma.media.findUniqueOrThrow({ where: { id: from!.id } })).is_active).toBe(false);
  });
});
