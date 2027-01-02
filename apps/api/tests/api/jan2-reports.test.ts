import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as xlsx from "xlsx";
import { addMonths, thisMonth } from "../../src/services/csm-targets";
import { as, makeOrder, makeUser, prisma, uniq } from "./helpers";

/** The reports of the owner's list of 2 January 2027: bills, papers, the meeting sheet, wastage and loss, and the Branch Manager. */

type U = Awaited<ReturnType<typeof makeUser>>;
let owner: U, admin: U, head: U, csm: U, other: U, accounts: U, ccm: U;
const day = (n: number) => new Date(Date.now() - n * 86_400_000);
const iso = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
const dates = `from=${iso(day(300))}&to=${iso(new Date())}`;
const get = (u: U, name: string, q = dates) => as(u).get(`/api/reports/register/${name}?${q}`);
const raw = async (u: U, url: string): Promise<Buffer> => {
  const res = await as(u).get(url).buffer(true).parse((r, done) => {
    const parts: Buffer[] = [];
    r.on("data", (c: Buffer) => parts.push(c));
    r.on("end", () => done(null, Buffer.concat(parts)));
  });
  expect(res.status, url).toBe(200);
  return res.body;
};
const rowsOf = (wb: xlsx.WorkBook, sheet: string) => xlsx.utils.sheet_to_json<any[]>(wb.Sheets[sheet]!, { header: 1, defval: "" });
/** How each cell of a sheet looks: bold, its place, its text colour and its fill. SheetJS does not read these. */
async function looks(file: Buffer, sheet = 1) {
  const zip = await JSZip.loadAsync(file);
  const [styles, body] = [await zip.file("xl/styles.xml")!.async("string"), await zip.file(`xl/worksheets/sheet${sheet}.xml`)!.async("string")];
  const all = (xml: string, tag: string, inside: string) => [...xml.match(new RegExp(`<${inside}[ >].*?</${inside}>`, "s"))![0].slice(inside.length + 2).matchAll(new RegExp(`<${tag}[^>]*/>|<${tag}[ >].*?</${tag}>`, "gs"))].map((m) => m[0]);
  const [xfs, fonts, fills] = [all(styles, "xf", "cellXfs"), all(styles, "font", "fonts"), all(styles, "fill", "fills")];
  return (ref: string) => {
    const xf = xfs[Number(body.match(new RegExp(`<c r="${ref}" s="(\\d+)"`))![1])]!;
    const at = (name: string) => Number(xf.match(new RegExp(`${name}="(\\d+)"`))![1]);
    return { bold: fonts[at("fontId")]!.includes("<b/>"), align: xf.match(/horizontal="(\w+)"/)?.[1], color: fonts[at("fontId")]!.match(/color rgb="FF(\w+)"/)?.[1], fill: fills[at("fillId")]!.match(/fgColor rgb="FF(\w+)"/)?.[1] };
  };
}

async function bill(u: U, over: Record<string, unknown> = {}, order: Record<string, unknown> = {}) {
  const made = await makeOrder(u, { installed: true });
  await prisma.order.update({ where: { id: made.order.id }, data: { client_name: uniq("Bills client "), ...order } });
  const inv = await prisma.invoice.create({ data: { order_id: made.order.id, invoice_no: uniq("TI"), bill_amount: 1000, tax_amount: 180, billing_date: day(5), made_by: accounts.id, made_by_name: accounts.name, ...over } });
  await prisma.orderStore.update({ where: { id: made.store.id }, data: { invoice_id: inv.id } });
  return { ...made, inv };
}

beforeAll(async () => {
  [owner, admin, head, csm, other, accounts, ccm] = [await makeUser("ADMIN", { is_super_admin: true }), await makeUser("ADMIN"), await makeUser("OPERATIONS_HEAD"), await makeUser("CSM"), await makeUser("CSM"), await makeUser("ACCOUNTS"), await makeUser("COST_CONTROL_MANAGER")];
});

describe("Tax Invoice", () => {
  const HEADS = ["S.No", "In. No", "Date", "Customer Name", "Total Value", "Payment Details", "Accountant", "Order No", "2nd Invoice", "PO Number", "GRN No", "GRN", "Promo Name", "Store Name", "CSM", "Billed", "Received", "Pending", "Payment Pending Days"];
  const mine = async (id: number, u = admin) => (await get(u, "taxinvoices")).body.view.rows.find((r: any) => r.invoice_id === id);

  it("has the owner's columns, and a row for each bill", async () => {
    const res = await get(admin, "taxinvoices");
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    expect(res.body.view.cols.map((c: any) => c.head)).toEqual(HEADS);

    const part = await bill(csm, { amount_received: 400, payment_received_at: day(2), credit_amount: 100, credit_tax: 18, second_copy_on: day(1), grn_needed: true, grn_no: "G-7", promo_name: "Diwali Sale" }, { po_number: "PO-9", work_details: "Shop front" });
    expect(await mine(part.inv.id)).toMatchObject({
      bill_no: part.inv.invoice_no, date: iso(day(5)), total: 1180, billed: 1062, received: 400, pending: 662, age: 5, accountant: accounts.name, order_no: part.order.order_no, copy: "Yes", po: "PO-9", grn_no: "G-7", grn: "", promo: "Diwali Sale", store: part.store.store_name, csm: csm.name,
      payment: `₹400 On ${iso(day(2)).split("-").reverse().join("-")}`,
    });
    const plain = await bill(csm, {}, { work_details: "Shop front" });
    expect(await mine(plain.inv.id)).toMatchObject({ payment: "Pending", copy: "", grn: "N/A", promo: "Shop front", po: "", pending: 1180 });
    const grn = await bill(csm, { grn_needed: true, grn_received_on: day(1), amount_received: 1180, payment_received_at: day(1) });
    expect(await mine(grn.inv.id)).toMatchObject({ grn: "Yes", pending: 0, age: null });
    const cash = await bill(csm, { is_cash: true, invoice_no: uniq("CASH-") });
    expect(await mine(cash.inv.id)).toMatchObject({ bill_no: `${cash.inv.invoice_no} (Cash)`, copy: "N/A" });
  });

  it("names the quotation where the client gave no PO, and the line's own PO before that", async () => {
    const quoted = await bill(csm);
    const quote_no = uniq("QT");
    const client = await prisma.client.create({ data: { name: uniq("Quote client ") } });
    const q = await prisma.quotation.create({ data: { quote_no, client_id: client.id, client_name: client.name, created_by: csm.id, quote_date: new Date() } as never });
    await prisma.quotationItem.create({ data: { quotation_id: q.id, s_no: 1, store_name: "S", area_name: "A", description: "Flex", width_in: 1, height_in: 1, qty: 1, total_sft: 1, rate: 1, amount: 1, order_id: quoted.order.id } });
    expect(await mine(quoted.inv.id)).toMatchObject({ po: `Quote No : ${quote_no}`, quoted: "Yes" });

    const file = await raw(admin, `/api/reports/register/taxinvoices/export?${dates}&csm=${csm.id}`);
    const sheet = rowsOf(xlsx.read(file, { type: "buffer" }), "Tax Invoice");
    const look = await looks(file);
    const col = (h: string) => xlsx.utils.encode_col((sheet[2] as string[]).indexOf(h));
    expect((sheet[2] as string[]).filter((h) => h && h !== "Branch")).toEqual(HEADS);
    expect(look("B3")).toMatchObject({ bold: true, color: "FF0000", fill: "FFFF00" });
    const at = sheet.findIndex((r) => r[1] === quoted.inv.invoice_no) + 1;
    expect(look(`${col("PO Number")}${at}`).fill).toBe("FFD6D6");
    for (const h of ["S.No", "In. No", "Order No"]) expect(look(`${col(h)}${at}`), h).toMatchObject({ bold: true, align: "center" });
    expect(look(`${col("Customer Name")}${at}`)).toMatchObject({ bold: false, align: "left" });
    expect(sheet.at(-1)![0]).toBe("Grand Total");

    await prisma.orderItem.updateMany({ where: { order_id: quoted.order.id }, data: { po_number: "LINE-1" } });
    expect(await mine(quoted.inv.id)).toMatchObject({ po: "LINE-1", quoted: null });
  });

  it("does not wait for money that was written off, as Outstanding does not", async () => {
    const off = await bill(csm, { amount_received: 1000, payment_received_at: day(1) }, { status: "Completed" });
    const row = await mine(off.inv.id);
    expect(row).toMatchObject({ billed: 1180, received: 1000, pending: 0, age: null });
    expect(row.payment).toContain("Balance Written Off");
  });
});

describe("Pending 2nd Invoice & GRN", () => {
  it("counts each CSM's bills by paper and age, and gives the bills behind every figure", async () => {
    const who = await makeUser("CSM");
    await bill(who, { billing_date: day(15) });
    await bill(who, { billing_date: day(16), grn_needed: true });
    await bill(who, { billing_date: day(40), second_copy_on: day(1), grn_needed: true, credit_amount: 500, credit_tax: 90 });
    // None of these waits for a paper: all received, a cash bill, and one its credit notes cancelled.
    await bill(who, { second_copy_on: day(1), grn_needed: true, grn_received_on: day(1) });
    await bill(who, { is_cash: true });
    await bill(who, { credit_amount: 1000, credit_tax: 180 });
    const { body } = await get(admin, "papers", "");
    expect(body.heading).toMatch(/^Pending 2nd Invoice & GRN Report - as on \d{2}-[A-Z][a-z]{2}-\d{4} \(Ageing limit: 15 days\)$/);
    expect(body.view.cols.map((c: any) => c.head)).toEqual(["S.No", "CSM Name", "2nd Invoice 0-15 Days", "Amount (0-15 Days)", "2nd Invoice Above 15 Days", "Amount (Above 15 Days)", "GRN 0-15 Days", "Amount (0-15 Days)", "GRN Above 15 Days", "Amount (Above 15 Days)"]);
    const row = body.view.rows.find((r: any) => r.csm === who.name);
    expect(row).toMatchObject({ copy1: 1, copy1_amount: 1180, copy2: 1, copy2_amount: 1180, grn1: 0, grn1_amount: 0, grn2: 2, grn2_amount: 1770 });
    const behind = body.bills.rows.filter((r: any) => r.csm === who.name);
    expect(behind.map((r: any) => [r.age, r.copy, r.grn])).toEqual([[40, "Received", "Pending"], [16, "Pending", "Pending"], [15, "Pending", "N/A"]]);

    const file = await raw(admin, "/api/reports/register/papers/export");
    const wb = xlsx.read(file, { type: "buffer", cellFormula: true });
    expect(wb.SheetNames).toEqual(["Pending 2nd Invoice & GRN", "Bills"]);
    const sheet = rowsOf(wb, wb.SheetNames[0]!);
    const at = sheet.findIndex((r) => r[1] === who.name) + 1;
    expect(sheet[at - 1]!.slice(2)).toEqual([1, 1180, 1, 1180, "-", "-", 2, 1770]);
    expect(wb.Sheets[wb.SheetNames[0]!]![`E${at}`].f).toContain(">15");
    expect(sheet.at(-1)![1]).toBe("Grand Total");
    const look = await looks(file);
    expect([look("A3").fill, look("C3").fill, look("G3").fill]).toEqual(["1D6FF2", "FF7A00", "1E8E4E"]);
    expect([look(`E${at}`).color, look(`C${at}`).color]).toEqual(["FF0000", undefined]);
  });
});

describe("who opens the two", () => {
  it("the admins, the Operations Head and the Accountant see everyone's; a CSM only their own", async () => {
    const [a, b] = [await bill(csm, { billing_date: day(20) }), await bill(other, { billing_date: day(20) })];
    for (const name of ["taxinvoices", "papers"]) {
      const ids = (body: any) => (name === "papers" ? body.bills.rows : body.view.rows).map((r: any) => r.invoice_id);
      for (const u of [owner, admin, head, accounts]) expect(ids((await get(u, name)).body), `${name} ${u.role}`).toEqual(expect.arrayContaining([a.inv.id, b.inv.id]));
      // Whatever they ask for.
      const own = ids((await get(csm, name, `${dates}&csm=${other.id}`)).body);
      expect(own).toContain(a.inv.id);
      expect(own).not.toContain(b.inv.id);
      const text = JSON.stringify(Object.values(xlsx.read(await raw(csm, `/api/reports/register/${name}/export?${dates}&csm=${other.id}`), { type: "buffer" }).Sheets).map((s) => xlsx.utils.sheet_to_json(s, { header: 1 })));
      expect(text).toContain(a.inv.invoice_no);
      expect(text).not.toContain(b.inv.invoice_no);
      expect((await get(ccm, name)).status).toBe(403);
    }
    for (const name of ["orders", "receivables", "loss"]) expect((await get(accounts, name)).status, name).toBe(403);
  });
});

describe("CSM Monthly Review", () => {
  const last = addMonths(thisMonth(), -1);
  const HEADS = ["S.No", "Admin Name", "Month", "Last Month Billing Amount", "Last Month Credit Note Amount", "Last Month Turnover After Credit Notes", "Total Outstanding", "Highest outstanding Ageing Days & Client Name", "Total Pending Bills to Submit 30 Days Qty, Highest Ageing Days & Company Name", "Pending to Submit Bills Above 30 Days Amount", "Last Month Wastage (Sft)", "Pending Tax Invoice 2nd Copies Qty up to 20th", "Pending GRN Above 30 Days Qty & Amount"];

  it("is the owner's meeting sheet: 13 columns, combined cells, totals and the points", async () => {
    const who = await makeUser("CSM");
    await as(owner).put(`/api/csm-targets/setup/${who.id}`).send({ from: last, salary: 100 });
    const owed = await bill(who, { billing_date: day(50), grn_needed: true });
    // Two orders not billed: one of 45 days, and a young one that the sheet leaves out.
    for (const [n, name] of [[45, "Old Company"], [3, "New Company"]] as const) {
      const { order } = await makeOrder(who, { installed: true });
      await prisma.order.update({ where: { id: order.id }, data: { date: day(n), client_name: name } });
    }
    const { body } = await get(owner, "review", `month=${last}&view=simple`);
    expect(body.view.cols.map((c: any) => c.head)).toEqual(HEADS);
    expect(body.heading).toMatch(/^SBD Pvt Ltd - Admin Review Meeting {2}[A-Z][a-z]{2} - \d{4}$/);
    expect(body.points).toHaveLength(9);
    const row = body.view.rows.find((r: any) => r.csm === who.name);
    expect(row.oldest_text).toBe(`50 - ${(await prisma.order.findUniqueOrThrow({ where: { id: owed.order.id } })).client_name}`);
    // The age, then how many are above 30 days, then the company.
    expect(row.pending_text).toBe("45 - 1 - Old Company");
    expect(row).toMatchObject({ pending30: 1000, pending_qty: 2, grn_text: "50 - 1 - 1180.00" });
    expect(body.view.rows.at(-1).csm).toBe("Sai Balaji Digitals");
    expect(body.view.cols.some((c: any) => /Active/.test(c.head))).toBe(false);

    const file = await raw(owner, `/api/reports/register/review/export?month=${last}`);
    const wb = xlsx.read(file, { type: "buffer", cellFormula: true });
    const sheet = rowsOf(wb, wb.SheetNames[0]!);
    expect(wb.SheetNames[0]).toMatch(/^[A-Z][a-z]{2} - \d{2}$/);
    expect(sheet[0]![0]).toBe(body.heading);
    expect(sheet[1]).toEqual(HEADS);
    const at = sheet.findIndex((r) => r[1] === who.name);
    expect(sheet[at]!.slice(7, 10)).toEqual([row.oldest_text, "45 - 1 - Old Company", 1000]);
    expect(sheet[at]![4]).toBe("-");
    const total = sheet.find((r) => r[1] === "Grand Total")!;
    expect(total[12]).toBe("-");
    expect(total[9]).toBeCloseTo(body.view.rows.reduce((n: number, r: any) => n + r.pending30, 0));
    expect(JSON.stringify(sheet)).toMatch(/Take Printout.*Last Month Highest Turnover/s);
    const look = await looks(file);
    expect(look(`C${at + 1}`)).toMatchObject({ bold: true, align: "center" });
    expect(wb.SheetNames).toEqual(expect.arrayContaining(["Detailed View", "Active And Inactive Clients"]));
  });
});

describe("wastage and loss", () => {
  it("show the original line and who chose the reason", async () => {
    const { order, store } = await makeOrder(csm, { produced: true });
    const first = await prisma.orderItem.findFirstOrThrow({ where: { order_id: order.id } });
    const line = { order_id: order.id, order_store_id: store.id, media: "Vinyl", width_inches: 24, height_inches: 12, qty: 3, total_sft: 6, rate: 10, amount: 60 };
    const gone = { remarks: "Reprint" as const, remarks_other_text: "Colour was wrong", remarks_set_at: new Date(), remarks_set_by: csm.id, remarks_confirmed: true, remarks_confirmed_at: new Date(), remarks_confirmed_by: admin.id };
    await prisma.orderItem.update({ where: { id: first.id }, data: gone });
    const again = { redo_kind: "REPRINT" as const, redo_state: "APPROVED" as const, redo_by: csm.id, redo_at: new Date(), redo_decided_by: admin.id };
    const second = await prisma.orderItem.create({ data: { ...line, s_no: 2, redo_of_id: first.id, ...again, ...gone } });
    await prisma.orderItem.create({ data: { ...line, s_no: 3, qty: 4, redo_of_id: second.id, ...again } });

    const { body } = await as(admin).get(`/api/reports/wastage?${dates}&csm=${csm.id}`);
    const of = (id: number) => body.rows.find((r: any) => r.key === `line-${id}`);
    expect(of(first.id)).toMatchObject({ reason: "Reprint", original: "Line 1: Flex, 120x120 in, 1 qty", again: "Line 2: Vinyl, 24x12 in, 3 qty", chosen_by: csm.name, approved_by: admin.name });
    // A reprint of a reprint goes back to the line that was ordered.
    expect(of(second.id)).toMatchObject({ original: "Line 1: Flex, 120x120 in, 1 qty", again: "Line 3: Vinyl, 24x12 in, 4 qty" });
    const file = await raw(admin, `/api/reports/wastage/export?${dates}&csm=${csm.id}`);
    const sheet = rowsOf(xlsx.read(file, { type: "buffer" }), "Wastage");
    expect(sheet[0]).toEqual(expect.arrayContaining(["Original Line", "Chosen By", "Approved By"]));
    const look = await looks(file);
    const col = (h: string) => xlsx.utils.encode_col((sheet[0] as string[]).indexOf(h));
    for (const h of ["#", "Order No", "Size (W)", "Size (H)", "Qty", "SFT"]) expect(look(`${col(h)}2`), h).toMatchObject({ bold: true, align: "center" });
    expect(look(`${col("Media Name")}2`)).toMatchObject({ bold: false });

    await prisma.order.update({ where: { id: order.id }, data: { status: "Completed", closed_at: new Date() } });
    const loss = (await get(admin, "loss", `${dates}&csm=${csm.id}&view=detailed`)).body;
    expect(loss.view.rows.find((r: any) => r.line_id === first.id)).toMatchObject({ original: "Line 1: Flex, 120x120 in, 1 qty", chosen_by: csm.name, approved_by: admin.name });
    const page = (await as(admin).get("/api/admin/loss-report")).body;
    expect(page.items.find((i: any) => i.id === first.id)).toMatchObject({ chosen_by: csm.name, approved_by: admin.name });
    expect(page.items.find((i: any) => i.id === second.id).original).toBe("Line 1: Flex, 120x120 in, 1 qty");
  });
});

describe("the Branch Manager", () => {
  let vja: number, manager: U, there: U;
  const MARK = uniq("Hyderabadonly");
  beforeAll(async () => {
    vja = (await prisma.branch.findUniqueOrThrow({ where: { code: "VJA" } })).id;
    await prisma.branch.update({ where: { id: vja }, data: { is_active: true } });
    [manager, there] = [await makeUser("BRANCH_MANAGER"), await makeUser("CSM")];
    await prisma.user.updateMany({ where: { id: { in: [manager.id, there.id] } }, data: { branch_id: vja } });
    const hyd = (await prisma.branch.findUniqueOrThrow({ where: { code: "HYD" } })).id;
    const marked = await makeUser("CSM");
    await prisma.user.update({ where: { id: marked.id }, data: { branch_id: hyd, name: `${MARK} person` } });
    for (const [u, branch_id, name] of [[{ ...marked, name: `${MARK} person` }, hyd, `${MARK} client`], [there, vja, "Vijayawada client"]] as const)
      for (const closed of [false, true]) {
        const b = await bill(u as U, { billing_date: day(20), grn_needed: true }, { client_name: name, branch_id, work_details: name, ...(closed ? { status: "Completed", closed_at: new Date() } : {}) });
        await prisma.orderItem.updateMany({ where: { order_id: b.order.id }, data: { production_completed: true, production_completed_at: new Date(), remarks: "Reprint", remarks_confirmed: true, remarks_set_at: new Date(), remarks_set_by: u.id, remarks_other_text: name } });
        await makeOrder(u as U).then((o) => prisma.order.update({ where: { id: o.order.id }, data: { client_name: name, branch_id } }));
      }
  });
  afterAll(() => prisma.branch.update({ where: { id: vja }, data: { is_active: false } }));

  const text = (b: Buffer) => JSON.stringify(Object.values(xlsx.read(b, { type: "buffer" }).Sheets).map((s) => xlsx.utils.sheet_to_json(s, { header: 1 })));
  const secret = new RegExp(`${MARK}|"cost"|Production Cost|production_cost|"profit"|minimum_rate`, "i");

  it("opens every report, of the branch alone, and with no production cost or profit in it", async () => {
    for (const name of ["orders", "unbilled", "receivables", "closed", "loss", "expenses", "printing", "targets", "review", "taxinvoices", "papers", "attendance"])
      for (const view of ["simple", "detailed"]) {
        const res = await get(manager, name, name === "review" || name === "attendance" ? `view=${view}` : `${dates}&view=${view}`);
        expect(res.status, `${name} ${JSON.stringify(res.body).slice(0, 200)}`).toBe(200);
        expect(JSON.stringify(res.body), name).not.toMatch(secret);
        if (view === "simple") expect(text(await raw(manager, `/api/reports/register/${name}/export?${name === "review" || name === "attendance" ? "" : dates}`)), name).not.toMatch(secret);
      }
    for (const name of ["orders", "taxinvoices", "papers", "loss"]) expect(JSON.stringify((await get(manager, name, `${dates}&view=detailed`)).body), name).toContain("Vijayawada client");
  });

  it("opens the older tabs the same way, but not the one about the whole company", async () => {
    for (const tab of ["orders", "money", "csm", "production", "allocation", "payments", "printing", "loss", "wastage", "turnover", "delay", "pending", "outstanding"]) {
      const res = await as(manager).get(`/api/reports/${tab}?${dates}`);
      expect(res.status, tab).toBe(200);
      expect(JSON.stringify(res.body), tab).not.toMatch(secret);
      expect(text(await raw(manager, `/api/reports/${tab}/export?${dates}`)), tab).not.toMatch(secret);
    }
    for (const url of ["/api/reports/system", "/api/reports/system/export", "/api/reports/profit", "/api/reports/register/profit"]) expect([403, 404], url).toContain((await as(manager).get(url)).status);
    expect((await as(head).get("/api/reports/system")).status).toBe(200);
  });
});
