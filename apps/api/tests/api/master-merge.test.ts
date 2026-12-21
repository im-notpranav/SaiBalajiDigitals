import { expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/** Merging duplicate clients (2026-11-15 Q28) once orders are linked to clients by id. */
it("moves everything linked to the merged client onto the kept one", async () => {
  const admin = await makeUser("ADMIN", { is_super_admin: true });
  const csm = await makeUser("CSM");
  const keep = await prisma.client.create({ data: { name: uniq("Keep ") } });
  const gone = await prisma.client.create({ data: { name: uniq("Gone ") } });
  const { order } = await makeOrder(csm);
  await prisma.order.update({ where: { id: order.id }, data: { client_name: gone.name, client_id: gone.id } });
  const quote = await prisma.quotation.create({
    data: { quote_no: uniq("QT"), client_id: gone.id, client_name: gone.name, quote_date: new Date(), created_by: csm.id },
  });
  const recce = await prisma.recce.create({ data: { created_by: csm.id, client_id: gone.id, client_name: gone.name } });
  const ask = await prisma.clientAccessRequest.create({ data: { client_id: gone.id, requester_id: csm.id, status: "APPROVED" } });
  const login = await makeUser("CLIENT");
  await prisma.user.update({ where: { id: login.id }, data: { client_id: gone.id } });

  const res = await as(admin).post("/api/master-library/merge").send({ kind: "CLIENT", keep_id: keep.id, merge_ids: [gone.id] });
  expect(res.status, JSON.stringify(res.body)).toBe(200);

  expect(await prisma.client.count({ where: { id: gone.id } })).toBe(0);
  expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ client_id: keep.id, client_name: keep.name });
  expect((await prisma.quotation.findUniqueOrThrow({ where: { id: quote.id } })).client_id).toBe(keep.id);
  expect((await prisma.recce.findUniqueOrThrow({ where: { id: recce.id } })).client_id).toBe(keep.id);
  expect((await prisma.clientAccessRequest.findUniqueOrThrow({ where: { id: ask.id } })).client_id).toBe(keep.id);
  // The client's own login keeps working and sees the order under the kept name.
  const portal = await as(login).get("/api/client-portal/orders");
  expect(portal.body.client?.id).toBe(keep.id);
  expect(portal.body.orders.map((o: { order_no: string }) => o.order_no)).toContain(order.order_no);
});
