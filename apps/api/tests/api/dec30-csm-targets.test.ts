import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";
import { addMonths, thisMonth } from "../../src/services/csm-targets";

/** Targets, slabs, incentive and recovery (owner, 2026-12-30). */

type U = Awaited<ReturnType<typeof makeUser>>;
let boss: U, admin: U, csm: U, other: U, accounts: U;
const last = addMonths(thisMonth(), -1), before = addMonths(thisMonth(), -2);
beforeAll(async () => {
  [boss, admin, csm, other, accounts] = [await makeUser("ADMIN"), await makeUser("ADMIN"), await makeUser("CSM"), await makeUser("CSM"), await makeUser("ACCOUNTS")];
  await prisma.user.update({ where: { id: boss.id }, data: { is_super_admin: true } });
  await prisma.user.update({ where: { id: admin.id }, data: { is_super_admin: false } });
});

async function bill(u: U, amount: number, month: string) {
  const { order } = await makeOrder(u, { installed: true });
  return prisma.invoice.create({ data: { order_id: order.id, invoice_no: uniq("T"), bill_amount: amount, tax_amount: 0, billing_date: new Date(`${month}-15T06:00:00Z`) } });
}
const rowOf = async (u: U, month: string, who: U = admin) => (await as(who).get(`/api/csm-targets?month=${month}`)).body.rows.find((r: any) => r.user_id === u.id);
const decide = (u: U, month: string, more: object = {}) => as(admin).post("/api/csm-targets/incentives").send({ user_id: u.id, month, eligible: true, ...more });
const setTarget = (u: U, from: string, salary: number) => as(boss).put(`/api/csm-targets/setup/${u.id}`).send({ from, salary });

describe("targets", () => {
  it("is salary times 75, carried forward, and only the Super Admin ever sees the salary", async () => {
    expect((await as(admin).put(`/api/csm-targets/setup/${csm.id}`).send({ from: before, salary: 10 })).status).toBe(403);
    expect((await as(admin).get("/api/csm-targets/setup")).status).toBe(403);
    expect((await setTarget(csm, before, 10)).body.target).toBe(750);
    const listed = (await as(boss).get("/api/csm-targets/setup")).body.people.map((p: { id: number }) => p.id);
    expect([listed.includes(csm.id), listed.includes(accounts.id), listed.includes(admin.id)]).toEqual([true, false, false]);
    expect((await rowOf(csm, last)).target).toBe(750);
    for (const who of [admin, csm]) expect(JSON.stringify((await as(who).get(`/api/csm-targets?month=${last}`)).body)).not.toMatch(/"(salary|multiplier)":/i);
    const note = await prisma.notification.findFirst({ where: { user_id: csm.id, title: "Your monthly target" } });
    expect(note!.body).not.toMatch(/salary/i);
    expect(await prisma.auditLog.count({ where: { table_name: "CsmTarget" } })).toBe(0);
  });

  it("counts bills before tax in the month they are dated, and puts the rest in one last row", async () => {
    await bill(csm, 1000, last);
    await bill(other, 400, last);
    expect(await rowOf(csm, last)).toMatchObject({ billed: 1000, achieved: 1000, excess: 250, calculated: 3.75, incentive: { state: "OPEN" } });
    const { rows } = (await as(admin).get(`/api/csm-targets?month=${last}`)).body;
    expect(rows[rows.length - 1]).toMatchObject({ user_id: null, target: null });
    expect(rows[rows.length - 1].achieved).toBeGreaterThanOrEqual(400);
    const mine = (await as(csm).get(`/api/csm-targets?month=${last}`)).body;
    expect(mine.year.every((r: any) => r.user_id === csm.id)).toBe(true);
    expect((await as(accounts).get("/api/csm-targets")).status).toBe(403);
  });
});

describe("incentive", () => {
  it("is decided once the month is over, with a reason for no or for another amount", async () => {
    expect((await decide(csm, thisMonth())).status).toBe(400);
    expect((await decide(csm, last, { eligible: false })).status).toBe(400);
    expect((await decide(csm, last, { amount: 5 })).status).toBe(400);
    expect((await as(csm).post("/api/csm-targets/incentives").send({ user_id: csm.id, month: last, eligible: true })).status).toBe(403);
    expect((await decide(csm, last)).status).toBe(200);
    expect((await rowOf(csm, last)).incentive).toMatchObject({ state: "ELIGIBLE", amount: 3.75, changed: false });
    // A target under a decided month cannot be moved.
    expect((await setTarget(csm, before, 20)).status).toBe(409);
  });

  it("asks for a new decision when the month moved before it was paid", async () => {
    await bill(csm, 100, last);
    const r = await rowOf(csm, last);
    expect(r.incentive.changed).toBe(true);
    const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    expect((await as(admin).post(`/api/csm-targets/incentives/${r.incentive.id}/paid`).send({ paid_on: today })).status).toBe(409);
  });

  it("keeps the slabs of a decided month and recovers what a later credit note takes away", async () => {
    const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const u = await makeUser("CSM");
    await setTarget(u, before, 1000); // ₹75,000
    const b = await bill(u, 175_000, before);
    const paid = (await decide(u, before)).body.id; // ₹1,00,000 above: ₹1,500
    expect((await as(admin).post(`/api/csm-targets/incentives/${paid}/paid`).send({ paid_on: today })).body).toMatchObject({ paid: 1500, recovered: 0 });
    expect((await decide(u, before)).status).toBe(409);
    expect((await as(csm).put("/api/csm-targets/slabs").send({ slabs: [{ upto: null, percent: 9 }] })).status).toBe(403);
    expect((await as(admin).put("/api/csm-targets/slabs").send({ slabs: [{ upto: 50_000, percent: 1 }, { upto: null, percent: 2 }] })).status).toBe(200);
    try {
      await prisma.invoice.update({ where: { id: b.id }, data: { credit_amount: 40_000 } });
      expect((await rowOf(u, before)).incentive).toMatchObject({ state: "PAID", to_recover: 600 });
      await bill(u, 135_000, last); // ₹60,000 above: 500 + 200
      const next = (await decide(u, last)).body.id;
      expect((await rowOf(u, last)).incentive.amount).toBe(700);
      expect((await as(admin).post(`/api/csm-targets/incentives/${next}/paid`).send({ paid_on: today })).body).toMatchObject({ paid: 100, recovered: 600 });
      expect((await rowOf(u, before)).incentive.to_recover).toBe(0);
      await prisma.invoice.update({ where: { id: b.id }, data: { credit_amount: 60_000 } });
      expect((await rowOf(u, before)).incentive.to_recover).toBe(300);
      expect((await as(admin).post(`/api/csm-targets/incentives/${paid}/waive`).send({ reason: "Client's own mistake" })).body.waived).toBe(300);
      expect((await rowOf(u, before)).incentive.to_recover).toBe(0);
    } finally {
      await as(admin).put("/api/csm-targets/slabs").send({ slabs: [{ upto: null, percent: 1.5 }] });
    }
  });
});

describe("months before the app", () => {
  it("reads the owner's sheet and saves one line per CSM and month", async () => {
    const m = "2024-04", serial = (Date.parse(`${m}-01T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000;
    const name = csm.name;
    const ws = xlsx.utils.aoa_to_sheet([["CSM TARGET"], ["S.No", "CSM Name", "Month", "Target", "Billed", "Reached %", "Incentive", "Ince. Eligbile", "Remarks"], [1, name, serial, 1000, 3000, 3, 2000, 30, "25 Paid"], [2, "Left Long Ago", serial, 1000, 1500, 1.5, 500, 7.5, null], [3, null, null, null, null, null, 0, 0, null]]);
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, ws, "2024-25");
    const buf = xlsx.write(wb, { type: "buffer", bookType: "xlsx" });
    const p = await as(boss).post("/api/csm-targets/past/preview").set("Content-Type", "application/octet-stream").send(buf);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.rows).toHaveLength(2);
    expect(p.body.rows[0]).toMatchObject({ user_id: csm.id, month: m, paid: 25, incentive: 30 });
    expect((await as(admin).post("/api/csm-targets/past").send({ rows: p.body.rows })).status).toBe(403);
    expect((await as(boss).post("/api/csm-targets/past").send({ rows: p.body.rows })).body.saved).toBe(2);
    expect((await as(boss).post("/api/csm-targets/past").send({ rows: p.body.rows })).body.saved).toBe(2);
    const { rows } = (await as(admin).get(`/api/csm-targets?month=${m}`)).body;
    expect(rows).toHaveLength(2);
    expect(rows.find((r: any) => r.name === name).incentive).toMatchObject({ state: "PAID", amount: 25 });
    const open = rows.find((r: any) => r.name === "Left Long Ago");
    expect(open.incentive.state).toBe("OPEN");
    expect((await as(admin).patch(`/api/csm-targets/past/${open.key.slice(5)}`).send({ eligible: false, reason: "Resigned" })).status).toBe(200);
    expect((await as(admin).get(`/api/csm-targets?month=${m}`)).body.rows.find((r: any) => r.name === "Left Long Ago").incentive.state).toBe("NOT_ELIGIBLE");
    await prisma.csmPastMonth.deleteMany({});
  });
});
