/**
 * Requests and complaints from the client's login (owner, 2026-12-27): who sees each, the path from
 * sent to resolved, declining, reopening, photos, the work made from a request, and late alerts.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeOrder, makeUser, prisma, uniq, clientData } from "./helpers";
import { sendLateTicketAlerts } from "../../src/services/client-ticket-alerts";

const JPEG = readFileSync(path.join(__dirname, "fixtures/recce-land.jpg"));
const HOUR = 3_600_000;
const MINE = "/api/client-portal/requests";
const OFFICE = "/api/client-requests";
const AREA = uniq("Req Area ");
const MEDIA = uniq("Req Media ");

type U = Awaited<ReturnType<typeof makeUser>>;
let boss: U, admin: U, head: U, csm: U, backup: U, otherCsm: U, paster: U;
let client: { id: number; name: string }, login: U, otherLogin: U;

async function company(over: object = {}) {
  const made = await prisma.client.create({ data: clientData({ name: uniq("Request Co "), ...over }) });
  const user = await makeUser("CLIENT");
  await prisma.user.update({ where: { id: user.id }, data: { client_id: made.id } });
  return { client: made, login: user };
}
const send = async (over: object = {}, by: U = login) => {
  const r = await as(by).post(MINE).send({ kind: "REPAIR", store_name: "Kukatpally", description: "Board light is not working", ...over });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};
const complain = (over: object = {}, by: U = login) => send({ kind: "COMPLAINT", complaint_type: "DELAY", store_name: undefined, description: "The work is late by a week", ...over }, by);
const accept = async (id: number, over: object = { chargeable: false }) => {
  const r = await as(csm).post(`${OFFICE}/${id}/accept`).send(over);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const alerts = (u: U, link: string) => prisma.notification.findMany({ where: { user_id: u.id, link }, orderBy: { id: "asc" } });

beforeAll(async () => {
  [boss, admin, head, csm, backup, otherCsm, paster] = await Promise.all([
    makeUser("ADMIN", { is_super_admin: true }),
    makeUser("ADMIN"),
    makeUser("OPERATIONS_HEAD"),
    makeUser("CSM"),
    makeUser("CSM"),
    makeUser("CSM"),
    makeUser("PASTER"),
  ]);
  ({ client, login } = await company({ csm_user_id: csm.id, backup_csm_user_id: backup.id }));
  ({ login: otherLogin } = await company({ csm_user_id: otherCsm.id }));
  await addMasters({ media: [MEDIA], locations: [AREA] });
});

describe("sending", () => {
  it("numbers requests and complaints apart, even when sent together", async () => {
    const [a, b, c] = await Promise.all([send(), send({ kind: "BRANDING" }), complain()]);
    expect(a.ticket_no).toMatch(/^REQ\d{4,}$/);
    expect(b.ticket_no).toMatch(/^REQ\d{4,}$/);
    expect(a.ticket_no).not.toBe(b.ticket_no);
    expect(c.ticket_no).toMatch(/^CMP\d{4,}$/);
    expect(c).toMatchObject({ status: "OPEN", complaint_label: "Delay", order: null });
  });

  it("takes any of the client's own orders, or none, and refuses another client's", async () => {
    const { order } = await makeOrder(csm);
    await prisma.order.update({ where: { id: order.id }, data: { client_id: client.id } });
    expect((await complain({ order_id: order.id })).order.order_no).toBe(order.order_no);
    expect((await as(login).get(`${MINE}/options`)).body.orders.map((o: { id: number }) => o.id)).toContain(order.id);
    expect((await as(otherLogin).get(`${MINE}/options`)).body.orders.map((o: { id: number }) => o.id)).not.toContain(order.id);
    const r = await as(otherLogin).post(MINE).send({ kind: "COMPLAINT", complaint_type: "DELAY", order_id: order.id, description: "Not my order" });
    expect(r.status).toBe(400);
  });

  it("checks what is needed", async () => {
    const post = async (b: object) => (await as(login).post(MINE).send(b)).status;
    expect(await post({ kind: "REPAIR", description: "No store given" })).toBe(400);
    expect(await post({ kind: "COMPLAINT", description: "No type given" })).toBe(400);
    expect(await post({ kind: "BRANDING", store_name: "A", description: " " })).toBe(400);
    expect(await post({ kind: "PAINTING", store_name: "A", description: "Not a kind" })).toBe(400);
    expect((await as(csm).post(MINE).send({ kind: "REPAIR", store_name: "A", description: "Staff cannot send" })).status).toBe(403);
    const unlinked = await makeUser("CLIENT");
    expect((await as(unlinked).get(MINE)).status).toBe(409);
  });
});

describe("who sees what", () => {
  it("a request: its CSM, the backup, the Admins and the Operations Head, and no one else", async () => {
    const t = await send();
    const seen = async (u: U) => (await as(u).get(`${OFFICE}/${t.id}`)).status;
    for (const u of [csm, backup, admin, boss, head]) expect(await seen(u), u.role).toBe(200);
    expect(await seen(otherCsm)).toBe(404);
    for (const u of [paster, login]) expect(await seen(u), u.role).toBe(403);
    expect((await as(otherLogin).get(`${MINE}/${t.id}`)).status).toBe(404);
    const link = `request/${t.id}`;
    expect(await alerts(csm, link)).toHaveLength(1);
    expect(await alerts(backup, link)).toHaveLength(1);
    expect(await alerts(admin, link)).toHaveLength(0);
  });

  it("a complaint: the Super Admin alone, everywhere", async () => {
    const t = await complain();
    const link = `complaint/${t.id}`;
    expect((await as(boss).get(`${OFFICE}/${t.id}`)).status).toBe(200);
    expect((await as(boss).get(`${OFFICE}?type=complaint&q=${t.ticket_no}`)).body.total).toBe(1);
    expect((await as(boss).get(`${OFFICE}/counts`)).body.complaints).toBeGreaterThan(0);
    expect(await alerts(boss, link)).toHaveLength(1);
    for (const u of [admin, head, csm, backup]) {
      expect((await as(u).get(`${OFFICE}/${t.id}`)).status, u.role).toBe(404);
      expect((await as(u).get(`${OFFICE}?type=complaint&state=all`)).body.total, u.role).toBe(0);
      expect((await as(u).get(`${OFFICE}/counts`)).body.complaints, u.role).toBe(0);
      expect((await as(u).post(`${OFFICE}/${t.id}/messages`).send({ body: "Hello" })).status, u.role).toBeGreaterThanOrEqual(403);
      expect((await as(u).post(`${OFFICE}/${t.id}/resolve`).send({ note: "Done now" })).status, u.role).toBeGreaterThanOrEqual(403);
      expect(await alerts(u, link), u.role).toHaveLength(0);
    }
    // The audit log is read by every Admin.
    const logged = await prisma.auditLog.count({ where: { table_name: { startsWith: "ClientTicket" } } });
    expect(logged).toBe(0);
  });

  it("the Operations Head changes nothing", async () => {
    const t = await send();
    for (const [step, b] of [["accept", { chargeable: true }], ["messages", { body: "Hi" }], ["decline", { reason: "Not ours" }], ["assign", { csm_user_id: csm.id }]] as const)
      expect((await as(head).post(`${OFFICE}/${t.id}/${step}`).send(b)).status, step).toBe(403);
    expect((await as(head).get(`${OFFICE}/${t.id}`)).body.can).toMatchObject({ message: false, accept: false, decline: false });
    expect((await as(head).put(`${OFFICE}/settings`).send({ request_hours: 5, complaint_hours: 5 })).status).toBe(403);
  });
});

describe("a request from sent to resolved", () => {
  it("is accepted free or chargeable, talked on, resolved, reopened once in time, then stays closed", async () => {
    const t = await send();
    expect((await as(csm).post(`${OFFICE}/${t.id}/resolve`).send({ note: "Fixed it" })).status).toBe(409);
    expect((await as(csm).post(`${OFFICE}/${t.id}/accept`).send({})).status).toBe(400);
    await accept(t.id, { chargeable: true });
    expect((await as(backup).post(`${OFFICE}/${t.id}/accept`).send({ chargeable: false })).status).toBe(409);
    expect((await as(csm).post(`${OFFICE}/${t.id}/messages`).send({ body: "We come tomorrow" })).status).toBe(200);
    expect((await as(login).post(`${MINE}/${t.id}/messages`).send({ body: "Thank you" })).status).toBe(201);
    expect((await as(login).post(`${MINE}/${t.id}/cancel`)).status).toBe(409);

    const seen = (await as(login).get(`${MINE}/${t.id}`)).body;
    expect(seen).toMatchObject({ status: "IN_PROGRESS", chargeable: true });
    expect(seen.messages.map((m: { author: string }) => m.author)).toEqual(["Sai Balaji Digitals", login.name]);
    // No staff name reaches the client.
    expect(JSON.stringify(seen)).not.toContain(csm.name);

    expect((await as(csm).post(`${OFFICE}/${t.id}/resolve`).send({ note: "Light changed" })).body.status).toBe("RESOLVED");
    expect((await as(login).post(`${MINE}/${t.id}/messages`).send({ body: "Hello?" })).status).toBe(409);
    expect((await as(login).post(`${MINE}/${t.id}/reopen`).send({ reason: "" })).status).toBe(400);
    expect((await as(otherLogin).post(`${MINE}/${t.id}/reopen`).send({ reason: "Not mine" })).status).toBe(404);
    const again = await as(login).post(`${MINE}/${t.id}/reopen`).send({ reason: "It went off again" });
    expect(again.body).toMatchObject({ status: "OPEN", closed_at: null, chargeable: null });
    expect((await alerts(csm, `request/${t.id}`)).at(-1)!.title).toContain("reopened");

    await accept(t.id);
    await as(csm).post(`${OFFICE}/${t.id}/resolve`).send({ note: "Wiring changed" });
    await prisma.clientTicket.update({ where: { id: t.id }, data: { closed_at: new Date(Date.now() - 7 * 24 * HOUR - 60_000) } });
    expect((await as(login).get(`${MINE}/${t.id}`)).body.can.reopen).toBe(false);
    expect((await as(login).post(`${MINE}/${t.id}/reopen`).send({ reason: "Off again" })).status).toBe(409);
  });

  it("is accepted once when two press together", async () => {
    const t = await send();
    const both = await Promise.all([csm, backup].map((u) => as(u).post(`${OFFICE}/${t.id}/accept`).send({ chargeable: false })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it("the client cancels it while nobody has accepted it", async () => {
    const t = await send();
    expect((await as(login).post(`${MINE}/${t.id}/cancel`)).body.status).toBe("CANCELLED");
    expect((await as(csm).post(`${OFFICE}/${t.id}/accept`).send({ chargeable: false })).status).toBe(409);
  });

  it("only the Admin declines it; the CSM asks", async () => {
    const t = await send({ kind: "NEW_SIGNAGE" });
    expect((await as(csm).post(`${OFFICE}/${t.id}/decline`).send({ reason: "Too far" })).status).toBe(403);
    const asked = await as(csm).post(`${OFFICE}/${t.id}/ask-decline`).send({ reason: "Too far" });
    expect(asked.body.decline_ask.reason).toBe("Too far");
    expect(await alerts(admin, `request/${t.id}`)).toHaveLength(1);
    // The client is not told of the asking.
    expect(JSON.stringify((await as(login).get(`${MINE}/${t.id}`)).body)).not.toContain("Too far");
    expect((await as(admin).post(`${OFFICE}/${t.id}/keep`).send({ reason: "Good client" })).body.decline_ask).toBeNull();
    expect((await as(admin).post(`${OFFICE}/${t.id}/decline`).send({ reason: "We do not work there" })).body.status).toBe("DECLINED");
    const seen = (await as(login).get(`${MINE}/${t.id}`)).body;
    expect(seen).toMatchObject({ status: "DECLINED", close_note: "We do not work there", can: { reopen: false } });
  });

  it("of a client with no CSM waits for the Admin to give it to one", async () => {
    const lone = await company();
    const t = await send({}, lone.login);
    expect(await alerts(admin, `request/${t.id}`)).toHaveLength(1);
    expect((await as(admin).get(`${OFFICE}/counts`)).body.requests).toBeGreaterThan(0);
    expect((await as(otherCsm).get(`${OFFICE}/${t.id}`)).status).toBe(404);
    expect((await as(admin).post(`${OFFICE}/${t.id}/assign`).send({ csm_user_id: paster.id })).status).toBe(400);
    const given = await as(admin).post(`${OFFICE}/${t.id}/assign`).send({ csm_user_id: otherCsm.id });
    expect(given.body.csms).toEqual([otherCsm.name]);
    expect((await as(otherCsm).get(`${OFFICE}/${t.id}`)).body.can.accept).toBe(true);
    expect(await alerts(otherCsm, `request/${t.id}`)).toHaveLength(1);
    const own = await send();
    expect((await as(admin).post(`${OFFICE}/${own.id}/assign`).send({ csm_user_id: otherCsm.id })).status).toBe(409);
  });
});

describe("a complaint", () => {
  it("is taken up by the Super Admin's first answer and resolved by them", async () => {
    const t = await complain({ complaint_type: "STAFF" });
    const answered = await as(boss).post(`${OFFICE}/${t.id}/messages`).send({ body: "I am looking into it" });
    expect(answered.body.status).toBe("IN_PROGRESS");
    for (const [step, b] of [["accept", {}], ["decline", { reason: "No reason" }], ["assign", { csm_user_id: csm.id }]] as const)
      expect((await as(boss).post(`${OFFICE}/${t.id}/${step}`).send(b)).status, step).toBe(409);
    expect((await as(boss).post(`${OFFICE}/${t.id}/resolve`).send({ note: "Spoke to the team" })).body.status).toBe("RESOLVED");
    const seen = (await as(login).get(`${MINE}/${t.id}`)).body;
    expect(seen.close_note).toBe("Spoke to the team");
    expect(JSON.stringify(seen)).not.toContain(boss.name);
  });
});

describe("photos", () => {
  const add = (u: U, id: number, data = JPEG) => as(u).post(`${MINE}/${id}/photos`).set("Content-Type", "image/jpeg").send(data);
  it("takes up to 5, for the client and whoever may open it", async () => {
    const t = await complain();
    expect((await add(login, t.id, Buffer.from("not a photo"))).status).toBe(400);
    expect((await add(otherLogin, t.id)).status).toBe(404);
    for (let i = 0; i < 5; i++) expect((await add(login, t.id)).status).toBe(201);
    expect((await add(login, t.id)).status).toBe(409);
    const [photo] = (await as(login).get(`${MINE}/${t.id}`)).body.photos;
    const got = await as(boss).get(`${OFFICE}/${t.id}/photos/${photo}`);
    expect(got.status).toBe(200);
    expect(Buffer.compare(got.body, JPEG)).toBe(0);
    expect((await as(login).get(`${MINE}/${t.id}/photos/${photo}`)).status).toBe(200);
    for (const u of [admin, csm, head]) expect((await as(u).get(`${OFFICE}/${t.id}/photos/${photo}`)).status, u.role).toBe(404);
    expect((await as(otherLogin).get(`${MINE}/${t.id}/photos/${photo}`)).status).toBe(404);
    // Not through another request's address either.
    const mineToo = await complain({}, otherLogin);
    expect((await as(otherLogin).get(`${MINE}/${mineToo.id}/photos/${photo}`)).status).toBe(404);
  });
});

describe("work made from a request", () => {
  const orderBody = (request_id: number, name = client.name) => ({
    client_name: name,
    date: new Date().toISOString().slice(0, 10),
    request_id,
    stores: [{ store_name: "Kukatpally", location: AREA, items: [{ media: MEDIA, width_inches: 12, height_inches: 12, qty: 1, rate: 777 }] }],
  });
  const quoteBody = (request_id: number, client_id = client.id) => ({
    client_id,
    request_id,
    subject: "Quotation for boards",
    items: [{ store_name: "Main", area_name: AREA, description: MEDIA, width_in: 12, height_in: 12, qty: 1, rate: 777 }],
  });

  it("links the Recce, quotation and order, and shows the client the progress without amounts", async () => {
    const t = await send({ kind: "NEW_SIGNAGE" });
    expect((await as(csm).post("/api/orders").send(orderBody(t.id))).status).toBe(409);
    await accept(t.id, {});
    const recce = await as(csm).post(`${OFFICE}/${t.id}/recce`).send({ paster_id: paster.id, store_name: "Kukatpally", area_name: AREA });
    expect(recce.status, JSON.stringify(recce.body)).toBe(201);
    expect(recce.body.recces).toHaveLength(1);
    expect(await prisma.recce.findFirstOrThrow({ where: { request_id: t.id } })).toMatchObject({ client_id: client.id, created_by: paster.id, assigned_by: csm.id });

    const quote = await as(csm).post("/api/quotations").send(quoteBody(t.id));
    expect(quote.status, JSON.stringify(quote.body)).toBe(201);
    expect((await as(login).get(`${MINE}/${t.id}`)).body.quotations).toEqual([]);
    const sent = await as(csm).put(`/api/quotations/${quote.body.id}/status`).send({ status: "SENT" });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);

    const order = await as(csm).post("/api/orders").send(orderBody(t.id));
    expect(order.status, JSON.stringify(order.body)).toBe(201);
    const seen = (await as(login).get(`${MINE}/${t.id}`)).body;
    expect(seen.quotations).toHaveLength(1);
    expect(seen.orders).toEqual([expect.objectContaining({ order_no: order.body.order_no, stage: expect.any(String) })]);
    expect(seen.visits).toEqual([expect.objectContaining({ done: false })]);
    // Without its times: their milliseconds can be 777 too.
    expect(JSON.stringify(seen).replace(/"\d{4}-\d\d-\d\dT[^"]*"/g, "")).not.toContain("777");
    expect(seen.history.map((h: { text: string }) => h.text).join("|")).toMatch(/sent.*accepted.*Site visit.*Quotation.*Order/);
  });

  it("refuses another client, another CSM's request and a complaint", async () => {
    const t = await send();
    await accept(t.id);
    const other = await prisma.client.create({ data: clientData({ name: uniq("Else "), csm_user_id: csm.id }) });
    expect((await as(csm).post("/api/orders").send(orderBody(t.id, other.name))).status).toBe(400);
    expect((await as(csm).post("/api/quotations").send(quoteBody(t.id, other.id))).status).toBe(400);
    expect((await as(otherCsm).post(`${OFFICE}/${t.id}/recce`).send({ paster_id: paster.id, store_name: "A", area_name: AREA })).status).toBe(404);
    const c = await complain();
    expect((await as(csm).post("/api/orders").send(orderBody(c.id))).status).toBe(404);
    expect(await prisma.order.count({ where: { client_id: other.id } })).toBe(0);
  });
});

describe("time limits", () => {
  it("are the Admin's to set", async () => {
    expect((await as(csm).get(`${OFFICE}/settings`)).status).toBe(403);
    expect((await as(admin).put(`${OFFICE}/settings`).send({ request_hours: 0, complaint_hours: 24 })).status).toBe(400);
    expect((await as(admin).put(`${OFFICE}/settings`).send({ request_hours: 10, complaint_hours: 20 })).body).toEqual({ request_hours: 10, complaint_hours: 20 });
    await as(admin).put(`${OFFICE}/settings`).send({ request_hours: 24, complaint_hours: 24 });
  });

  it("alerts the CSMs and Operations Head of a late request, the Super Admin alone of a late complaint, once", async () => {
    const [r, c, fresh] = [await send(), await complain(), await send()];
    await prisma.clientTicket.updateMany({ where: { id: { in: [r.id, c.id] } }, data: { waiting_since: new Date(Date.now() - 25 * HOUR) } });
    expect((await as(csm).get(`${OFFICE}/${r.id}`)).body.late).toBe(true);
    await sendLateTicketAlerts();
    await sendLateTicketAlerts();
    const late = async (u: U, link: string) => (await alerts(u, link)).filter((n) => n.title.startsWith("Late")).length;
    for (const u of [csm, backup, head]) expect(await late(u, `request/${r.id}`), u.role).toBe(1);
    expect(await late(admin, `request/${r.id}`)).toBe(0);
    expect(await late(boss, `complaint/${c.id}`)).toBe(1);
    for (const u of [csm, head, admin]) expect(await late(u, `complaint/${c.id}`), u.role).toBe(0);
    expect(await late(csm, `request/${fresh.id}`)).toBe(0);
  });
});

it("moves to the kept client when two clients are merged", async () => {
  const gone = await company({ csm_user_id: csm.id });
  const t = await send({}, gone.login);
  const r = await as(boss).post("/api/master-library/merge").send({ kind: "CLIENT", keep_id: client.id, merge_ids: [gone.client.id] });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect((await as(login).get(`${MINE}/${t.id}`)).status).toBe(200);
});
