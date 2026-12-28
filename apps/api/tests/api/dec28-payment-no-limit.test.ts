import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeOrder, makeUser, prisma, testBill, uniq } from "./helpers";

/**
 * Owner, 2026-12-28: a line item ticked in Master Library (recce, rectification) lifts the
 * order value check from every payment request on an order that has it.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let admin: U, owner: U, csm: U;

beforeAll(async () => {
  [admin, owner, csm] = [await makeUser("ADMIN"), await makeUser("ADMIN", { is_super_admin: true }), await makeUser("CSM")];
});

/** An order worth far less than the 5,000 rupees asked for, with one line of `media`. */
async function askOver(media: string) {
  const { order } = await makeOrder(csm);
  await prisma.orderItem.updateMany({ where: { order_id: order.id }, data: { media } });
  const res = await as(csm).post("/api/payment-requests").send({
    upi_method: "UPI_ID", upi_id: "test@okaxis", purpose: "Site visit", order_id: order.id, amount: 5000,
    bill_details_required: false, bill: testBill(), idempotency_key: uniq("idem-key-"),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const seen = await as(admin).get(`/api/payment-requests/${res.body.request.id}`);
  expect(seen.status, JSON.stringify(seen.body)).toBe(200);
  return { warning: res.body.warning as string | null, over: seen.body.request.order_money.over_value as boolean };
}

describe("payment requests without an order value limit", () => {
  it("the tick lifts the check, and unticking brings it back", async () => {
    const name = uniq("Recce ");
    await addMasters({ media: [name] });
    const { id } = await prisma.media.findUniqueOrThrow({ where: { name } });
    const tick = async (payment_no_limit: boolean) => {
      const res = await as(owner).patch(`/api/master-library/media/${id}`).send({ name, payment_no_limit });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    };

    const before = await askOver(name);
    expect(before.over).toBe(true);
    expect(before.warning).toMatch(/more than the order value/);

    await tick(true);
    // Names are matched whatever their capitals.
    expect(await askOver(name.toUpperCase())).toEqual({ warning: null, over: false });
    // An order without such a line is still checked.
    expect((await askOver("Flex")).over).toBe(true);

    await tick(false);
    expect((await askOver(name)).over).toBe(true);
  });

  it("a CSM cannot tick it", async () => {
    const name = uniq("Rectification ");
    await addMasters({ media: [name] });
    const { id } = await prisma.media.findUniqueOrThrow({ where: { name } });
    expect((await as(csm).patch(`/api/master-library/media/${id}`).send({ name, payment_no_limit: true })).status).toBe(403);
    expect((await prisma.media.findUniqueOrThrow({ where: { id } })).payment_no_limit).toBe(false);
  });
});
