import { randomInt } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { addMasters, as, makeUser, prisma, uniq } from "./helpers";

/** Rates, costs, the rate card pick-list, cash customers and deleting a client (owner, 2026-12-29, part B). */

type U = Awaited<ReturnType<typeof makeUser>>;
let owner: U, admin: U, head: U, csm: U, csm2: U, om: U;
const AREA = uniq("Kukatpally ");
const phone = () => `9${String(randomInt(1e9)).padStart(9, "0")}`;
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const media = (name: string, data: object = {}) => prisma.media.create({ data: { name, ...data } });
const client = (over: object = {}) => prisma.client.create({ data: { name: uniq("Client "), csm_user_id: csm.id, ...over } });

/** An order written straight to the database, with one line per name or line given. */
async function order(client_name: string, lines: (string | Record<string, unknown>)[], over: object = {}) {
  const o = await prisma.order.create({
    data: { order_no: uniq("B"), client_name, creator_name: csm.name, created_by: csm.id, status: "Active", stores: { create: [{ s_no: 1, store_name: "Main", location: AREA }] }, ...over },
    include: { stores: true },
  });
  const ids: number[] = [];
  for (const [i, l] of lines.entries()) {
    const line = typeof l === "string" ? { media: l } : l;
    const made = await prisma.orderItem.create({
      data: { order_id: o.id, order_store_id: o.stores[0]!.id, s_no: i + 1, width_inches: 120, height_inches: 12, qty: 1, total_sft: 10, rate: 100, amount: 1000, ...line } as never,
    });
    ids.push(made.id);
  }
  return { ...o, ids };
}

beforeAll(async () => {
  [owner, admin, head, csm, csm2, om] = [await makeUser("ADMIN", { is_super_admin: true }), await makeUser("ADMIN"), await makeUser("OPERATIONS_HEAD"), await makeUser("CSM"), await makeUser("CSM"), await makeUser("OPERATION_MANAGER")];
  await addMasters({ locations: [AREA] });
  // The migration makes this one; the test database starts without its rows.
  if (!(await prisma.media.count({ where: { is_transport: true } }))) await media("Transportation", { is_transport: true, rate_varies: true });
});

describe("a new line item", () => {
  const ask = async () => {
    const name = uniq("New Item ");
    const res = await as(csm).post("/api/master-library/requests").send({ kind: "MEDIA", name });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return { name, id: res.body.request.id as number };
  };

  it("needs a standard rate from the Super Admin, who may give its production cost too", async () => {
    const r = await ask();
    const url = `/api/master-library/requests/${r.id}/approve`;
    const no = await as(owner).post(url).send({});
    expect([no.status, no.body.message]).toEqual([400, expect.stringContaining("(standard) rate")]);
    expect((await as(owner).post(url).send({ standard_rate: 55, production_rate: -1 })).status).toBe(400);
    expect((await as(owner).post(url).send({ standard_rate: 55, production_rate: 21.5, per_piece: true })).status).toBe(200);
    const m = await prisma.media.findUniqueOrThrow({ where: { name: r.name }, include: { productionRates: true } });
    expect([Number(m.standard_rate), m.per_piece]).toEqual([55, true]);
    expect(m.productionRates.map((p) => [Number(p.rate), p.per_piece, p.effective_from.toISOString().slice(0, 10)])).toEqual([[21.5, true, today()]]);
  });

  it("needs none when its rate varies by job", async () => {
    const r = await ask();
    expect((await as(owner).post(`/api/master-library/requests/${r.id}/approve`).send({ rate_varies: true })).status).toBe(200);
  });

  it("another admin approves without either, and what they send for them is not kept", async () => {
    const r = await ask();
    const res = await as(admin).post(`/api/master-library/requests/${r.id}/approve`).send({ standard_rate: 7171, production_rate: 6161 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/standard_rate|production|7171|6161/);
    const m = await prisma.media.findUniqueOrThrow({ where: { name: r.name }, include: { productionRates: true } });
    expect([m.standard_rate, m.productionRates.length]).toEqual([null, 0]);
  });

  it("the Operations Head approves from Approvals the same way", async () => {
    const r = await ask();
    const res = await as(head).post(`/api/approvals/name/${r.id}/approve`).send({ standard_rate: 7171, production_rate: 6161 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/7171|6161/);
    const m = await prisma.media.findUniqueOrThrow({ where: { name: r.name }, include: { productionRates: true } });
    expect([m.standard_rate, m.productionRates.length]).toEqual([null, 0]);
  });
});

describe("line items without a rate", () => {
  it("lists the active ones missing a standard or a production rate, for the Super Admin alone", async () => {
    const [bare, priced, costed, varies, gone] = ["Bare ", "Priced ", "Costed ", "Varies ", "Gone "].map((n) => uniq(n)) as [string, string, string, string, string];
    await media(bare);
    await media(priced, { standard_rate: 40 });
    const c = await media(costed, { standard_rate: 40 });
    await as(owner).put(`/api/production-costs/${c.id}`).send({ rate: 0 });
    await media(varies, { rate_varies: true });
    await media(gone, { is_active: false });
    const mine = [bare, priced, costed, varies, gone];
    const list = async (which: string) => {
      const names = (await as(owner).get(`/api/master-library/media?missing=${which}`)).body.entries.map((e: any) => e.name);
      return mine.filter((n) => names.includes(n));
    };
    expect(await list("standard")).toEqual([bare]);
    expect(await list("production")).toEqual([bare, priced]);
    expect((await as(owner).get("/api/master-library/media?missing=other")).status).toBe(400);
    for (const u of [admin, head, csm]) expect((await as(u).get("/api/master-library/media?missing=standard")).status, u.role).toBe(403);
    const all = (await as(owner).get("/api/master-library/media?missing=production")).body.entries;
    expect(all.some((e: any) => e.is_transport)).toBe(false);
  });
});

describe("the cost of a line", () => {
  const profit = async (id: number) => (await as(owner).get(`/api/reports/profit/order/${id}`)).body;

  it("is the standard rate without a production rate, never a standard of 1, and nothing for transportation", async () => {
    const [std, made, one] = [uniq("Std "), uniq("Made "), uniq("One ")];
    await media(std, { standard_rate: 30 });
    const m = await media(made, { standard_rate: 30 });
    await as(owner).put(`/api/production-costs/${m.id}`).send({ rate: 12 });
    await media(one, { standard_rate: 1 });
    const transport = await prisma.media.findFirstOrThrow({ where: { is_transport: true } });
    const name = uniq("Cost client ");
    const a = await profit((await order(name, [std, made, { media: transport.name, is_transport: true }])).id);
    expect(a.row.missing).toEqual([]);
    expect(a.lines.map((l: any) => [l.cost.cost, !!l.cost.standard_used])).toEqual([[300, true], [120, false], [0, false]]);
    const o = await order(name, [one]);
    expect((await profit(o.id)).row).toMatchObject({ missing: [one], profit: null });
    const t = await order(name, [{ media: transport.name, is_transport: true }]);
    await as(owner).put(`/api/production-costs/lines/${t.ids[0]}`).send({ rate: 450, per_piece: true });
    expect((await profit(t.id)).lines[0].cost.cost).toBe(450);
  });

  it("a reprint waiting or turned down earns nothing; what was printed still costs", async () => {
    const flex = uniq("Redo flex ");
    await media(flex, { standard_rate: 30 });
    const o = await order(uniq("Redo client "), [
      flex,
      { media: flex, redo_kind: "REPRINT", redo_state: "PENDING" },
      { media: flex, redo_kind: "URGENT_REPRINT", redo_state: "PENDING" },
      { media: flex, redo_kind: "URGENT_REPRINT", redo_state: "REJECTED", production_completed: true },
      { media: flex, remarks: "Reprint", remarks_confirmed: true },
    ]);
    const { lines } = await profit(o.id);
    expect(lines.map((l: any) => l.income)).toEqual([1000, 0, 0, 0, 0]);
    expect(lines.map((l: any) => l.cost.cost)).toEqual([300, 0, 300, 300, 300]);
    expect(lines[3].kind).toBe("Wasted reprint");
    const box = (await as(owner).get(`/api/reports/order-expenses/${o.id}`)).body;
    expect(box.division.reduce((s: number, d: any) => s + d.lines, 0)).toBe(5);
    const other = (await as(admin).get(`/api/reports/order-expenses/${o.id}`)).body;
    expect(JSON.stringify(other)).not.toMatch(/"(cost|profit|production|usual|standard_used)"/);
  });
});

describe("no needless approval", () => {
  const states = async (name: string) =>
    Object.fromEntries((await prisma.rateCard.findMany({ where: { client: { name } }, include: { media: true }, orderBy: { id: "asc" } })).map((r) => [r.media.name, r.status]));
  const add = (u: U, client_name: string, m: string, rate: number) => as(u).post("/api/rate-cards").send({ client_name, media: m, rate, effective_from: "2026-01-01" });
  const place = (u: U, client_name: string, items: [string, number][]) =>
    as(u).post("/api/orders").send({ client_name, date: today(), stores: [{ store_name: "S", location: AREA, items: items.map(([m, rate]) => ({ media: m, width_inches: 12, height_inches: 12, qty: 1, rate })) }] });

  it("on a first card, an uploaded card and an order, a rate equal to the standard or with none is live", async () => {
    const [std, none] = [uniq("Eq std "), uniq("Eq none ")];
    await media(std, { standard_rate: 59.99 });
    await media(none);
    const first = await client();
    for (const [m, rate] of [[std, 59.99], [none, 3]] as const) expect((await add(csm, first.name, m, rate)).status).toBe(201);
    expect(await states(first.name)).toEqual({ [std]: "ACTIVE", [none]: "ACTIVE" });

    const sheet = await client();
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([["Client", "Line item", "Rate"], [sheet.name, std, 59.99], [sheet.name, none, 4]]), "Rate Card");
    const up = await as(csm).post("/api/rate-cards/import").set("Content-Type", "application/octet-stream").send(xlsx.write(wb, { type: "buffer", bookType: "xlsx" }));
    expect(up.body, JSON.stringify(up.body)).toMatchObject({ added: 2, wait_count: 0, waiting: false });
    expect(await states(sheet.name)).toEqual({ [std]: "ACTIVE", [none]: "ACTIVE" });

    const buyer = await client();
    const made = await place(csm, buyer.name, [[std, 59.99], [none, 2]]);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(await prisma.orderItem.count({ where: { media: { in: [std, none] }, low_rate_state: { not: null } } })).toBe(0);
  });

  it("on a client with no CSM, the rates an order files are live too; a lower one still waits", async () => {
    const [std, low] = [uniq("Open std "), uniq("Open low ")];
    await media(std, { standard_rate: 60 });
    await media(low, { standard_rate: 60 });
    const open = await client({ csm_user_id: null });
    const res = await as(csm).post("/api/orders").send({
      client_name: open.name, date: today(), low_rate_reason: "Agreed on the phone",
      stores: [{ store_name: "S", location: AREA, items: [[std, 60], [low, 59.99]].map(([m, rate]) => ({ media: m, width_inches: 12, height_inches: 12, qty: 1, rate })) }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const card = await states(open.name);
    expect(card[std]).toBe("ACTIVE");
    expect(card[low]).not.toBe("ACTIVE");
    const line = (m: string) => prisma.orderItem.findFirstOrThrow({ where: { media: m } });
    expect([(await line(std)).low_rate_state, (await line(low)).low_rate_state]).toEqual([null, "PENDING"]);
  });
});

describe("the pick-list of a rate card", () => {
  it("is what the client bought, then what all orders use most, then the rest A to Z", async () => {
    const [bought, twice, popular, zed, abc] = ["Bought ", "Twice ", "Popular ", "Zz never ", "Aa never "].map((n) => uniq(n)) as [string, string, string, string, string];
    for (const n of [bought, twice, popular, zed, abc]) await media(n);
    const [mine, other] = [await client(), await client()];
    await order(mine.name, [bought, twice, twice]);
    await order(other.name, Array.from({ length: 60 }, () => popular));
    const res = await as(csm).get(`/api/rate-cards/line-items?client=${encodeURIComponent(mine.name)}`);
    expect(res.status).toBe(200);
    expect(res.body.bought).toEqual([twice, bought]);
    expect(res.body.most).toContain(popular);
    expect(res.body.most).not.toContain(twice);
    const rest: string[] = res.body.rest;
    expect(rest.indexOf(abc)).toBeGreaterThanOrEqual(0);
    expect(rest.indexOf(abc)).toBeLessThan(rest.indexOf(zed));
    expect((await as(csm2).get(`/api/rate-cards/line-items?client=${encodeURIComponent(mine.name)}`)).status).toBe(403);
    expect((await as(om).get(`/api/rate-cards/line-items?client=${encodeURIComponent(mine.name)}`)).status).toBe(403);
  });
});

describe("a cash customer by a CSM", () => {
  const ask = (u: U, name: string, address: string, contact_number: string) => as(u).post("/api/master-library/requests").send({ kind: "CLIENT", name, details: { is_cash: true, address, contact_number } });
  const find = (name: string) => prisma.client.findMany({ where: { name } });
  const place = { locality: "NON_LOCAL", district: "Warangal", state: "Telangana" };

  it("checks the name, the mobile number and the area", async () => {
    const name = uniq("Bad Cash ");
    for (const bad of ["12345", "1234567890", "98480123456789", "98480abc12", ""]) expect((await ask(csm, name, AREA, bad)).status, bad).toBe(400);
    expect((await ask(csm, name, "", phone())).status).toBe(400);
    expect((await ask(csm, " ", AREA, phone())).status).toBe(400);
    expect(await find(name)).toEqual([]);
  });

  it("in a listed area is made at once and is the CSM's; another role still asks", async () => {
    const [name, p] = [uniq("Cash Now "), phone()];
    const res = await ask(csm, name, AREA.toLowerCase(), `+91 ${p.slice(0, 5)} ${p.slice(5)}`);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ created: true, client: { name } });
    expect(await find(name)).toMatchObject([{ is_cash: true, csm_user_id: csm.id, contact_number: p, address: AREA }]);
    expect(await prisma.masterNameRequest.count({ where: { name } })).toBe(0);
    const again = await ask(csm, name, AREA, p);
    expect([again.status, again.body.created, again.body.client.name]).toEqual([200, false, name]);
    expect((await ask(csm2, name, AREA, p)).status).toBe(409);
    const asked = await ask(om, uniq("Cash Om "), AREA, phone());
    expect(asked.body.request).toMatchObject({ status: "PENDING", waits_for_id: null });
  });

  it("two clicks at once, or two CSMs at once, make one customer", async () => {
    const [name, p] = [uniq("Twice Cash "), phone()];
    const both = await Promise.all([ask(csm, name, AREA, p), ask(csm, name, AREA, p), ask(csm2, name, AREA, p)]);
    expect(await find(name)).toHaveLength(1);
    expect(both.filter((r) => r.status === 201)).toHaveLength(1);
    expect(both.every((r) => [200, 201, 409].includes(r.status))).toBe(true);
    // The same name with another phone is another customer, named with its area.
    const other = await ask(csm, name, AREA, phone());
    expect(other.body.client.name).toBe(`${name} - ${AREA}`);
  });

  it("in a new area waits for it: approving the area makes the customer and tells the CSM", async () => {
    const [name, name2, area, p] = [uniq("Wait Cash "), uniq("Wait Two "), uniq("Newtown "), phone()];
    const res = await ask(csm, name, area, p);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.waits_for).toBe(area);
    const [a, b] = await Promise.all([ask(csm, name, area, p), ask(csm2, name2, area, phone())]);
    expect([a.status, b.status]).toEqual([200, 201]);
    const reqs = await prisma.masterNameRequest.findMany({ where: { name: { in: [name, name2, area] } }, orderBy: { id: "asc" } });
    expect(reqs.map((r) => r.kind).sort()).toEqual(["CLIENT", "CLIENT", "LOCATION"]);
    const place_ = reqs.find((r) => r.kind === "LOCATION")!;
    const waiting = reqs.find((r) => r.name === name)!;
    expect(waiting.waits_for_id).toBe(place_.id);

    // Not an approval of its own.
    const list = (await as(admin).get("/api/master-library/requests?status=PENDING")).body;
    expect(list.requests.some((r: any) => r.id === waiting.id)).toBe(false);
    expect(list.requests.find((r: any) => r.id === place_.id).customers.sort()).toEqual([name, name2].sort());
    expect(JSON.stringify((await as(admin).get("/api/approvals/queue")).body)).not.toContain(`"title":"${name}"`);
    expect((await as(csm).get("/api/master-library/requests")).body.requests.some((r: any) => r.id === waiting.id)).toBe(true);
    expect((await as(admin).post(`/api/master-library/requests/${waiting.id}/approve`).send({})).status).toBe(409);

    const done = await Promise.all([1, 2].map(() => as(admin).post(`/api/master-library/requests/${place_.id}/approve`).send(place)));
    expect(done.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await find(name)).toMatchObject([{ is_cash: true, csm_user_id: csm.id, address: area, contact_number: p }]);
    expect(await find(name2)).toMatchObject([{ csm_user_id: csm2.id }]);
    expect(await prisma.masterNameRequest.findUnique({ where: { id: waiting.id } })).toMatchObject({ status: "APPROVED", final_name: name });
    const told = await prisma.notification.findMany({ where: { user_id: csm.id, title: { contains: name } } });
    expect(told).toHaveLength(1);
  });

  it("rejecting the area rejects the customer with the same reason", async () => {
    const [name, area] = [uniq("No Cash "), uniq("Nowhere ")];
    await ask(csm, name, area, phone());
    const place_ = await prisma.masterNameRequest.findFirstOrThrow({ where: { name: area } });
    expect((await as(admin).post(`/api/master-library/requests/${place_.id}/reject`).send({ reason: "Use Warangal" })).status).toBe(200);
    expect(await prisma.masterNameRequest.findFirst({ where: { name } })).toMatchObject({ status: "REJECTED", reject_reason: "Use Warangal" });
    expect(await find(name)).toEqual([]);
    const told = await prisma.notification.findMany({ where: { user_id: csm.id, body: { contains: name } } });
    expect(told.map((n) => n.body).join()).toContain("Use Warangal");
  });
});

describe("deleting a client", () => {
  const remove = (u: U, id: number) => as(u).delete(`/api/master-library/clients/${id}`);

  it("takes its rate cards with it when nothing points at it, for the Super Admin alone", async () => {
    const m = uniq("Del item ");
    await media(m);
    const c = await client();
    await as(csm).post("/api/rate-cards").send({ client_name: c.name, media: m, rate: 5, effective_from: "2026-01-01" });
    for (const u of [admin, head, csm]) expect((await remove(u, c.id)).status, u.role).toBe(403);
    const res = await remove(owner, c.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ deleted: c.name, rate_cards: 1 });
    expect([await prisma.client.count({ where: { id: c.id } }), await prisma.rateCard.count({ where: { client_id: c.id } })]).toEqual([0, 0]);
    expect(await prisma.auditLog.count({ where: { table_name: "Client", record_id: c.id, action: "DELETE" } })).toBe(1);
    expect((await remove(owner, c.id)).status).toBe(404);
  });

  it("is refused by whatever points at it, by id or by name alone", async () => {
    const cases: [string, (c: { id: number; name: string }) => Promise<unknown>][] = [
      ["1 order", (c) => order(`  ${c.name.toUpperCase()} `, [])],
      ["1 order", (c) => order(uniq("Renamed "), [], { client_id: c.id })],
      ["1 Recce", (c) => prisma.recce.create({ data: { recce_no: uniq("RC"), client_id: c.id, client_name: "Old name", store_name: "S", area_name: AREA, created_by: csm.id } as never })],
      ["1 lead", (c) => prisma.lead.create({ data: { lead_no: uniq("L"), company_name: c.name, contact_name: "A", mobile: "+919848012345", area_name: AREA, source: "Call", requirements: "Boards", created_by: csm.id } })],
      ["1 client login", (c) => prisma.user.create({ data: { name: "Login", username: uniq("CL").toUpperCase(), password: "x", role: "CLIENT", client_id: c.id } })],
    ];
    for (const [says, use] of cases) {
      const c = await client();
      await use(c);
      const res = await remove(owner, c.id);
      expect([res.status, res.body.in_use], says).toEqual([409, true]);
      expect(res.body.message).toContain(says);
      expect(res.body.message).toContain("Archive it instead");
      expect(await prisma.client.count({ where: { id: c.id } })).toBe(1);
    }
  });
});

describe("where a line item is used", () => {
  it("counts its lines and orders, and lists the orders newest first, a page at a time", async () => {
    const name = uniq("Used item ");
    const m = await media(name, { standard_rate: 4321 });
    const c = await client();
    for (let i = 0; i < 22; i++) await order(c.name, i === 21 ? [name, { media: name.toUpperCase(), qty: 3 }] : [name], { date: new Date(Date.UTC(2026, 10, 1 + i)) });
    const one = (await as(admin).get(`/api/master-library/media/${m.id}/usage`)).body;
    expect(one).toMatchObject({ name, lines: 23, orders: 22, page: 1, pages: 2 });
    expect(one.rows).toHaveLength(20);
    expect(one.rows[0]).toMatchObject({ client: c.name, status: "Active", lines: 2, qty: 4 });
    expect((await as(admin).get(`/api/master-library/media/${m.id}/usage?page=2`)).body.rows).toHaveLength(2);
    expect(JSON.stringify(one)).not.toMatch(/4321/);
    expect((await as(csm).get(`/api/master-library/media/${m.id}/usage`)).status).toBe(403);
    expect((await as(owner).get("/api/master-library/media/99999999/usage")).status).toBe(404);
  });
});

describe("the standard rate and the production cost", () => {
  it("are in no reply or notification to an ordinary admin, the Operations Head or a CSM", async () => {
    const name = uniq("Hidden ");
    const m = await media(name, { standard_rate: 86421.75 });
    await as(owner).put(`/api/production-costs/${m.id}`).send({ rate: 75319.25 });
    const c = await client();
    const o = await order(c.name, [name]);
    const secret = /86,?421|75,?319|standard_used/;
    const q = encodeURIComponent(c.name);
    const urls = [
      `/api/master-library/media?q=${encodeURIComponent(name)}`, `/api/master-library/media/${m.id}/usage`, "/api/master-library/requests", "/api/master-library/duplicates", "/api/admin/audit-logs",
      `/api/rate-cards/line-items?client=${q}`, `/api/rate-cards/lookup?client=${q}`, "/api/rate-cards/standards", "/api/rate-cards/waiting", "/api/rate-cards/changes", "/api/rate-cards/low-rates",
      "/api/approvals/queue", `/api/orders/${o.id}`, `/api/reports/order-expenses/${o.id}`, `/api/reports/profit/order/${o.id}`, "/api/production-costs", "/api/reports/profit",
    ];
    for (const u of [admin, head, csm]) for (const url of urls) expect(JSON.stringify((await as(u).get(url)).body), `${u.role} ${url}`).not.toMatch(secret);
    expect(JSON.stringify((await as(owner).get(`/api/master-library/media?q=${encodeURIComponent(name)}`)).body)).toMatch(secret);
    const notes = await prisma.notification.findMany({ where: { user_id: { in: [admin.id, head.id, csm.id] } } });
    expect(JSON.stringify(notes)).not.toMatch(secret);
  });
});

describe("the transportation line item", () => {
  it("cannot be corrected or merged into another name", async () => {
    const trip = (await prisma.media.findFirst({ where: { is_transport: true } })) ?? (await media(uniq("Transportation "), { is_transport: true }));
    const other = await media(uniq("Flex "));
    const correct = await as(owner).post(`/api/master-library/media/${trip.id}/reassign`).send({ to_id: other.id });
    const merge = await as(owner).post("/api/master-library/merge").send({ kind: "MEDIA", keep_id: other.id, merge_ids: [trip.id] });
    for (const r of [correct, merge]) {
      expect(r.status, JSON.stringify(r.body)).toBe(409);
      expect(r.body.message).toMatch(/transportation line of every order/);
    }
    expect(await prisma.media.findUnique({ where: { id: trip.id } })).toMatchObject({ is_active: true, is_transport: true });
  });
});
