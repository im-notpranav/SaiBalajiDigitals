import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/** Name requests say who, what and what next; names get capitals; an unused line item can be deleted (owner, 2026-12-26). */

let owner: Awaited<ReturnType<typeof makeUser>>;
let admin: Awaited<ReturnType<typeof makeUser>>;
let csm: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  owner = await makeUser("ADMIN", { is_super_admin: true });
  admin = await makeUser("ADMIN");
  csm = await makeUser("CSM");
});

const lastFor = (id: number) => prisma.notification.findFirstOrThrow({ where: { user_id: id }, orderBy: { id: "desc" } });
const askLocation = async (name: string) =>
  (await as(csm).post("/api/master-library/requests").send({ kind: "LOCATION", name, details: { locality: "NON_LOCAL", district: "Medchal", state: "Telangana" } })).body.request;

describe("name request messages", () => {
  it("tells the admin what was asked, and the CSM it was approved", async () => {
    const r = await askLocation("lake view colony");
    expect(r.name).toBe("Lake View Colony");
    expect(await lastFor(admin.id)).toMatchObject({
      title: "New location request: Lake View Colony",
      body: `${csm.name} asked to add the location "Lake View Colony" (Out of Base City, Medchal, Telangana). Approve or reject it in Master Library.`,
      link: `library/requests/${r.id}`,
    });
    expect((await as(admin).post(`/api/master-library/requests/${r.id}/approve`).send({})).status).toBe(200);
    expect(await lastFor(csm.id)).toMatchObject({
      title: "Location approved: Lake View Colony",
      body: '"Lake View Colony" is now in the location list. You can use it in your orders.',
    });
  });

  it("gives the reason when a request is rejected", async () => {
    const r = await askLocation("hill side colony");
    expect((await as(admin).post(`/api/master-library/requests/${r.id}/reject`).send({ reason: "Use Lake View Colony" })).status).toBe(200);
    expect(await lastFor(csm.id)).toMatchObject({
      title: "Location rejected: Hill Side Colony",
      body: 'Your request to add the location "Hill Side Colony" was rejected. Reason: Use Lake View Colony.',
    });
  });
});

describe("names in capitals", () => {
  it("respells a changed name, and leaves an old one alone when something else is saved", async () => {
    const old = await prisma.media.create({ data: { name: "old plain board" } });
    const url = `/api/master-library/media/${old.id}`;
    expect((await as(owner).patch(url).send({ name: "old plain board", hsn_code: "39199090" })).body.entry.name).toBe("old plain board");
    expect((await as(owner).patch(url).send({ name: "new plain board" })).body.entry.name).toBe("New Plain Board");
  });
});

describe("DELETE /api/master-library/media/:id", () => {
  const add = (name: string) => prisma.media.create({ data: { name } });

  it("deletes an unused line item and logs it; only the super admin may", async () => {
    const m = await add(uniq("Unused "));
    expect((await as(admin).delete(`/api/master-library/media/${m.id}`)).status).toBe(403);
    expect((await as(csm).delete(`/api/master-library/media/${m.id}`)).status).toBe(403);
    expect((await as(owner).delete(`/api/master-library/media/${m.id}`)).status).toBe(200);
    expect(await prisma.media.findUnique({ where: { id: m.id } })).toBeNull();
    expect(await prisma.auditLog.count({ where: { table_name: "Media", record_id: m.id, action: "DELETE" } })).toBe(1);
    expect((await as(owner).delete(`/api/master-library/media/${m.id}`)).status).toBe(404);
  });

  it("refuses one used on an order, whatever its capitals", async () => {
    const m = await add(uniq("Used "));
    const { order } = await makeOrder(csm);
    await prisma.orderItem.updateMany({ where: { order_id: order.id }, data: { media: m.name.toUpperCase() } });
    const res = await as(owner).delete(`/api/master-library/media/${m.id}`);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe(`"${m.name}" is used on 1 order item, so it cannot be deleted. Archive it instead.`);
    expect(await prisma.media.findUnique({ where: { id: m.id } })).not.toBeNull();
  });

  it("refuses one with a rate card", async () => {
    const m = await add(uniq("Rated "));
    const client = uniq("Rated Client ");
    await addMasters({ clients: [client] });
    const { id: client_id } = await prisma.client.findUniqueOrThrow({ where: { name: client } });
    await prisma.rateCard.create({ data: { client_id, media_id: m.id, rate: 30, effective_from: new Date("2026-12-01") } });
    const res = await as(owner).delete(`/api/master-library/media/${m.id}`);
    expect(res.status).toBe(409);
    expect(res.body.message).toContain("1 rate card entry");
    expect(await prisma.rateCard.count({ where: { media_id: m.id } })).toBe(1);
  });
});
