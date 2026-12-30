import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeUser, prisma, uniq, clientData } from "./helpers";

/** Change list 2026-12-20 C: CSM 2 borrows CSM 1's client for one order, with CSM 1's approval. */

let admin: Awaited<ReturnType<typeof makeUser>>;
let owner: Awaited<ReturnType<typeof makeUser>>;
let borrower: Awaited<ReturnType<typeof makeUser>>;
let other: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  admin = await makeUser("ADMIN");
  owner = await makeUser("CSM");
  borrower = await makeUser("CSM");
  other = await makeUser("CSM");
  await addMasters({ media: ["Flex"], locations: ["Hyderabad"] });
  const year_code = String(new Date().getFullYear() % 100).padStart(2, "0");
  await prisma.orderSequence.upsert({ where: { id: 1 }, update: {}, create: { id: 1, year_code, last_number: 12 } });
});

const orderBody = (client: string) => ({
  client_name: client,
  date: new Date().toISOString().slice(0, 10),
  stores: [{ store_name: "Main", location: "Hyderabad", items: [{ media: "Flex", width_inches: 12, height_inches: 12, qty: 1, rate: 10 }] }],
});

async function ownedClient() {
  const name = uniq("Lent Client ");
  const c = await prisma.client.create({ data: clientData({ name, csm_user_id: owner.id }) });
  return c;
}

describe("borrowing a client for one order", () => {
  it("asks, is approved by the client's CSM, opens one order, and no second", async () => {
    const client = await ownedClient();
    expect((await as(borrower).post("/api/orders").send(orderBody(client.name))).status).toBe(403);

    const listed = await as(borrower).get("/api/client-access/clients");
    expect(listed.body.some((c: { id: number }) => c.id === client.id)).toBe(true);

    const ask = await as(borrower).post("/api/client-access").send({ client_id: client.id, reason: "Owner on leave" });
    expect(ask.status, JSON.stringify(ask.body)).toBe(201);
    expect((await as(borrower).post("/api/client-access").send({ client_id: client.id })).status).toBe(409);
    expect(await prisma.notification.count({ where: { user_id: owner.id, link: { startsWith: "client-access/" } } })).toBeGreaterThan(0);

    expect((await as(other).post(`/api/client-access/${ask.body.id}/approve`).send({})).status).toBe(403);
    const ok = await as(owner).post(`/api/client-access/${ask.body.id}/approve`).send({});
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe("APPROVED");

    const first = await as(borrower).post("/api/orders").send(orderBody(client.name));
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const used = await prisma.clientAccessRequest.findUniqueOrThrow({ where: { id: ask.body.id } });
    expect(used.status).toBe("USED");
    expect(used.used_order_id).toBe(first.body.id);

    expect((await as(borrower).post("/api/orders").send(orderBody(client.name))).status).toBe(403);
  });

  it("a rejection needs a reason, and leaves the client closed", async () => {
    const client = await ownedClient();
    const ask = await as(borrower).post("/api/client-access").send({ client_id: client.id });
    expect((await as(owner).post(`/api/client-access/${ask.body.id}/reject`).send({})).status).toBe(400);
    const no = await as(owner).post(`/api/client-access/${ask.body.id}/reject`).send({ note: "I will raise it tomorrow" });
    expect(no.status).toBe(200);
    expect(no.body.status).toBe("REJECTED");
    expect((await as(borrower).post("/api/orders").send(orderBody(client.name))).status).toBe(403);
  });

  it("an admin may answer in the CSM's place", async () => {
    const client = await ownedClient();
    const ask = await as(borrower).post("/api/client-access").send({ client_id: client.id });
    const ok = await as(admin).post(`/api/client-access/${ask.body.id}/approve`).send({});
    expect(ok.status).toBe(200);
    const list = await as(borrower).get("/api/client-access");
    expect(list.body.my_asks.find((r: { id: number }) => r.id === ask.body.id)?.status).toBe("APPROVED");
  });

  it("the asker may withdraw, and cannot ask for their own client", async () => {
    const client = await ownedClient();
    expect((await as(owner).post("/api/client-access").send({ client_id: client.id })).status).toBe(400);
    const ask = await as(borrower).post("/api/client-access").send({ client_id: client.id });
    expect((await as(borrower).post(`/api/client-access/${ask.body.id}/cancel`)).status).toBe(200);
    expect((await as(owner).post(`/api/client-access/${ask.body.id}/approve`).send({})).status).toBe(409);
  });
});

it("tells the Admin to answer, and the Operations Head only to watch, when the client's CSM is inactive", async () => {
  const head = await makeUser("OPERATIONS_HEAD");
  const away = await makeUser("CSM", { is_active: false });
  const client = await prisma.client.create({ data: clientData({ name: uniq("Away Client "), csm_user_id: away.id }) });
  expect((await as(borrower).post("/api/client-access").send({ client_id: client.id })).status).toBe(201);
  const told = async (id: number) => (await prisma.notification.findMany({ where: { user_id: id, title: { contains: client.name } } })).map((n) => n.body).join();
  expect(await told(admin.id)).toContain("Approve or reject it");
  expect(await told(head.id)).toContain("For your information");
  expect(await told(head.id)).not.toContain("Approve or reject");
});
