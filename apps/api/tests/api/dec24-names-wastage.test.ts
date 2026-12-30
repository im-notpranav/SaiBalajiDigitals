import xlsx from "xlsx";
import { beforeAll, describe, expect, it } from "vitest";
import { shortenWith } from "../../src/utils/client-short-names";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/**
 * Change list 2026-12-24: short client names wherever staff read them, the payments report by the
 * person paid, and the printing wastage report.
 */

type U = Awaited<ReturnType<typeof makeUser>>;
let csm: U, accounts: U, admin: U, ccm: U, paster: U;
const full = uniq("Ratnadeep Retail (South) ");
const short = uniq("RDR");

beforeAll(async () => {
  [csm, accounts, admin, ccm, paster] = [await makeUser("CSM"), await makeUser("ACCOUNTS"), await makeUser("ADMIN"), await makeUser("COST_CONTROL_MANAGER"), await makeUser("PASTER")];
  await prisma.client.create({ data: { name: full, short_name: short } });
});

const orderFor = async (opts = {}) => {
  const made = await makeOrder(csm, opts);
  await prisma.order.update({ where: { id: made.order.id }, data: { client_name: full } });
  return made;
};
/** Every cell of every sheet in a downloaded workbook. */
const cells = async (u: U, url: string) => {
  const res = await as(u).get(url).buffer(true).parse((r, done) => {
    const parts: Buffer[] = [];
    r.on("data", (c: Buffer) => parts.push(c));
    r.on("end", () => done(null, Buffer.concat(parts)));
  });
  expect(res.status).toBe(200);
  const wb = xlsx.read(res.body, { type: "buffer" });
  return wb.SheetNames.map((n) => xlsx.utils.sheet_to_csv(wb.Sheets[n]!)).join("\n");
};

describe("short client names", () => {
  it("replace whole names only, the longest first, whatever the case", () => {
    const names = [{ full: "ratnadeep retail pvt ltd", short: "RRP" }, { full: "ratnadeep", short: "RD" }];
    expect(shortenWith(names, ["For RATNADEEP Retail Pvt Ltd, and Ratnadeep.", "Ratnadeepam"])).toEqual(["For RRP, and RD.", "Ratnadeepam"]);
  });

  it("show in notifications, in the Excel files, and are found by search", async () => {
    const { order } = await orderFor({ installed: true });
    // Accounts read the full name; everyone else the short one (owner, 2026-12-25).
    for (const [u, shown] of [[csm, short], [accounts, full]] as const) {
      await prisma.notification.create({ data: { user_id: u.id, title: `Old note for ${full}`, body: `${full} is installed.` } });
      const notes = (await as(u).get("/api/notifications")).body.notifications;
      expect(notes[0]).toMatchObject({ title: `Old note for ${shown}`, body: `${shown} is installed.` });
    }

    expect((await as(accounts).get(`/api/billing/payment-orders?q=${short}`)).body.orders.map((o: any) => o.id)).toContain(order.id);
    expect((await as(csm).get(`/api/orders?q=${short}`)).body.total).toBeGreaterThan(0);
    for (const url of ["/api/orders/export", "/api/reports/orders/export", "/api/reports/money/export"]) {
      const text = await cells(admin, url);
      expect(text).not.toContain(full);
      if (!url.includes("money")) expect(text).toContain(short);
    }
  });
});

describe("the payments report", () => {
  it("names the person paid, not the CSM who asked", async () => {
    const { order } = await orderFor();
    const base = { order_id: order.id, requested_by: csm.id, purpose: "Site work", upi_method: "MOBILE" as const, upi_id: "9876543210", status: "PAID" as const, route: "CCM_ONLY" as const, bill_details_required: true, paid_at: new Date() };
    await prisma.paymentRequest.create({ data: { ...base, amount: 700, paid_amount: 700, payee_id: paster.id, idempotency_key: uniq("k-") } });
    await prisma.paymentRequest.create({ data: { ...base, amount: 200, paid_amount: 200, payee_name: "Kiran scaffolding", idempotency_key: uniq("k-") } });
    // Of this CSM only: the page lists the 25 people paid the most, and the other tests pay many.
    const people = (await as(ccm).get(`/api/reports/payments?csm=${csm.id}`)).body.people;
    expect(people.find((p: any) => p.name === paster.name)).toMatchObject({ role: "PASTER", paid: 700 });
    expect(people.find((p: any) => p.name === "Kiran scaffolding")).toMatchObject({ role: null, paid: 200 });
    expect(people.some((p: any) => p.name === csm.name)).toBe(false);
  });
});

describe("who a CSM may pay", () => {
  it("lists every active paster, helper and driver with their number, and takes one not on the order", async () => {
    const { order } = await orderFor({ installed: true });
    const free = await makeUser("PASTER");
    await prisma.user.update({ where: { id: free.id }, data: { phone: "9812345670" } });
    const gone = await makeUser("HELPER", { is_active: false });
    const { field_people: list } = (await as(csm).get("/api/payment-requests/order-options")).body;
    expect(list.find((p: any) => p.id === free.id)).toMatchObject({ slot_role: "PASTER", pay_to: { upi_id: "9812345670" } });
    expect(list.some((p: any) => p.id === gone.id)).toBe(false);
    const send = (payee_id: number) =>
      as(csm).post("/api/payment-requests").send({ order_id: order.id, payee_id, amount: 100, upi_method: "MOBILE", upi_id: "9812345670", category: "OTHER", purpose: "Site work", bill_details_required: true, idempotency_key: uniq("payee-key-") });
    const ok = await send(free.id);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect((await send(gone.id)).status).toBe(400);
    expect((await send(accounts.id)).status).toBe(400);
  });
});

describe("printing wastage", () => {
  it("counts approved reprints and samples in SFT and selling amount, and keeps waiting ones apart", async () => {
    const machine = await prisma.machine.create({ data: { name: uniq("Eco ") } });
    const mark = async (remarks: "Reprint" | "Sample" | "FreeOfCost", remarks_confirmed: boolean) => {
      const { order } = await orderFor();
      await prisma.orderItem.updateMany({ where: { order_id: order.id }, data: { remarks, remarks_confirmed, remarks_set_at: new Date(), machine_id: machine.id } });
      return order;
    };
    const reprint = await mark("Reprint", true);
    await mark("Sample", true);
    await mark("FreeOfCost", true);
    const waiting = await mark("Reprint", false);

    const url = `/api/reports/wastage?client=${encodeURIComponent(full)}`;
    const { body } = await as(admin).get(url);
    expect(body.totals).toEqual({ lines: 2, sft: 200, amount: 2000, waiting: { lines: 1, sft: 100, amount: 1000 } });
    expect(body.by_reason.map((x: any) => x.name).sort()).toEqual(["Reprint", "Sample"]);
    expect(body.by_machine).toEqual([{ name: machine.name, lines: 2, sft: 200, amount: 2000 }]);
    expect(body.by_csm).toMatchObject([{ name: csm.name, sft: 200 }]);
    expect(body.by_month.reduce((s: number, m: any) => s + m.sft, 0)).toBe(200);
    expect(body.rows.map((x: any) => x.order_no)).toContain(reprint.order_no);
    expect(body.waiting.map((x: any) => x.order_no)).toEqual([waiting.order_no]);
    for (const u of [csm, accounts, ccm]) expect((await as(u).get(url)).status).toBe(403);
    expect(await cells(admin, url.replace("wastage?", "wastage/export?"))).toContain(waiting.order_no);
  });
});
