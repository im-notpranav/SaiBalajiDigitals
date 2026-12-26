import { beforeAll, describe, expect, it } from "vitest";
import { CLIENT_DETAILS, addMasters, as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/** PO on each line item, for the clients the admin ticks (owner, 2026-12-26). */

type User = Awaited<ReturnType<typeof makeUser>>;
let admin: User, csm: User, colleague: User;
let ticked: string, plain: string;

beforeAll(async () => {
  admin = await makeUser("ADMIN", { is_super_admin: true });
  csm = await makeUser("CSM");
  colleague = await makeUser("CSM");
  await addMasters({ media: ["Flex"], locations: ["Hyderabad"] });
  ticked = uniq("Line PO Client ");
  plain = uniq("Plain Client ");
  await prisma.client.createMany({ data: [{ name: ticked, line_po: true }, { name: plain }] });
  const year_code = String(new Date().getFullYear() % 100).padStart(2, "0");
  await prisma.orderSequence.upsert({ where: { id: 1 }, update: {}, create: { id: 1, year_code, last_number: 12 } });
});

const line = (po_number?: string | null) => ({ media: "Flex", width_inches: 12, height_inches: 12, qty: 1, rate: 10, po_number });
const open = async (client: string, ...pos: (string | null | undefined)[]) => {
  const res = await as(csm).post("/api/orders").send({
    client_name: client,
    date: new Date().toISOString().slice(0, 10),
    po_number: "JOB-1",
    stores: [{ store_name: "Main", location: "Hyderabad", po_number: "STORE-1", items: pos.map(line) }],
  });
  expect(res.status).toBe(201);
  return res.body.id as number;
};
const linesOf = (order_id: number) => prisma.orderItem.findMany({ where: { order_id }, orderBy: { s_no: "asc" } });
const posOf = async (id: number) => (await linesOf(id)).map((i) => i.po_number);

describe("line PO", () => {
  it("saves with the order beside the job and store POs, and may be blank", async () => {
    const id = await open(ticked, " PO-1 ", "", undefined);
    expect(await posOf(id)).toEqual(["PO-1", null, null]);
    const { body } = await as(csm).get(`/api/orders/${id}`);
    expect(body.po_number).toBe("JOB-1");
    expect(body.stores[0].po_number).toBe("STORE-1");
    expect(body.stores[0].items[0].po_number).toBe("PO-1");
  });

  it("is not kept for a client without the tick", async () => {
    const id = await open(plain, "PO-1");
    expect(await posOf(id)).toEqual([null]);
    const [item] = await linesOf(id);
    expect((await as(csm).patch(`/api/orders/${id}/items/po`).send({ items: [{ id: item!.id, po_number: "X" }] })).status).toBe(400);
  });

  it("any CSM fills it in later, even after billing, and the change is logged", async () => {
    const id = await open(ticked, null, "PO-2");
    const [a, b] = await linesOf(id);
    await prisma.order.update({ where: { id }, data: { status: "BillingCompleted" } });
    const res = await as(colleague).patch(`/api/orders/${id}/items/po`).send({ items: [{ id: a!.id, po_number: "PO-9" }, { id: b!.id, po_number: null }] });
    expect(res.body).toEqual({ updated: 2 });
    expect(await posOf(id)).toEqual(["PO-9", null]);
    expect(await prisma.orderChangeLog.count({ where: { order_id: id, field_changed: "S01 Line 1 PO Number", new_value: "PO-9" } })).toBe(1);

    await prisma.order.update({ where: { id }, data: { status: "Completed" } });
    expect((await as(csm).patch(`/api/orders/${id}/items/po`).send({ items: [{ id: a!.id, po_number: "Z" }] })).status).toBe(403);
  });

  it("refuses a line of another order", async () => {
    const id = await open(ticked, null);
    const { order } = await makeOrder(csm);
    const [other] = await linesOf(order.id);
    expect((await as(csm).patch(`/api/orders/${id}/items/po`).send({ items: [{ id: other!.id, po_number: "X" }] })).status).toBe(404);
  });

  it("a new line takes its PO, and an edit that leaves the PO out keeps it", async () => {
    const id = await open(ticked, "PO-1");
    const [a] = await linesOf(id);
    const { po_number: _po, ...same } = line();
    const res = await as(csm).put(`/api/orders/${id}`).send({ items: [{ ...same, id: a!.id }, line("PO-2")] });
    expect(res.status).toBe(200);
    expect(await posOf(id)).toEqual(["PO-1", "PO-2"]);
    expect((await as(admin).put(`/api/orders/${id}`).send({ items: [{ ...line("PO-3"), id: a!.id }] })).status).toBe(200);
    expect((await posOf(id))[0]).toBe("PO-3");
  });

  it("only the super admin ticks a client, and the app is told which are ticked", async () => {
    const { id } = await prisma.client.findUniqueOrThrow({ where: { name: plain } });
    expect((await as(csm).patch(`/api/master-library/clients/${id}`).send({ line_po: true })).status).toBe(403);
    const list = async () => (await as(csm).get("/api/clients/short-names")).body.line_po as string[];
    expect(await list()).toContain(ticked.toLowerCase());
    expect(await list()).not.toContain(plain.toLowerCase());
    const res = await as(admin).patch(`/api/master-library/clients/${id}`).send({ line_po: true });
    expect(res.status).toBe(200);
    expect(res.body.entry.line_po).toBe(true);
    expect(await list()).toContain(plain.toLowerCase());
    const made = await as(admin).post("/api/master-library/clients").send({ name: uniq("New Line PO "), ...CLIENT_DETAILS, line_po: true });
    expect(made.status).toBe(201);
    expect(made.body.entry.line_po).toBe(true);
  });

  it("operators do not get it", async () => {
    const operator = await makeUser("PRODUCTION");
    const id = await open(ticked, "SECRET-PO");
    const [a] = await linesOf(id);
    await prisma.orderItemAssignment.create({ data: { order_item_id: a!.id, user_id: operator.id } });
    const res = await as(operator).get(`/api/orders/${id}`);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain("SECRET-PO");
  });
});
