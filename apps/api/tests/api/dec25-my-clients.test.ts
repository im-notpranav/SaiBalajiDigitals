import { beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeUser, prisma, uniq, clientData } from "./helpers";

/** My Clients: a CSM archives and restores, and an order number brings an archived client back (owner, 2026-12-25). */

type User = Awaited<ReturnType<typeof makeUser>>;
let admin: User, csm: User, other: User;
const LOCATION = "My clients area";
const MEDIA = "My clients media";

beforeAll(async () => {
  [admin, csm, other] = (await Promise.all((["ADMIN", "CSM", "CSM"] as const).map((r) => makeUser(r)))) as [User, User, User];
  await addMasters({ media: [MEDIA], locations: [LOCATION] });
});

const makeClient = async (over: { csm_user_id?: number | null; is_active?: boolean } = {}) =>
  prisma.client.create({ data: clientData({ name: uniq("My client "), csm_user_id: csm.id, ...over }) });
const archive = (u: User, id: number, archived = true) => as(u).put(`/api/clients/${id}/archived`).send({ archived });
const order = (u: User, client_name: string) =>
  as(u).post("/api/orders").send({
    client_name,
    date: new Date().toISOString(),
    stores: [{ store_name: "Main", location: LOCATION, items: [{ media: MEDIA, width_inches: 12, height_inches: 12, qty: 1, rate: 100 }] }],
  });
const isActive = async (id: number) => (await prisma.client.findUniqueOrThrow({ where: { id } })).is_active;

describe("My Clients", () => {
  it("lists the CSM's own clients, active and archived, and nobody else's", async () => {
    const [mine, gone, theirs] = await Promise.all([makeClient(), makeClient({ is_active: false }), makeClient({ csm_user_id: other.id })]);
    const rows = (await as(csm).get("/api/clients/mine")).body.clients as { id: number; is_active: boolean }[];
    expect(rows.find((c) => c.id === mine.id)?.is_active).toBe(true);
    expect(rows.find((c) => c.id === gone.id)?.is_active).toBe(false);
    expect(rows.some((c) => c.id === theirs.id)).toBe(false);
  });

  it("lets only the client's own CSM archive and restore it", async () => {
    const c = await makeClient();
    expect((await archive(other, c.id)).status).toBe(404);
    expect((await archive(csm, c.id)).status).toBe(200);
    expect(await isActive(c.id)).toBe(false);
    expect((await archive(csm, c.id, false)).status).toBe(200);
    expect(await isActive(c.id)).toBe(true);
    expect(await prisma.notification.count({ where: { user_id: admin.id, title: { contains: c.name } } })).toBe(2);
  });

  it("makes an archived client active again with the CSM's order", async () => {
    const c = await makeClient();
    expect((await archive(csm, c.id)).status).toBe(200);
    // Still offered to its CSM, marked as archived.
    const picks = (await as(csm).get(`/api/clients?q=${encodeURIComponent(c.name)}`)).body.options;
    expect(picks).toEqual([expect.objectContaining({ name: c.name, archived: true })]);

    const made = await order(csm, c.name);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(await isActive(c.id)).toBe(true);
    // The order just opened now stops another archive.
    expect((await archive(csm, c.id)).status).toBe(409);
  });

  it("leaves another CSM's archived client archived", async () => {
    const c = await makeClient({ csm_user_id: other.id, is_active: false });
    expect((await order(csm, c.name)).status).toBe(403);
    expect(await isActive(c.id)).toBe(false);
  });

  it("never leaves a client archived when an archive and an order come together", async () => {
    for (let i = 0; i < 8; i++) {
      const c = await makeClient();
      const [made, put] = await Promise.all([order(csm, c.name), archive(csm, c.id)]);
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      expect([200, 409]).toContain(put.status);
      expect(await isActive(c.id)).toBe(true);
    }
  });
});
