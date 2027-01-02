import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, testBill, uniq } from "./helpers";
import { issueCashBill } from "../../src/utils/cash-bill";

/**
 * Credit notes by the Accountant, on line items and with files; the two bill tags; who made a bill
 * and who approved what (owner, 2027-01-02).
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let csm: U, other: U, accounts: U, accounts2: U, admin: U, ops: U, pm: U;
beforeAll(async () => {
  [csm, other, accounts, accounts2, admin, ops, pm] = [await makeUser("CSM"), await makeUser("CSM"), await makeUser("ACCOUNTS"), await makeUser("ACCOUNTS"), await makeUser("ADMIN"), await makeUser("OPERATIONS_HEAD"), await makeUser("OPERATION_MANAGER")];
});
const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** Two installed stores: one with lines of ₹1,000 and ₹500, one with a line of ₹300. `bills` puts each on a bill of its own. */
async function order(bills: "one" | "two" | "none" = "two") {
  const { order, store } = await makeOrder(csm, { installed: true });
  const line = (order_store_id: number, s_no: number, media: string, amount: number) =>
    prisma.orderItem.create({ data: { order_id: order.id, order_store_id, s_no, media, width_inches: 10, height_inches: 10, qty: 1, total_sft: 10, rate: amount / 10, amount, installed_at: new Date() } });
  const second = await prisma.orderStore.create({ data: { order_id: order.id, s_no: 2, store_name: uniq("Store "), location: "Hyderabad", installed_at: new Date() } });
  const flex = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
  const vinyl = await line(store.id, 2, "Vinyl", 500);
  const board = await line(second.id, 1, "Sun Board", 300);
  const bill = async (amount: number, tax: number, store_id: number) => {
    const b = await prisma.invoice.create({ data: { order_id: order.id, invoice_no: uniq("B"), bill_amount: amount, tax_amount: tax, billing_date: new Date() } });
    await prisma.orderStore.update({ where: { id: store_id }, data: { invoice_id: b.id } });
    return b;
  };
  const first = bills === "none" ? null : await bill(1500, 270, store.id);
  const last = bills === "two" ? await bill(300, 54, second.id) : null;
  if (first) await prisma.order.update({ where: { id: order.id }, data: { status: "BillingCompleted" } });
  return { order, store, second, flex, vinyl, board, bill: first!, bill2: last! };
}
const ask = (u: U, body: object) => as(u).post("/api/billing/credit-notes").send({ kind: "REDUCE", reason: "Wrong size printed", ...body });
const approve = (id: number, u = admin) => as(u).post(`/api/billing/credit-notes/${id}/approve`).send({});
const attach = (u: U, id: number, name = "note.pdf", data = Buffer.from("%PDF-1.4 a credit note")) =>
  as(u).post(`/api/billing/credit-notes/${id}/files?name=${encodeURIComponent(name)}`).set("Content-Type", "application/octet-stream").send(data);

describe("a credit note made by the Accountant", () => {
  it("waits for the Admin, and is issued in the same step when it has its number and date", async () => {
    const { order: o, bill } = await order();
    const note_no = uniq("CN");
    const a = await ask(accounts, { invoice_id: bill.id, amount: 500, note_no, issued_on: today() });
    expect(a.status, a.body.message).toBe(201);
    expect(a.body).toMatchObject({ status: "REQUESTED", amount: 500, tax_amount: 90, note_no, lines: [] });
    expect(Number((await prisma.invoice.findUniqueOrThrow({ where: { id: bill.id } })).credit_amount)).toBe(0);
    expect((await as(admin).get("/api/billing/credit-notes?view=waiting")).body.notes.some((n: any) => n.id === a.body.id && n.can_decide)).toBe(true);
    const done = await approve(a.body.id);
    expect(done.status, done.body.message).toBe(200);
    expect(done.body).toMatchObject({ status: "ISSUED", note_no, issued_by: { id: accounts.id }, decided_by: { id: admin.id } });
    expect(Number((await prisma.invoice.findUniqueOrThrow({ where: { id: bill.id } })).credit_amount)).toBe(500);
    expect(await prisma.orderChangeLog.count({ where: { order_id: o.id, field_changed: "Credit note issued", changed_by: accounts.id } })).toBe(1);
    // Issued already: the Accountant has nothing left to do on it.
    expect((await as(accounts).post(`/api/billing/credit-notes/${a.body.id}/issue`).send({ note_no: uniq("CN"), issued_on: today() })).status).toBe(409);
  });

  it("without a number is approved first and issued after, as the CSM's is", async () => {
    const { bill } = await order();
    const a = await ask(accounts, { invoice_id: bill.id, amount: 100 });
    expect((await approve(a.body.id)).body).toMatchObject({ status: "APPROVED", note_no: null });
    expect((await as(accounts).post(`/api/billing/credit-notes/${a.body.id}/issue`).send({ note_no: uniq("CN"), issued_on: today() })).body.status).toBe("ISSUED");
  });

  it("takes the tax on the paper, and no more than the bill has left", async () => {
    const { bill } = await order();
    const paper = { invoice_id: bill.id, amount: 100, issued_on: today() };
    expect((await ask(accounts, { ...paper, note_no: uniq("CN"), tax_amount: 271 })).status).toBe(400);
    expect((await ask(accounts, { ...paper, note_no: uniq("CN"), tax_amount: 17 })).body.tax_amount).toBe(17);
  });

  it("needs the number and the date together, from Accounts only, after the bill and never twice", async () => {
    const { bill } = await order();
    const body = { invoice_id: bill.id, amount: 10 };
    expect((await ask(accounts, { ...body, note_no: uniq("CN") })).status).toBe(400);
    expect((await ask(accounts, { ...body, issued_on: today() })).status).toBe(400);
    expect((await ask(accounts, { ...body, note_no: uniq("CN"), issued_on: "2020-01-01" })).status).toBe(400);
    expect((await ask(csm, { ...body, note_no: uniq("CN"), issued_on: today() })).status).toBe(400);
    expect((await ask(admin, { ...body, note_no: uniq("CN"), issued_on: today() })).status).toBe(400);
    const note_no = uniq("CN");
    expect((await ask(accounts, { ...body, note_no, issued_on: today() })).status).toBe(201);
    expect((await ask(accounts, { ...body, note_no: note_no.toLowerCase(), issued_on: today() })).status).toBe(409);
  });

  it("stays waiting when its number was used meanwhile", async () => {
    const { bill } = await order();
    const note_no = uniq("CN");
    const waiting = await ask(accounts, { invoice_id: bill.id, amount: 10, note_no, issued_on: today() });
    const csms = await ask(csm, { invoice_id: bill.id, amount: 10 });
    await approve(csms.body.id);
    expect((await as(accounts).post(`/api/billing/credit-notes/${csms.body.id}/issue`).send({ note_no, issued_on: today() })).status).toBe(200);
    const r = await approve(waiting.body.id);
    expect(r.status).toBe(409);
    expect(r.body.message).toContain("number");
    expect((await prisma.creditNote.findUniqueOrThrow({ where: { id: waiting.body.id } })).status).toBe("REQUESTED");
  });

  it("is taken back by whoever made it, and by no other accountant", async () => {
    const { bill } = await order();
    const a = await ask(accounts, { invoice_id: bill.id, amount: 10 });
    expect((await as(accounts2).post(`/api/billing/credit-notes/${a.body.id}/cancel`).send({})).status).toBe(403);
    expect((await as(accounts).post(`/api/billing/credit-notes/${a.body.id}/cancel`).send({})).body.status).toBe("CANCELLED");
  });

  it("is sent back with its lines, number and files, which go along to the corrected one", async () => {
    const { bill, vinyl } = await order();
    const note_no = uniq("CN");
    const a = await ask(accounts, { invoice_id: bill.id, lines: [{ order_item_id: vinyl.id, amount: 50 }], note_no, issued_on: today() });
    expect((await attach(accounts, a.body.id)).status).toBe(201);
    expect((await as(admin).post(`/api/billing/credit-notes/${a.body.id}/reject`).send({ reason: "The amount is 40", send_back: true })).status).toBe(200);
    const list = (await as(accounts).get("/api/my-requests/returns")).body;
    const back = list.returns.find((b: any) => b.ask?.invoice_id === bill.id);
    expect(back.ask).toMatchObject({ lines: [{ order_item_id: vinyl.id, amount: 50 }], files: 1, note_no, issued_on: today() });
    const again = await ask(accounts, { invoice_id: bill.id, lines: [{ order_item_id: vinyl.id, amount: 40 }], note_no, issued_on: today(), return_id: back.id });
    expect(again.status, again.body.message).toBe(201);
    expect(again.body.files.map((f: any) => f.file_name)).toEqual(["note.pdf"]);
    expect((await approve(again.body.id)).body.status).toBe("ISSUED");
  });
});

describe("a credit note on line items", () => {
  it("adds the amounts up, for the CSM, the Admin and Accounts alike", async () => {
    const { bill, flex, vinyl } = await order();
    for (const u of [csm, admin, accounts]) {
      const r = await ask(u, { invoice_id: bill.id, lines: [{ order_item_id: flex.id, amount: 100 }, { order_item_id: vinyl.id, amount: 50.5 }] });
      expect(r.status, r.body.message).toBe(201);
      expect(r.body).toMatchObject({ amount: 150.5, tax_amount: 27.09, lines: [{ media: "Flex", amount: 100 }, { media: "Vinyl", amount: 50.5 }] });
    }
    const wrong = await ask(csm, { invoice_id: bill.id, amount: 90, lines: [{ order_item_id: flex.id, amount: 100 }] });
    expect(wrong.status).toBe(400);
    expect((await ask(csm, { invoice_id: bill.id })).status).toBe(400);
    expect((await ask(csm, { invoice_id: bill.id, lines: [{ order_item_id: flex.id, amount: 1 }, { order_item_id: flex.id, amount: 1 }] })).status).toBe(400);
  });

  it("takes only lines the bill covers", async () => {
    const { bill, bill2, board } = await order();
    const elsewhere = await order();
    expect((await ask(csm, { invoice_id: bill.id, lines: [{ order_item_id: board.id, amount: 10 }] })).status).toBe(400);
    expect((await ask(csm, { invoice_id: bill.id, lines: [{ order_item_id: elsewhere.flex.id, amount: 10 }] })).status).toBe(400);
    expect((await ask(csm, { invoice_id: bill2.id, lines: [{ order_item_id: board.id, amount: 10 }] })).status).toBe(201);
  });

  it("never passes what is left of a line, nor of the bill", async () => {
    const { bill, flex, vinyl } = await order();
    expect((await ask(csm, { invoice_id: bill.id, lines: [{ order_item_id: vinyl.id, amount: 501 }] })).status).toBe(400);
    expect((await ask(csm, { invoice_id: bill.id, lines: [{ order_item_id: vinyl.id, amount: 400 }] })).status).toBe(201);
    const over = await ask(accounts, { invoice_id: bill.id, lines: [{ order_item_id: vinyl.id, amount: 101 }] });
    expect(over.status).toBe(400);
    expect(over.body.message).toContain("₹100 ");
    // A lump sum uses up the bill, so a line with room can still be refused.
    expect((await ask(csm, { invoice_id: bill.id, amount: 1000 })).status).toBe(201);
    expect((await ask(csm, { invoice_id: bill.id, lines: [{ order_item_id: flex.id, amount: 200 }] })).status).toBe(400);
    expect((await ask(csm, { invoice_id: bill.id, lines: [{ order_item_id: flex.id, amount: 100 }] })).status).toBe(201);
    const { body } = await as(accounts).get(`/api/billing/orders/${(await prisma.invoice.findUniqueOrThrow({ where: { id: bill.id } })).order_id}/credit-notes`);
    expect(body.can_number).toBe(true);
    expect(body.bills[0]).toMatchObject({ room: 0, can_ask: false });
  });

  it("is whole again on the next bill when its work is billed again", async () => {
    const { order: o, bill, store, flex, vinyl } = await order("one");
    const whole = [{ order_item_id: flex.id, amount: 1000 }, { order_item_id: vinyl.id, amount: 500 }];
    const a = await ask(accounts, { invoice_id: bill.id, kind: "REBILL", lines: whole, note_no: uniq("CN"), issued_on: today() });
    expect((await approve(a.body.id)).body.status).toBe("ISSUED");
    const next = await as(accounts).post(`/api/orders/${o.id}/invoices`).send({ invoice_no: uniq("B"), bill_amount: 1500, tax_amount: 270, billing_date: today(), store_ids: [store.id] });
    expect(next.status, JSON.stringify(next.body)).toBe(201);
    expect((await ask(accounts, { invoice_id: next.body.id, lines: whole })).status).toBe(201);
  });

  it("offers the order's bills with their lines to those who may ask, and to nobody else", async () => {
    const { order: o, bill, bill2, board } = await order();
    const r = await as(csm).get(`/api/billing/orders/${o.id}/credit-notes`);
    expect(r.body).toMatchObject({ order_no: o.order_no, client_name: "Test client", can_number: false });
    expect(r.body.bills.find((b: any) => b.id === bill.id).lines.map((l: any) => l.media)).toEqual(["Flex", "Vinyl"]);
    expect(r.body.bills.find((b: any) => b.id === bill2.id)).toMatchObject({ can_ask: true, lines: [{ id: board.id, amount: 300, left: 300 }] });
    expect((await as(other).get(`/api/billing/orders/${o.id}/credit-notes`)).status).toBe(403);
    expect((await as(pm).get(`/api/billing/orders/${o.id}/credit-notes`)).status).toBe(403);
    expect((await as(ops).get(`/api/billing/orders/${o.id}/credit-notes`)).body.bills.every((b: any) => !b.can_ask)).toBe(true);
  });
});

describe("files on a credit note", () => {
  it("are added, opened and removed by those who may see it", async () => {
    const { bill } = await order();
    const { id } = (await ask(csm, { invoice_id: bill.id, amount: 10 })).body;
    const f = await attach(csm, id, "client mail.pdf");
    expect(f.status, f.body.message).toBe(201);
    expect((await attach(accounts, id, "working.pdf")).status).toBe(201);
    expect((await attach(other, id)).status).toBe(404);
    expect((await attach(ops, id)).status).toBe(403);
    expect((await attach(csm, id, "a.pdf", Buffer.from("just words"))).status).toBe(415);
    const url = `/api/billing/credit-notes/${id}/files/${f.body.id}`;
    const open = await as(accounts).get(url);
    expect(open.status).toBe(200);
    expect(open.headers["content-type"]).toContain("application/pdf");
    expect(open.headers["x-content-type-options"]).toBe("nosniff");
    expect((await as(other).get(url)).status).toBe(404);
    const other2 = await ask(csm, { invoice_id: bill.id, amount: 10 });
    expect((await as(csm).get(`/api/billing/credit-notes/${other2.body.id}/files/${f.body.id}`)).status).toBe(404);
    expect((await as(accounts).delete(url)).status).toBe(403);
    expect((await as(csm).delete(url)).status).toBe(200);
    expect((await as(csm).get(url)).status).toBe(404);
  });

  it("stay once it is issued, when the paper itself can still be added", async () => {
    const { bill } = await order();
    const { id } = (await ask(accounts, { invoice_id: bill.id, amount: 10, note_no: uniq("CN"), issued_on: today() })).body;
    const f = await attach(accounts, id);
    await approve(id);
    expect((await as(accounts).delete(`/api/billing/credit-notes/${id}/files/${f.body.id}`)).status).toBe(409);
    expect((await attach(accounts, id, "signed.pdf")).status).toBe(201);
    await as(admin).post(`/api/billing/credit-notes/${id}/cancel`).send({ reason: "Mistake" });
    expect((await attach(accounts, id)).status).toBe(409);
  });

  it("open for someone who may approve it, while it waits", async () => {
    const { bill, flex } = await order();
    const { id } = (await ask(accounts, { invoice_id: bill.id, lines: [{ order_item_id: flex.id, amount: 10 }] })).body;
    const f = await attach(accounts, id);
    const approver = await makeUser("OPERATIONS_HEAD");
    const url = `/api/approvals/credit_note/${id}/files/${f.body.id}`;
    expect((await as(approver).get(url)).status).toBe(404);
    await prisma.approvalPermission.create({ data: { user_id: approver.id, kind: "CREDIT_NOTE", allowed: true } });
    const row = (await as(approver).get("/api/approvals/queue")).body.requests.find((r: any) => r.source === "credit_note" && r.id === id);
    expect(row.summary).toContain("Flex");
    expect(row.data.files[0]).toMatchObject({ name: "note.pdf" });
    expect((await as(approver).get(url)).status).toBe(200);
    expect((await as(approver).post(`/api/approvals/credit_note/${id}/approve`).send({})).status).toBe(200);
    expect((await as(approver).get(url)).status).toBe(404);
  });
});

describe("the bill tags", () => {
  const listed = async (u: U, o: { order_no: string }) => (await as(u).get(`/api/orders?order_no=${o.order_no}`)).body.data.find((x: any) => x.order_no === o.order_no);

  it("say what is still to bill, and whose second copy is out", async () => {
    const { order: o, bill } = await order("one");
    await prisma.order.update({ where: { id: o.id }, data: { status: "Pending" } });
    const want = { balance: 300, copies: [bill.invoice_no] };
    for (const u of [csm, accounts, admin]) {
      expect((await listed(u, o)).bill_tags).toEqual(want);
      expect((await as(u).get(`/api/orders/${o.id}`)).body.bill_tags).toEqual(want);
    }
    expect((await listed(admin, o)).invoices).toBeUndefined();
    const row = (r: any) => r.body.bills?.find((b: any) => b.invoice_id === bill.id) ?? r.body.orders?.find((x: any) => x.id === o.id);
    for (const url of ["/api/billing/bills?view=all", "/api/billing/to-bill", `/api/billing/payment-orders?q=${o.order_no}`]) expect(row(await as(accounts).get(url)).bill_tags, url).toEqual(want);
    await as(accounts).put("/api/billing/bill-papers").send({ invoice_ids: [bill.id], second_copy_on: today() });
    expect((await listed(csm, o)).bill_tags).toEqual({ balance: 300, copies: [] });
  });

  it("need a bill, and leave out a closed or cancelled order's balance and cash bills", async () => {
    const none = await order("none");
    expect((await listed(csm, none.order)).bill_tags).toBeNull();
    const part = await order("one");
    await prisma.order.update({ where: { id: part.order.id }, data: { status: "Completed" } });
    expect((await listed(admin, part.order)).bill_tags).toEqual({ balance: 0, copies: [part.bill.invoice_no] });
    await prisma.order.update({ where: { id: part.order.id }, data: { status: "Pending", cancelled_at: new Date() } });
    expect((await as(admin).get(`/api/orders/${part.order.id}`)).body.bill_tags.balance).toBe(0);
    await prisma.invoice.update({ where: { id: part.bill.id }, data: { is_cash: true } });
    expect((await as(admin).get(`/api/orders/${part.order.id}`)).body.bill_tags).toBeNull();
  });

  it("are hidden with the money", async () => {
    const { order: o } = await order("one");
    expect((await as(pm).get(`/api/orders/${o.id}`)).body).not.toHaveProperty("bill_tags");
    expect((await as(other).get(`/api/orders/${o.id}`)).body).not.toHaveProperty("bill_tags");
    expect((await as(await makeUser("COST_CONTROL_MANAGER")).get(`/api/orders/${o.id}`)).body).not.toHaveProperty("bill_tags");
    const inList = await listed(pm, o);
    if (inList) expect(inList).not.toHaveProperty("bill_tags");
  });
});

describe("who made a bill, and what it is for", () => {
  it("is kept on a bill Accounts raises, and the promo name can be changed later", async () => {
    const { order: o, store } = await order("none");
    const r = await as(accounts).post(`/api/orders/${o.id}/invoices`).send({ invoice_no: uniq("B"), bill_amount: 1500, tax_amount: 0, billing_date: today(), store_ids: [store.id], promo_name: " Diwali Offer " });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const bill = () => prisma.invoice.findUniqueOrThrow({ where: { id: r.body.id } });
    expect(await bill()).toMatchObject({ promo_name: "Diwali Offer", made_by: accounts.id, made_by_name: accounts.name });
    const edit = (body: object) => as(accounts2).patch(`/api/orders/${o.id}/invoices/${r.body.id}/billing`).send(body);
    expect((await edit({ promo_name: "Diwali Offer" })).status).toBe(400);
    expect((await edit({ promo_name: "Sankranti" })).status).toBe(200);
    expect(await bill()).toMatchObject({ promo_name: "Sankranti", made_by: accounts.id });
    expect((await edit({ promo_name: "" })).status).toBe(200);
    expect((await bill()).promo_name).toBeNull();
  });

  it("is kept on a bill made from the CSM's request", async () => {
    const { order: o, store } = await order("none");
    const { id } = (await as(csm).post("/api/billing/requests").send({ order_id: o.id })).body;
    await as(accounts).post(`/api/billing/requests/${id}/file?name=b.pdf`).set("Content-Type", "application/pdf").send(Buffer.from("%PDF-1.4 the bill itself"));
    const r = await as(accounts).post(`/api/billing/requests/${id}/bill`).send({ invoice_no: uniq("B"), bill_amount: 1500, tax_amount: 0, billing_date: today(), store_ids: [store.id], promo_name: "Launch" });
    expect(r.status, r.body.message).toBe(201);
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: r.body.id } })).toMatchObject({ promo_name: "Launch", made_by: accounts.id, made_by_name: accounts.name });
  });

  it("is the System on a cash bill", async () => {
    const { order: o } = await order("none");
    const client = await prisma.client.create({ data: { name: uniq("Cash "), is_cash: true } });
    await prisma.order.update({ where: { id: o.id }, data: { client_id: client.id, client_name: client.name } });
    const bill = await prisma.$transaction((tx) => issueCashBill(tx, o.id));
    expect(bill).toMatchObject({ made_by: null, made_by_name: "System" });
  });
});

describe("who approved", () => {
  it("a low rate is named on the order's line and in the list of decided rates", async () => {
    const { order: o, flex } = await order("none");
    await prisma.orderItem.update({ where: { id: flex.id }, data: { low_rate_state: "PENDING", low_rate_by: csm.id, low_rate_at: new Date(), low_rate_asked: 10, low_rate_standard: 12 } });
    expect((await as(admin).post(`/api/rate-cards/low-rates/${o.id}/approve`).send({ rates: [] })).status).toBe(200);
    const line = (await as(csm).get(`/api/orders/${o.id}`)).body.items.find((i: any) => i.id === flex.id);
    expect(line).toMatchObject({ low_rate_state: "APPROVED", low_rate_decider: { name: admin.name } });
    expect((await as(csm).get(`/api/orders/${o.id}`)).body.stores[0].items[0].low_rate_decider.name).toBe(admin.name);
    expect((await as(admin).get("/api/rate-cards/low-rates")).body.decided.find((d: any) => d.id === flex.id)).toMatchObject({ approved: true, decided_by: { name: admin.name } });
    expect((await as(pm).get(`/api/orders/${o.id}`)).body.items[0]).not.toHaveProperty("low_rate_decider");
  });

  it("a payment request names the Admin who approved it first", async () => {
    const { order: o } = await order("none");
    const sent = await as(csm).post("/api/payment-requests").send({ order_id: o.id, amount: 500, purpose: "Scaffolding", bill_details_required: false, bill: testBill(), upi_method: "MOBILE", upi_id: "9876543210", idempotency_key: uniq("idem-key-") });
    expect(sent.status, sent.body.message).toBe(201);
    const { id } = sent.body.request;
    const seen = async () => (await as(csm).get(`/api/payment-requests/${id}`)).body.request.admin_approved_by;
    expect(await seen()).toBeNull();
    expect((await as(admin).post(`/api/payment-requests/${id}/approve`).send({})).status).toBe(200);
    expect(await seen()).toMatchObject({ id: admin.id, name: admin.name });
  });
});

describe("after a review (2027-01-02)", () => {
  it("a bill for work credited to be billed again offers those lines, up to what was credited", async () => {
    const { order: o, bill, flex, vinyl } = await order("one");
    const back = await ask(accounts, { invoice_id: bill.id, kind: "REBILL", lines: [{ order_item_id: flex.id, amount: 400 }], note_no: uniq("CN"), issued_on: today() });
    expect(back.status, back.body.message).toBe(201);
    expect((await approve(back.body.id)).body.status).toBe("ISSUED");
    const next = await prisma.invoice.create({ data: { order_id: o.id, invoice_no: uniq("B"), bill_amount: 400, tax_amount: 72, billing_date: new Date() } });
    const on = (id: number, amount: number) => ask(accounts, { invoice_id: next.id, lines: [{ order_item_id: id, amount }] });
    expect((await on(vinyl.id, 100)).status).toBe(400);
    expect((await on(flex.id, 401)).status).toBeGreaterThanOrEqual(400);
    const fine = await on(flex.id, 150);
    expect(fine.status, fine.body.message).toBe(201);
    expect((await on(flex.id, 300)).status).toBeGreaterThanOrEqual(400);
  });

  it("waits for no second copy of a bill credited in full, and the overdue list carries the tags", async () => {
    const { order: o, bill, bill2 } = await order();
    await prisma.invoice.updateMany({ where: { id: { in: [bill.id, bill2.id] } }, data: { billing_date: new Date(Date.now() - 200 * 86_400_000) } });
    const copies = async () => (await as(accounts).get(`/api/orders/${o.id}`)).body.bill_tags?.copies ?? [];
    expect(await copies()).toEqual(expect.arrayContaining([bill.invoice_no, bill2.invoice_no]));
    const overdue = (await as(accounts).get("/api/billing/overdue")).body.bills.find((b: any) => b.invoice_id === bill.id);
    expect(overdue.bill_tags.copies).toContain(bill.invoice_no);
    const a = await ask(accounts, { invoice_id: bill2.id, amount: 300, note_no: uniq("CN"), issued_on: today() });
    expect((await approve(a.body.id)).body.status).toBe("ISSUED");
    expect(await copies()).toEqual([bill.invoice_no]);
  });
});
