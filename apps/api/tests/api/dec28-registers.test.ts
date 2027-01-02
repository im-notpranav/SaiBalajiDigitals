import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { addMasters, as, makeUser, prisma, uniq, setCsm } from "./helpers";

/** The registers under Reports, Profit & Loss, and the minimum rate only the Super Admin sees (owner, 2026-12-28). */

type U = Awaited<ReturnType<typeof makeUser>>;
let owner: U, admin: U, head: U, csm: U, om: U, accounts: U, paster: U;
const flex = uniq("Flex "), stand = uniq("Stand "), unknown = uniq("Unknown ");
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const client = uniq("Register client ");
const q = () => `client=${encodeURIComponent(client)}&from=${today()}&to=${today()}`;

type Line = { media?: string; qty?: number; sft?: number; amount?: number; free?: "FreeOfCost" | "UnderWarranty"; per_piece?: boolean };
/** An order of today on this file's client, with its lines as given. */
async function order(lines: Line[], over: object = {}, installed = true) {
  const o = await prisma.order.create({
    data: { order_no: uniq("R"), client_name: client, creator_name: csm.name, created_by: csm.id, status: "Active", stores: { create: [{ s_no: 1, store_name: "Main", location: "Hyderabad", installed_at: installed ? new Date() : null }] }, ...over },
    include: { stores: true },
  });
  for (const [i, l] of lines.entries())
    await prisma.orderItem.create({
      data: {
        order_id: o.id, order_store_id: o.stores[0]!.id, s_no: i + 1, media: l.media ?? flex, width_inches: 120, height_inches: 12, qty: l.qty ?? 1, total_sft: l.sft ?? 100, rate: 10, amount: l.amount ?? 1000, per_piece: !!l.per_piece,
        production_completed: true, installed_at: installed ? new Date() : null, ...(l.free ? { remarks: l.free, remarks_confirmed: true } : {}),
      },
    });
  return o;
}
const pay = (order_id: number, status: "PAID" | "CLOSED" | "PAYMENT_PENDING" | "REJECTED", amount: number, paid_amount?: number) =>
  prisma.paymentRequest.create({ data: { order_id, requested_by: paster.id, upi_id: "test@upi", amount, paid_amount, paid_at: paid_amount == null ? null : new Date(), purpose: "Travel", bill_details_required: false, route: "ADMIN_THEN_CCM", status, idempotency_key: uniq("k") } });
const file = async (u: U, url: string) => {
  const res = await as(u).get(url).buffer(true).parse((r, done) => {
    const parts: Buffer[] = [];
    r.on("data", (c: Buffer) => parts.push(c));
    r.on("end", () => done(null, Buffer.concat(parts)));
  });
  expect(res.status).toBe(200);
  const wb = xlsx.read(res.body, { type: "buffer" });
  return { names: wb.SheetNames, rows: (s: string) => xlsx.utils.sheet_to_json<any[]>(wb.Sheets[s]!, { header: 1, defval: "" }) };
};

beforeAll(async () => {
  [owner, admin, head, csm, om, accounts, paster] = [await makeUser("ADMIN", { is_super_admin: true }), await makeUser("ADMIN"), await makeUser("OPERATIONS_HEAD"), await makeUser("CSM"), await makeUser("OPERATION_MANAGER"), await makeUser("ACCOUNTS"), await makeUser("PASTER")];
  await addMasters({ clients: [client], media: [flex, stand, unknown], locations: ["Hyderabad"] });
  await prisma.media.update({ where: { name: stand }, data: { per_piece: true } });
});

describe("who may open them", () => {
  it("admins see five, the Operations Head not attendance, and only the Super Admin profit", async () => {
    for (const name of ["orders", "unbilled", "receivables", "closed", "attendance"]) {
      expect((await as(admin).get(`/api/reports/register/${name}`)).status, name).toBe(200);
      expect((await as(head).get(`/api/reports/register/${name}`)).status, name).toBe(name === "attendance" ? 403 : 200);
      for (const u of [csm, om, accounts]) expect((await as(u).get(`/api/reports/register/${name}`)).status, `${u.role} ${name}`).toBe(403);
    }
    expect((await as(owner).get("/api/reports/register/profit")).status).toBe(404);
    for (const url of ["/api/reports/profit", "/api/reports/profit/export", "/api/reports/profit/order/1", "/api/production-costs", "/api/production-costs/template", "/api/production-costs/overheads"]) {
      for (const u of [admin, head, csm, om, accounts]) expect((await as(u).get(url)).status, `${u.role} ${url}`).toBe(403);
    }
    expect((await as(admin).put("/api/production-costs/1").send({ rate: 1 })).status).toBe(403);
    expect((await as(owner).get("/api/reports/profit")).headers["cache-control"]).toBe("no-store");
  });
});

describe("the registers", () => {
  it("a part-billed order is in both, and no rupee is counted twice", async () => {
    const o = await order([{}, { free: "FreeOfCost" }], { status: "Pending" });
    await prisma.invoice.create({ data: { order_id: o.id, invoice_no: uniq("INV"), bill_amount: 400, tax_amount: 72, amount_received: 100, billing_date: new Date() } });
    await prisma.orderPayment.create({ data: { order_id: o.id, amount: 100, paid_on: new Date() } });
    const all = (await as(admin).get(`/api/reports/register/orders?${q()}`)).body.rows.find((r: any) => r.order_id === o.id);
    expect(all).toMatchObject({ value: 1000, billed: 400, tax: 72, received: 100, to_collect: 372, stage: "Part billed or paid", cases: ["Normal", "Free of cost"] });
    const left = (await as(admin).get(`/api/reports/register/unbilled?${q()}`)).body.rows.find((r: any) => r.order_id === o.id);
    expect(left).toMatchObject({ left_to_bill: 600, ready: 600, rest: 0, next: "Ready: ask for the bill" });
    const owed = (await as(admin).get(`/api/reports/register/receivables?${q()}`)).body.rows.find((r: any) => r.order_id === o.id);
    expect(owed).toMatchObject({ to_receive: 372, state: "Not due yet" });
    const lines = (await as(admin).get(`/api/reports/register/order/${o.id}`)).body;
    expect(lines.lines.map((l: any) => [l.amount, l.kind])).toEqual([[1000, "Normal"], [0, "Free of cost"]]);
    expect(lines.bills).toHaveLength(1);
  });

  it("the unbilled stages add up to what is left", async () => {
    await order([{}, { amount: 500 }], {}, false);
    const { totals, stages } = (await as(admin).get(`/api/reports/register/unbilled?${q()}`)).body;
    expect(stages.reduce((s: number, x: any) => s + x.amount, 0)).toBeCloseTo(totals.left, 1);
  });

  it("the Closed Register has free work that closed by itself", async () => {
    const o = await order([{ free: "UnderWarranty" }], { status: "Completed", closed_at: new Date(), closed_auto: true });
    const row = (await as(admin).get(`/api/reports/register/closed?${q()}`)).body.rows.find((r: any) => r.order_id === o.id);
    expect(row).toMatchObject({ how: "Nothing to bill", cases: ["Under warranty"], value: 0, closed_on: today() });
  });

  it("every Excel file opens, with its summary first", async () => {
    // The owner's own formats since 2026-12-30; dec30-books.test.ts goes through them.
    for (const [name, first] of [["orders", "Summary"], ["unbilled", "Report"], ["receivables", "Read Me"], ["closed", "Summary"]] as const) {
      const f = await file(admin, `/api/reports/register/${name}/export?${q()}`);
      expect(f.names[0]).toBe(first);
      expect(f.rows("Simple View").length, name).toBeGreaterThan(3);
    }
    const orders = await file(admin, `/api/reports/register/orders/export?${q()}`);
    expect(orders.rows("Detailed View")[2]).toContain("Amount (Without Tax)");
    expect((await file(admin, "/api/reports/register/attendance/export")).names).toContain("Day By Day");
  });
});

describe("Profit & Loss", () => {
  const mine = async (id: number) => {
    const { body } = await as(owner).get(`/api/reports/profit?${q()}`);
    return { body, row: body.rows.find((r: any) => r.order_id === id) };
  };

  it("takes the cost to make and the paid requests from the income; free work is a loss", async () => {
    const id = async (name: string) => (await prisma.media.findUniqueOrThrow({ where: { name } })).id;
    expect((await as(owner).put(`/api/production-costs/${await id(flex)}`).send({ rate: 4 })).status).toBe(200);
    expect((await as(owner).put(`/api/production-costs/${await id(stand)}`).send({ rate: 50 })).status).toBe(200);
    const o = await order([{}, { free: "FreeOfCost" }, { media: stand, qty: 2, sft: 0, amount: 300, per_piece: true }], { status: "Completed", closed_at: new Date(), write_off_amount: 300 });
    await pay(o.id, "PAID", 200, 150);
    await pay(o.id, "PAYMENT_PENDING", 70);
    await pay(o.id, "REJECTED", 999);
    // 1300 less 300 written off; 100 + 100 sft at 4, two stands at 50; 150 really spent.
    const { body, row } = await mine(o.id);
    expect(row).toMatchObject({ income: 1000, write_off: 300, production: 900, payments: 150, expected: 70, expenses: 1050, profit: -50, missing: [] });
    expect(body.free.find((f: any) => f.kind === "Free of cost").cost).toBeGreaterThanOrEqual(400);
    expect(body.totals.profit_sum - body.totals.loss_sum).toBeCloseTo(body.totals.order_profit, 2);
    const one = (await as(owner).get(`/api/reports/profit/order/${o.id}`)).body;
    expect(one.lines.map((l: any) => l.cost.cost)).toEqual([400, 400, 100]);
    expect(one.payments).toHaveLength(2);
  });

  it("leaves an order out while a cost is missing, and counts it once it is typed", async () => {
    const before = (await as(owner).get(`/api/reports/profit?${q()}`)).body.totals;
    const o = await order([{ media: unknown }], { status: "Completed", closed_at: new Date() });
    const first = await mine(o.id);
    expect(first.row).toMatchObject({ profit: null, missing: [unknown] });
    expect(first.body.totals.income).toBe(before.income);
    expect(first.body.missing).toContainEqual({ media: unknown, orders: 1 });
    const m = await prisma.media.findUniqueOrThrow({ where: { name: unknown } });
    await as(owner).put(`/api/production-costs/${m.id}`).send({ rate: 0 });
    expect((await mine(o.id)).row.profit).toBe(1000);
  });

  it("an order keeps the cost of its own date, and an earlier one takes the first", async () => {
    const name = uniq("Dated ");
    const m = await prisma.media.create({ data: { name } });
    for (const [rate, from] of [[5, "2026-08-01"], [7, "2026-10-01"]] as const) await as(owner).put(`/api/production-costs/${m.id}`).send({ rate, from });
    const cost = async (date: string) => {
      const o = await order([{ media: name }], { status: "Completed", closed_at: new Date(), date: new Date(`${date}T06:00:00Z`) });
      return (await mine(o.id)).row.production;
    };
    expect([await cost("2026-05-01"), await cost("2026-09-15"), await cost("2026-11-01")]).toEqual([500, 500, 700]);
  });

  it("running orders are apart, and company costs come off the whole only", async () => {
    const o = await order([{}], {}, false);
    const { body, row } = await mine(o.id);
    expect(row).toBeUndefined();
    expect(body.running.rows.find((r: any) => r.order_id === o.id).profit).toBe(600);
    expect(body.whole).toBe(false);
    const month = today().slice(0, 7);
    expect((await as(owner).post("/api/production-costs/overheads").send({ month, label: "Rent", amount: 31000 })).status).toBe(200);
    const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
    const whole = (await as(owner).get(`/api/reports/profit?from=${today()}&to=${today()}`)).body;
    expect(whole.company.find((c: any) => c.kind === "Monthly costs").amount).toBeCloseTo(31000 / days, 1);
    expect(whole.totals.net).toBeCloseTo(whole.totals.order_profit - whole.totals.company, 2);
    const copied = await as(owner).post("/api/production-costs/overheads/copy").send({ month });
    expect(copied.status).toBe(400);
  });

  it("the cost sheet comes back filled in, and wrong rows hold the save", async () => {
    const f = await file(owner, "/api/production-costs/template");
    const rows = f.rows("Production Costs");
    const mineAt = rows.findIndex((r) => r[0] === flex);
    rows[mineAt]![3] = 6;
    rows.push(["Not there", "", "", 3, ""], [stand, "", "", "x", "31-02-2026"]);
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(rows), "Production costs");
    const res = await as(owner).post("/api/production-costs/preview").set("Content-Type", "application/octet-stream").send(xlsx.write(wb, { type: "buffer", bookType: "xlsx" }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.good).toMatchObject([{ media: flex, rate: 6, from: today() }]);
    expect(res.body.wrong).toHaveLength(2);
    const typed = (g: any) => ({ row: g.row, media: g.media, rate: String(g.rate), from: g.from });
    expect((await as(owner).post("/api/production-costs/rows").send({ rows: [...res.body.good, ...res.body.wrong].map(typed), save: true })).status).toBe(400);
    expect((await as(owner).post("/api/production-costs/rows").send({ rows: res.body.good.map(typed), save: true })).body).toEqual({ saved: 1 });
  });

  it("its Excel file has every sheet", async () => {
    const f = await file(owner, `/api/reports/profit/export?from=${today()}&to=${today()}`);
    expect(f.names).toEqual(["Summary", "Closed Orders", "Order Lines", "Order Payments", "Order Purchases", "Company Costs", "By Line Item", "By Client", "Free Work", "Running, Not Final", "Costs Missing"]);
  });
});

describe("the minimum rate", () => {
  it("is in no reply to anyone but the Super Admin, and a lower rate needs a reason", async () => {
    const name = uniq("Secret ");
    // Whole numbers only: a phone number in another request may hold the same digits.
    const SECRET = /(?<!\d)76543(?!\d)/;
    await prisma.media.create({ data: { name, standard_rate: 76543.21 } });
    await setCsm({ name: client }, { csm_user_id: csm.id });
    const body = { client_name: client, date: today(), stores: [{ store_name: "S", location: "Hyderabad", items: [{ media: name, width_inches: 12, height_inches: 12, qty: 1, rate: 10 }] }] };
    const asked = await as(csm).post("/api/orders").send(body);
    expect(asked.status).toBe(400);
    expect(asked.body).toMatchObject({ low_rate: true, low_rate_lines: [{ media: name, rate: 10 }] });
    const made = await as(csm).post("/api/orders").send({ ...body, low_rate_reason: "Yearly contract" });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const line = await prisma.orderItem.findFirstOrThrow({ where: { media: name } });
    expect([line.low_rate_state, line.low_rate_reason]).toEqual(["PENDING", "Yearly contract"]);
    const replies = [
      asked, made,
      await as(csm).get(`/api/orders/${line.order_id}`), await as(admin).get(`/api/orders/${line.order_id}`), await as(csm).get("/api/orders"),
      await as(csm).get("/api/rate-cards/standards"), await as(admin).get("/api/rate-cards/standards"), await as(csm).get("/api/rate-cards/waiting"),
      await as(admin).get("/api/rate-cards/low-rates"), await as(head).get("/api/approvals/queue"), await as(admin).get(`/api/master-library/media?q=${encodeURIComponent(name)}`),
      await as(admin).get("/api/admin/audit-logs"),
    ];
    for (const [i, r] of replies.entries()) expect(JSON.stringify(r.body), `reply ${i}`).not.toMatch(SECRET);
    const notices = await prisma.notification.findMany({ where: { order_id: line.order_id } });
    expect(notices.some((n) => n.body.includes("Yearly contract"))).toBe(true);
    expect(JSON.stringify(notices)).not.toMatch(/(?<!\d)76,?543(?!\d)/);
    const std = (await as(csm).get("/api/rate-cards/standards")).body.items.find((x: any) => x.media === name);
    expect(std).toMatchObject({ standard: null, has_standard: true });
    expect(JSON.stringify((await as(owner).get("/api/rate-cards/standards")).body)).toMatch(SECRET);
    expect(JSON.stringify((await file(admin, "/api/master-library/export")).rows("Media") ?? [])).not.toMatch(SECRET);
  });
});
