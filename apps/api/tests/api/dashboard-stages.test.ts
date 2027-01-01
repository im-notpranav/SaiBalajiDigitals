import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, onlyActiveCcm, prisma, uniq, testBill } from "./helpers";

let csm: Awaited<ReturnType<typeof makeUser>>;
let production: Awaited<ReturnType<typeof makeUser>>;
let ccm: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  csm = await makeUser("CSM");
  production = await makeUser("PRODUCTION");
  ccm = await makeUser("COST_CONTROL_MANAGER");
});

const ids = (rows: { id: number }[]) => rows.map((r) => r.id);

describe("the order pipeline on GET /api/dashboard/csm", () => {
  it("shows an order nobody has been given work on as Not assigned, then Production once someone has", async () => {
    const { order } = await makeOrder(csm);

    const before = await as(csm).get("/api/dashboard/csm");
    expect(before.status).toBe(200);
    expect(ids(before.body.stage_orders.unassigned)).toContain(order.id);
    expect(ids(before.body.stage_orders.production)).not.toContain(order.id);
    expect(before.body.stages.unassigned.count).toBe(before.body.stage_orders.unassigned.length);

    const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
    await prisma.orderItemAssignment.create({
      data: { order_item_id: item.id, user_id: production.id },
    });

    const after = await as(csm).get("/api/dashboard/csm");
    expect(ids(after.body.stage_orders.unassigned)).not.toContain(order.id);
    expect(ids(after.body.stage_orders.production)).toContain(order.id);
  });

  it("says only what is billed and not paid as due, never the work not billed yet", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    await prisma.order.update({ where: { id: order.id }, data: { status: "Pending" } });
    // ₹400 of the ₹1,000 is billed, with ₹72 tax.
    const bill = await prisma.invoice.create({ data: { order_id: order.id, invoice_no: uniq("INV"), bill_amount: 400, tax_amount: 72, billing_date: new Date() } });
    const due = async () => (await as(csm).get("/api/dashboard/csm")).body.stage_orders.payment.find((o: { id: number }) => o.id === order.id).due;
    expect(await due()).toBe(472);
    await prisma.orderPayment.create({ data: { order_id: order.id, amount: 100, paid_on: new Date() } });
    expect(await due()).toBe(372);
    await prisma.orderPayment.create({ data: { order_id: order.id, amount: 372, paid_on: new Date() } });
    await prisma.invoice.update({ where: { id: bill.id }, data: { amount_received: 472 } });
    expect(await due()).toBe(0);
  });
});

describe("GET /api/payment-requests?paid=month", () => {
  async function paidRequest(paidAt: Date) {
    const { order } = await makeOrder(csm);
    const res = await as(csm)
      .post("/api/payment-requests")
      .send({
        upi_method: "UPI_ID",
        upi_id: "test@okaxis",
        purpose: "Travel to the site",
        order_id: order.id,
        amount: 300,
        bill_details_required: false, bill: testBill(),
        idempotency_key: uniq("idem-key-"),
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = res.body.request.id as number;
    await prisma.paymentRequest.update({
      where: { id },
      data: { status: "PAID", paid_at: paidAt, paid_amount: 300 },
    });
    return id;
  }

  it("lists only what was paid out since the start of this month, as the dashboard counts it", async () => {
    await onlyActiveCcm(ccm);
    const thisMonth = await paidRequest(new Date());
    const earlier = await paidRequest(new Date(Date.now() - 45 * 86_400_000));

    const res = await as(ccm).get("/api/payment-requests?paid=month");
    expect(res.status).toBe(200);
    const listed = ids(res.body.requests);
    expect(listed).toContain(thisMonth);
    expect(listed).not.toContain(earlier);

    const dash = await as(ccm).get("/api/payment-requests/dashboard");
    expect(dash.status).toBe(200);
    expect(res.body.requests.length).toBe(dash.body.money.paid_this_month.count);
  });
});
