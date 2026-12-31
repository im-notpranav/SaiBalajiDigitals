/**
 * Owner, 2026-12-31: the client's order figures by date, the Order Status list with its two ages, the
 * order's details without rates, and Recce and estimation requests that carry a location and go
 * straight to the CSM, who corrects them and makes the Recce or the quotation.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, clientData, makeOrder, makeUser, prisma, uniq } from "./helpers";

type U = Awaited<ReturnType<typeof makeUser>>;
const PORTAL = "/api/client-portal/orders";
const MINE = "/api/client-portal/requests";
const OFFICE = "/api/client-requests";
const AREA = uniq("Dec31 Area ");
const MEDIA = uniq("Dec31 Media ");
const DAY = 86_400_000;
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.parse(`${today()}T00:00:00Z`) - n * DAY).toISOString().slice(0, 10);

let csm: U, backup: U, otherCsm: U, head: U, paster: U, login: U, stranger: U;
let client: { id: number; name: string };

async function company(over: object = {}) {
  const made = await prisma.client.create({ data: clientData({ name: uniq("Dec31 Co "), ...over }) });
  const user = await makeUser("CLIENT");
  await prisma.user.update({ where: { id: user.id }, data: { client_id: made.id } });
  return { client: made, login: user };
}
async function orderOf(clientId: number, daysOld = 0, opts: Parameters<typeof makeOrder>[1] = {}, data: object = {}) {
  const made = await makeOrder(csm, opts);
  const at = new Date(Date.now() - daysOld * DAY);
  await prisma.order.update({ where: { id: made.order.id }, data: { client_id: clientId, date: at, created_at: at, ...data } });
  return made;
}

beforeAll(async () => {
  [csm, backup, otherCsm, head, paster] = await Promise.all([makeUser("CSM"), makeUser("CSM"), makeUser("CSM"), makeUser("OPERATIONS_HEAD"), makeUser("PASTER")]);
  ({ client, login } = await company({ csm_user_id: csm.id, backup_csm_user_id: backup.id }));
  ({ login: stranger } = await company({ csm_user_id: otherCsm.id }));
  await addMasters({ media: [MEDIA], locations: [AREA] });
});

describe("the client's orders by date", () => {
  it("counts orders, amount and pieces in the range, in all and in each state", async () => {
    const co = await company();
    await orderOf(co.client.id, 2);
    await orderOf(co.client.id, 3, { installed: true });
    await orderOf(co.client.id, 200);
    const get = (from: string, to = today(), by: U = co.login) => as(by).get(`${PORTAL}/figures`).query({ from, to });
    const recent = await get(daysAgo(30));
    expect(recent.status, JSON.stringify(recent.body)).toBe(200);
    expect(recent.body.total).toEqual({ orders: 2, amount: 2000, qty: 2 });
    expect(recent.body.states.received).toEqual({ orders: 1, amount: 1000, qty: 1 });
    expect(recent.body.states.billing).toEqual({ orders: 1, amount: 1000, qty: 1 });
    expect((await get(daysAgo(365))).body.total.orders).toBe(3);
    expect((await get(daysAgo(365), today(), stranger)).body.total.orders).toBe(0);
    expect((await get("2026-13-01")).status).toBe(400);
    expect((await get(today(), daysAgo(2))).status).toBe(400);
    expect((await get(daysAgo(30), today(), csm)).status).toBe(403);
  });

  it("counts the first and the last day of the range in India time", async () => {
    const co = await company();
    const { order } = await makeOrder(csm);
    // 00:30 on 2 November in India is still 1 November in UTC.
    await prisma.order.update({ where: { id: order.id }, data: { client_id: co.client.id, date: new Date("2026-11-01T19:00:00Z") } });
    const on = async (d: string) => (await as(co.login).get(`${PORTAL}/figures`).query({ from: d, to: d })).body.total.orders;
    expect([await on("2026-11-01"), await on("2026-11-02")]).toEqual([0, 1]);
  });
});

describe("Order Status", () => {
  it("lists number, store, area, amount, state and both ages, and finds by any of them", async () => {
    const co = await company();
    const made = await orderOf(co.client.id, 14);
    const waiting = await orderOf(co.client.id, 14, { produced: true });
    await prisma.orderItem.updateMany({ where: { order_id: waiting.order.id }, data: { production_completed_at: new Date() } });
    const paid = await orderOf(co.client.id, 14, { installed: true }, { status: "Completed" });
    const get = async (q: object = {}) => {
      const r = await as(co.login).get(`${PORTAL}/status`).query({ from: daysAgo(90), to: today(), ...q });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body;
    };
    const all = await get();
    expect(all.total).toBe(3);
    const row = (id: number) => all.orders.find((o: { id: number }) => o.id === id);
    // 14 days hold two Sundays.
    expect(row(made.order.id)).toMatchObject({ order_no: made.order.order_no, stores: [{ store_name: made.store.store_name, location: "Hyderabad" }], order_amount: 1000, state: "received", order_days: 12, state_days: 12 });
    expect(row(waiting.order.id)).toMatchObject({ state: "installation", order_days: 12, state_days: 0 });
    expect(row(paid.order.id)).toMatchObject({ state: "completed", state_days: null });
    expect((await get({ state: "installation" })).orders.map((o: { id: number }) => o.id)).toEqual([waiting.order.id]);
    expect((await get({ q: made.store.store_name.toLowerCase() })).orders.map((o: { id: number }) => o.id)).toEqual([made.order.id]);
    expect((await as(co.login).get(`${PORTAL}/status`).query({ state: "nowhere" })).status).toBe(400);
    expect((await as(csm).get(`${PORTAL}/status`)).status).toBe(403);
  });

  it("says how many open orders the dates leave out", async () => {
    const co = await company();
    await orderOf(co.client.id, 200);
    await orderOf(co.client.id, 200, { installed: true }, { status: "Completed" });
    const r = await as(co.login).get(`${PORTAL}/status`).query({ from: daysAgo(30), to: today() });
    expect(r.body).toMatchObject({ total: 0, older_open: { orders: 1, from: daysAgo(200) } });
  });

  it("opens the order's own details, with its value but no rate, line amount or staff name", async () => {
    const co = await company();
    const { order } = await orderOf(co.client.id, 1);
    const r = await as(co.login).get(`${PORTAL}/${order.id}`);
    expect(r.body).toMatchObject({ order_no: order.order_no, order_amount: 1000, state: "received" });
    for (const body of [r.body, (await as(co.login).get(`${PORTAL}/status`).query({ from: daysAgo(30), to: today() })).body.orders]) {
      const text = JSON.stringify(body);
      expect(text).not.toMatch(/"(rate|amount|creator_name|created_by|invoices|adjustments|assignments|machine_id)"/);
      expect(text).not.toContain(csm.name);
    }
    expect((await as(stranger).get(`${PORTAL}/${order.id}`)).status).toBe(404);
  });
});

describe("Recce and estimation requests", () => {
  const send = async (over: object = {}) => {
    const r = await as(login).post(MINE).send({ kind: "RECCE", store_name: "Kukatpally", area_name: AREA.toLowerCase(), description: "Measure the front board", lat: 17.4948, lng: 78.3996, ...over });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body;
  };
  const told = (u: U, id: number) => prisma.notification.findMany({ where: { user_id: u.id, link: `request/${id}` }, orderBy: { id: "asc" } });

  it("carry the location to the client's CSM and backup, and to no other CSM", async () => {
    expect((await as(login).get(`${MINE}/options`)).body.areas).toContain(AREA);
    const t = await send();
    expect(t).toMatchObject({ kind_label: "Recce request", area_name: AREA, lat: 17.4948, lng: 78.3996, status: "OPEN" });
    for (const u of [csm, backup]) {
      const [n] = await told(u, t.id);
      expect(n!.body).toContain(`Recce request, Kukatpally, ${AREA}`);
    }
    expect(await told(otherCsm, t.id)).toHaveLength(0);
    expect((await as(otherCsm).get(`${OFFICE}/${t.id}`)).status).toBe(404);
  });

  it("need an area for a Recce, and a whole map point", async () => {
    const post = async (b: object) => (await as(login).post(MINE).send({ kind: "RECCE", store_name: "A", area_name: AREA, description: "Measure it", ...b })).status;
    expect(await post({ area_name: "" })).toBe(400);
    expect(await post({ lat: 17.4 })).toBe(400);
    expect(await post({ lat: 170, lng: 78 })).toBe(400);
    expect(await post({ kind: "ESTIMATION", area_name: "" })).toBe(201);
    // An area we do not list is kept as typed, for the CSM to match.
    expect((await send({ area_name: "Beyond The Hills" })).area_name).toBe("Beyond The Hills");
  });

  it("are corrected by the CSM, with what was there before kept on our side", async () => {
    const t = await send();
    const body = { store_name: "Kukatpally Main", area_name: AREA, address: "Road 3", contact_name: "", contact_phone: "", description: "Measure the front board" };
    const r = await as(csm).post(`${OFFICE}/${t.id}/edit`).send(body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ store_name: "Kukatpally Main", address: "Road 3", lat: 17.4948, status: "OPEN" });
    expect(r.body.history.at(-1)).toMatchObject({ for_client: false, text: "Before: store name: Kukatpally; address: empty" });
    const seen = (await as(login).get(`${MINE}/${t.id}`)).body;
    expect(seen.history.at(-1).text).toBe("Details corrected: store name, address");
    const events = await prisma.clientTicketEvent.count({ where: { ticket_id: t.id } });
    await as(csm).post(`${OFFICE}/${t.id}/edit`).send(body);
    expect(await prisma.clientTicketEvent.count({ where: { ticket_id: t.id } })).toBe(events);
    expect((await as(csm).post(`${OFFICE}/${t.id}/edit`).send({ ...body, area_name: "" })).status).toBe(400);
    expect((await as(otherCsm).post(`${OFFICE}/${t.id}/edit`).send(body)).status).toBe(404);
    expect((await as(login).post(`${OFFICE}/${t.id}/edit`).send(body)).status).toBe(403);
    expect((await as(head).post(`${OFFICE}/${t.id}/edit`).send(body)).status).toBe(403);
  });

  it("are accepted by sending the Recce or making the quotation; the other kinds still need accepting", async () => {
    const recce = await send();
    expect((await as(csm).get(`${OFFICE}/${recce.id}`)).body.can).toMatchObject({ edit: true, accept: true, recce: true, quote: true });
    const given = await as(csm).post(`${OFFICE}/${recce.id}/recce`).send({ paster_id: paster.id, store_name: "Kukatpally", area_name: AREA });
    expect(given.status, JSON.stringify(given.body)).toBe(201);
    expect(given.body).toMatchObject({ status: "IN_PROGRESS", late: false });
    expect(given.body.recces).toHaveLength(1);

    const estimate = await send({ kind: "ESTIMATION" });
    const quote = await as(csm).post("/api/quotations").send({
      client_id: client.id, request_id: estimate.id, subject: "Estimation for boards",
      items: [{ store_name: "Kukatpally", area_name: AREA, description: MEDIA, width_in: 12, height_in: 12, qty: 1, rate: 50 }],
    });
    expect(quote.status, JSON.stringify(quote.body)).toBe(201);
    const seen = (await as(login).get(`${MINE}/${estimate.id}`)).body;
    expect(seen.status).toBe("IN_PROGRESS");
    expect(seen.history.map((h: { text: string }) => h.text)).toEqual(["Request sent", "Request accepted"]);

    const repair = await send({ kind: "REPAIR" });
    expect((await as(csm).get(`${OFFICE}/${repair.id}`)).body.can).toMatchObject({ recce: false, quote: false });
    expect((await as(csm).post(`${OFFICE}/${repair.id}/recce`).send({ paster_id: paster.id, store_name: "A", area_name: AREA })).status).toBe(409);
  });
});
