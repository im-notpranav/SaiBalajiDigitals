import { describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma } from "./helpers";

/** Owner, 2026-12-27: only the CSM, Accounts, the Admin and the Operations Head see the bills attached to an order. */
describe("bills attached to an order", () => {
  it("open for the CSM, Accounts, the Admin and the Operations Head, and for nobody else", async () => {
    const csm = await makeUser("CSM");
    const accounts = await makeUser("ACCOUNTS");
    const { order } = await makeOrder(csm, { installed: true });
    await as(csm).post("/api/billing/requests").send({ order_id: order.id });
    const r = await prisma.billRequest.findFirstOrThrow({ where: { order_id: order.id } });
    const pdf = Buffer.from("%PDF-1.4 test bill body");
    await as(accounts).post(`/api/billing/requests/${r.id}/file?name=bill.pdf`).set("Content-Type", "application/pdf").send(pdf);
    const made = await as(accounts).post(`/api/billing/requests/${r.id}/bill`).send({ invoice_no: "SEE-1", bill_amount: 1000, billing_date: new Date().toISOString().slice(0, 10) });
    expect(made.status).toBe(201);

    for (const u of [csm, accounts, await makeUser("ADMIN"), await makeUser("OPERATIONS_HEAD")]) {
      const seen = await as(u).get(`/api/orders/${order.id}`);
      expect(seen.body.invoices, u.role).toMatchObject([{ invoice_no: "SEE-1", billRequest: { id: r.id, file_name: "bill.pdf" } }]);
      const file = await as(u).get(`/api/billing/requests/${r.id}/file`);
      expect(file.status, u.role).toBe(200);
      expect(file.headers["content-type"], u.role).toContain("application/pdf");
    }

    for (const role of ["OPERATION_MANAGER", "PRODUCTION_MANAGER", "COST_CONTROL_MANAGER", "DESIGNER", "PRODUCTION", "PASTER", "HELPER", "DRIVER", "TELECALLER", "CLIENT"] as const) {
      const u = await makeUser(role);
      const seen = await as(u).get(`/api/orders/${order.id}`);
      expect(seen.body.invoices ?? [], role).toEqual([]);
      expect(JSON.stringify(seen.body), role).not.toContain("bill.pdf");
      expect((await as(u).get(`/api/billing/requests/${r.id}/file`)).status, role).toBe(403);
    }
  });
});
