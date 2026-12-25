import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { CLIENT_DETAILS, addMasters, as, makeUser, prisma, uniq } from "./helpers";

/** Role review 2026-12-11, phase 2: each client's CSM and backup (D7/D8), and the admin's hold release (D12). */

let admin: Awaited<ReturnType<typeof makeUser>>;
let superAdmin: Awaited<ReturnType<typeof makeUser>>;
let owner: Awaited<ReturnType<typeof makeUser>>;
let backup: Awaited<ReturnType<typeof makeUser>>;
let other: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  admin = await makeUser("ADMIN");
  superAdmin = await makeUser("ADMIN", { is_super_admin: true });
  owner = await makeUser("CSM");
  backup = await makeUser("CSM");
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

async function ownedClient(withBackup = true) {
  const name = uniq("Owned Client ");
  await prisma.client.create({ data: { name, csm_user_id: owner.id, backup_csm_user_id: withBackup ? backup.id : null } });
  return name;
}

describe("client owner: who may open orders", () => {
  it("the CSM and the backup may open orders; another CSM may not; an open client is anyone's", async () => {
    const client = await ownedClient();
    expect((await as(owner).post("/api/orders").send(orderBody(client))).status).toBe(201);
    expect((await as(backup).post("/api/orders").send(orderBody(client))).status).toBe(201);
    const refused = await as(other).post("/api/orders").send(orderBody(client));
    expect(refused.status).toBe(403);
    expect(refused.body.message).toContain(owner.name);
    expect((await as(admin).post("/api/orders").send(orderBody(client))).status).toBe(201);

    const open = uniq("Open Client ");
    await addMasters({ clients: [open] });
    expect((await as(other).post("/api/orders").send(orderBody(open))).status).toBe(201);
  });

  it("a CSM's client list holds only their own, backed-up and open clients", async () => {
    const mine = await ownedClient();
    const open = uniq("Open Listed ");
    await addMasters({ clients: [open] });
    const seen = async (u: typeof owner, q: string) => (await as(u).get(`/api/clients?q=${encodeURIComponent(q)}`)).body.clients as string[];
    expect(await seen(owner, mine)).toEqual([mine]);
    expect(await seen(backup, mine)).toEqual([mine]);
    expect(await seen(other, mine)).toEqual([]);
    expect(await seen(other, open)).toEqual([open]);
    expect(await seen(admin, mine)).toEqual([mine]);

    const owners = await as(admin).get(`/api/clients/owners?name=${encodeURIComponent(mine)}`);
    expect(owners.body).toMatchObject({ name: mine, csm: { id: owner.id }, backup: { id: backup.id } });
  });

  it("Allot Order and the admin's bulk upload refuse a CSM who does not own the client", async () => {
    const client = await ownedClient(false);
    const wrong = await as(admin).post("/api/orders/start").send({ client_name: client, csm_user_id: other.id });
    expect(wrong.status).toBe(400);
    expect(wrong.body.message).toContain(owner.name);
    expect((await as(admin).post("/api/orders/start").send({ client_name: client, csm_user_id: owner.id })).status).toBe(201);

    const bulk = await as(superAdmin).post("/api/orders/bulk").send({ orders: [{ ...orderBody(client), csm_user_id: other.id }] });
    expect(bulk.status).toBe(400);
    const ok = await as(superAdmin).post("/api/orders/bulk").send({ orders: [{ ...orderBody(client), csm_user_id: owner.id }] });
    expect(ok.status).toBe(201);
  });

  it("a CSM's own bulk upload stops at a client that is not theirs", async () => {
    const client = await ownedClient();
    expect((await as(other).post("/api/orders/bulk").send({ orders: [orderBody(client)] })).status).toBe(403);
    expect((await as(backup).post("/api/orders/bulk").send({ orders: [orderBody(client)] })).status).toBe(201);
  });

  it("a CSM cannot move an order to a client that is not theirs", async () => {
    const open = uniq("Move From ");
    await addMasters({ clients: [open] });
    const order = await prisma.order.create({
      data: { order_no: uniq("MV"), client_name: open, creator_name: other.name, created_by: other.id, status: "Active" },
    });
    const target = await ownedClient();
    const res = await as(other).patch(`/api/orders/${order.id}/details`).send({ client_name: target });
    expect(res.status).toBe(403);
    // Assistance covers PO and store details, never transferring somebody else's order.
    expect((await as(owner).patch(`/api/orders/${order.id}/details`).send({ client_name: target })).status).toBe(403);
    expect((await as(owner).patch(`/api/orders/${order.id}/details`).send({ po_number: "PO-HELP" })).status).toBe(200);
  });
});

describe("master library: picking a client's CSM", () => {
  it("the admin picks a CSM and a backup; the CSM's name is kept in csm_name", async () => {
    const name = uniq("Picked Client ");
    const res = await as(superAdmin).post("/api/master-library/clients").send({ name, csm_user_id: owner.id, backup_csm_user_id: backup.id, ...CLIENT_DETAILS });
    expect(res.status).toBe(201);
    const row = await prisma.client.findUniqueOrThrow({ where: { name } });
    expect(row).toMatchObject({ csm_user_id: owner.id, backup_csm_user_id: backup.id, csm_name: owner.name });

    expect((await as(superAdmin).patch(`/api/master-library/clients/${row.id}`).send({ backup_csm_user_id: owner.id })).status).toBe(400);
    expect((await as(superAdmin).patch(`/api/master-library/clients/${row.id}`).send({ csm_user_id: admin.id })).status).toBe(400);
    const cleared = await as(superAdmin).patch(`/api/master-library/clients/${row.id}`).send({ csm_user_id: null, backup_csm_user_id: null });
    expect(cleared.status).toBe(200);
    expect(await prisma.client.findUniqueOrThrow({ where: { name } })).toMatchObject({ csm_user_id: null, backup_csm_user_id: null });
  });

  it("the client sheet's CSM names link to CSM users; house names stay open; unknown names are listed", async () => {
    const a = uniq("Sheet Owned ");
    const b = uniq("Sheet House ");
    const c = uniq("Sheet Unknown ");
    const stranger = uniq("Nobody ");
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(
      wb,
      xlsx.utils.aoa_to_sheet([
        ["S.No", "Client Official Registered Name", "Short Name", "Contact Person", "Contact Number", "Mail ID", "CSM Name"],
        [1, a, "", "", "", "", owner.name.toLowerCase()],
        [2, b, "", "", "", "", "Sai Balaji Digitals"],
        [3, c, "", "", "", "", stranger],
      ]),
      "OMS Clients Data",
    );
    const file = xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const res = await as(superAdmin).post("/api/master-library/import").set("Content-Type", "application/octet-stream").send(file);
    expect(res.status).toBe(200);
    expect(res.body.csm_link.unmatched).toEqual([{ name: stranger, clients: 1 }]);
    expect((await prisma.client.findUniqueOrThrow({ where: { name: a } })).csm_user_id).toBe(owner.id);
    expect((await prisma.client.findUniqueOrThrow({ where: { name: b } })).csm_user_id).toBeNull();
    expect((await prisma.client.findUniqueOrThrow({ where: { name: c } })).csm_user_id).toBeNull();

    // Once a CSM of that name exists, the link button picks it up.
    const late = await prisma.user.create({ data: { name: stranger, username: uniq("LATE").toUpperCase(), password: "not-used", role: "CSM" } });
    expect((await as(superAdmin).post("/api/master-library/clients/link-csms")).status).toBe(200);
    expect((await prisma.client.findUniqueOrThrow({ where: { name: c } })).csm_user_id).toBe(late.id);
  });
});

describe("hold release", () => {
  const blocked = async () => {
    const client = await ownedClient();
    await prisma.order.create({
      data: { order_no: uniq("OLD"), client_name: client, date: new Date(Date.now() - 95 * 86400_000), creator_name: "x", status: "Active" },
    });
    return { client, row: await prisma.client.findUniqueOrThrow({ where: { name: client } }) };
  };

  it("a release for 2 orders lets the client's CSMs open two, then the hold is back", async () => {
    const { client, row } = await blocked();
    expect((await as(owner).post("/api/orders").send(orderBody(client))).status).toBe(403);

    expect((await as(owner).put(`/api/order-blocks/clients/${row.id}/release`).send({ orders: 2 })).status).toBe(403);
    expect((await as(admin).put(`/api/order-blocks/clients/${row.id}/release`).send({})).status).toBe(400);
    const set = await as(admin).put(`/api/order-blocks/clients/${row.id}/release`).send({ orders: 2, note: "Payment promised" });
    expect(set.status).toBe(200);
    expect(set.body.client.release).toMatchObject({ orders_left: 2, until: null, note: "Payment promised" });
    const told = await prisma.notification.count({ where: { user_id: { in: [owner.id, backup.id] }, title: { contains: client } } });
    expect(told).toBe(2);

    const check = await as(owner).get(`/api/order-blocks/check?client=${encodeURIComponent(client)}`);
    expect(check.body).toMatchObject({ blocked: false, release: { orders_left: 2 } });

    expect((await as(owner).post("/api/orders").send(orderBody(client))).status).toBe(201);
    expect((await as(backup).post("/api/orders").send(orderBody(client))).status).toBe(201);
    expect((await prisma.client.findUniqueOrThrow({ where: { id: row.id } })).hold_release_orders).toBe(0);
    expect((await as(owner).post("/api/orders").send(orderBody(client))).status).toBe(403);
  });

  it("a bulk sheet with more orders than the release has left is refused", async () => {
    const { client, row } = await blocked();
    await as(admin).put(`/api/order-blocks/clients/${row.id}/release`).send({ orders: 1 });
    expect((await as(owner).post("/api/orders/bulk").send({ orders: [orderBody(client), orderBody(client)] })).status).toBe(403);
    expect((await as(owner).post("/api/orders/bulk").send({ orders: [orderBody(client)] })).status).toBe(201);
    expect((await prisma.client.findUniqueOrThrow({ where: { id: row.id } })).hold_release_orders).toBe(0);
  });

  it("a date-only release is not counted, ends on its date, and the admin can end it now", async () => {
    const { client, row } = await blocked();
    const until = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
    expect((await as(admin).put(`/api/order-blocks/clients/${row.id}/release`).send({ until: "2020-01-01" })).status).toBe(400);
    expect((await as(admin).put(`/api/order-blocks/clients/${row.id}/release`).send({ until })).status).toBe(200);
    expect((await as(owner).post("/api/orders").send(orderBody(client))).status).toBe(201);
    expect((await as(owner).post("/api/orders").send(orderBody(client))).status).toBe(201);

    const list = await as(admin).get("/api/order-blocks/clients");
    expect(list.body.clients.find((c: any) => c.id === row.id).release).toMatchObject({ orders_left: null });

    expect((await as(admin).delete(`/api/order-blocks/clients/${row.id}/release`)).status).toBe(200);
    expect((await as(owner).post("/api/orders").send(orderBody(client))).status).toBe(403);

    // Past its date: no longer in force.
    await as(admin).put(`/api/order-blocks/clients/${row.id}/release`).send({ until });
    await prisma.client.update({ where: { id: row.id }, data: { hold_release_until: new Date(Date.now() - 1000) } });
    expect((await as(owner).post("/api/orders").send(orderBody(client))).status).toBe(403);
  });
});

describe("client names everywhere (2026-12-20)", () => {
  it("the client pick-list finds a client by its short name and gives the full name", async () => {
    const full = uniq("Cheil India Pvt Ltd ");
    const short = uniq("Samsung ");
    await prisma.client.create({ data: { name: full, short_name: short, csm_user_id: owner.id } });
    const res = await as(owner).get(`/api/clients?q=${encodeURIComponent(short)}`);
    expect(res.status).toBe(200);
    expect(res.body.clients).toEqual([full]);
    expect(res.body.options).toEqual([{ name: full, short_name: short, archived: false }]);
    // Another CSM does not see it.
    expect((await as(other).get(`/api/clients?q=${encodeURIComponent(short)}`)).body.clients).toEqual([]);
  });

  it("a client open for orders is open for quotations too", async () => {
    const open = uniq("House Co ");
    await prisma.client.create({ data: { name: open, is_house: true } });
    const res = await as(other).get("/api/quotations/options");
    expect(res.status).toBe(200);
    expect(res.body.clients.map((c: { name: string }) => c.name)).toContain(open);
  });

  it("short names reach every staff role but never a client's own login", async () => {
    const full = uniq("Short Name Client ");
    await prisma.client.create({ data: { name: full, short_name: "SNC" } });
    const paster = await makeUser("PASTER");
    const res = await as(paster).get("/api/clients/short-names");
    expect(res.status).toBe(200);
    expect(res.body.names[full.toLowerCase()]).toBe("SNC");
    const clientLogin = await makeUser("CLIENT");
    expect((await as(clientLogin).get("/api/clients/short-names")).status).toBe(403);
  });
});
