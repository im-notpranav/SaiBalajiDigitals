/**
 * Leads and the Telecaller role (owner, 2026-12-27): numbering, who sees and does what, the
 * path to an order through a Recce or a quotation, lost and reopened, turnaround times and alerts.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeUser, prisma, uniq, clientData } from "./helpers";
import { sendFollowUpReminders, sendLateLeadAlerts } from "../../src/services/lead-alerts";
import { istToday } from "../../src/utils/leads";

type U = Awaited<ReturnType<typeof makeUser>>;
let caller: U, caller2: U, csm: U, csm2: U, head: U, admin: U, paster: U;
const AREA = uniq("Lead Area ");
const MEDIA = uniq("Lead Media ");
let n = 0;
const mobile = () => `9${String(Date.now()).slice(-6)}${String(++n).padStart(3, "0")}`;
const day = (add: number) => new Date(+istToday() + add * 86_400_000).toISOString().slice(0, 10);
const body = (over: object = {}) => ({
  company_name: uniq("Company "),
  contact_name: "Ravi",
  mobile: mobile(),
  area_name: "Kondapur",
  source: "Meta Ads",
  requirements: "Shop board",
  ...over,
});
const add = async (over: object = {}, by: U = caller) => {
  const r = await as(by).post("/api/leads").send(body(over));
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};
const followUp = (id: number, over: object = {}, by: U = csm) =>
  as(by).post(`/api/leads/${id}/follow-ups`).send({ method: "CALL", notes: "Asked for a price", next_date: day(2), ...over });
const notesOf = (u: U, leadId: number) => prisma.notification.findMany({ where: { user_id: u.id, link: `lead/${leadId}` }, orderBy: { id: "asc" } });
const orderBody = (client: string, lead_id?: number) => ({
  client_name: client,
  date: new Date().toISOString().slice(0, 10),
  lead_id,
  stores: [{ store_name: uniq("Store "), location: AREA, items: [{ media: MEDIA, width_inches: 12, height_inches: 12, qty: 1, rate: 100 }] }],
});
const quoteBody = (over: object) => ({
  subject: "Quotation for boards",
  items: [{ store_name: "Main", area_name: AREA, description: MEDIA, width_in: 12, height_in: 12, qty: 1, rate: 100 }],
  ...over,
});

beforeAll(async () => {
  [caller, caller2, csm, csm2, head, admin, paster] = await Promise.all([
    makeUser("TELECALLER"),
    makeUser("TELECALLER"),
    makeUser("CSM"),
    makeUser("CSM"),
    makeUser("OPERATIONS_HEAD"),
    makeUser("ADMIN"),
    makeUser("PASTER"),
  ]);
  await addMasters({ media: [MEDIA], locations: [AREA] });
});

describe("adding a lead", () => {
  it("numbers leads SBDL0001 on, one after another, even when added together", async () => {
    const made = await Promise.all([add(), add(), add()]);
    const nos = made.map((l) => l.lead_no as string);
    nos.forEach((x) => expect(x).toMatch(/^SBDL\d{4,}$/));
    const nums = nos.map((x) => Number(x.slice(4))).sort((a, b) => a - b);
    expect(new Set(nums).size).toBe(3);
    expect(nums[2] - nums[0]).toBe(2);
    expect(made[0].created_at).toBeTruthy();
    expect(made[0].status).toBe("NEW");
  });

  it("needs the mobile number but not the email", async () => {
    expect((await as(caller).post("/api/leads").send(body({ mobile: "" }))).status).toBe(400);
    expect((await as(caller).post("/api/leads").send(body({ mobile: "12345" }))).status).toBe(400);
    expect((await as(caller).post("/api/leads").send(body({ email: "not-an-email" }))).status).toBe(400);
    expect((await as(caller).post("/api/leads").send(body({ source: "Nowhere" }))).status).toBe(400);
    for (const k of ["company_name", "contact_name", "area_name", "requirements"])
      expect((await as(caller).post("/api/leads").send(body({ [k]: " " }))).status, k).toBe(400);
    expect((await add({ email: "" })).email).toBeNull();
  });

  it("warns of a mobile number a lead or client already has, and still saves", async () => {
    const m = mobile();
    const lead = await add({ mobile: m, csm_user_id: csm.id });
    const client = await prisma.client.create({ data: clientData({ name: uniq("Phone Client "), contact_number: `0${m}`, csm_user_id: csm2.id }) });
    const r = await as(caller2).get(`/api/leads/check-mobile?mobile=${m}`);
    expect(r.body.matches).toEqual([
      expect.objectContaining({ kind: "client", company_name: client.name, csm: csm2.name }),
      expect.objectContaining({ kind: "lead", lead_no: lead.lead_no, company_name: lead.company_name, csm: csm.name }),
    ]);
    expect((await as(caller).get(`/api/leads/check-mobile?mobile=${m}&except=${lead.id}`)).body.matches).toHaveLength(1);
    await add({ mobile: m }, caller2);
  });

  it("is for Telecallers and Admins only", async () => {
    for (const u of [csm, head, paster]) expect((await as(u).post("/api/leads").send(body())).status, u.role).toBe(403);
    await add({}, admin);
  });
});

describe("who sees and assigns", () => {
  it("a Telecaller sees their own, a CSM those given to them, the Admin and Operations Head all", async () => {
    const lead = await add({ csm_user_id: csm.id });
    const seen = async (u: U) => (await as(u).get(`/api/leads/${lead.id}`)).status;
    expect(await seen(caller)).toBe(200);
    expect(await seen(caller2)).toBe(404);
    expect(await seen(csm)).toBe(200);
    expect(await seen(csm2)).toBe(404);
    expect(await seen(admin)).toBe(200);
    expect(await seen(head)).toBe(200);
    expect(await seen(paster)).toBe(403);
    const list = await as(caller2).get(`/api/leads?q=${lead.lead_no}`);
    expect(list.body.total).toBe(0);
    expect((await as(head).get(`/api/leads?q=${lead.lead_no}`)).body.leads[0]).toMatchObject({ lead_no: lead.lead_no, csm: { name: csm.name } });
  });

  it("the Telecaller assigns once; then only the Operations Head or Admin moves it", async () => {
    const lead = await add();
    expect((await notesOf(head, lead.id))[0].title).toContain("Lead to assign");
    expect((await as(caller2).post(`/api/leads/${lead.id}/assign`).send({ csm_user_id: csm.id })).status).toBe(404);
    expect((await as(caller).post(`/api/leads/${lead.id}/assign`).send({ csm_user_id: paster.id })).status).toBe(400);
    const r = await as(caller).post(`/api/leads/${lead.id}/assign`).send({ csm_user_id: csm.id });
    expect(r.body).toMatchObject({ status: "ASSIGNED", csm: { id: csm.id }, can: { assign: false } });
    expect(await notesOf(csm, lead.id)).toHaveLength(1);
    expect((await as(caller).post(`/api/leads/${lead.id}/assign`).send({ csm_user_id: csm2.id })).status).toBe(403);
    expect((await as(csm).post(`/api/leads/${lead.id}/assign`).send({ csm_user_id: csm2.id })).status).toBe(403);
    const moved = await as(head).post(`/api/leads/${lead.id}/assign`).send({ csm_user_id: csm2.id });
    expect(moved.status).toBe(200);
    expect(moved.body.csm.id).toBe(csm2.id);
    expect((await as(csm).get(`/api/leads/${lead.id}`)).status).toBe(404);
  });

  it("the Operations Head changes nothing else", async () => {
    const lead = await add({ csm_user_id: csm.id });
    for (const [path, b] of [
      ["follow-ups", { method: "CALL", notes: "x", next_date: day(1) }],
      ["lost", { reason: "OTHER", remark: "x" }],
      ["reopen", { reason: "x" }],
      ["recce", {}],
    ] as const)
      expect((await as(head).post(`/api/leads/${lead.id}/${path}`).send(b)).status, path).toBe(403);
    expect((await as(head).put(`/api/leads/${lead.id}`).send(body())).status).toBe(403);
    expect((await as(head).put("/api/leads/settings").send({})).status).toBe(403);
  });
});

describe("follow-ups and chat", () => {
  it("numbers follow-ups and needs the method, notes and next date", async () => {
    const lead = await add({ csm_user_id: csm.id });
    expect((await followUp(lead.id, { method: undefined })).status).toBe(400);
    expect((await followUp(lead.id, { notes: "" })).status).toBe(400);
    expect((await followUp(lead.id, { next_date: undefined })).status).toBe(400);
    expect((await followUp(lead.id, { next_date: day(-1) })).status).toBe(400);
    expect((await followUp(lead.id, {}, csm2)).status).toBe(404);
    expect((await followUp(lead.id, {}, caller)).status).toBe(403);
    await followUp(lead.id);
    const r = await followUp(lead.id, { method: "VISIT", next_date: day(5) });
    expect(r.body.follow_up_list.map((f: any) => [f.seq, f.method])).toEqual([[1, "CALL"], [2, "VISIT"]]);
    expect(r.body).toMatchObject({ status: "FOLLOW_UP", next_follow_up: day(5) });
  });

  it("chat reaches the CSM, the Telecaller and whoever above has written", async () => {
    const lead = await add({ csm_user_id: csm.id });
    const say = (u: U, text: string) => as(u).post(`/api/leads/${lead.id}/messages`).send({ body: text });
    const r = await say(head, "What is the status?");
    expect(r.status).toBe(201);
    expect(r.body.messages[0]).toMatchObject({ author_role: "OPERATIONS_HEAD", body: "What is the status?" });
    expect((await notesOf(csm, lead.id)).at(-1)!.title).toContain("Message");
    await say(csm, "Client asked for a day");
    expect((await notesOf(head, lead.id)).at(-1)!.body).toContain("Client asked for a day");
    expect((await notesOf(caller, lead.id)).filter((x) => x.title.startsWith("Message"))).toHaveLength(2);
    expect((await say(caller2, "hi")).status).toBe(404);
  });
});

describe("Recce and quotation on a lead", () => {
  it("gives out a Recce in the lead's name that only its CSM sees, and quotes from it", async () => {
    const lead = await add({ csm_user_id: csm.id });
    const ask = (over: object = {}) =>
      as(csm).post(`/api/leads/${lead.id}/recce`).send({ paster_id: paster.id, store_name: "Main", area_name: AREA, manager_name: "Ravi", manager_phone: lead.mobile, ...over });
    expect((await ask({ area_name: "Nowhere at all" })).status).toBe(400);
    expect((await ask({ paster_id: csm2.id })).status).toBe(400);
    const r = await ask();
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.status).toBe("RECCE");
    const id = r.body.recces[0].id;

    // The Paster cannot take it away from its lead, and need not pick a client.
    const draft = await as(paster).put(`/api/recces/${id}`).send({ client_id: null, store_name: "Main shop" });
    expect(draft.body).toMatchObject({ client_id: null, client_name: lead.company_name, lead: { lead_no: lead.lead_no } });
    expect(draft.body.missing).not.toContain("Pick the client.");

    const media = await prisma.media.findFirstOrThrow({ where: { name: MEDIA } });
    await prisma.recceWork.create({ data: { recce_id: id, seq: 1, media_id: media.id, media_name: MEDIA, placement: "", width_in: 24, height_in: 12, qty: 2 } });
    await prisma.recce.update({ where: { id }, data: { status: "SUBMITTED", submitted_at: new Date(), recce_no: uniq("RCE") } });
    expect((await as(csm).get(`/api/recces/${id}`)).status).toBe(200);
    expect((await as(csm2).get(`/api/recces/${id}`)).status).toBe(404);
    const lines = await as(csm).get(`/api/quotations/recce-lines?ids=${id}`);
    expect(lines.body).toMatchObject({ client_id: null, lead_id: lead.id });
    expect(lines.body.lines).toHaveLength(1);
  });

  it("quotes on the lead's details, hides the amount from the Telecaller, and follows the order's client", async () => {
    const lead = await add({ csm_user_id: csm.id });
    expect((await as(csm2).post("/api/quotations").send(quoteBody({ lead_id: lead.id }))).status).toBe(403);
    expect((await as(csm).post("/api/quotations").send(quoteBody({}))).status).toBe(400);
    const q = await as(csm).post("/api/quotations").send(quoteBody({ lead_id: lead.id }));
    expect(q.status, JSON.stringify(q.body)).toBe(201);
    expect(q.body).toMatchObject({ client_id: null, client_name: lead.company_name, client_label: lead.company_name, lead: { lead_no: lead.lead_no }, can_convert: true });
    expect((await as(csm).get(`/api/leads/${lead.id}`)).body.status).toBe("ASSIGNED");
    expect((await as(csm).put(`/api/quotations/${q.body.id}`).send(quoteBody({ subject: "Changed" }))).body.client_name).toBe(lead.company_name);
    expect((await as(csm).get("/api/quotations")).body.quotations.find((x: any) => x.id === q.body.id).lead_no).toBe(lead.lead_no);
    expect((await as(csm).get(`/api/quotations/${q.body.id}/pdf`)).status).toBe(200);

    await as(csm).put(`/api/quotations/${q.body.id}/status`).send({ status: "SENT" });
    const sent = await as(caller).get(`/api/leads/${lead.id}`);
    expect(sent.body.status).toBe("QUOTED");
    expect(sent.body.quotations[0]).toMatchObject({ quote_no: q.body.quote_no, status: "SENT" });
    expect(sent.body.quotations[0]).not.toHaveProperty("grand_total");
    expect((await as(head).get(`/api/leads/${lead.id}`)).body.quotations[0].grand_total).toBe(118);

    await as(csm).put(`/api/quotations/${q.body.id}/status`).send({ status: "APPROVED" });
    const client = await prisma.client.create({ data: clientData({ name: uniq("New Client "), csm_user_id: csm.id }) });
    const order = await as(csm).post("/api/orders").send(orderBody(client.name, lead.id));
    expect(order.status, JSON.stringify(order.body)).toBe(201);
    const item_ids = (await as(csm).get(`/api/quotations/${q.body.id}`)).body.items.map((i: any) => i.id);
    const conv = await as(csm).post(`/api/quotations/${q.body.id}/converted`).send({ order_id: order.body.id, item_ids });
    expect(conv.status, JSON.stringify(conv.body)).toBe(200);
    expect(conv.body).toMatchObject({ status: "CONVERTED", client_id: client.id, client_name: client.name });
  });
});

describe("order, lost and reopened", () => {
  it("an order converts the lead; a second one leaves it on the first", async () => {
    const client = await prisma.client.create({ data: { name: uniq("Deal Client ") } });
    const lead = await add({ csm_user_id: csm.id });
    expect((await as(csm2).post("/api/orders").send(orderBody(client.name, lead.id))).status).toBe(403);
    const first = await as(csm).post("/api/orders").send(orderBody(client.name, lead.id));
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const l = await as(caller).get(`/api/leads/${lead.id}`);
    expect(l.body).toMatchObject({ status: "CONVERTED", order_no: first.body.order_no, order_id: null });
    expect(l.body.stages.at(-1).state).toBe("done");
    expect((await notesOf(caller, lead.id)).at(-1)!.title).toContain("converted");
    expect((await as(csm).post("/api/orders").send(orderBody(client.name, lead.id))).status).toBe(201);
    expect((await as(csm).get(`/api/leads/${lead.id}`)).body.order_id).toBe(first.body.id);
    expect((await followUp(lead.id)).status).toBe(409);
    expect((await as(caller).post(`/api/leads/${lead.id}/reopen`).send({ reason: "x" })).status).toBe(409);
  });

  it("an order kept as a draft for a name awaiting approval converts the lead once it is made", async () => {
    const l = await add({ csm_user_id: csm.id });
    const [client, asked] = [uniq("Client "), uniq("Asked Media ")];
    await addMasters({ clients: [client] });
    const order = orderBody(client, l.id);
    order.stores[0]!.items[0]!.media = asked;
    const d = (await as(csm).post("/api/drafts").send({ form: order })).body.drafts[0];
    expect(d.status).toBe("WAITING");
    expect((await as(csm).get(`/api/leads/${l.id}`)).body.status).toBe("ASSIGNED");
    await as(csm).post("/api/master-library/requests").send({ kind: "MEDIA", name: asked, details: {} });
    const ask = await prisma.masterNameRequest.findFirstOrThrow({ where: { name: asked } });
    const r = await as(admin).post(`/api/master-library/requests/${ask.id}/approve`).send({ name: asked });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await as(csm).get(`/api/leads/${l.id}`)).body).toMatchObject({ status: "CONVERTED", order_no: expect.any(String) });
  });

  it("the CSM closes a lead with a reason; only its Telecaller or the Admin reopens it, on fresh clocks", async () => {
    const client = await prisma.client.create({ data: { name: uniq("Lost Client ") } });
    const lead = await add({ csm_user_id: csm.id });
    await followUp(lead.id);
    expect((await as(caller).post(`/api/leads/${lead.id}/lost`).send({ reason: "PRICE", remark: "x" })).status).toBe(403);
    expect((await as(csm).post(`/api/leads/${lead.id}/lost`).send({ reason: "PRICE" })).status).toBe(400);
    const lost = await as(csm).post(`/api/leads/${lead.id}/lost`).send({ reason: "PRICE", remark: "Wants half" });
    expect(lost.body).toMatchObject({ status: "LOST", lost_reason: "Price too high", next_follow_up: null });
    expect((await as(csm).post("/api/orders").send(orderBody(client.name, lead.id))).status).toBe(409);
    expect((await as(csm).post("/api/quotations").send(quoteBody({ lead_id: lead.id }))).status).toBe(409);

    expect((await as(csm).post(`/api/leads/${lead.id}/reopen`).send({ reason: "x" })).status).toBe(403);
    expect((await as(caller2).post(`/api/leads/${lead.id}/reopen`).send({ reason: "x" })).status).toBe(404);
    expect((await as(caller).post(`/api/leads/${lead.id}/reopen`).send({})).status).toBe(400);
    await prisma.lead.update({ where: { id: lead.id }, data: { round_started_at: new Date(Date.now() - 20 * 86_400_000), late_alerted: ["order"] } });
    const back = await as(caller).post(`/api/leads/${lead.id}/reopen`).send({ reason: "Client called back", csm_user_id: csm2.id });
    expect(back.body).toMatchObject({ status: "ASSIGNED", round: 2, csm: { id: csm2.id }, lost_reason: null, late: [] });
    expect(back.body.follow_up_list).toHaveLength(1);
    const again = await followUp(lead.id, {}, csm2);
    expect(again.body.follow_up_list.at(-1)).toMatchObject({ seq: 2, round: 2 });
  });
});

describe("turnaround times", () => {
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000);

  it("times the stages against the limits, and the list finds the same late leads", async () => {
    const lead = await add({ csm_user_id: csm.id });
    await prisma.lead.update({ where: { id: lead.id }, data: { round_started_at: ago(30), first_assigned_at: ago(25), assigned_at: ago(25) } });
    const l = (await as(csm).get(`/api/leads/${lead.id}`)).body;
    expect(l.stages.map((s: any) => [s.key, s.state, s.late])).toEqual([
      ["assign", "done", true],
      ["follow_up", "running", true],
      ["proposal", "waiting", false],
      ["order", "running", false],
    ]);
    expect(l.late).toEqual(["First follow-up"]);
    const late = await as(csm).get(`/api/leads?late=1&q=${lead.lead_no}`);
    expect(late.body.total).toBe(1);
    await followUp(lead.id);
    expect((await as(csm).get(`/api/leads?late=1&q=${lead.lead_no}`)).body.total).toBe(0);
    const sum = (await as(csm).get("/api/leads/summary")).body;
    expect(sum.stages.find((s: any) => s.key === "assign").done_late).toBeGreaterThanOrEqual(1);
  });

  it("alerts the CSM and the Operations Head once per stage", async () => {
    const lead = await add({ csm_user_id: csm.id });
    await prisma.lead.update({ where: { id: lead.id }, data: { assigned_at: ago(25) } });
    await sendLateLeadAlerts();
    await sendLateLeadAlerts();
    const late = async (u: U) => (await notesOf(u, lead.id)).filter((x) => x.title.startsWith("Late lead"));
    expect(await late(csm)).toHaveLength(1);
    expect(await late(head)).toHaveLength(1);
    expect(await late(caller)).toHaveLength(0);
    // Moved to another CSM, the clock and its alert start again.
    await as(admin).post(`/api/leads/${lead.id}/assign`).send({ csm_user_id: csm2.id });
    await sendLateLeadAlerts();
    expect(await late(csm2)).toHaveLength(0);
    await prisma.lead.update({ where: { id: lead.id }, data: { assigned_at: ago(25) } });
    await sendLateLeadAlerts();
    expect(await late(csm2)).toHaveLength(1);
  });

  it("reminds the CSM on the follow-up date, once", async () => {
    const lead = await add({ csm_user_id: csm.id });
    await followUp(lead.id, { next_date: day(1) });
    const due = async () => (await notesOf(csm, lead.id)).filter((x) => x.title.startsWith("Follow up today")).length;
    await sendFollowUpReminders();
    expect(await due()).toBe(0);
    const tomorrow = new Date(Date.now() + 86_400_000);
    await sendFollowUpReminders(tomorrow);
    await sendFollowUpReminders(tomorrow);
    expect(await due()).toBe(1);
  });

  it("the Admin sets the limits and the sources", async () => {
    const was = (await as(admin).get("/api/leads/settings")).body;
    expect(was.limits).toEqual({ assign_hours: 4, follow_up_hours: 24, proposal_days: 3, order_days: 15 });
    expect((await as(csm).get("/api/leads/settings")).status).toBe(403);
    expect((await as(admin).put("/api/leads/settings").send({ limits: { ...was.limits, order_days: 0 } })).status).toBe(400);
    expect((await as(admin).put("/api/leads/settings").send({ sources: ["A", "a"] })).status).toBe(400);
    const r = await as(admin).put("/api/leads/settings").send({ limits: { ...was.limits, assign_hours: 2 }, sources: [...was.sources, " Exhibition "] });
    expect(r.body.limits.assign_hours).toBe(2);
    expect(r.body.sources.at(-1)).toBe("Exhibition");
    await add({ source: "exhibition" });
    await as(admin).put("/api/leads/settings").send(was);
  });
});

describe("the Telecaller role", () => {
  it("reaches no orders, money, quotations or Recces", async () => {
    for (const url of ["/api/orders", "/api/quotations", "/api/recces", "/api/payment-requests", "/api/banks", "/api/reports/overview", "/api/billing/orders", "/api/rate-cards", "/api/users"]) {
      const r = await as(caller).get(url);
      expect([403, 404], `${url} answered ${r.status}`).toContain(r.status);
    }
  });
});
