import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { addMasters, as, makeUser, prisma, uniq } from "./helpers";

/** The reports in the owner's own Excel formats, each with a simple and a detailed view (owner, 2026-12-30). */

type U = Awaited<ReturnType<typeof makeUser>>;
let owner: U, admin: U, head: U, csm: U, ccm: U, paster: U;
const flex = uniq("Flex "), client = uniq("Books client ");
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const ago = (n: number) => new Date(Date.now() - n * 86_400_000);
const q = (more = "") => `client=${encodeURIComponent(client)}&from=${new Date(Date.now() - 300 * 86_400_000).toISOString().slice(0, 10)}&to=${today()}${more}`;
const view = async (u: U, name: string, v: "simple" | "detailed") => {
  const res = await as(u).get(`/api/reports/register/${name}?${q(`&view=${v}`)}`);
  expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
  return res.body;
};
const file = async (u: U, name: string) => {
  const res = await as(u).get(`/api/reports/register/${name}/export?${q()}`).buffer(true).parse((r, done) => {
    const parts: Buffer[] = [];
    r.on("data", (c: Buffer) => parts.push(c));
    r.on("end", () => done(null, Buffer.concat(parts)));
  });
  expect(res.status, name).toBe(200);
  return xlsx.read(res.body, { type: "buffer", cellFormula: true });
};

type Line = { free?: "FreeOfCost" | "Sample"; rate?: number; store?: number };
/** Lines of 144 x 12 inches, 10 pieces: 120 sft. */
async function order(lines: Line[], over: object = {}, stores = 1) {
  const o = await prisma.order.create({
    data: { order_no: uniq("B"), client_name: client, creator_name: csm.name, created_by: csm.id, status: "Active", po_number: "PO-1", stores: { create: Array.from({ length: stores }, (_, i) => ({ s_no: i + 1, store_name: `Store ${i + 1}`, location: "Hyderabad", installed_at: new Date() })) }, ...over },
    include: { stores: { orderBy: { s_no: "asc" } } },
  });
  for (const [i, l] of lines.entries()) {
    const rate = l.rate ?? 10;
    await prisma.orderItem.create({ data: { order_id: o.id, order_store_id: o.stores[l.store ?? 0]!.id, s_no: i + 1, media: flex, width_inches: 144, height_inches: 12, qty: 10, total_sft: 120, rate, amount: 120 * rate, production_completed: true, production_completed_at: new Date(), installed_at: new Date(), ...(l.free ? { remarks: l.free, remarks_confirmed: true } : {}) } });
  }
  return o;
}
const of = (body: any, id: number) => body.view.rows.filter((r: any) => r.order_id === id);

beforeAll(async () => {
  [owner, admin, head, csm, ccm, paster] = [await makeUser("ADMIN", { is_super_admin: true }), await makeUser("ADMIN"), await makeUser("OPERATIONS_HEAD"), await makeUser("CSM"), await makeUser("COST_CONTROL_MANAGER"), await makeUser("PASTER")];
  await addMasters({ clients: [client], media: [flex], locations: ["Hyderabad"] });
  await prisma.media.update({ where: { name: flex }, data: { standard_rate: 4 } });
});

describe("the owner's formats", () => {
  it("open to the admins and the Operations Head only", async () => {
    for (const name of ["loss", "expenses", "printing"]) {
      for (const u of [admin, head]) expect((await as(u).get(`/api/reports/register/${name}?view=simple`)).status, name).toBe(200);
      for (const u of [csm, ccm, paster]) expect((await as(u).get(`/api/reports/register/${name}?view=simple`)).status, name).toBe(403);
    }
  });

  it("the Order Register has the owner's 22 columns, and both views add up alike", async () => {
    const o = await order([{}, { free: "Sample" }, { store: 1 }], { date: ago(40) }, 2);
    const bill = await prisma.invoice.create({ data: { order_id: o.id, invoice_no: "INV-7", bill_amount: 1200, tax_amount: 216, billing_date: new Date() } });
    await prisma.orderStore.update({ where: { id: o.stores[0]!.id }, data: { invoice_id: bill.id } });
    const all = await view(admin, "orders", "detailed");
    expect(all.view.cols.map((c: any) => c.head)).toEqual(["S.No", "Date", "Client Name", "Store Name", "Location", "Order No", "Media", "Size (W) Inches", "Size (H) Inches", "Qty", "Total SFT", "Rate", "Amount (Without Tax)", "PO Number", "Invoice No", "Invoice Amount", "Billing Status", "CSM Name", "Remarks", "Remarks 2", "Today / Closed On", "Order Ageing"]);
    const mine = of(all, o.id);
    expect(mine.map((r: any) => [r.amount, r.bill_no, r.bill_amount, r.billing, r.remark, r.age])).toEqual([
      [1200, "INV-7", 1416, "Done", "", 40], [0, "INV-7", null, "Done", "Sample", 40], [1200, "", null, "Part Billed", "", 40],
    ]);
    const simple = await view(admin, "orders", "simple");
    expect(simple.view.cols.map((c: any) => c.head)).toEqual(["S.No", "Date", "Client Company Name", "Order No", "Total Amount", "CSM Name", "Ageing"]);
    expect(of(simple, o.id)).toMatchObject([{ amount: 2400, csm: csm.name, age: 40 }]);
    // Pending Orders keep only the store not billed, and its amount is what is left to bill.
    const left = await view(admin, "unbilled", "detailed");
    expect(of(left, o.id).map((r: any) => [r.store, r.amount])).toEqual([["Store 2", 1200]]);
    expect(of(await view(admin, "unbilled", "simple"), o.id)[0].amount).toBe(1200);
  });

  it("a bill that names no store, and an extra amount, still add up to what is left", async () => {
    const o = await order([{}], { date: ago(5) });
    await prisma.orderAdjustment.create({ data: { order_id: o.id, order_store_id: o.stores[0]!.id, type: "ExtraAmount", amount: 300, status: "Approved", reason: "Night work", requested_by: csm.id } });
    await prisma.invoice.create({ data: { order_id: o.id, invoice_no: "INV-8", bill_amount: 500, tax_amount: 0, billing_date: new Date() } });
    const register = of(await view(admin, "orders", "detailed"), o.id);
    expect(register.map((r: any) => r.amount)).toEqual([1200, 300]);
    expect(register.map((r: any) => r.bill_amount)).toEqual([500, null]);
    expect(of(await view(admin, "unbilled", "simple"), o.id)[0].amount).toBe(1000);
  });

  it("the ageing stops on the day the order closed", async () => {
    const o = await order([{}], { date: ago(50), status: "PaymentReceived", closed_at: ago(20) });
    expect(of(await view(admin, "orders", "simple"), o.id)[0].age).toBe(30);
    expect(of(await view(admin, "closed", "simple"), o.id)[0]).toMatchObject({ age: 30, closed_as: "Paid In Full" });
  });

  it("Loss Orders tag full and part free work, without ageing, and hide the cost from all but the Super Admin", async () => {
    const part = await order([{}, { free: "FreeOfCost", rate: 9 }], { status: "Completed", closed_at: new Date() });
    const full = await order([{ free: "Sample" }], { status: "Completed", closed_at: new Date(), closed_auto: true });
    const body = await view(owner, "loss", "simple");
    expect(of(body, part.id)).toMatchObject([{ amount: 1080, tag: "Part Free", kind: "Free Of Cost", cost: 480 }]);
    expect(of(body, full.id)).toMatchObject([{ amount: 1200, tag: "Fully Free", kind: "Sample", cost: 480 }]);
    for (const v of ["simple", "detailed"] as const) {
      expect((await view(owner, "loss", v)).view.cols.some((c: any) => c.kind === "age")).toBe(false);
      for (const u of [admin, head]) expect(JSON.stringify(await view(u, "loss", v))).not.toMatch(/"cost"|Production Cost/);
    }
    const text = (wb: xlsx.WorkBook) => JSON.stringify(wb.SheetNames.map((s) => xlsx.utils.sheet_to_json(wb.Sheets[s]!, { header: 1 })));
    expect(text(await file(owner, "loss"))).toContain("Production Cost");
    for (const u of [admin, head]) expect(text(await file(u, "loss"))).not.toContain("Production Cost");
    expect(of(await view(admin, "closed", "simple"), full.id)[0].closed_as).toBe("Free Of Cost Work");
  });

  it("Outstanding is the app's own bills, in the owner's three brackets", async () => {
    const o = await order([{}], { date: ago(100), status: "BillingCompleted" });
    await prisma.invoice.create({ data: { order_id: o.id, invoice_no: "INV-9", bill_amount: 1200, tax_amount: 216, amount_received: 400, billing_date: ago(61) } });
    const [row] = of(await view(admin, "receivables", "detailed"), o.id).filter((r: any) => r.bill_no === "INV-9");
    expect(row).toMatchObject({ bill_amount: 1416, received: 400, amount: 1016, age: 61, bracket: "Above 60" });
  });

  it("Expenses show the balance, and only the Super Admin ticks the audit", async () => {
    const o = await order([{}]);
    const make = (status: "PAID" | "PAYMENT_PENDING", over: object = {}) => prisma.paymentRequest.create({ data: { order_id: o.id, requested_by: paster.id, upi_id: "test@upi", amount: 500, purpose: "Travel", bill_details_required: true, route: "CCM_ONLY", status, idempotency_key: uniq("k"), ...over } });
    const paid = await make("PAID", { paid_amount: 500, paid_at: new Date(), expense_amount: 420 }), waiting = await make("PAYMENT_PENDING");
    const row = async () => (await view(admin, "expenses", "detailed")).view.rows.find((r: any) => r.request_id === paid.id);
    expect(await row()).toMatchObject({ amount: 500, spent: 420, balance: 80, required: "Yes", status: "Pending", audit: "Not Audited", person: paster.name });
    const tick = (u: U, id: number, ok: unknown = true) => as(u).put(`/api/payment-requests/${id}/audit`).send({ ok });
    for (const u of [admin, head, ccm, paster]) expect((await tick(u, paid.id)).status, u.role).toBe(403);
    expect((await tick(owner, waiting.id)).status).toBe(409);
    expect((await tick(owner, paid.id, "yes")).status).toBe(400);
    expect((await tick(owner, paid.id)).status).toBe(200);
    expect(await row()).toMatchObject({ audit: "OK", audit_by: expect.stringContaining(owner.name) });
    // More money on the request is not what was checked, so the tick comes off.
    const bank = await prisma.bankAccount.create({ data: { short_name: uniq("Bank "), account_name: "A", account_number: "1", bank_name: "HDFC", ifsc: "HDFC0000001", status: "ACTIVE" } });
    const more = await as(ccm).post(`/api/payment-requests/${paid.id}/extra`).send({ amount: 50, bank_id: bank.id, note: "Toll", idempotency_key: "11111111-1111-4111-8111-111111111111" });
    expect(more.status, JSON.stringify(more.body)).toBe(200);
    expect(await row()).toMatchObject({ amount: 550, audit: "Not Audited" });
    expect((await tick(owner, paid.id, false)).status).toBe(200);
  });

  it("Printing opens with a full year of lines", async () => {
    const o = await order([{}]);
    const store = o.stores[0]!.id;
    await prisma.orderItem.createMany({ data: Array.from({ length: 12_000 }, (_, i) => ({ order_id: o.id, order_store_id: store, s_no: i + 2, media: flex, width_inches: 12, height_inches: 12, qty: 1, total_sft: 1, rate: 1, amount: 1, production_completed: true, production_completed_at: new Date() })) });
    expect(of(await view(admin, "printing", "detailed"), o.id)).toHaveLength(12_001);
    await prisma.orderItem.deleteMany({ where: { order_id: o.id } });
  }, 60_000);

  it("every Excel file has both views, and its formulas are live", async () => {
    for (const name of ["orders", "unbilled", "receivables", "closed", "loss", "expenses", "printing"]) {
      const wb = await file(admin, name);
      expect(wb.SheetNames, name).toEqual(expect.arrayContaining(["Simple View", "Detailed View"]));
      const cells = Object.values(wb.Sheets["Detailed View"]!) as xlsx.CellObject[];
      expect(cells.some((c) => c?.f?.startsWith("SUBTOTAL")), name).toBe(true);
    }
    expect((await file(admin, "receivables")).SheetNames.slice(0, 5)).toEqual(["Read Me", "Client Dashboard", "Outstanding Details", "Overdue 60+", "Customer Page"]);
    expect((await file(admin, "expenses")).SheetNames).toEqual(expect.arrayContaining(["Not Audited", "Bank Balance"]));
    expect((await file(admin, "unbilled")).SheetNames).toEqual(expect.arrayContaining(["Report", csm.name.slice(0, 31).trim()]));
  });
});

describe("the formats and the branches", () => {
  let vja: number, vjaHead: U;
  beforeAll(async () => {
    vja = (await prisma.branch.findUniqueOrThrow({ where: { code: "VJA" } })).id;
    await prisma.branch.update({ where: { id: vja }, data: { is_active: true } });
    vjaHead = await makeUser("OPERATIONS_HEAD");
    await prisma.user.update({ where: { id: vjaHead.id }, data: { branch_id: vja } });
  });
  afterAll(() => prisma.branch.update({ where: { id: vja }, data: { is_active: false } }));

  it("a Branch Head gets the orders of the branch only, and never the banks", async () => {
    const here = await order([{}]);
    const there = await order([{}], { branch_id: vja });
    const mine = await view(vjaHead, "orders", "detailed");
    expect([of(mine, there.id).length, of(mine, here.id).length]).toEqual([1, 0]);
    const all = await view(admin, "orders", "simple");
    expect([of(all, there.id)[0].branch.code, of(all, here.id)[0].branch.code]).toEqual(["VJA", "HYD"]);

    const bank = uniq("Secret bank ");
    await prisma.bankAccount.create({ data: { short_name: bank, account_name: "A", account_number: uniq("000"), ifsc: "TEST0000001", bank_name: "B", status: "ACTIVE", balance: 4321 } });
    const [closed, open] = [await view(vjaHead, "expenses", "simple"), await view(head, "expenses", "simple")];
    expect(JSON.stringify(closed)).not.toMatch(/Secret bank|Bank Balance/);
    expect(JSON.stringify(open)).toContain(bank);
    expect((await file(vjaHead, "expenses")).SheetNames).not.toContain("Bank Balance");
    expect((await file(head, "expenses")).SheetNames).toContain("Bank Balance");
  });

  it("head office's files have a Branch column beside the order number, and a branch's own do not", async () => {
    const heads = (wb: xlsx.WorkBook, sheet: string) => xlsx.utils.sheet_to_json<any[]>(wb.Sheets[sheet]!, { header: 1, defval: "" })[2]!;
    const book = await file(admin, "orders");
    for (const sheet of ["Simple View", "Detailed View"]) {
      const h = heads(book, sheet);
      expect(h[h.findIndex((x: string) => /^Order N/.test(x)) + 1], sheet).toBe("Branch");
    }
    expect(heads(await file(vjaHead, "orders"), "Detailed View")).not.toContain("Branch");
  });
});
