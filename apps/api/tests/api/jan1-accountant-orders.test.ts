import { beforeAll, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/** The Accountant finds every order with its line items, billed or not (owner, 2027-01-01). */

type U = Awaited<ReturnType<typeof makeUser>>;
let csm: U, accounts: U;
beforeAll(async () => {
  [csm, accounts] = [await makeUser("CSM"), await makeUser("ACCOUNTS")];
});

/** An order with nothing printed, installed or billed. */
async function pending(over: object = {}) {
  const { order, store } = await makeOrder(csm);
  const client = uniq("Pending client "), po = uniq("PO-");
  await prisma.order.update({ where: { id: order.id }, data: { client_name: client, ...over } });
  await prisma.orderItem.updateMany({ where: { order_id: order.id }, data: { po_number: po } });
  return { order, store, client, po };
}
const ids = async (query: string) => {
  const res = await as(accounts).get(`/api/orders?${query}`);
  expect(res.status).toBe(200);
  expect(res.body.total).toBe(res.body.data.length);
  return res.body.data.map((o: { id: number }) => o.id);
};

it("finds an order with no work done by its number, client, store or PO, and the count agrees", async () => {
  const { order, store, client, po } = await pending();
  for (const term of [order.order_no, client, store.store_name, po]) expect(await ids(`q=${encodeURIComponent(term)}`), term).toEqual([order.id]);
  expect(await ids(`section=active&q=${order.order_no}`)).toEqual([order.id]);
});

it("finds closed orders and those of an earlier year too", async () => {
  const closed = await pending({ status: "Completed" });
  const old = await pending({ status: "Completed", date: new Date("2024-06-01") });
  await prisma.order.update({ where: { id: old.order.id }, data: { created_at: new Date("2024-06-01") } });
  expect(await ids(`q=${closed.order.order_no}`)).toEqual([closed.order.id]);
  expect(await ids(`q=${old.order.order_no}&fy=2026`)).toEqual([old.order.id]);
});

it("opens it with its line items and amount", async () => {
  const { order } = await pending();
  const res = await as(accounts).get(`/api/orders/${order.id}`);
  expect(res.status).toBe(200);
  expect(res.body.items).toHaveLength(1);
  expect(Number(res.body.items[0].amount)).toBe(1000);
  expect(res.body.total_amount).toBe(1000);
});

it("has it in the Excel file as well", async () => {
  const { order } = await pending();
  const res = await as(accounts).get(`/api/orders/export?q=${order.order_no}`).buffer(true).parse((r, done) => {
    const parts: Buffer[] = [];
    r.on("data", (c: Buffer) => parts.push(c));
    r.on("end", () => done(null, Buffer.concat(parts)));
  });
  expect(res.status).toBe(200);
  const book = xlsx.read(res.body, { type: "buffer" });
  expect(book.SheetNames.map((n) => xlsx.utils.sheet_to_csv(book.Sheets[n]!)).join("\n")).toContain(order.order_no);
});

it("leaves the billing queue to installed work", async () => {
  const { order } = await pending();
  const queue = await as(accounts).get("/api/billing/to-bill");
  expect(queue.body.orders.some((o: { id: number }) => o.id === order.id)).toBe(false);
});
