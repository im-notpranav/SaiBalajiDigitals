import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { csmsOf } from "../../src/utils/client-tickets";
import { addMasters, as, clientData, CLIENT_DETAILS, csmsIn, makeUser, prisma, setCsm, uniq } from "./helpers";

/** A shared client has its own CSM in each branch, and a place is Base City for one branch (owner, 2026-12-29). */

type U = Awaited<ReturnType<typeof makeUser>>;
const HYD = 1;
let vja: number;
let boss: U, hydCsm: U, hydCsm2: U, vjaCsm: U, vjaCsm2: U;
const flex = uniq("Client flex ");
const hydArea = uniq("Hyd area ");
const vjaArea = uniq("Vja area ");

const inVja = async (role: Parameters<typeof makeUser>[0]) =>
  prisma.user.update({ where: { id: (await makeUser(role)).id }, data: { branch_id: vja } });
const order = (by: U, client_name: string, location = hydArea) =>
  as(by).post("/api/orders").send({
    client_name,
    date: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
    stores: [{ store_name: "S", location, items: [{ media: flex, width_inches: 12, height_inches: 12, qty: 1, rate: 100 }] }],
  });

beforeAll(async () => {
  vja = (await prisma.branch.findUniqueOrThrow({ where: { code: "VJA" } })).id;
  await prisma.branch.update({ where: { id: vja }, data: { is_active: true } });
  boss = await makeUser("ADMIN", { is_super_admin: true });
  [hydCsm, hydCsm2, vjaCsm, vjaCsm2] = [await makeUser("CSM"), await makeUser("CSM"), await inVja("CSM"), await inVja("CSM")];
  await addMasters({ media: [flex], locations: [hydArea] });
  await prisma.area.create({ data: { name: vjaArea, base_branch_id: vja } });
});
afterAll(() => prisma.branch.update({ where: { id: vja }, data: { is_active: false } }));

describe("a client's CSM in each branch", () => {
  it("is set by the admin, and is who opens its orders there", async () => {
    const name = uniq("Shared ");
    const made = await as(boss).post("/api/master-library/clients").send({
      name, ...CLIENT_DETAILS, csm_user_id: hydCsm.id,
      branch_csms: [{ branch_id: vja, csm_user_id: vjaCsm.id, backup_csm_user_id: null }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.entry).toMatchObject({ csm_user_id: hydCsm.id, csm_shown: `${hydCsm.name}, ${vjaCsm.name} (VJA)` });
    expect(await csmsIn({ name })).toMatchObject({ csm_user_id: hydCsm.id });
    expect(await csmsIn({ name }, vja)).toMatchObject({ csm_user_id: vjaCsm.id });

    for (const [u, ok] of [[hydCsm, true], [hydCsm2, false], [vjaCsm, true], [vjaCsm2, false]] as const) {
      const res = await order(u, name, u.id === vjaCsm.id || u.id === vjaCsm2.id ? vjaArea : hydArea);
      expect(res.status, `${u.name} ${JSON.stringify(res.body)}`).toBe(ok ? 201 : 403);
    }
    // Each reads their own branch's CSM, never the other's.
    const seen = await as(vjaCsm2).get(`/api/clients/owners?name=${encodeURIComponent(name)}`);
    expect(seen.body.csm?.id).toBe(vjaCsm.id);
    expect(JSON.stringify(seen.body)).not.toContain(hydCsm.name);
  });

  it("leaves the client open in a branch that has none", async () => {
    const { name } = await prisma.client.create({ data: clientData({ name: uniq("Hyd only "), csm_user_id: hydCsm.id }) });
    expect((await order(vjaCsm2, name, vjaArea)).status).toBe(201);
    expect((await order(hydCsm2, name)).status).toBe(403);
  });

  it("must work in that branch", async () => {
    const c = await prisma.client.create({ data: { name: uniq("Wrong ") } });
    const patch = (body: object) => as(boss).patch(`/api/master-library/clients/${c.id}`).send(body);
    expect((await patch({ csm_user_id: vjaCsm.id })).status).toBe(400);
    expect((await patch({ branch_csms: [{ branch_id: vja, csm_user_id: hydCsm.id, backup_csm_user_id: null }] })).status).toBe(400);
    // Setting one branch leaves the other as it is.
    expect((await patch({ csm_user_id: hydCsm.id })).status).toBe(200);
    expect((await patch({ branch_csms: [{ branch_id: vja, csm_user_id: vjaCsm.id, backup_csm_user_id: vjaCsm2.id, backup_finance: true }] })).status).toBe(200);
    expect(await csmsIn({ id: c.id })).toMatchObject({ csm_user_id: hydCsm.id });
    expect(await csmsIn({ id: c.id }, vja)).toMatchObject({ csm_user_id: vjaCsm.id, backup_csm_user_id: vjaCsm2.id });
  });

  it("answers what the client asks about an order made there", async () => {
    const c = await prisma.client.create({ data: clientData({ name: uniq("Asks "), csm_user_id: hydCsm.id }) });
    await setCsm({ id: c.id }, { csm_user_id: vjaCsm.id }, vja);
    const about = await prisma.order.create({ data: { order_no: uniq("BC"), client_name: c.name, client_id: c.id, created_by: vjaCsm.id, creator_name: vjaCsm.name, status: "Active" } });
    const ids = async (about_order_id: number | null) => (await csmsOf({ client_id: c.id, csm_user_id: null, about_order_id }, prisma)).map((u) => u.id).sort();
    expect(await ids(about.id)).toEqual([vjaCsm.id]);
    expect(await ids(null)).toEqual([hydCsm.id, vjaCsm.id].sort());
  });

  it("drops one who moves to another branch, and keeps the rest", async () => {
    const mover = await makeUser("CSM");
    const c = await prisma.client.create({ data: clientData({ name: uniq("Moves "), csm_user_id: mover.id }) });
    await setCsm({ id: c.id }, { csm_user_id: vjaCsm.id }, vja);
    await prisma.user.update({ where: { id: mover.id }, data: { branch_id: vja } });
    expect(await csmsIn({ id: c.id })).toMatchObject({ csm_user_id: null });
    expect(await csmsIn({ id: c.id }, vja)).toMatchObject({ csm_user_id: vjaCsm.id });
  });

  it("survives a merge of two spellings", async () => {
    const [keep, gone] = [uniq("Keep "), uniq("Gone ")];
    const a = await prisma.client.create({ data: clientData({ name: keep, csm_user_id: hydCsm.id }) });
    const b = await prisma.client.create({ data: clientData({ name: gone, csm_user_id: hydCsm2.id }) });
    await setCsm({ id: b.id }, { csm_user_id: vjaCsm.id }, vja);
    const res = await as(boss).post("/api/master-library/merge").send({ kind: "CLIENT", keep_id: a.id, merge_ids: [b.id] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await csmsIn({ id: a.id })).toMatchObject({ csm_user_id: hydCsm.id });
    expect(await csmsIn({ id: a.id }, vja)).toMatchObject({ csm_user_id: vjaCsm.id });
  });
});

describe("Base City of a branch", () => {
  const place = async (u: U, name: string) =>
    ((await as(u).get(`/api/masters/locations?q=${encodeURIComponent(name)}`)).body.locations as { name: string; locality: string }[]).find((l) => l.name === name)?.locality;

  it("is Out of Base City for the other one", async () => {
    expect([await place(hydCsm, hydArea), await place(hydCsm, vjaArea)]).toEqual(["LOCAL", "NON_LOCAL"]);
    expect([await place(vjaCsm, hydArea), await place(vjaCsm, vjaArea)]).toEqual(["NON_LOCAL", "LOCAL"]);
  });

  it("decides which orders need transportation", async () => {
    const { name } = await prisma.client.create({ data: { name: uniq("Transport ") } });
    expect((await order(hydCsm, name, hydArea)).status).toBe(201);
    expect((await order(vjaCsm, name, vjaArea)).status).toBe(201);
    for (const [u, area] of [[hydCsm, vjaArea], [vjaCsm, hydArea]] as const) {
      const res = await order(u, name, area);
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/transport/i);
    }
  });

  it("is picked by the admin for one branch, and stays when nothing else is said", async () => {
    const name = uniq("Picked ");
    const made = await as(boss).post("/api/master-library/locations").send({ name, locality: "LOCAL", base_branch_id: vja, district: "NTR", state: "Andhra Pradesh" });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.entry).toMatchObject({ locality: "LOCAL", base_branch_id: vja, base_code: "VJA" });
    const id = made.body.entry.id;
    const patch = async (body: object) => (await as(boss).patch(`/api/master-library/locations/${id}`).send(body)).body.entry;
    expect(await patch({ locality: "LOCAL", district: "Krishna" })).toMatchObject({ base_branch_id: vja });
    expect(await patch({ locality: "NON_LOCAL" })).toMatchObject({ locality: "NON_LOCAL", base_branch_id: null });
    expect(await patch({ locality: "LOCAL" })).toMatchObject({ base_branch_id: HYD, base_code: null });
  });

  it("asked for by a branch's CSM is that branch's", async () => {
    const name = uniq("Asked ");
    const asked = await as(vjaCsm).post("/api/master-library/requests").send({ kind: "LOCATION", name, details: { locality: "LOCAL", district: "NTR", state: "Andhra Pradesh" } });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const done = await as(boss).post(`/api/master-library/requests/${asked.body.request.id}/approve`).send({ locality: "LOCAL", district: "NTR", state: "Andhra Pradesh" });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((await prisma.area.findUniqueOrThrow({ where: { name } })).base_branch_id).toBe(vja);
  });
});
