import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/** Credit notes, second copies and GRNs (owner, 2026-12-30): the CSM asks, the Admin approves, Accounts issues. */

type U = Awaited<ReturnType<typeof makeUser>>;
let csm: U, other: U, accounts: U, admin: U, ops: U;
beforeAll(async () => {
  [csm, other, accounts, admin, ops] = [await makeUser("CSM"), await makeUser("CSM"), await makeUser("ACCOUNTS"), await makeUser("ADMIN"), await makeUser("OPERATIONS_HEAD")];
});
const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** An installed order of ₹1,000 with one bill of the given amount and tax. */
async function billed(amount = 1000, tax = 180) {
  const { order, store } = await makeOrder(csm, { installed: true });
  const bill = await prisma.invoice.create({ data: { order_id: order.id, invoice_no: uniq("B"), bill_amount: amount, tax_amount: tax, billing_date: new Date(), billing_completed_at: new Date() } });
  await prisma.orderStore.update({ where: { id: store.id }, data: { invoice_id: bill.id } });
  await prisma.order.update({ where: { id: order.id }, data: { status: "BillingCompleted" } });
  return { order, bill, store };
}
const ask = (u: U, invoice_id: number, amount: number, kind = "REDUCE") => as(u).post("/api/billing/credit-notes").send({ invoice_id, kind, amount, reason: "Wrong size printed" });
async function issued(invoice_id: number, amount: number, kind = "REDUCE") {
  const a = await ask(csm, invoice_id, amount, kind);
  expect(a.status, a.body.message).toBe(201);
  expect((await as(admin).post(`/api/billing/credit-notes/${a.body.id}/approve`).send({})).status).toBe(200);
  const r = await as(accounts).post(`/api/billing/credit-notes/${a.body.id}/issue`).send({ note_no: uniq("CN"), issued_on: today() });
  expect(r.status, r.body.message).toBe(200);
  return r.body;
}
const money = async (id: number) => (await as(accounts).get(`/api/orders/${id}/payments`)).body;
const pay = (id: number, amount: number, invoice_id?: number) => as(accounts).post(`/api/orders/${id}/payments`).send({ amount, paid_on: today(), ...(invoice_id ? { invoice_id } : {}) });

describe("the way of a credit note", () => {
  it("moves no figure until Accounts issues it", async () => {
    const { order, bill } = await billed();
    const a = await ask(csm, bill.id, 200);
    expect(a.body).toMatchObject({ status: "REQUESTED", amount: 200, tax_amount: 36, total: 236 });
    expect((await as(accounts).post(`/api/billing/credit-notes/${a.body.id}/issue`).send({ note_no: "X", issued_on: today() })).status).toBe(409);
    expect((await as(csm).post(`/api/billing/credit-notes/${a.body.id}/approve`).send({})).status).toBe(403);
    expect((await as(admin).post(`/api/billing/credit-notes/${a.body.id}/approve`).send({})).status).toBe(200);
    expect((await money(order.id)).bills[0]).toMatchObject({ due: 1180, credited: 0 });
    expect((await as(admin).post(`/api/billing/credit-notes/${a.body.id}/issue`).send({ note_no: "X", issued_on: today() })).status).toBe(403);
    const done = await as(accounts).post(`/api/billing/credit-notes/${a.body.id}/issue`).send({ note_no: uniq("CN"), issued_on: today() });
    expect(done.status).toBe(200);
    const m = await money(order.id);
    expect(m.bills[0]).toMatchObject({ due: 944, credited: 236 });
    expect(m.figures).toMatchObject({ short: 944, outstanding: 944, left_to_bill: 0 });
  });

  it("lets only the order's CSM ask, and never twice over the bill", async () => {
    const { bill } = await billed();
    expect((await ask(other, bill.id, 10)).status).toBe(403);
    expect((await ask(accounts, bill.id, 10)).status).toBe(403);
    expect((await ask(csm, bill.id, 700)).status).toBe(201);
    const over = await ask(csm, bill.id, 400);
    expect(over.status).toBe(400);
    expect(over.body.message).toContain("300");
    const last = await ask(csm, bill.id, 300);
    // The last part takes what is left of the tax, so nothing is lost in rounding.
    expect(last.body.tax_amount).toBe(54);
  });

  it("refuses a number used before, a date before the bill, and a second issue", async () => {
    const { bill } = await billed();
    const first = await issued(bill.id, 100);
    const b = await ask(csm, bill.id, 100);
    await as(admin).post(`/api/billing/credit-notes/${b.body.id}/approve`).send({});
    const issue = (body: object) => as(accounts).post(`/api/billing/credit-notes/${b.body.id}/issue`).send(body);
    expect((await issue({ note_no: first.note_no.toLowerCase(), issued_on: today() })).status).toBe(409);
    expect((await issue({ note_no: uniq("CN"), issued_on: "2020-01-01" })).status).toBe(400);
    expect((await issue({ note_no: uniq("CN"), issued_on: today() })).status).toBe(200);
    expect((await issue({ note_no: uniq("CN"), issued_on: today() })).status).toBe(409);
  });

  it("closes the order once the lowered bill is paid", async () => {
    const { order, bill } = await billed();
    await issued(bill.id, 200);
    expect((await pay(order.id, 945, bill.id)).status).toBe(400);
    expect((await pay(order.id, 944, bill.id)).status).toBe(201);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("PaymentReceived");
  });

  it("gives money received above the new total back to the order as an advance", async () => {
    const { order, bill } = await billed();
    expect((await pay(order.id, 1180, bill.id)).status).toBe(201);
    await issued(bill.id, 500);
    const m = await money(order.id);
    expect(m.bills[0]).toMatchObject({ received: 590, due: 0 });
    expect(m.figures).toMatchObject({ advance: 590, short: 0 });
  });

  it("puts work to be billed again back among the work to bill", async () => {
    const { order, bill, store } = await billed();
    await issued(bill.id, 1000, "REBILL");
    const m = await money(order.id);
    expect(m.figures).toMatchObject({ billed: 0, left_to_bill: 1000, outstanding: 0 });
    expect((await prisma.orderStore.findUniqueOrThrow({ where: { id: store.id } })).invoice_id).toBeNull();
    const again = await as(accounts).post(`/api/orders/${order.id}/invoices`).send({ invoice_no: uniq("B"), bill_amount: 1000, tax_amount: 180, billing_date: today(), store_ids: [store.id] });
    expect(again.status, JSON.stringify(again.body)).toBeLessThan(300);
    // The work is on a new bill now, so the first cannot come back.
    const note = await prisma.creditNote.findFirstOrThrow({ where: { invoice_id: bill.id } });
    expect((await as(admin).post(`/api/billing/credit-notes/${note.id}/cancel`).send({ reason: "Entered by mistake" })).status).toBe(409);
    expect((await prisma.creditNote.findUniqueOrThrow({ where: { id: note.id } })).status).toBe("ISSUED");
  });

  it("puts everything back when the Admin cancels an issued one", async () => {
    const { order, bill } = await billed();
    await pay(order.id, 1180, bill.id);
    const n = await issued(bill.id, 500);
    expect((await as(accounts).post(`/api/billing/credit-notes/${n.id}/cancel`).send({ reason: "Mistake" })).status).toBe(403);
    expect((await as(admin).post(`/api/billing/credit-notes/${n.id}/cancel`).send({ reason: "Mistake" })).status).toBe(200);
    expect((await money(order.id)).bills[0]).toMatchObject({ received: 1180, due: 0, credited: 0 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("PaymentReceived");
  });

  it("keeps the amount of a bill with a credit note, and does not hold the client for one credited in full", async () => {
    const { order, bill } = await billed();
    await issued(bill.id, 1000);
    const edit = await as(accounts).patch(`/api/orders/${order.id}/invoices/${bill.id}/billing`).send({ bill_amount: 900 });
    expect(edit.status).toBe(409);
    const { notPaid } = await import("../../src/utils/bill-unpaid");
    expect(await prisma.invoice.count({ where: { id: bill.id, ...notPaid() } })).toBe(0);
    expect((await as(accounts).get("/api/billing/bills?view=collect")).body.bills.some((b: any) => b.invoice_id === bill.id)).toBe(false);
  });

  it("is decided through Approvals by someone given the kind, and by nobody else there", async () => {
    const { bill } = await billed();
    const { id } = (await ask(csm, bill.id, 100)).body;
    expect((await as(ops).post(`/api/approvals/credit_note/${id}/approve`).send({})).status).toBe(404);
    await prisma.approvalPermission.create({ data: { user_id: ops.id, kind: "CREDIT_NOTE", allowed: true } });
    expect((await as(ops).get("/api/approvals/queue")).body.requests.some((r: any) => r.source === "credit_note" && r.id === id)).toBe(true);
    expect((await as(ops).post(`/api/approvals/credit_note/${id}/approve`).send({})).status).toBe(200);
    expect((await as(csm).get("/api/approvals/history?view=mine")).status).toBeLessThan(500);
  });
});

describe("second copy and GRN", () => {
  it("is entered on many bills at once, and only by Accounts or an Admin", async () => {
    const a = await billed(), b = await billed();
    const ids = [a.bill.id, b.bill.id];
    expect((await as(csm).put("/api/billing/bill-papers").send({ invoice_ids: ids, second_copy_on: today() })).status).toBe(403);
    expect((await as(accounts).put("/api/billing/bill-papers").send({ invoice_ids: ids, second_copy_on: today() })).body.count).toBe(2);
    expect((await as(accounts).put("/api/billing/bill-papers").send({ invoice_ids: ids, grn_no: "G1" })).status).toBe(400);
    await as(accounts).put("/api/billing/bill-papers").send({ invoice_ids: [a.bill.id], grn_no: "G1", grn_received_on: today() });
    const row = await prisma.invoice.findUniqueOrThrow({ where: { id: a.bill.id } });
    expect(row).toMatchObject({ grn_needed: true, grn_no: "G1" });
    expect(row.second_copy_on).not.toBeNull();
  });
});
