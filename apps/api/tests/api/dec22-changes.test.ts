import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeOrder, makeUser, prisma, uniq, testBill } from "./helpers";

/** The owner's list of 2026-12-22: locations, expenses, the Loss report, Cost Control's order view. */

let admin: Awaited<ReturnType<typeof makeUser>>;
let superAdmin: Awaited<ReturnType<typeof makeUser>>;
let om: Awaited<ReturnType<typeof makeUser>>;
let ccm: Awaited<ReturnType<typeof makeUser>>;
let csm: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  admin = await makeUser("ADMIN");
  superAdmin = await makeUser("ADMIN", { is_super_admin: true });
  om = await makeUser("OPERATION_MANAGER");
  ccm = await makeUser("COST_CONTROL_MANAGER");
  csm = await makeUser("CSM");
  await addMasters({ media: ["Flex"], locations: ["Hyderabad"] });
});

describe("a new location", () => {
  it("needs its district and state", async () => {
    const name = uniq("New place ");
    const half = await as(superAdmin).post("/api/master-library/locations").send({ name, locality: "LOCAL" });
    expect(half.status).toBe(400);
    expect(await prisma.area.count({ where: { name } })).toBe(0);
    const full = await as(superAdmin).post("/api/master-library/locations").send({ name, locality: "LOCAL", district: "Hyderabad", state: "Telangana" });
    expect(full.status, JSON.stringify(full.body)).toBe(201);
  });
});

describe("Details for Expenses", () => {
  const raise = async (category: string) => {
    const { order } = await makeOrder(csm);
    return as(csm)
      .post("/api/payment-requests")
      .send({ upi_method: "UPI_ID", upi_id: "test@okaxis", purpose: "Scaffolding", category, remarks: "Two days", order_id: order.id, amount: 1000, bill_details_required: false, bill: testBill(), idempotency_key: uniq("idem-key-") });
  };

  it("takes the seven options, and a new one not on the list is refused", async () => {
    for (const c of ["GENERAL", "SCAFFOLDING", "TRANSPORTATION", "TRAVELING", "SALARY_ADVANCE", "SALARY_AMOUNT", "OTHER"]) {
      const res = await raise(c);
      expect(res.status, `${c} ${JSON.stringify(res.body)}`).toBe(201);
      expect(res.body.request.category).toBe(c);
    }
    expect((await raise("PARKING")).status).toBe(400);
  });
});

describe("Loss report", () => {
  it("lists every order set as a loss, for the admin only, and totals the confirmed ones", async () => {
    const client = uniq("Loss client ");
    await prisma.client.create({ data: { name: client, short_name: "LC" } });
    const { order } = await makeOrder(csm);
    const { order: waiting } = await makeOrder(csm);
    await makeOrder(csm);
    await prisma.order.updateMany({ where: { id: { in: [order.id, waiting.id] } }, data: { client_name: client } });
    await prisma.orderItem.updateMany({ where: { order_id: order.id }, data: { remarks: "Reprint", remarks_confirmed: true, remarks_set_at: new Date() } });
    await prisma.orderItem.updateMany({ where: { order_id: waiting.id }, data: { remarks: "Reprint", remarks_confirmed: false, remarks_set_at: new Date() } });

    const url = `/api/reports/loss?client=${encodeURIComponent(client)}`;
    const res = await as(admin).get(url);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const text = JSON.stringify(res.body);
    expect(text).toContain(order.order_no);
    expect(text).toContain(waiting.order_no);
    expect(text).toContain('"client_short":"LC"');
    expect(text).toContain("Waiting for approval");
    expect((await as(om).get(url)).status).toBe(403);
    expect((await as(csm).get(url)).status).toBe(403);
  });
});

describe("Cost Control's View Order", () => {
  it("opens an order with each line's rate and amount and the total, but no client bill or payment", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    await prisma.invoice.create({ data: { order_id: order.id, invoice_no: uniq("INV-"), bill_amount: 700, billing_date: new Date() } });
    await prisma.orderPayment.create({ data: { order_id: order.id, amount: 300, paid_on: new Date() } });
    const res = await as(ccm).get(`/api/orders/${order.id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.order_no).toBe(order.order_no);
    expect(res.body.items[0].media).toBe("Flex");
    expect(res.body.items[0]).toMatchObject({ rate: 10, amount: 1000 });
    expect(res.body.stores[0].items[0]).toMatchObject({ rate: 10, amount: 1000 });
    expect(res.body.total_amount).toBe(1000);
    expect(res.body).toMatchObject({ invoices: [], payments: [] });
    for (const k of ["billing", "write_off_amount", "advance_limit", "bill_ask", "closeRequests"]) expect(res.body[k]).toBeUndefined();
    expect((await as(ccm).get("/api/orders")).status).toBe(403);
  });
});
