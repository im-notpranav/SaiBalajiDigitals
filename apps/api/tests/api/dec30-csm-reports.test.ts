import { beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";
import { addMonths, thisMonth } from "../../src/services/csm-targets";

/** The CSM target report, the monthly review, the top 10 clients and the Branch column (owner, 2026-12-30). */

type U = Awaited<ReturnType<typeof makeUser>>;
let boss: U, csm: U, other: U, accounts: U;
const last = addMonths(thisMonth(), -1);
const range = `from=${last}-01&to=${last}-28`;
let bigClient = "";

async function bill(u: U, amount: number, month: string, more: object = {}, client?: string) {
  const { order } = await makeOrder(u, { installed: true });
  await prisma.order.update({ where: { id: order.id }, data: { client_name: client ?? uniq("Client ") } });
  const inv = await prisma.invoice.create({ data: { order_id: order.id, invoice_no: uniq("R"), bill_amount: amount, tax_amount: 0, billing_date: new Date(`${month}-10T06:00:00Z`), ...more } });
  const made = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
  return { order: made, inv };
}
beforeAll(async () => {
  [boss, csm, other, accounts] = [await makeUser("ADMIN"), await makeUser("CSM"), await makeUser("CSM"), await makeUser("ACCOUNTS")];
  await prisma.user.update({ where: { id: boss.id }, data: { is_super_admin: true } });
  await as(boss).put(`/api/csm-targets/setup/${csm.id}`).send({ from: last, salary: 100 }); // ₹7,500
  const a = await bill(csm, 9_000, last, { credit_amount: 500 });
  bigClient = a.order.client_name;
  await bill(csm, 1_000, addMonths(last, -12), {}, bigClient);
  await bill(csm, 200, last, { second_copy_on: new Date(), grn_needed: true, billing_date: new Date(Date.now() - 40 * 86_400_000) });
  await bill(other, 700, last);
});
const get = (u: U, name: string, q = "") => as(u).get(`/api/reports/register/${name}?${q}`);
const book = async (u: U, name: string, q: string) => {
  const r = await as(u).get(`/api/reports/register/${name}/export?${q}`).buffer(true).parse((res, cb) => {
    const parts: Buffer[] = [];
    res.on("data", (d: Buffer) => parts.push(d));
    res.on("end", () => cb(null, Buffer.concat(parts)));
  });
  expect(r.status).toBe(200);
  return xlsx.read(r.body, { type: "buffer", cellFormula: true });
};

describe("target report", () => {
  it("has the owner's columns, with the rest of the company as one last row", async () => {
    const r = await get(boss, "targets", `${range}&view=detailed`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const rows = r.body.view.rows;
    const mine = rows.find((x: any) => x.csm === csm.name);
    expect(mine).toMatchObject({ target: 7500, decision: "Not Decided" });
    expect(mine.achieved).toBe(mine.billed - mine.credit);
    expect(mine.above).toBe(mine.achieved - 7500);
    expect(rows[rows.length - 1].csm).toBe("Sai Balaji Digitals");
    expect(r.body.groups[0]).toMatchObject({ title: "Top 10 Clients" });
    expect(r.body.groups[0].rows.find((x: any) => x.name === bigClient)).toMatchObject({ sums: [8500, 1000] });
    const simple = (await get(boss, "targets", `${range}&view=simple`)).body.view.rows.find((x: any) => x.csm === csm.name);
    expect(simple.active).toBeGreaterThanOrEqual(1);
  });

  it("shows a CSM only their own figures, whatever they ask for", async () => {
    const r = await get(csm, "targets", `${range}&view=detailed&csm=${other.id}`);
    expect(r.status).toBe(200);
    expect(r.body.view.rows.every((x: any) => x.csm === csm.name)).toBe(true);
    expect(r.body.figures.some((f: any) => f.label === "Whole Company")).toBe(false);
    expect((await get(csm, "orders", range)).status).toBe(403);
    expect((await get(accounts, "targets", range)).status).toBe(403);
  });

  it("downloads with live formulas", async () => {
    const wb = await book(boss, "targets", range);
    expect(wb.SheetNames).toContain("Top 10 Clients");
    const ws = wb.Sheets["Detailed View"]!;
    expect(Object.values(ws).some((c: any) => typeof c?.f === "string" && /^[A-Z]+\d+\/[A-Z]+\d+$/.test(c.f))).toBe(true);
  });
});

describe("monthly review", () => {
  it("counts turnover, money to collect, second copies and GRNs by CSM and by client", async () => {
    const r = await get(boss, "review", `month=${last}&view=simple`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const mine = r.body.view.rows.find((x: any) => x.csm === csm.name);
    expect(mine.credit).toBe(500);
    expect(mine.turnover).toBe(mine.billed - 500);
    expect(mine.grn).toBe(1);
    expect(mine.copies).toBeGreaterThanOrEqual(1);
    expect(r.body.view.rows[r.body.view.rows.length - 1].csm).toBe("Sai Balaji Digitals");
    const lines = (await get(boss, "review", `month=${last}&view=detailed`)).body.view.rows.filter((x: any) => x.csm === csm.name);
    expect(lines.reduce((s: number, x: any) => s + x.outstanding, 0)).toBeCloseTo(mine.outstanding);
    expect(lines.reduce((s: number, x: any) => s + x.pending_qty, 0)).toBe(mine.pending_qty);
    const own = (await get(csm, "review", `month=${last}&view=simple`)).body.view.rows;
    expect(own.map((x: any) => x.csm)).toEqual([csm.name]);
    expect((await book(boss, "review", `month=${last}`)).SheetNames).toContain("Detailed View");
  });
});

describe("top clients", () => {
  it("are a CSM's own, and everyone's for the Admin and Accounts", async () => {
    const mine = (await as(csm).get(`/api/csm-targets/top-clients?from=${last}&to=${last}`)).body.clients;
    expect(mine[0]).toMatchObject({ client: bigClient, billed: 8500, last_year: 1000 });
    expect((await as(accounts).get(`/api/csm-targets/top-clients?from=${last}&to=${last}`)).status).toBe(200);
    expect(mine.length).toBeLessThanOrEqual(10);
  });
});

describe("Order Register", () => {
  it("has the Branch as its last column", async () => {
    const extra = (await prisma.branch.count({ where: { is_active: true } })) > 1 ? null : await prisma.branch.create({ data: { name: uniq("Branch "), code: uniq("B").slice(-6), is_active: true } });
    try {
      const wb = await book(boss, "orders", `from=${new Date().toISOString().slice(0, 7)}-01`);
      for (const name of ["Simple View", "Detailed View"]) {
        const heads = (xlsx.utils.sheet_to_json(wb.Sheets[name]!, { header: 1 })[2] as string[]).filter(Boolean);
        expect(heads[heads.length - 1]).toBe("Branch");
      }
    } finally {
      if (extra) await prisma.branch.delete({ where: { id: extra.id } });
    }
  });
});
