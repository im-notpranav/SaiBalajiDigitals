import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** 2026-12-30: quotations and invoices to clients by email, through a queue with retries. The mail server is a stand-in. */

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail, verify: vi.fn() }) } }));
vi.mock("../../src/utils/config", async (original) => ({ ...(await original<object>()), SMTP_HOST: "localhost", EMAIL_READY: true, ADMIN_EMAIL: "office@example.com" }));

import { sendBillingEditEmail } from "../../src/services/email.service";
import { dropOldFiles, MAX_ATTEMPTS, sendDueEmails } from "../../src/services/email/outbox";
import { addressesIn, clientHtml, sendClientWelcomeEmail } from "../../src/services/email/client-mail";
import { plainText } from "../../src/services/mailer";
import { as, clientData, makeOrder, makeUser, prisma, uniq } from "./helpers";

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, csm: U, other: U, accounts: U, head: U;
let client: { id: number; name: string };

beforeAll(async () => {
  [admin, csm, other, accounts, head] = await Promise.all([makeUser("ADMIN"), makeUser("CSM"), makeUser("CSM"), makeUser("ACCOUNTS"), makeUser("OPERATIONS_HEAD")]);
  await prisma.user.update({ where: { id: csm.id }, data: { email: "ravi@example.com", phone: "9123456780" } });
  client = await prisma.client.create({
    data: clientData({ name: uniq("Mail Client "), csm_user_id: csm.id, email: "Buyer@Client.example", cc_emails: "boss@client.example, bad, buyer@client.example; accounts@client.example", contact_person: "Sita", credit_days: 15 }),
  });
  await prisma.area.upsert({ where: { name: "Warangal" }, update: { is_active: true }, create: { name: "Warangal" } });
});
beforeEach(async () => {
  await prisma.emailMessage.deleteMany();
  sendMail.mockReset().mockResolvedValue({});
});

const quote = async () => {
  const res = await as(csm).post("/api/quotations").send({
    client_id: client.id, to_address: "Hyderabad", to_gstin: "36ABCDE1234F1Z5", attn_title: "Ms.", attn_name: "Sita", subject: "Store branding",
    items: [{ store_name: "Big C", area_name: "Warangal", description: "Flex", width_in: 120, height_in: 48, qty: 1, rate: 75 }],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: number; quote_no: string };
};
const words = { to: "Buyer@Client.example", cc: ["boss@client.example"], subject: "Our quotation", message: "Dear Ms. Sita,\n\nPlease see <attached>." };
const due = () => prisma.emailMessage.updateMany({ data: { next_attempt_at: new Date(0) } });

describe("a quotation by email", () => {
  it("starts from the client's addresses, sends the PDF and marks the draft sent", async () => {
    const q = await quote();
    const draft = await as(csm).get(`/api/quotations/${q.id}/email`);
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    expect(draft.body).toMatchObject({ ready: true, to: "buyer@client.example", cc: ["boss@client.example", "accounts@client.example"], sent: [] });
    expect(draft.body.message).toContain("Dear Ms. Sita");

    const res = await as(csm).post(`/api/quotations/${q.id}/email`).send(words);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(sendMail).not.toHaveBeenCalled();
    expect((await prisma.quotation.findUniqueOrThrow({ where: { id: q.id } })).status).toBe("SENT");

    expect(await sendDueEmails()).toBe(1);
    const mail = sendMail.mock.calls[0][0];
    expect(mail).toMatchObject({ to: "buyer@client.example", cc: ["boss@client.example"], replyTo: "ravi@example.com", subject: "Our quotation" });
    expect(mail.from.name).toBe("Sai Balaji Digitals Pvt Ltd");
    expect(mail.attachments[0].content.subarray(0, 4).toString()).toBe("%PDF");
    expect(mail.html).toContain("&lt;attached&gt;");
    expect(mail.html).not.toMatch(/SBD BMS|Do not reply/);
    expect(mail.text).toContain(q.quote_no);
    expect(mail.text).not.toMatch(/&[a-z]+;/);
    expect(mail.attachments[0].filename).toBe(`${q.quote_no}.pdf`);
    const row = await prisma.emailMessage.findFirstOrThrow({ include: { files: true } });
    expect(row).toMatchObject({ status: "SENT", sent_by: csm.id, ref_id: q.id });
    expect(row.files[0].data).toBeNull();
    expect(await sendDueEmails()).toBe(0);
  });

  it("is refused for another CSM, the Operations Head, a bad address and a lost quotation", async () => {
    const q = await quote();
    expect((await as(other).post(`/api/quotations/${q.id}/email`).send(words)).status).toBe(404);
    expect((await as(head).post(`/api/quotations/${q.id}/email`).send(words)).status).toBe(403);
    expect((await as(csm).post(`/api/quotations/${q.id}/email`).send({ ...words, to: "a@b.example, c@d.example" })).status).toBe(400);
    expect((await as(csm).post(`/api/quotations/${q.id}/email`).send({ ...words, cc: ["nope"] })).status).toBe(400);
    await prisma.quotation.update({ where: { id: q.id }, data: { status: "LOST" } });
    expect((await as(csm).post(`/api/quotations/${q.id}/email`).send(words)).status).toBe(409);
    expect(await prisma.emailMessage.count()).toBe(0);
  });
});

describe("the queue", () => {
  it("tries again after a passing fault, then gives up, tells the sender and lets the Admin resend", async () => {
    const q = await quote();
    await as(csm).post(`/api/quotations/${q.id}/email`).send(words);
    sendMail.mockRejectedValue(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }));
    await sendDueEmails();
    expect(await prisma.emailMessage.findFirstOrThrow()).toMatchObject({ status: "QUEUED", attempts: 1 });
    expect(await sendDueEmails()).toBe(0);
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      await due();
      await sendDueEmails();
    }
    const row = await prisma.emailMessage.findFirstOrThrow();
    expect(row).toMatchObject({ status: "FAILED", attempts: MAX_ATTEMPTS });
    expect(await prisma.notification.findFirst({ where: { user_id: csm.id, title: "Email not sent", link: `quotation/${q.id}` } })).toBeTruthy();

    const log = await as(admin).get("/api/emails?status=FAILED&q=buyer");
    expect(log.body.emails[0]).toMatchObject({ id: row.id, can_retry: true, files: [expect.stringContaining(".pdf")] });
    expect(JSON.stringify(log.body)).not.toContain("<html");
    expect((await as(csm).get("/api/emails")).status).toBe(403);
    sendMail.mockResolvedValue({});
    expect((await as(admin).post(`/api/emails/${row.id}/retry`)).status).toBe(200);
    await sendDueEmails();
    expect((await prisma.emailMessage.findFirstOrThrow()).status).toBe("SENT");
    expect((await as(admin).post(`/api/emails/${row.id}/retry`)).status).toBe(409);
  });

  it("does not retry a refused address, and cannot resend once the files are dropped", async () => {
    const q = await quote();
    await as(csm).post(`/api/quotations/${q.id}/email`).send(words);
    sendMail.mockRejectedValue(Object.assign(new Error("no such user"), { code: "EENVELOPE", responseCode: 550, command: "RCPT TO" }));
    await sendDueEmails();
    const row = await prisma.emailMessage.findFirstOrThrow();
    expect(row).toMatchObject({ status: "FAILED", attempts: 1 });
    await dropOldFiles(new Date(Date.now() + 31 * 86_400_000));
    expect((await as(admin).get("/api/emails")).body.emails[0].can_retry).toBe(false);
    expect((await as(admin).post(`/api/emails/${row.id}/retry`)).status).toBe(409);
  });
});

describe("an invoice by email", () => {
  const bill = async () => {
    const { order } = await makeOrder(csm, { installed: true });
    await prisma.order.update({ where: { id: order.id }, data: { client_id: client.id, client_name: client.name, po_number: "PO-77" } });
    return prisma.invoice.create({ data: { order_id: order.id, invoice_no: uniq("INV-"), bill_amount: 1000, tax_amount: 180, billing_date: new Date("2026-12-01T00:00:00Z") } });
  };
  it("goes from Accounts with the bill's own file", async () => {
    const inv = await bill();
    expect((await as(accounts).get(`/api/billing/invoices/${inv.id}/email`)).status).toBe(409);
    await prisma.billRequest.create({
      data: { order_id: inv.order_id, status: "CONFIRMED", invoice_id: inv.id, file_name: "bill.pdf", file_mime: "application/pdf", file: { create: { data: Buffer.from("%PDF-1.4 bill") } } },
    });
    const draft = await as(accounts).get(`/api/billing/invoices/${inv.id}/email`);
    expect(draft.body).toMatchObject({ to: "buyer@client.example", file: "bill.pdf" });
    expect(draft.body.message).toMatch(/Dear Sita[\s\S]*PO-77/);
    expect((await as(csm).post(`/api/billing/invoices/${inv.id}/email`).send(words)).status).toBe(403);
    expect((await as(accounts).post(`/api/billing/invoices/${inv.id}/email`).send({ ...words, cc: [] })).status).toBe(202);
    await sendDueEmails();
    const mail = sendMail.mock.calls[0][0];
    expect(mail.attachments).toEqual([{ filename: "bill.pdf", content: Buffer.from("%PDF-1.4 bill") }]);
    expect(mail.replyTo).toBe("info@saibalajidigitals.com");
    expect(mail.text).toContain("₹1,180.00");
    expect(mail.text).toMatch(/Due date\s+16 Dec 2026/);
  });
  it("is refused for a cash bill", async () => {
    const inv = await bill();
    await prisma.invoice.update({ where: { id: inv.id }, data: { is_cash: true } });
    expect((await as(accounts).post(`/api/billing/invoices/${inv.id}/email`).send(words)).status).toBe(409);
  });
});

describe("other emails", () => {
  it("queues staff alerts with typed text escaped, and the welcome in the company's name", async () => {
    await sendBillingEditEmail("T1", "<b>Eve</b>", "ACCOUNTS", [{ field: "Invoice", oldValue: "<i>1</i>", newValue: "2" }]);
    await sendClientWelcomeEmail("new@client.example", client.name, "Sita", "SBDC009", client.id);
    expect(sendMail).not.toHaveBeenCalled();
    expect(await sendDueEmails()).toBe(2);
    expect(sendMail.mock.calls[0][0].to).toBe("office@example.com");
    expect(sendMail.mock.calls[0][0].html).not.toMatch(/<b>Eve|<i>1/);
    expect(sendMail.mock.calls[1][0].html).not.toContain("SBD BMS");
  });
  it("reads address lists and writes a plain text copy", () => {
    expect(addressesIn("A@b.co; c@d.in  c@d.in, x", "c@d.in")).toEqual(["a@b.co"]);
    const html = clientHtml({ message: "One\n\nTwo & three" }, { from_company: "Co", from_address: "Road\nCity", from_gstin: "G1", office_phone: "", email: "", website: "" });
    expect(plainText(html)).toMatch(/One\n+Two & three/);
  });
});
