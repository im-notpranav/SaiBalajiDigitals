import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/** Leave alerts, the employee code, and the operators' one list with no start (owner, 2026-12-29). */

type U = Awaited<ReturnType<typeof makeUser>>;
let csm: U, admin: U, head: U, pm: U, pe: U, ccm: U, opA: U, opB: U, opBoth: U, outsider: U;
let m1: { id: number }, m2: { id: number };

const queue = async (u: U) => (await as(u).get("/api/production/my-queue")).body.lines as any[];
const has = async (u: U, id: number) => (await queue(u)).some((l) => l.id === id);
const complete = (u: U, l: { id: number; order_id: number }, machine_id?: number, production_completed = true) =>
  as(u).patch(`/api/orders/${l.order_id}/items/${l.id}/complete`).send({ production_completed, machine_id });
const fresh = (id: number) => prisma.orderItem.findUniqueOrThrow({ where: { id }, include: { assignments: true, parts: { orderBy: { machine_id: "asc" } } } });

async function line(machines: number[], over: object = {}, order: object = {}) {
  const made = await makeOrder(csm);
  if (Object.keys(order).length) await prisma.order.update({ where: { id: made.order.id }, data: order });
  const item = await prisma.orderItem.findFirstOrThrow({ where: { order_id: made.order.id } });
  if (machines.length > 1) await prisma.orderItemMachine.createMany({ data: machines.map((machine_id) => ({ order_item_id: item.id, machine_id })) });
  return prisma.orderItem.update({ where: { id: item.id }, data: { machine_id: machines[0] ?? null, ...over } });
}

beforeAll(async () => {
  [csm, admin, head, pm, pe, ccm] = await Promise.all([makeUser("CSM"), makeUser("ADMIN"), makeUser("OPERATIONS_HEAD"), makeUser("OPERATION_MANAGER"), makeUser("PRODUCTION_MANAGER"), makeUser("COST_CONTROL_MANAGER")]);
  [opA, opB, opBoth, outsider] = await Promise.all([1, 2, 3, 4].map(() => makeUser("PRODUCTION"))) as [U, U, U, U];
  [m1, m2] = [await prisma.machine.create({ data: { name: uniq("One ") } }), await prisma.machine.create({ data: { name: uniq("Two ") } })];
  await prisma.operatorMachine.createMany({
    data: [[opA, m1], [opB, m1], [opBoth, m1], [opBoth, m2]].map(([u, m]) => ({ user_id: u!.id, machine_id: m!.id })),
  });
});

describe("leave", () => {
  it("tells the Production Manager only, in the app and on WhatsApp, and the Admin can still decide", async () => {
    const paster = await makeUser("PASTER");
    const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const ask = async () => (await as(paster).post("/api/my/leave").send({ from_date: day, to_date: day, reason: "Family function" })).body;
    const first = await ask();
    expect((await as(paster).put(`/api/my/leave/${first.id}/withdraw`)).status).toBe(200);
    const second = await ask();
    const notes = (u: U) => prisma.notification.count({ where: { user_id: u.id, link: { in: [`leave/${first.id}`, `leave/${second.id}`] } } });
    expect(await Promise.all([pm, admin, head, pe].map(notes))).toEqual([3, 0, 0, 0]);
    const sent = await prisma.whatsAppMessage.findMany({ where: { ref_type: "leave", ref_id: { in: [first.id, second.id] } } });
    const managers = await prisma.user.findMany({ where: { role: "OPERATION_MANAGER" }, select: { id: true } });
    expect(sent.filter((w) => w.user_id === pm.id)).toHaveLength(3);
    expect(sent.every((w) => managers.some((m) => m.id === w.user_id))).toBe(true);

    expect((await as(admin).put(`/api/leave/${second.id}/decision`).send({ status: "APPROVED" })).status).toBe(200);
  });
});

describe("the employee code", () => {
  it("comes from the username in attendance, leave and overtime, and leaves the old column alone", async () => {
    const digits = String(Date.now()).slice(-8);
    const u = await makeUser("PASTER");
    await prisma.user.update({ where: { id: u.id }, data: { username: `SBD${digits}`, emp_code: uniq("OLD"), created_at: new Date("2026-01-01") } });
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const daily = (await as(ccm).get(`/api/attendance/daily?date=${today}`)).body.rows;
    // A Sunday lists them too, as a day off.
    expect(daily.find((r: any) => r.user_id === u.id).emp_code).toBe(digits);

    await prisma.leaveRecord.create({ data: { user_id: u.id, from_date: new Date(today), to_date: new Date(today), status: "PENDING", created_by: u.id } });
    await prisma.overtimeEntry.create({ data: { user_id: u.id, work_date: new Date(today), start_time: "19:00", end_time: "20:00", minutes: 60, start_minute: Math.round(new Date(today).getTime() / 60_000) + 1140, status: "PENDING" } });
    const leave = (await as(pm).get(`/api/leave?user_id=${u.id}`)).body.leave[0];
    expect(leave.user.emp_code).toBe(digits);
    expect(leave.user).not.toHaveProperty("username");
    expect((await as(pm).get(`/api/overtime?user_id=${u.id}`)).body.entries[0].user.emp_code).toBe(digits);
    expect((await as(pm).get("/api/field-staff")).body.staff.find((s: any) => s.id === u.id).code).toBe(digits);
    const week = (await as(pm).get(`/api/work-jobs/grid?from=${today}`)).body.rows;
    expect(week.find((r: any) => r.id === u.id)).toMatchObject({ emp_code: digits });
    expect(week.find((r: any) => r.id === u.id)).not.toHaveProperty("username");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).emp_code).toMatch(/^OLD/);
  });
});

describe("the operators' one list", () => {
  it("holds work on their machines and work given to them, with no money", async () => {
    const onMachine = await line([m1.id]);
    const given = await line([]);
    await prisma.orderItemAssignment.create({ data: { order_item_id: given.id, user_id: opA.id } });
    const mine = await queue(opA);
    expect(mine.map((l) => l.id)).toEqual(expect.arrayContaining([onMachine.id, given.id]));
    expect(JSON.stringify(mine)).not.toMatch(/"(rate|amount|low_rate_standard|po_number)"/);
    expect(await has(opB, given.id)).toBe(false);
    expect(await has(outsider, onMachine.id)).toBe(false);
    expect((await as(csm).get("/api/production/my-queue")).status).toBe(403);

    const pending = (await as(opA).get("/api/orders?section=active&limit=200")).body.data;
    const order = pending.find((o: any) => o.id === onMachine.order_id);
    expect(order.items).toMatchObject([{ id: onMachine.id, my_todo: true }]);
  });

  it("completes a line without a start and records who did it", async () => {
    const l = await line([m1.id]);
    const before = await fresh(l.id);
    const res = await complete(opA, l);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.production_completed).toBe(true);
    const done = await fresh(l.id);
    expect(done).toMatchObject({ production_completed: true, started_by: opA.id });
    expect(done.started_at).toEqual(done.production_completed_at);
    // Given when it reached the machine, so the days to finish stay true in the reports.
    expect(done.assignments).toMatchObject([{ user_id: opA.id, completed: true, confirmed_by: opA.id, assigned_at: before.machine_assigned_at }]);
    expect(await has(opB, l.id)).toBe(false);
    expect(await prisma.notification.count({ where: { user_id: csm.id, order_id: l.order_id, title: { startsWith: "Item produced" } } })).toBe(1);

    // The same press again changes nothing and tells nobody twice.
    expect((await complete(opA, l)).status).toBe(200);
    expect(await prisma.notification.count({ where: { user_id: csm.id, order_id: l.order_id, title: { startsWith: "Item produced" } } })).toBe(1);
    // Reopening gives it back to the one who made it.
    expect((await complete(opA, l, undefined, false)).body.production_completed).toBe(false);
    expect([await has(opA, l.id), await has(opB, l.id)]).toEqual([true, false]);
  });

  it("lets only one of two operators complete it", async () => {
    const l = await line([m1.id]);
    const got = await Promise.all([opA, opB].map((u) => complete(u, l)));
    expect(got.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await fresh(l.id)).assignments).toHaveLength(1);
    expect((await complete(outsider, l)).status).toBe(403);
  });

  it("finishes one machine's part at a time on a line with several machines", async () => {
    const l = await line([m1.id, m2.id]);
    expect((await queue(opBoth)).filter((x) => x.id === l.id).map((x) => x.machine_id).sort()).toEqual([m1.id, m2.id].sort());
    const listed = (await as(opBoth).get("/api/orders?section=active&limit=200")).body.data.find((o: any) => o.id === l.order_id);
    expect(listed.items).toMatchObject([{ id: l.id, my_todo: true }]);
    // Working both, they must say which.
    expect((await complete(opBoth, l)).status).toBe(400);
    expect((await complete(opA, l, m2.id)).status).toBe(403);
    expect((await complete(opA, l)).body.production_completed).toBe(false);
    expect((await complete(opBoth, l, m1.id)).status).toBe(409);
    expect((await complete(opBoth, l, m2.id)).body.production_completed).toBe(true);
    expect((await fresh(l.id)).parts.map((p) => p.started_by)).toEqual([opA.id, opBoth.id]);
  });

  it("completes many at once, and leaves out what is not theirs or on hold", async () => {
    const [a, b, c, held] = [await line([m1.id]), await line([m1.id, m2.id]), await line([]), await line([m1.id], { is_flagged: true })];
    const res = await as(opBoth).post("/api/production/lines/complete-many").send({
      lines: [{ id: a.id, machine_id: m1.id }, { id: b.id, machine_id: m1.id }, { id: b.id, machine_id: m2.id }, { id: c.id }, { id: held.id, machine_id: m1.id }],
    });
    expect(res.body).toEqual({ completed: 3, skipped: 2 });
    expect((await Promise.all([a, b, c, held].map((l) => fresh(l.id)))).map((l) => l.production_completed)).toEqual([true, true, false, false]);
  });

  it("sends a line back with a reason", async () => {
    const l = await line([m1.id]);
    expect((await as(opA).post(`/api/production/lines/${l.id}/reject`).send({ reason: "Wrong media", machine_id: m1.id })).status).toBe(200);
    expect(await has(opA, l.id)).toBe(false);
    expect((await complete(opB, l)).status).toBe(409);
  });
});

describe("lines made again", () => {
  const redo = (redo_kind: string, redo_state: string) => ({ redo_kind, redo_state, redo_at: new Date(), redo_reason: "Colour wrong" }) as object;

  it("puts an urgent reprint first, then the oldest line", async () => {
    const old = await line([m1.id], {}, { date: new Date("2026-01-01") });
    const older = await line([m1.id], {}, { date: new Date("2025-12-01") });
    const urgent = await line([m1.id], redo("URGENT_REPRINT", "PENDING"));
    const mine = await queue(opA);
    expect(mine[0]).toMatchObject({ id: urgent.id, urgent: true });
    const at = (id: number) => mine.findIndex((l) => l.id === id);
    expect(at(older.id)).toBeLessThan(at(old.id));
    expect((await as(pe).get("/api/production/board")).body.lines.some((l: any) => l.id === urgent.id)).toBe(true);
    expect((await complete(opA, urgent)).status).toBe(200);
  });

  it("never lists a line that may not be printed, nor lets it be completed", async () => {
    const waiting = await line([m1.id], redo("REPRINT", "PENDING"));
    const refused = await line([m1.id], redo("URGENT_REPRINT", "REJECTED"));
    const transport = await line([m1.id], { is_transport: true });
    const ids = (await queue(opA)).map((l) => l.id);
    for (const l of [waiting, refused, transport]) {
      expect(ids).not.toContain(l.id);
      expect((await complete(opA, l)).status).toBe(400);
    }
    await prisma.orderItem.update({ where: { id: waiting.id }, data: { redo_state: "APPROVED" } });
    expect(await has(opA, waiting.id)).toBe(true);
  });

  it("brings a warranty line of a closed order to the operator, and leaves the order closed", async () => {
    const l = await line([m1.id], redo("WARRANTY", "APPROVED"), { status: "Completed" });
    const plain = await line([m1.id], {}, { status: "Completed" });
    expect([await has(opA, l.id), await has(opA, plain.id)]).toEqual([true, false]);
    expect((await as(opA).get(`/api/orders/${l.order_id}`)).body.items).toMatchObject([{ id: l.id, my_todo: true, my_todo_machines: [m1.id] }]);
    expect((await as(opA).get(`/api/orders/${l.order_id}/notes`)).status).toBe(200);
    expect((await as(opA).get(`/api/orders/${plain.order_id}`)).status).toBe(403);
    expect((await as(pe).get("/api/production/board")).body.lines.some((x: any) => x.id === l.id)).toBe(true);
    expect((await as(pe).patch(`/api/production/lines/${l.id}/machine`).send({ machine_ids: [m2.id] })).status).toBe(200);
    expect((await complete(opBoth, l)).body.production_completed).toBe(true);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: l.order_id } })).status).toBe("Completed");
    expect((await complete(opA, plain)).status).toBe(400);
  });

  it("brings a reprint on a paid or closed order to the operator, and leaves the order as it is", async () => {
    const paid = { status: "PaymentReceived" };
    const approved = await line([m1.id], redo("REPRINT", "APPROVED"), paid);
    const urgent = await line([m1.id], redo("URGENT_REPRINT", "PENDING"), paid);
    const waiting = await line([m1.id], redo("REPRINT", "PENDING"), paid);
    const plain = await line([m1.id], {}, paid);
    const closed = await line([m1.id], redo("REPRINT", "APPROVED"), { status: "Completed" });
    const ids = (await queue(opA)).map((l) => l.id);
    expect([approved, urgent, waiting, plain, closed].map((l) => ids.includes(l.id))).toEqual([true, true, false, false, true]);
    const board = (await as(pe).get("/api/production/board")).body.lines.map((x: any) => x.id);
    expect(board).toEqual(expect.arrayContaining([approved.id, urgent.id]));
    expect((await as(pe).get("/api/orders?limit=200")).body.data.some((o: any) => o.id === approved.order_id)).toBe(true);
    expect((await complete(opA, approved)).body.production_completed).toBe(true);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: approved.order_id } })).status).toBe("PaymentReceived");
    for (const l of [waiting, plain]) expect((await complete(opA, l)).status).toBe(400);
    // A reprint may be asked on an order closed by hand too (2026-12-31).
    expect((await complete(opA, closed)).body.production_completed).toBe(true);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: closed.order_id } })).status).toBe("Completed");
  });
});
