import * as xlsx from "xlsx";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as email from "../../src/services/email.service";
import { EmailError, brevoProblem, smtpProblem } from "../../src/services/mailer";
import { as, makeOrder, makeUser, prisma } from "./helpers";

/** 2026-12-27: the Admin's emailed orders export. The mail provider is replaced by a stand-in. */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U;
let csm: U;

beforeAll(async () => {
  [admin, csm] = await Promise.all([makeUser("ADMIN"), makeUser("CSM")]);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("emailing the orders export", () => {
  it("sends the Admin's matching orders as an Excel attachment", async () => {
    const { order } = await makeOrder(csm);
    const send = vi.spyOn(email, "sendExcelEmail").mockResolvedValue(undefined);
    // As the page sends it: the list's own filters, page size and all.
    const res = await as(admin).post("/api/orders/export/email").send({ section: "active", limit: "50", order_no: order.order_no, to: "Boss@Example.com" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.orders_count).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
    const [to, , , book] = send.mock.calls[0];
    expect(to).toBe("boss@example.com");
    const rows = xlsx.utils.sheet_to_json<Record<string, unknown>>(xlsx.read(book).Sheets.Orders);
    expect(rows[0]["Order No"]).toBe(order.order_no);
    expect(await prisma.emailRecipient.count({ where: { used_by: admin.id, email: "boss@example.com" } })).toBe(1);
  });

  it("tells the Admin why an email did not go", async () => {
    const { order } = await makeOrder(csm);
    const body = { section: "active", order_no: order.order_no, to: "boss@example.com" };
    // The tests have no mail service, so this is the real "not set up" answer.
    const none = await as(admin).post("/api/orders/export/email").send(body);
    expect(none.status).toBe(503);
    expect(none.body.message).toMatch(/not set up/);
    vi.spyOn(email, "sendExcelEmail").mockRejectedValue(new EmailError("The mail server refused the login.", "535 secret detail"));
    const refused = await as(admin).post("/api/orders/export/email").send(body);
    expect(refused.status).toBe(503);
    expect(refused.body.message).toBe("The mail server refused the login.");
    expect(JSON.stringify(refused.body)).not.toContain("secret detail");
  });

  it("puts each mail failure in plain words", () => {
    expect(smtpProblem({ code: "EAUTH", responseCode: 535 }).message).toMatch(/App Password/);
    expect(smtpProblem({ code: "EENVELOPE", responseCode: 550, command: "RCPT TO" }).message).toMatch(/recipient/);
    expect(smtpProblem({ code: "EENVELOPE", responseCode: 553, command: "MAIL FROM" }).message).toMatch(/sender/);
    expect(smtpProblem({ code: "ETIMEDOUT" }).message).toMatch(/could not be reached/);
    expect(brevoProblem(401, '{"message":"We have detected you are using an unrecognised IP address"}').message).toMatch(/IP address/);
    expect(brevoProblem(401, '{"message":"Key not found"}').message).toMatch(/BREVO_API_KEY/);
    expect(brevoProblem(400, '{"message":"sender not valid"}').message).toMatch(/sender/);
  });
});
