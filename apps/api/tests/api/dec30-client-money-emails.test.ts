import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** 2026-12-30: payment receipts and statements of unpaid invoices, by email. The mail server is a stand-in. */

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail, verify: vi.fn() }) } }));
vi.mock("../../src/utils/config", async (original) => ({ ...(await original<object>()), SMTP_HOST: "localhost", EMAIL_READY: true, ADMIN_EMAIL: "" }));

import { sendDueEmails } from "../../src/services/email/outbox";
import { as, clientData, makeOrder, makeUser, prisma, uniq } from "./helpers";

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, csm: U, accounts: U;
const DAY = 86_400_000;

beforeAll(async () => {
  [admin, csm, accounts] = await Promise.all([makeUser("ADMIN"), makeUser("CSM"), makeUser("ACCOUNTS")]);
});
beforeEach(async () => {
  await prisma.emailMessage.deleteMany();
  sendMail.mockReset().mockResolvedValue({});
});

const makeClient = (extra: object = {}) =>
  prisma.client.create({ data: clientData({ name: uniq("Money Client "), csm_user_id: csm.id, email: "Pay@Client.example", cc_emails: "boss@client.example", contact_person: "Sita", credit_days: 15, ...extra }) });
/** An installed order of the client worth ₹1,000 or more, with one bill of ₹1,180 unless told otherwise. */
const billed = async (client: { id: number; name: string }, daysAgo = 5, invoice: object | null = {}) => {
  const { order } = await makeOrder(csm, { installed: true });
  await prisma.order.update({ where: { id: order.id }, data: { client_id: client.id, client_name: client.name } });
  const inv = invoice && (await prisma.invoice.create({ data: { order_id: order.id, invoice_no: uniq("INV-"), bill_amount: 100, tax_amount: 18, billing_date: new Date(Date.now() - daysAgo * DAY), ...invoice } }));
  return { order, inv };
};
const today = () => new Date().toISOString().slice(0, 10);
const words = { to: "other@client.example", cc: [], subject: "Subject", message: "Hello" };

describe("a payment receipt", () => {
  it("goes by itself when asked, with the payment and what is left on the bills, and not the office's note", async () => {
    const { order } = await billed(await makeClient());
    expect((await as(accounts).get(`/api/orders/${order.id}/payments`)).body.receipt_to).toBe("pay@client.example");
    const res = await as(accounts).post(`/api/orders/${order.id}/payments`).send({ amount: 50, paid_on: today(), method: "UPI", reference: "UTR77", note: "office only", receipt: true });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.receipt_sent).toBe("pay@client.example");
    await sendDueEmails();
    expect(sendMail).toHaveBeenCalledTimes(1);
    const mail = sendMail.mock.calls[0][0];
    expect(mail).toMatchObject({ to: "pay@client.example", cc: ["boss@client.example"] });
    expect(mail.subject).toContain("₹50.00");
    expect(mail.text).toMatch(/Dear Sita[\s\S]*Amount received ₹50\.00[\s\S]*Paid by UPI[\s\S]*UTR77[\s\S]*₹68\.00/);
    expect(mail.text).not.toContain("office only");
  });

  it("does not go when unticked, without an address, or to a No Bill client; the payment is saved all the same", async () => {
    const pay = async (c: { id: number; name: string }, receipt: boolean) => {
      const { order } = await billed(c);
      const res = await as(accounts).post(`/api/orders/${order.id}/payments`).send({ amount: 10, paid_on: today(), receipt });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.payments).toHaveLength(1);
      return res.body.receipt_sent;
    };
    expect(await pay(await makeClient(), false)).toBeNull();
    expect(await pay(await makeClient({ email: null }), true)).toBeNull();
    expect(await pay(await makeClient({ no_bill: true }), true)).toBeNull();
    expect(await prisma.emailMessage.count()).toBe(0);
  });

  it("names an advance when nothing is billed yet", async () => {
    const { order } = await billed(await makeClient(), 0, null);
    expect((await as(accounts).post(`/api/orders/${order.id}/payments`).send({ amount: 40, paid_on: today(), receipt: true })).status).toBe(201);
    await sendDueEmails();
    expect(sendMail.mock.calls[0][0].text).toMatch(/Held as advance on this order ₹40\.00/);
    expect(sendMail.mock.calls[0][0].text).not.toContain("Balance on");
  });

  it("goes when a CSM's payment is approved", async () => {
    const { order } = await billed(await makeClient());
    const claim = await prisma.clientPaymentClaim.create({
      data: { order_id: order.id, kind: "PARTIAL", amount: 20, paid_on: new Date(), remarks: "private remark", photo_name: "a.png", photo_mime: "image/png", photo_size: 1, submitted_by: csm.id },
    });
    expect((await as(csm).get(`/api/billing/orders/${order.id}/claims`)).body.receipt_to).toBeNull();
    expect((await as(accounts).get(`/api/billing/orders/${order.id}/claims`)).body.receipt_to).toBe("pay@client.example");
    const res = await as(accounts).post(`/api/billing/claims/${claim.id}/approve`).send({ seen_at: claim.updated_at, receipt: true });
    expect(res.body, JSON.stringify(res.body)).toMatchObject({ status: "APPROVED", receipt_sent: "pay@client.example" });
    await sendDueEmails();
    expect(sendMail.mock.calls[0][0].text).not.toContain("private remark");
  });

  it("can be sent again to another address, by Accounts and the Admin only, and never for a correction", async () => {
    const { order } = await billed(await makeClient());
    await as(accounts).post(`/api/orders/${order.id}/payments`).send({ amount: 50, paid_on: today() });
    await as(admin).post(`/api/orders/${order.id}/payments/correct`).send({ amount: 5, reason: "typed wrong" });
    const [fix, paid] = await prisma.orderPayment.findMany({ where: { order_id: order.id }, orderBy: { amount: "asc" } });
    const draft = await as(accounts).get(`/api/billing/payments/${paid!.id}/email`);
    expect(draft.body).toMatchObject({ to: "pay@client.example", file: null });
    expect((await as(csm).post(`/api/billing/payments/${paid!.id}/email`).send(words)).status).toBe(403);
    expect((await as(accounts).post(`/api/billing/payments/${fix!.id}/email`).send(words)).status).toBe(409);
    expect((await as(accounts).post(`/api/billing/payments/${paid!.id}/email`).send(words)).status).toBe(202);
    expect(await prisma.emailMessage.findFirstOrThrow()).toMatchObject({ kind: "RECEIPT", to_email: words.to, ref_type: "payment", ref_id: paid!.id });
  });
});

describe("a statement", () => {
  it("lists unpaid tax invoices only, net of what was received, oldest first, with those overdue", async () => {
    const client = await makeClient();
    const old = await billed(client, 25, { amount_received: 18 });
    const recent = await billed(client, 2);
    const paid = await billed(client, 30, { amount_received: 118 });
    const cash = await billed(client, 30, { is_cash: true });
    const closed = await billed(client, 30);
    await prisma.order.update({ where: { id: closed.order.id }, data: { status: "Completed" } });
    const other = await billed(await makeClient(), 5);

    const list = await as(accounts).get("/api/billing/statements");
    expect(list.body.clients.find((c: any) => c.client_id === client.id)).toMatchObject({ bills: 2, total: 218, overdue: 100, has_email: true, last_sent_at: null });

    const draft = await as(accounts).get(`/api/billing/statements/${client.id}/email`);
    expect(draft.body.table.rows.map((r: string[][]) => r[0]![0])).toEqual([old.inv!.invoice_no, recent.inv!.invoice_no]);
    expect((await as(csm).get("/api/billing/statements")).status).toBe(403);

    expect((await as(accounts).post(`/api/billing/statements/${client.id}/email`).send(words)).status).toBe(202);
    await sendDueEmails();
    const { text } = sendMail.mock.calls[0][0];
    expect(text).toMatch(/Total outstanding ₹218\.00[\s\S]*past the due date ₹100\.00/);
    expect(text).toMatch(/10 days overdue/);
    expect(text).toContain("IFSC");
    for (const x of [paid, cash, closed, other]) expect(text).not.toContain(x.inv!.invoice_no);
    const after = await as(accounts).get("/api/billing/statements");
    expect(after.body.clients.find((c: any) => c.client_id === client.id).last_sent_at).toBeTruthy();
  });

  it("is refused when nothing is unpaid", async () => {
    const client = await makeClient();
    await billed(client, 5, { amount_received: 118 });
    expect((await as(accounts).get(`/api/billing/statements/${client.id}/email`)).status).toBe(409);
    expect((await as(accounts).post(`/api/billing/statements/${client.id}/email`).send(words)).status).toBe(409);
  });
});
