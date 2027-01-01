import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inBranch } from "../../src/utils/branch-scope";
import { outOfBaseCity } from "../../src/utils/order-transport";
import { addMasters, as, makeUser, prisma, uniq } from "./helpers";

/** Nothing in Bangalore is Out of Base City for the Bangalore branch, nor in Vijayawada for that one (owner, 2027-01-01). */

type U = Awaited<ReturnType<typeof makeUser>>;
const HYD = 1;
let vja: number, blr: number;
let boss: U, hydCsm: U, blrCsm: U, blrPm: U;
const flex = uniq("City flex ");

const inBlr = async (role: Parameters<typeof makeUser>[0]) => prisma.user.update({ where: { id: (await makeUser(role)).id }, data: { branch_id: blr } });
const open = (is_active: boolean) => prisma.branch.updateMany({ where: { id: { in: [vja, blr] } }, data: { is_active } });
const add = async (body: object) => {
  const r = await as(boss).post("/api/master-library/locations").send({ state: "Karnataka", ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.entry as { id: number; name: string; base_branch_id: number | null; locality: string };
};
const edit = async (id: number, body: object) => {
  const r = await as(boss).patch(`/api/master-library/locations/${id}`).send(body);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.entry.base_branch_id as number | null;
};
const seen = async (u: U, name: string) =>
  ((await as(u).get(`/api/masters/locations?q=${encodeURIComponent(name)}`)).body.locations as { name: string; locality: string }[]).find((l) => l.name === name)?.locality;
const order = (by: U, location: string, client_name: string) =>
  as(by).post("/api/orders").send({
    client_name,
    date: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
    stores: [{ store_name: "S", location, items: [{ media: flex, width_inches: 12, height_inches: 12, qty: 1, rate: 100 }] }],
  });

beforeAll(async () => {
  const id = async (code: string) => (await prisma.branch.findUniqueOrThrow({ where: { code } })).id;
  [vja, blr] = [await id("VJA"), await id("BLR")];
  await open(true);
  boss = await makeUser("ADMIN", { is_super_admin: true });
  [hydCsm, blrCsm, blrPm] = [await makeUser("CSM"), await inBlr("CSM"), await inBlr("OPERATION_MANAGER")];
  await addMasters({ media: [flex] });
});
afterAll(() => open(false));

describe("adding a place", () => {
  it("in the city is the branch's, also when Out of Base City was sent; another branch picked by hand wins", async () => {
    const far = await add({ name: uniq("Koramangala "), locality: "NON_LOCAL", district: "Bengaluru" });
    expect(far.base_branch_id).toBe(blr);
    expect((await add({ name: uniq("Hebbal "), locality: "LOCAL", district: "Bangalore Urban" })).base_branch_id).toBe(blr);
    expect((await add({ name: uniq("Hosur "), locality: "LOCAL", base_branch_id: HYD, district: "Bengaluru" })).base_branch_id).toBe(HYD);
    expect((await add({ name: uniq("Devanahalli "), locality: "NON_LOCAL", district: "Bangalore Rural" })).base_branch_id).toBeNull();
    expect((await add({ name: uniq("Benz "), locality: "NON_LOCAL", district: "Vijayawada", state: "Andhra Pradesh" })).base_branch_id).toBe(vja);
    expect([await seen(blrCsm, far.name), await seen(hydCsm, far.name)]).toEqual(["LOCAL", "NON_LOCAL"]);
  });

  it("from the allocation page and from a request follows the same rule", async () => {
    const made = await as(boss).post("/api/masters/areas").send({ name: uniq("Jayanagar "), locality: "NON_LOCAL", district: "Bengaluru" });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.base_branch_id).toBe(blr);
    const name = uniq("Asked Bangalore ");
    // Asked for by a Hyderabad CSM, and still Bangalore's.
    const asked = await as(hydCsm).post("/api/master-library/requests").send({ kind: "LOCATION", name, details: { locality: "LOCAL", district: "Bengaluru", state: "Karnataka" } });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const ok = await as(boss).post(`/api/master-library/requests/${asked.body.request.id}/approve`).send({ locality: "LOCAL", district: "Bengaluru", state: "Karnataka" });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await prisma.area.findFirstOrThrow({ where: { name: { equals: name, mode: "insensitive" } } })).base_branch_id).toBe(blr);
  });
});

describe("changing a place", () => {
  it("a new name or district that puts it in the city moves it there; the Admin's choice stays", async () => {
    const a = await add({ name: uniq("Somewhere "), locality: "LOCAL", base_branch_id: HYD, district: "Hyderabad", state: "Telangana" });
    // As the form sends it: the branch it opened with, not one picked now.
    expect(await edit(a.id, { locality: "LOCAL", base_branch_id: HYD, district: "Bengaluru" })).toBe(blr);
    expect(await edit(a.id, { locality: "LOCAL", base_branch_id: HYD })).toBe(HYD);
    expect(await edit(a.id, { name: uniq("Renamed "), locality: "LOCAL", base_branch_id: HYD, district: "Bangalore Urban" })).toBe(HYD);
    expect(await edit(a.id, { is_active: true })).toBe(HYD);
    expect(await edit(a.id, { locality: "NON_LOCAL" })).toBe(blr);
    // Out of the city and into the other one.
    expect(await edit(a.id, { name: uniq("Vijayawada bus stand "), district: "NTR" })).toBe(vja);
    const plain = await add({ name: uniq("Plain "), locality: "NON_LOCAL", district: "Kurnool", state: "Andhra Pradesh" });
    expect(await edit(plain.id, { district: "Anantapur" })).toBeNull();
  });

  it("the allocation page too, and a flagged place that is confirmed", async () => {
    const row = await prisma.area.create({ data: { name: uniq("Flagged "), district: "Bengaluru", state: "Karnataka", needs_confirmation: true } });
    const done = await as(boss).post("/api/master-library/locations/confirm").send({ ids: [row.id], locality: "NON_LOCAL" });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await prisma.area.findUnique({ where: { id: row.id } })).toMatchObject({ base_branch_id: blr, needs_confirmation: false });
    const other = await prisma.area.create({ data: { name: uniq("Typed "), district: "Kurnool" } });
    const r = await as(boss).patch(`/api/masters/areas/${other.id}`).send({ district: "Bengaluru" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await prisma.area.findUniqueOrThrow({ where: { id: other.id } })).base_branch_id).toBe(blr);
  });
});

describe("orders and jobs of the branch", () => {
  it("Bangalore itself, typed on an order, needs no transportation there and does from Hyderabad", async () => {
    if (!(await prisma.area.findFirst({ where: { name: "Bangalore" } }))) await add({ name: "Bangalore", locality: "NON_LOCAL", district: "Bengaluru" });
    const { name } = await prisma.client.create({ data: { name: uniq("City client ") } });
    const mine = await order(blrCsm, "Bangalore", name);
    expect(mine.status, JSON.stringify(mine.body)).toBe(201);
    expect((await prisma.order.findFirstOrThrow({ where: { client_name: name } })).branch_id).toBe(blr);
    expect((await order(hydCsm, "Bangalore", name)).body).toMatchObject({ needs_transport: true });
    const far = (u: U) => as(u).post("/api/orders/out-of-base-city").send({ locations: ["Bangalore", "Bengaluru"] }).then((r) => r.body.locations);
    expect(await far(blrCsm)).toEqual([]);
    expect(await far(hydCsm)).toEqual(["Bangalore"]);
  });

  it("one not in the list is never Out of Base City", async () => {
    const isFar = await inBranch(blr, () => outOfBaseCity(prisma, ["Bengaluru", "bangalore "], blr));
    expect([isFar("Bengaluru"), isFar("bangalore ")]).toEqual([false, false]);
  });

  it("a job in the city is Base City for the branch, whatever the form sent", async () => {
    const paster = await inBlr("PASTER");
    const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const r = await as(blrPm).post("/api/work-jobs").send({ custom_name: "Banner", area_name: "Bangalore", locality: "NON_LOCAL", start_date: day, end_date: day, member_ids: [paster.id] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await prisma.workJob.findFirstOrThrow({ where: { members: { some: { user_id: paster.id } } } })).toMatchObject({ locality: "LOCAL", branch_id: blr });
  });

  it("in another of the branch's Base City places the pick stands, Hyderabad's too", async () => {
    const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const near = await add({ name: uniq("Tumkur "), locality: "LOCAL", base_branch_id: blr, district: "Tumkur" });
    const home = await add({ name: uniq("Uppal "), locality: "LOCAL", base_branch_id: HYD, district: "Hyderabad", state: "Telangana" });
    const hydPm = await makeUser("OPERATION_MANAGER");
    for (const [pm, member, place] of [[blrPm, await inBlr("PASTER"), near], [hydPm, await makeUser("PASTER"), home]] as const) {
      const r = await as(pm).post("/api/work-jobs").send({ custom_name: "Banner", area_name: place.name, locality: "NON_LOCAL", start_date: day, end_date: day, member_ids: [member.id] });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      expect((await prisma.workJob.findFirstOrThrow({ where: { members: { some: { user_id: member.id } } } })).locality).toBe("NON_LOCAL");
    }
  });
});
