import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMasters, as, makeUser, prisma, uniq } from "./helpers";

/** Each branch has its own machines; one line item goes to a different one in each (owner, 2026-12-29). */

type U = Awaited<ReturnType<typeof makeUser>>;
const HYD = 1;
let vja: number;
let boss: U;
const csm: Record<"hyd" | "vja", U> = {} as never;
const flex = uniq("Branch flex ");

const inVja = async (role: Parameters<typeof makeUser>[0]) =>
  prisma.user.update({ where: { id: (await makeUser(role)).id }, data: { branch_id: vja } });
const machine = async (name: string, branch_id: number) => {
  const res = await as(boss).post("/api/machines").send({ name, branch_id });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.machine as { id: number; name: string; branch_id: number };
};
const defaults = async (ids: number[]) => {
  const { id } = await prisma.media.findUniqueOrThrow({ where: { name: flex } });
  const res = await as(boss).put(`/api/machines/media/${id}`).send({ machine_ids: ids });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const line = async (by: U) => {
  const order = await prisma.order.create({
    data: { order_no: uniq("BM"), client_name: "Any", created_by: by.id, creator_name: by.name, status: "Active", stores: { create: { s_no: 1, store_name: "S", location: "L" } } },
    include: { stores: true },
  });
  const item = await prisma.orderItem.create({
    data: { order_id: order.id, order_store_id: order.stores[0]!.id, s_no: 1, media: flex, width_inches: 12, height_inches: 12, qty: 1, total_sft: 1, rate: 1, amount: 1 },
  });
  return { order, ...(await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id }, include: { parts: true } })) };
};

beforeAll(async () => {
  vja = (await prisma.branch.findUniqueOrThrow({ where: { code: "VJA" } })).id;
  await prisma.branch.update({ where: { id: vja }, data: { is_active: true } });
  boss = await makeUser("ADMIN", { is_super_admin: true });
  csm.hyd = await makeUser("CSM");
  csm.vja = await inVja("CSM");
  await addMasters({ media: [flex] });
});
afterAll(() => prisma.branch.update({ where: { id: vja }, data: { is_active: false } }));

describe("machines of a branch", () => {
  it("may share a name with another branch's, but not inside one", async () => {
    const name = uniq("Epson ");
    const a = await machine(name, HYD);
    const b = await machine(name, vja);
    expect([a.branch_id, b.branch_id]).toEqual([HYD, vja]);
    expect((await as(boss).post("/api/machines").send({ name: name.toLowerCase(), branch_id: vja })).status).toBe(409);
    const seen = (await as(boss).get("/api/machines")).body.machines as { id: number; name: string }[];
    expect(seen.find((m) => m.id === a.id)!.name).toBe(name);
    expect(seen.find((m) => m.id === b.id)!.name).toBe(`${name} (VJA)`);
    const theirs = (await as(csm.vja).get("/api/machines")).body.machines as { id: number; name: string }[];
    expect(theirs.find((m) => m.id === b.id)!.name).toBe(name);
    expect(theirs.some((m) => m.id === a.id)).toBe(false);
  });

  it("take the same line item to a different machine in each branch", async () => {
    const [h1, h2, v1] = [await machine(uniq("H1 "), HYD), await machine(uniq("H2 "), HYD), await machine(uniq("V1 "), vja)];
    await defaults([h1.id]);
    expect((await line(csm.hyd)).machine_id).toBe(h1.id);
    // No machine for it there yet: it waits for the Production Executive, and never goes to Hyderabad.
    expect((await line(csm.vja)).machine_id).toBeNull();

    await defaults([h1.id, v1.id]);
    const [a, b] = [await line(csm.hyd), await line(csm.vja)];
    expect([a.machine_id, a.parts]).toEqual([h1.id, []]);
    expect([b.machine_id, b.parts]).toEqual([v1.id, []]);

    await defaults([h1.id, h2.id, v1.id]);
    const c = await line(csm.hyd);
    expect(c.parts.map((p) => p.machine_id).sort()).toEqual([h1.id, h2.id].sort());
    expect((await line(csm.vja)).parts).toEqual([]);

    await defaults([v1.id]);
    expect((await line(csm.hyd)).machine_id).toBeNull();
    expect((await line(csm.vja)).machine_id).toBe(v1.id);
  });

  it("take no work and no operator of another branch, even from the admin", async () => {
    const [h, v] = [await machine(uniq("H "), HYD), await machine(uniq("V "), vja)];
    const l = await line(csm.vja);
    const move = (id: number) => as(boss).patch(`/api/production/lines/${l.id}/machine`).send({ machine_ids: [id] });
    expect((await move(h.id)).status).toBe(400);
    expect((await move(v.id)).status).toBe(200);
    const op = await inVja("PRODUCTION");
    const give = (id: number) => as(boss).put(`/api/machines/operators/${op.id}`).send({ machine_ids: [id] });
    expect((await give(h.id)).status).toBe(400);
    expect((await give(v.id)).status).toBe(200);
    const queue = (await as(op).get("/api/production/my-queue")).body.lines as { id: number }[];
    expect(queue.map((x) => x.id)).toContain(l.id);
    const executive = await makeUser("PRODUCTION_MANAGER");
    const board = (await as(executive).get("/api/production/board")).body;
    expect(board.lines.some((x: { id: number }) => x.id === l.id)).toBe(false);
    expect(board.machines.some((x: { id: number }) => x.id === v.id)).toBe(false);
  });
});
