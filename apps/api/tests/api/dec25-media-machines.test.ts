import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { as, makeOrder, makeUser, prisma } from "./helpers";

/** A line item made on several machines: its new order lines wait on each (owner, 2026-12-25). */

type User = Awaited<ReturnType<typeof makeUser>>;
let admin: User, plainAdmin: User, csm: User, pm: User, opA: User, opB: User;
let cnc: { id: number }, uv: { id: number }, epson: { id: number };
let media: { id: number; name: string };

const lineOf = (id: number) => prisma.orderItem.findUniqueOrThrow({ where: { id }, include: { parts: { orderBy: { machine_id: "asc" } } } });
const partsOf = async (id: number) => (await lineOf(id)).parts.map((p) => p.machine_id);
const sorted = (...ids: number[]) => [...ids].sort((a, b) => a - b);
const setMachines = (id: number, machine_ids: number[]) => as(admin).put(`/api/machines/media/${id}`).send({ machine_ids });

async function newLine(name = media.name) {
  const { order } = await makeOrder(csm);
  const first = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
  const { id: _id, ...copy } = first;
  // A fresh row, as every order form writes it: the machine is left to the database.
  return prisma.orderItem.create({ data: { ...copy, s_no: 2, media: name, machine_id: null, machine_assigned_at: null } as any });
}

beforeAll(async () => {
  [admin, plainAdmin, csm, pm, opA, opB] = await Promise.all([
    makeUser("ADMIN"), makeUser("ADMIN"), makeUser("CSM"), makeUser("PRODUCTION_MANAGER"), makeUser("PRODUCTION"), makeUser("PRODUCTION"),
  ]);
  await prisma.user.update({ where: { id: admin.id }, data: { is_super_admin: true } });
  await prisma.user.update({ where: { id: plainAdmin.id }, data: { is_super_admin: false } });
  cnc = await prisma.machine.findFirstOrThrow({ where: { branch_id: 1, name: "CNC" } });
  uv = await prisma.machine.findFirstOrThrow({ where: { branch_id: 1, name: "UV Machine" } });
  epson = await prisma.machine.findFirstOrThrow({ where: { branch_id: 1, name: "Epson" } });
  media = await prisma.media.create({ data: { name: "Dec25 ACP Letters" } });
  await prisma.operatorMachine.createMany({ data: [{ user_id: opA.id, machine_id: cnc.id }, { user_id: opB.id, machine_id: uv.id }] });
});

describe("several default machines on a line item", () => {
  it("only the super admin sets them, and only real machines", async () => {
    expect((await as(plainAdmin).put(`/api/machines/media/${media.id}`).send({ machine_ids: [cnc.id] })).status).toBe(403);
    expect((await as(pm).put(`/api/machines/media/${media.id}`).send({ machine_ids: [cnc.id] })).status).toBe(403);
    expect((await setMachines(media.id, [cnc.id, 999999])).status).toBe(400);
    expect((await setMachines(999999, [cnc.id])).status).toBe(404);
    const saved = await setMachines(media.id, [cnc.id, uv.id, cnc.id]);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.media.default_machine_ids).toEqual([cnc.id, uv.id]);
    const setup = await as(pm).get("/api/machines/setup");
    expect(setup.body.media.find((m: any) => m.id === media.id).default_machine_ids).toEqual([cnc.id, uv.id]);
  });

  it("puts a new line on each machine, done only when all have finished", async () => {
    const line = await newLine();
    expect(await partsOf(line.id)).toEqual(sorted(cnc.id, uv.id));
    for (const op of [opA, opB]) {
      const q = await as(op).get("/api/production/machine-queue");
      expect(q.body.lines.some((l: any) => l.id === line.id)).toBe(true);
      expect((await as(op).post(`/api/production/lines/${line.id}/start`).send({})).status).toBe(200);
      const done = await as(op).patch(`/api/orders/${line.order_id}/items/${line.id}/complete`).send({ production_completed: true });
      expect(done.body.production_completed).toBe(op === opB);
    }
  });

  it("works on orders made through the order form", async () => {
    const { order } = await makeOrder(csm);
    const before = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { items: true, stores: true } });
    const old = before.items[0]!;
    const res = await as(csm).put(`/api/orders/${order.id}`).send({
      items: [
        { id: old.id, media: old.media, width_inches: Number(old.width_inches), height_inches: Number(old.height_inches), qty: Number(old.qty), rate: Number(old.rate) },
        { store_id: before.stores[0]!.id, media: media.name, width_inches: 24, height_inches: 24, qty: 1, rate: 10 },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const added = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id, media: media.name } });
    expect(await partsOf(added.id)).toEqual(sorted(cnc.id, uv.id));
  });

  it("follows a change of line item, but leaves begun work alone", async () => {
    const other = await prisma.media.create({ data: { name: "Dec25 Vinyl", default_machine_id: epson.id } });
    const line = await newLine();
    await prisma.orderItem.update({ where: { id: line.id }, data: { media: other.name } });
    expect(await lineOf(line.id)).toMatchObject({ machine_id: epson.id, parts: [] });
    await prisma.orderItem.update({ where: { id: line.id }, data: { media: media.name } });
    expect(await partsOf(line.id)).toEqual(sorted(cnc.id, uv.id));

    // The same main machine, another second one.
    const third = await prisma.media.create({ data: { name: "Dec25 Sunboard" } });
    await setMachines(third.id, [cnc.id, epson.id]);
    await prisma.orderItem.update({ where: { id: line.id }, data: { media: third.name } });
    expect(await partsOf(line.id)).toEqual(sorted(cnc.id, epson.id));

    await as(opA).post(`/api/production/lines/${line.id}/start`).send({});
    await prisma.orderItem.update({ where: { id: line.id }, data: { media: media.name } });
    expect((await lineOf(line.id)).parts.find((p) => p.machine_id === cnc.id)?.started_by).toBe(opA.id);
  });

  it("renaming the line item leaves its lines on the machines they have", async () => {
    const line = await newLine();
    await as(pm).patch(`/api/production/lines/${line.id}/machine`).send({ machine_ids: [epson.id] });
    const res = await as(admin).patch(`/api/master-library/media/${media.id}`).send({ name: "Dec25 ACP Letter" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    media.name = "Dec25 ACP Letter";
    expect(res.body.entry.default_machine_ids).toEqual([cnc.id, uv.id]);
    expect(await lineOf(line.id)).toMatchObject({ media: media.name, machine_id: epson.id, parts: [] });
  });

  it("skips a machine that is switched off", async () => {
    await prisma.machine.update({ where: { id: cnc.id }, data: { is_active: false } });
    try {
      const line = await newLine();
      expect(await lineOf(line.id)).toMatchObject({ machine_id: uv.id, parts: [] });
    } finally {
      await prisma.machine.update({ where: { id: cnc.id }, data: { is_active: true } });
    }
  });

  it("is set in Master Library, and a page opened before the release does not wipe it", async () => {
    const url = `/api/master-library/media/${media.id}`;
    expect((await as(admin).patch(url).send({ hsn_code: "39199090", default_machine_id: cnc.id })).body.entry.default_machine_ids).toEqual([cnc.id, uv.id]);
    expect((await as(admin).patch(url).send({ default_machine_ids: [uv.id, epson.id] })).body.entry).toMatchObject({ default_machine_id: uv.id });
    expect((await as(admin).patch(url).send({ default_machine_ids: [999999] })).status).toBe(400);
    expect((await as(admin).patch(url).send({ default_machine_ids: [] })).body.entry).toMatchObject({ default_machine_id: null, default_machine_ids: [] });
    const made = await as(admin).post("/api/master-library/media").send({ name: "Dec25 Glow Sign", default_machine_ids: [cnc.id, uv.id] });
    expect(made.body.entry.default_machine_ids).toEqual([cnc.id, uv.id]);
  });

  it("goes round through Excel, with a comma between machines", async () => {
    const sheet = (rows: unknown[][]) => {
      const wb = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([["Name", "Default Machine"], ...rows]), "Media");
      return xlsx.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    };
    const send = (path: string, file: Buffer) =>
      as(admin).post(`/api/master-library/${path}`).set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").send(file);
    const rows = [["Dec25 Neon", "CNC, UV Machine"], [media.name, "Epson + CNC"], ["Dec25 Bad", "CNC, Nothing"]];
    const looked = await send("import/preview", sheet(rows));
    const summary = looked.body.sheets.find((s: any) => s.kind === "MEDIA");
    expect(summary).toMatchObject({ add: 1, update: 1, error_count: 1 });
    expect(summary.errors[0].message).toContain('"Nothing"');
    // Nothing is saved while a row is wrong (2026-12-25).
    expect((await send("import", sheet(rows))).status).toBe(400);
    const file = sheet(rows.slice(0, 2));
    const applied = await send("import", file);
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    const neon = await prisma.media.findUniqueOrThrow({ where: { name: "Dec25 Neon" }, include: { machines: true } });
    expect(neon.machines.map((m) => m.machine_id).sort((a, b) => a - b)).toEqual(sorted(cnc.id, uv.id));
    // The same file again changes nothing.
    const again = await send("import/preview", file);
    expect(again.body.sheets.find((s: any) => s.kind === "MEDIA")).toMatchObject({ add: 0, update: 0, unchanged: 2 });
  });

  it("comes with a CSM's request, old and new", async () => {
    const ask = (name: string, details: object) => as(csm).post("/api/master-library/requests").send({ kind: "MEDIA", name, details });
    const several = (await ask("Dec25 Asked Two", { machine_ids: [cnc.id, uv.id] })).body.request;
    const single = (await ask("Dec25 Asked One", { machine_id: epson.id })).body.request;
    expect((await as(admin).post(`/api/master-library/requests/${several.id}/approve`).send({ standard_rate: 1 })).body.entry.default_machine_ids).toEqual([cnc.id, uv.id]);
    expect((await as(admin).post(`/api/master-library/requests/${single.id}/approve`).send({ standard_rate: 1 })).body.entry.default_machine_ids).toEqual([epson.id]);
  });
});
