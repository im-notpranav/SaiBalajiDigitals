import { readFileSync } from "node:fs";
import path from "node:path";
import * as xlsx from "xlsx";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { sendClientStageAlerts } from "../../src/services/client-stage-alerts";
import { sendClientStatements, statementDue, statementOf, statementPdf } from "../../src/services/client-statement";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/** 2026-12-30: the client's statements, news and ratings on orders, progress alerts, and before and after photos. */

const JPEG = readFileSync(path.join(__dirname, "fixtures/recce-land.jpg"));
type U = Awaited<ReturnType<typeof makeUser>>;
let csm: U;

beforeAll(async () => {
  csm = await makeUser("CSM");
});

/** A client with a login of its own. */
async function company(data: Record<string, unknown> = {}) {
  const client = await prisma.client.create({ data: { name: uniq("Company "), ...data } });
  const login = await makeUser("CLIENT");
  await prisma.user.update({ where: { id: login.id }, data: { client_id: client.id } });
  return { client, login };
}
async function orderFor(client: { id: number; name: string }, opts: Parameters<typeof makeOrder>[1] = {}, by = csm) {
  const made = await makeOrder(by, opts);
  await prisma.order.update({ where: { id: made.order.id }, data: { client_id: client.id, client_name: client.name } });
  return made;
}
const bill = (order_id: number, amount: number, billing_date: string, received = 0) =>
  prisma.invoice.create({ data: { order_id, invoice_no: uniq("B"), bill_amount: amount, tax_amount: 0, amount_received: received, billing_date: new Date(`${billing_date}T06:00:00Z`) } });

// Monday 4 January 2027 and Friday 1 January 2027, 11:00 India time.
const MONDAY = new Date("2027-01-04T05:30:00Z");
const FIRST = new Date("2027-01-01T05:30:00Z");

describe("statement of unpaid bills", () => {
  it("knows when each one goes out", () => {
    expect(statementDue(MONDAY)).toBe("WEEKLY");
    expect(statementDue(FIRST)).toBe("MONTHLY");
    expect(statementDue(new Date("2027-01-04T03:00:00Z"))).toBeNull();
    expect(statementDue(new Date("2027-01-05T05:30:00Z"))).toBeNull();
    // 1 February 2027 is a Monday: the monthly one goes alone.
    expect(statementDue(new Date("2027-02-01T05:30:00Z"))).toBe("MONTHLY");
  });

  it("lists every unpaid bill with the overdue ones apart, and downloads as PDF and Excel", async () => {
    const { client, login } = await company({ credit_days: 30 });
    const { order } = await orderFor(client, { installed: true });
    const old = await bill(order.id, 1000, "2026-11-01", 400);
    const fresh = await bill(order.id, 500, "2026-12-28");
    const paid = await bill(order.id, 700, "2026-11-01", 700);
    const s = await statementOf(client, MONDAY);
    expect(s.bills.map((b) => b.id)).toEqual([old.id, fresh.id]);
    expect([s.due, s.overdue, s.overdue_bills]).toEqual([1100, 600, 1]);
    // Due 1 December, so 34 days late on 4 January.
    expect(s.bills[0]).toMatchObject({ due_on: "2026-12-01", overdue_days: 34 });

    const pdf = await as(login).get("/api/client-portal/orders/statement?format=pdf").buffer(true).parse(bytes);
    expect(pdf.status).toBe(200);
    expect(pdf.body.subarray(0, 5).toString()).toBe("%PDF-");
    const excel = await as(login).get("/api/client-portal/orders/statement?format=xlsx").buffer(true).parse(bytes);
    const book = xlsx.read(excel.body);
    const text = xlsx.utils.sheet_to_csv(book.Sheets[book.SheetNames[0]!]!);
    expect(text).toContain(old.invoice_no);
    expect(text).toContain(fresh.invoice_no);
    expect(text).not.toContain(paid.invoice_no);
    expect((await as(csm).get("/api/client-portal/orders/statement")).status).toBe(403);
  });

  it("makes a long statement and an empty one", async () => {
    const { client } = await company();
    expect((await statementPdf(await statementOf(client, MONDAY))).length).toBeGreaterThan(1000);
    const { order } = await orderFor(client);
    for (let i = 0; i < 70; i++) await bill(order.id, 100 + i, "2026-11-01");
    expect((await statementPdf(await statementOf(client, MONDAY))).length).toBeGreaterThan(1000);
  });

  it("goes once a period, by alert and email, and only when something is due", async () => {
    const owes = await company({ email: "pay@example.com", cc_emails: "a@example.com, b@example.com" });
    const noMail = await company();
    const clear = await company({ email: "clear@example.com" });
    for (const c of [owes, noMail]) await bill((await orderFor(c.client)).order.id, 1000, "2026-11-01");
    await bill((await orderFor(clear.client)).order.id, 1000, "2026-11-01", 1000);
    const email = vi.fn().mockResolvedValue(undefined);
    await sendClientStatements(MONDAY, email);
    await sendClientStatements(new Date(+MONDAY + 15 * 60_000), email);

    const notes = (u: U) => prisma.notification.findMany({ where: { user_id: u.id, link: "my-bills" } });
    expect(await notes(owes.login)).toHaveLength(1);
    expect((await notes(owes.login))[0]!.body).toContain("₹1,000.00 to pay on 1 bill. ₹1,000.00 of it is overdue.");
    expect(await notes(noMail.login)).toHaveLength(1);
    expect(await notes(clear.login)).toHaveLength(0);
    const mine = email.mock.calls.filter(([to]) => to.to === "pay@example.com");
    expect(mine).toHaveLength(1);
    expect(mine[0]![0].cc).toEqual(["a@example.com", "b@example.com"]);
    expect(mine[0]![2].name).toBe("Statement-2027-01-04.pdf");
    expect(email.mock.calls.some(([to]) => to.to === "clear@example.com")).toBe(false);

    // The next month's reminder is a period of its own.
    await sendClientStatements(new Date("2027-02-01T05:30:00Z"), email);
    expect(await notes(owes.login)).toHaveLength(2);
  });

  it("tries a failed email three times and no more", async () => {
    const { client } = await company({ email: "down@example.com" });
    await bill((await orderFor(client)).order.id, 1000, "2026-11-01");
    const email = vi.fn().mockRejectedValue(new Error("no server"));
    const at = new Date("2027-01-11T05:30:00Z");
    for (let i = 0; i < 5; i++) await sendClientStatements(at, email);
    expect(email.mock.calls.filter(([to]) => to.to === "down@example.com")).toHaveLength(3);
    expect(await prisma.clientStatement.findFirst({ where: { client_id: client.id } })).toMatchObject({ emailed_at: null, email_tries: 3, email_error: "no server" });
  });
});

/* ------------------------------------------------------------------ step 3 */

const told = async (u: { id: number }, title: RegExp) => (await prisma.notification.findMany({ where: { user_id: u.id } })).filter((n) => title.test(n.title));

describe("news and ratings", () => {
  it("lets the order's CSM write to the client, and nobody else", async () => {
    const { client, login } = await company();
    const { order } = await orderFor(client);
    const url = `/api/orders/${order.id}/client`;
    const [other, admin, head] = await Promise.all([makeUser("CSM"), makeUser("ADMIN"), makeUser("OPERATIONS_HEAD")]);
    expect((await as(other).post(`${url}/updates`).send({ body: "Not my order" })).status).toBe(403);
    expect((await as(head).post(`${url}/updates`).send({ body: "Not theirs" })).status).toBe(403);
    expect((await as(login).get(url)).status).toBe(403);
    const sent = await as(csm).post(`${url}/updates`).send({ body: "The frame is ready" });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(sent.body).toMatchObject({ can_edit: true, has_login: true });
    expect((await as(other).get(url)).body.can_edit).toBe(false);
    expect((await as(head).get(url)).body.can_edit).toBe(false);
    expect(await told(login, /^Update on/)).toHaveLength(1);

    const seen = (await as(login).get(`/api/client-portal/orders/${order.id}`)).body;
    expect(seen.updates.map((u: { body: string }) => u.body)).toEqual(["The frame is ready"]);
    // No staff name reaches the client.
    expect(JSON.stringify(seen)).not.toContain(csm.name);
    const gone = await as(admin).delete(`${url}/updates/${sent.body.updates[0].id}`);
    expect(gone.body.updates).toEqual([]);
  });

  it("takes a rating once all is installed, alerts on a low one, and closes with our reply", async () => {
    const { client, login } = await company();
    const stranger = await company();
    const head = await makeUser("OPERATIONS_HEAD");
    const open = await orderFor(client);
    const { order } = await orderFor(client, { installed: true });
    const rate = (u: U, id: number, body: object) => as(u).post(`/api/client-portal/orders/${id}/feedback`).send(body);
    expect((await rate(login, open.order.id, { rating: 5 })).status).toBe(409);
    expect((await rate(login, order.id, { rating: 6 })).status).toBe(400);
    expect((await rate(stranger.login, order.id, { rating: 1 })).status).toBe(404);
    expect((await as(csm).put(`/api/orders/${order.id}/client/reply`).send({ reply: "Thank you" })).status).toBe(409);

    expect((await rate(login, order.id, { rating: 4 })).body).toMatchObject({ can_rate: true, feedback: { rating: 4, comment: null } });
    expect(await told(csm, new RegExp(`^New rating: 4 of 5 on ${order.order_no}`))).toHaveLength(1);
    expect(await told(head, new RegExp(order.order_no))).toHaveLength(0);
    await rate(login, order.id, { rating: 2, comment: "Light is not working" });
    await rate(login, order.id, { rating: 2, comment: "Light is not working" });
    expect(await told(csm, new RegExp(`^Low rating: 2 of 5 on ${order.order_no}`))).toHaveLength(1);
    expect(await told(head, new RegExp(`^Low rating: 2 of 5 on ${order.order_no}`))).toHaveLength(1);

    expect((await as(csm).put(`/api/orders/${order.id}/client/reply`).send({ reply: "We will fix it tomorrow" })).status).toBe(200);
    expect(await told(login, /^Reply to your rating/)).toHaveLength(1);
    expect((await rate(login, order.id, { rating: 5 })).status).toBe(409);
    expect((await as(login).get(`/api/client-portal/orders/${order.id}`)).body).toMatchObject({ can_rate: false, feedback: { rating: 2, reply: "We will fix it tomorrow" } });
  });
});

describe("alerts as the order moves", () => {
  // 11:00 and 23:30, India time.
  const NOON = new Date("2027-03-10T05:30:00Z");
  const NIGHT = new Date("2027-03-10T18:00:00Z");
  const ago = (d: Date, hours: number) => new Date(+d - hours * 3_600_000);

  it("tells the client once for each step, and waits for the morning", async () => {
    const { client, login } = await company();
    const { order, store } = await orderFor(client);
    const second = await prisma.orderStore.create({ data: { order_id: order.id, s_no: 2, store_name: "Second", location: "Hyderabad" } });
    await prisma.orderItem.updateMany({ where: { order_id: order.id }, data: { started_at: ago(NOON, 1) } });
    await sendClientStageAlerts(NOON);
    await sendClientStageAlerts(NOON);
    expect(await told(login, /^Printing has started/)).toHaveLength(1);

    const day = new Date("2027-03-10T00:00:00Z");
    await prisma.workJob.create({ data: { order_id: order.id, status: "STARTED", started_at: ago(NIGHT, 1), start_date: day, end_date: day } });
    await prisma.orderStore.update({ where: { id: store.id }, data: { installed_at: ago(NIGHT, 0.5) } });
    await sendClientStageAlerts(NIGHT);
    expect(await told(login, /^Our team is on the way/)).toHaveLength(1);
    expect(await told(login, /^Installed/)).toHaveLength(0);
    const morning = new Date("2027-03-11T03:00:00Z");
    await sendClientStageAlerts(morning);
    expect((await told(login, /^Installed/))[0]!.body).toContain("1 of 2 stores are done.");
    await prisma.orderStore.update({ where: { id: second.id }, data: { installed_at: morning } });
    await sendClientStageAlerts(morning);
    expect(await told(login, /^Work completed/)).toHaveLength(1);
  });

  it("leaves out old work, lump-sum orders and clients with no login", async () => {
    const { client, login } = await company();
    const old = await orderFor(client);
    await prisma.orderItem.updateMany({ where: { order_id: old.order.id }, data: { started_at: ago(NOON, 100) } });
    await prisma.orderStore.update({ where: { id: old.store.id }, data: { installed_at: ago(NOON, 90) } });
    const lump = await orderFor(client);
    await prisma.order.update({ where: { id: lump.order.id }, data: { is_lump_sum: true } });
    await prisma.orderStore.update({ where: { id: lump.store.id }, data: { installed_at: ago(NOON, 1) } });
    await sendClientStageAlerts(NOON);
    expect(await prisma.notification.count({ where: { user_id: login.id } })).toBe(0);
  });
});

/* ------------------------------------------------------------------ step 4 */

describe("before and after photos", () => {
  const today = new Date(`${new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)}T00:00:00Z`);
  const send = (u: U, url: string) => as(u).post(url).set("Content-Type", "image/jpeg").send(JPEG);
  async function jobFor() {
    const { client, login } = await company();
    const { order, store } = await orderFor(client, { produced: true });
    const paster = await makeUser("PASTER");
    const job = await prisma.workJob.create({
      data: { order_id: order.id, csm_user_id: csm.id, status: "ASSIGNED", start_date: today, end_date: today, stores: { create: { order_store_id: store.id } }, members: { create: { user_id: paster.id, slot_role: "PASTER", start_date: today, end_date: today } } },
    });
    return { login, order, store, paster, job, field: `/api/my/work-jobs/${job.id}`, office: `/api/orders/${order.id}/client` };
  }

  it("go from the team through the CSM to the client", async () => {
    const { login, order, store, paster, job, field, office } = await jobFor();
    const at = (kind: string, s = store.id) => `${field}/photos?store=${s}&kind=${kind}`;
    expect((await send(paster, at("BEFORE"))).status).toBe(409);
    expect((await as(paster).put(`${field}/status`).send({ status: "STARTED" })).status).toBe(200);
    expect((await send(await makeUser("PASTER"), at("BEFORE"))).status).toBe(404);
    expect((await send(paster, at("BEFORE", store.id + 100000))).status).toBe(404);
    expect((await as(paster).post(at("BEFORE")).set("Content-Type", "image/jpeg").send(Buffer.from("no photo"))).status).toBe(400);
    const first = await send(paster, at("BEFORE"));
    expect(first.status, JSON.stringify(first.body)).toBe(201);

    // One of the two is missing, so completing needs a word on why.
    const stuck = await as(paster).put(`${field}/status`).send({ status: "COMPLETED" });
    expect(stuck.status).toBe(409);
    expect(stuck.body.message).toContain("(after)");
    await send(paster, at("AFTER"));
    expect((await as(paster).put(`${field}/status`).send({ status: "COMPLETED" })).status).toBe(200);
    expect((await told(csm, new RegExp(`${order.order_no}.*completed`)))[0]!.body).toContain("2 photos wait for the CSM's check");

    const seen = async () => (await as(login).get(`/api/client-portal/orders/${order.id}`)).body.stores[0].photos as { id: number; kind: string }[];
    expect(await seen()).toEqual([]);
    const side = (await as(csm).get(office)).body.stores[0].photos as { id: number; kind: string; state: string }[];
    expect(side.map((p) => [p.kind, p.state])).toEqual([["BEFORE", "WAITING"], ["AFTER", "WAITING"]]);
    const [before, after] = side;
    const mine = (id: number) => as(login).get(`/api/client-portal/orders/${order.id}/photos/${id}`);
    expect((await mine(before!.id)).status).toBe(404);
    const tasks = (await as(csm).get("/api/pending-tasks")).body.groups.find((g: { key: string }) => g.key === "photos");
    expect(tasks.tasks.find((t: { title: string }) => t.title === order.order_no).detail).toBe("2 photos");

    expect((await as(await makeUser("CSM")).put(`${office}/photos`).send({ ids: [before!.id] })).status).toBe(403);
    await as(csm).put(`${office}/photos`).send({ ids: [before!.id] });
    await as(csm).put(`${office}/photos`).send({ ids: [before!.id] });
    expect(await told(login, /^New photos on/)).toHaveLength(1);
    expect((await seen()).map((p) => p.id)).toEqual([before!.id]);
    expect((await mine(before!.id)).headers["content-type"]).toBe("image/jpeg");
    expect((await as((await company()).login).get(`/api/client-portal/orders/${order.id}/photos/${before!.id}`)).status).toBe(404);

    // A new one is asked for: the finished job comes back on the team's page until it is there.
    const again = await as(csm).post(`${office}/photos/${after!.id}/retake`).send({ reason: "Board not fully seen" });
    expect(again.status).toBe(200);
    expect((await told(paster, /^New after photo needed/))[0]!.link).toBe(`job/${job.id}/${order.id}`);
    const retakes = async () => (await as(paster).get("/api/my/work-jobs")).body.jobs.find((j: { id: number }) => j.id === job.id).photo_retakes;
    expect(await retakes()).toBe(1);
    expect((await as(paster).delete(`${field}/photos/${before!.id}`)).status).toBe(409);
    const fresh = await send(paster, at("AFTER"));
    expect(fresh.body.stores[0].photos.filter((p: { kind: string }) => p.kind === "AFTER")).toHaveLength(1);
    expect(await retakes()).toBe(0);
    expect((await seen()).map((p) => p.id)).toEqual([before!.id]);
  });

  it("may be left out with a reason, and the office may add its own", async () => {
    const { login, order, store, paster, field, office } = await jobFor();
    await as(paster).put(`${field}/status`).send({ status: "STARTED" });
    expect((await as(paster).put(`${field}/status`).send({ status: "COMPLETED", note: "Store does not allow photos" })).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await send(csm, `${office}/photos?store=${store.id}&kind=AFTER`)).status).toBe(201);
    expect((await send(csm, `${office}/photos?store=${store.id}&kind=AFTER`)).status).toBe(409);
    const photos = (await as(login).get(`/api/client-portal/orders/${order.id}`)).body.stores[0].photos;
    expect(photos).toHaveLength(5);
    expect((await as(csm).post(`${office}/photos/${photos[0].id}/retake`).send({ reason: "Not clear" })).status).toBe(409);
    expect((await as(csm).delete(`${office}/photos/${photos[0].id}`)).body.stores[0].photos).toHaveLength(4);
  });

  it("shows a linked Recce's photos only once the CSM says so", async () => {
    const { login, order, paster, office } = await jobFor();
    const recce = await prisma.recce.create({
      data: { status: "SUBMITTED", submitted_at: new Date(), created_by: paster.id, order_id: order.id, store_name: "Visited", shots: { create: { kind: "OUTSIDE", width: 1, height: 1, size_bytes: JPEG.length, blob: { create: { data: JPEG } } } } },
      include: { shots: true },
    });
    const url = `/api/client-portal/orders/${order.id}`;
    const photo = () => as(login).get(`${url}/recce-photos/${recce.shots[0]!.id}`);
    expect((await as(login).get(url)).body.recce_photos).toEqual([]);
    expect((await photo()).status).toBe(404);
    expect((await as(csm).put(`${office}/recces/${recce.id}`).send({ show: true })).body.recces[0].shown).toBe(true);
    expect((await as(login).get(url)).body.recce_photos[0].photos).toEqual([{ id: recce.shots[0]!.id, kind: "BEFORE" }]);
    expect((await photo()).status).toBe(200);
    await as(csm).put(`${office}/recces/${recce.id}`).send({ show: false });
    expect((await photo()).status).toBe(404);
  });
});

function bytes(res: any, done: (err: Error | null, body: Buffer) => void) {
  const parts: Buffer[] = [];
  res.on("data", (c: Buffer) => parts.push(c));
  res.on("end", () => done(null, Buffer.concat(parts)));
}
