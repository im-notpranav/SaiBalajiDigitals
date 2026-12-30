import JSZip from "jszip";
import * as xlsx from "xlsx";
import { beforeAll, describe, expect, it } from "vitest";
import { as, makeOrder, makeUser, prisma, uniq, clientData } from "./helpers";
import { keysInUse } from "../../src/services/fy-archive-data";

/** Owner's change list of 2026-12-29, Part C: papers on a bill request, and client payments entered by the CSM. */

type U = Awaited<ReturnType<typeof makeUser>>;
let csm: U, other: U, accounts: U, admin: U, ops: U;
const OUTSIDERS = ["PASTER", "HELPER", "DRIVER", "PRODUCTION", "PRODUCTION_MANAGER", "OPERATION_MANAGER", "DESIGNER", "COST_CONTROL_MANAGER", "TELECALLER", "CLIENT"] as const;
let outsiders: U[];

beforeAll(async () => {
  [csm, other, accounts, admin, ops] = [await makeUser("CSM"), await makeUser("CSM"), await makeUser("ACCOUNTS"), await makeUser("ADMIN"), await makeUser("OPERATIONS_HEAD")];
  outsiders = [];
  for (const role of OUTSIDERS) outsiders.push(await makeUser(role));
});

const today = () => new Date().toISOString().slice(0, 10);
const jpg = (text = uniq("photo")) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(text.padEnd(20))]);
const status = async (id: number) => (await prisma.order.findUniqueOrThrow({ where: { id } })).status;
/** An order of a client whose backup CSM may, or may not, handle money. */
async function withBackup(owner: U, backup: U, finance: boolean, opts = {}) {
  const made = await makeOrder(owner, opts);
  const client = await prisma.client.create({ data: clientData({ name: uniq("Backed "), csm_user_id: owner.id, backup_csm_user_id: backup.id, backup_finance: finance }) });
  await prisma.order.update({ where: { id: made.order.id }, data: { client_id: client.id, client_name: client.name } });
  return made;
}

/* ------------------------------------------------------------------ papers */

const MAIN = {
  docx: ["word/document.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"],
  xlsx: ["xl/workbook.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"],
  pptx: ["ppt/presentation.xml", "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"],
} as const;
async function office(kind: keyof typeof MAIN, over: { type?: string; part?: string; extra?: string[]; bin?: string } = {}) {
  const [part, type] = MAIN[kind];
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="x">${over.bin ? `<Default Extension="bin" ContentType="${over.bin}"/>` : ""}<Override PartName="/${part}" ContentType="${over.type ?? type}"/></Types>`);
  zip.file(over.part ?? part, "<x/>");
  for (const e of over.extra ?? []) zip.file(e, "x");
  return zip.generateAsync({ type: "nodebuffer" });
}
function ole(streams: Record<string, Buffer>) {
  const box = xlsx.CFB.utils.cfb_new();
  for (const [name, data] of Object.entries(streams)) xlsx.CFB.utils.cfb_add(box, `/${name}`, data);
  return Buffer.from(xlsx.CFB.write(box, { type: "buffer" }));
}
const record = (type: number, body: number[]) => Buffer.from([type & 255, type >> 8, body.length, 0, ...body]);
const slideMacros = (on: number) => Buffer.from([0x1f, 0, 0xff, 3, 0x14, 0, 0, 0, 2, 0, 0, 4, 0x0c, 0, 0, 0, 1, 0, 0, 0, on, 0, 0, 0, 2, 0, 0, 0]);

async function askedOrder(by = csm) {
  const { order } = await makeOrder(by, { installed: true });
  const asked = await as(by).post("/api/billing/requests").send({ order_id: order.id });
  expect(asked.status).toBe(201);
  return { order, requestId: asked.body.id as number };
}
const send = (u: U, requestId: number, data: Buffer, name: string, kind = "PO") =>
  as(u).post(`/api/billing/requests/${requestId}/papers?kind=${kind}&name=${encodeURIComponent(name)}`).set("Content-Type", "application/octet-stream").send(data);

describe("papers on a bill request", () => {
  it("takes every kind of file, several in a box, and reads its real type", async () => {
    const { requestId, order } = await askedOrder();
    const OX = "application/vnd.openxmlformats-officedocument.";
    const files: [string, Buffer, string][] = [
      ["a.jpg", jpg(), "image/jpeg"],
      ["po.pdf", Buffer.from("%PDF-1.4 a purchase order"), "application/pdf"],
      ["a.docx", await office("docx"), `${OX}wordprocessingml.document`],
      ["a.xlsx", await office("xlsx"), `${OX}spreadsheetml.sheet`],
      ["a.pptx", await office("pptx"), `${OX}presentationml.presentation`],
      ["a.doc", ole({ WordDocument: Buffer.alloc(600, 1) }), "application/msword"],
      ["a.xls", ole({ Workbook: Buffer.concat([record(0x809, [0, 6]), record(0x85, [0, 0, 0, 0, 0, 0, 1, 65]), record(0x0a, [])]) }), "application/vnd.ms-excel"],
      ["a.ppt", ole({ "PowerPoint Document": slideMacros(0) }), "application/vnd.ms-powerpoint"],
    ];
    for (const [name, data, mime] of files) {
      const r = await send(csm, requestId, data, name, "WORK_DETAILS");
      expect(r.status, `${name}: ${r.body.message}`).toBe(201);
      expect(r.body, name).toMatchObject({ mime, file_name: name, kind: "WORK_DETAILS" });
      expect(r.body.data).toBeUndefined();
    }
    // A workbook written by a real library, not only by this test.
    const book = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([["PO", 1]]), "Sheet1");
    for (const bookType of ["xlsx", "biff8"] as const)
      expect((await send(csm, requestId, xlsx.write(book, { type: "buffer", bookType }), "real", "ANNEXURE")).status, bookType).toBe(201);

    const list = await as(accounts).get("/api/billing/requests?view=open");
    expect(list.body.requests.find((r: any) => r.id === requestId).papers).toHaveLength(10);
    const papers = await as(csm).get(`/api/billing/orders/${order.id}/papers`);
    expect(papers.body.requests).toMatchObject([{ id: requestId, can_edit: true }]);
    expect(JSON.stringify(papers.body)).not.toMatch(/"data"|storage_key/);
  });

  it("refuses macros, passwords, other files and files over 10 MB", async () => {
    const { requestId } = await askedOrder();
    const refused: [string, Buffer, RegExp][] = [
      ["macro type", await office("docx", { type: "application/vnd.ms-word.document.macroEnabled.main+xml" }), /macros/],
      ["macro part", await office("xlsx", { extra: ["xl/vbaProject.bin"] }), /macros/],
      ["macro part under another name", await office("docx", { extra: ["word/notes.bin"], bin: "application/vnd.ms-office.vbaProject" }), /macros/],
      ["macro sheet", await office("xlsx", { extra: ["xl/macrosheets/sheet1.xml"] }), /macros/],
      ["doc macros", ole({ WordDocument: Buffer.alloc(600, 1), "Macros/VBA/dir": Buffer.alloc(20) }), /macros/],
      ["xls macros", ole({ Workbook: Buffer.alloc(600), "_VBA_PROJECT_CUR/VBA/dir": Buffer.alloc(20) }), /macros/],
      ["xls macro sheet", ole({ Workbook: Buffer.concat([record(0x809, [0, 6]), record(0x85, [0, 0, 0, 0, 0, 1, 1, 65]), record(0x0a, [])]) }), /macros/],
      ["ppt macros", ole({ "PowerPoint Document": slideMacros(1) }), /macros/],
      ["password", ole({ EncryptedPackage: Buffer.alloc(600), EncryptionInfo: Buffer.alloc(20) }), /password/],
      ["plain zip", await new JSZip().file("run.exe", "MZ").generateAsync({ type: "nodebuffer" }), /Only photos/],
      ["part missing", await office("docx", { part: "word/other.xml" }), /Only photos/],
      ["wrong folder", await office("docx", { type: MAIN.xlsx[1] }), /Only photos/],
      ["cut zip", (await office("docx")).subarray(0, 60), /Only photos/],
      ["cut ole", ole({ WordDocument: Buffer.alloc(600, 1) }).subarray(0, 520), /Only photos/],
      ["other ole", ole({ Something: Buffer.alloc(600) }), /Only photos/],
      ["page", Buffer.from("<html><script>alert(1)</script></html>"), /Only photos/],
      ["program", Buffer.from("MZ this is a program, not a PDF"), /Only photos/],
    ];
    for (const [what, data, words] of refused) {
      const r = await send(csm, requestId, data, "a.pdf");
      expect(r.status, what).toBe(415);
      expect(r.body.message, what).toMatch(words);
    }
    const big = await send(csm, requestId, Buffer.concat([jpg(), Buffer.alloc(10 * 1024 * 1024)]), "big.jpg");
    expect(big.status).toBe(413);
    expect(big.body.message).toMatch(/10 MB/);
    expect((await send(csm, requestId, jpg(), "a.jpg", "SOMETHING")).status).toBe(400);
    expect((await send(csm, requestId, Buffer.alloc(0), "a.jpg")).status).toBe(400);
    expect(await prisma.billRequestAttachment.count({ where: { bill_request_id: requestId } })).toBe(0);
  });

  it("cleans names, and sends office files only as downloads", async () => {
    const { requestId } = await askedOrder();
    const add = async (data: Buffer, name: string) => (await send(csm, requestId, data, name)).body;
    const doc = await add(await office("docx"), "../../etc/bill\u202exslx.exe");
    expect(doc.file_name).toBe("billxslx.exe.docx");
    const photo = await add(jpg(), 'pho"to\r\nX: y.html');
    expect(photo.file_name).toMatch(/\.jpg$/);
    expect(photo.file_name).not.toMatch(/["\r\n:]/);

    const url = (id: number) => `/api/billing/requests/${requestId}/papers/${id}`;
    const down = await as(accounts).get(url(doc.id));
    expect(down.status).toBe(200);
    expect(down.headers["content-disposition"]).toMatch(/^attachment;/);
    expect(down.headers["x-content-type-options"]).toBe("nosniff");
    expect((await as(accounts).get(url(photo.id))).headers["content-disposition"]).toMatch(/^inline;/);
    expect((await as(accounts).get(`${url(photo.id)}?download=1`)).headers["content-disposition"]).toMatch(/^attachment;/);
  });

  it("opens for the order's CSM, its financial backup, Accounts, the Admin and the Operations Head only", async () => {
    const backup = await makeUser("CSM");
    const { order } = await withBackup(csm, backup, true, { installed: true });
    const requestId = (await as(csm).post("/api/billing/requests").send({ order_id: order.id })).body.id;
    const paper = (await send(csm, requestId, jpg(), "po.jpg")).body;
    const url = `/api/billing/requests/${requestId}/papers/${paper.id}`;
    for (const u of [csm, backup, accounts, admin, ops]) expect((await as(u).get(url)).status, u.role).toBe(200);
    expect((await as(other).get(url)).status).toBe(404);
    for (const u of outsiders) {
      expect((await as(u).get(url)).status, u.role).toBe(403);
      expect((await as(u).get(`/api/billing/orders/${order.id}/papers`)).status, u.role).toBe(403);
      expect((await send(u, requestId, jpg(), "x.jpg")).status, u.role).toBe(403);
    }
    expect((await as(other).get(`/api/billing/orders/${order.id}/papers`)).body.requests).toEqual([]);
    expect((await send(other, requestId, jpg(), "x.jpg")).status).toBe(404);
    expect((await as(other).delete(url)).status).toBe(404);
    for (const u of [accounts, ops]) {
      expect((await send(u, requestId, jpg(), "x.jpg")).status, u.role).toBe(403);
      expect((await as(u).delete(url)).status, u.role).toBe(403);
    }
    // A paper is found only under its own request.
    const elsewhere = await askedOrder(other);
    expect((await as(other).get(`/api/billing/requests/${elsewhere.requestId}/papers/${paper.id}`)).status).toBe(404);
    expect((await as(other).delete(`/api/billing/requests/${elsewhere.requestId}/papers/${paper.id}`)).status).toBe(404);
  });

  it("lets the CSM add and remove until the bill is made, ten to a box", async () => {
    const { order, requestId } = await askedOrder();
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) => send(csm, requestId, jpg(), `${i}.jpg`)));
    expect(all.map((r) => r.status).sort()).toEqual([...Array(10).fill(201), 400, 400]);
    const kept = all.filter((r) => r.status === 201).map((r) => r.body.id);
    expect((await send(csm, requestId, jpg(), "note.jpg", "OTHER")).status).toBe(201);
    expect((await as(csm).delete(`/api/billing/requests/${requestId}/papers/${kept[0]}`)).status).toBe(200);
    expect((await as(csm).get(`/api/billing/requests/${requestId}/papers/${kept[0]}`)).status).toBe(404);

    await as(accounts).post(`/api/billing/requests/${requestId}/file?name=b.pdf`).set("Content-Type", "application/pdf").send(Buffer.from("%PDF-1.4 the bill itself"));
    const made = await as(accounts).post(`/api/billing/requests/${requestId}/bill`).send({ invoice_no: uniq("P-"), bill_amount: 1000, tax_amount: 180, billing_date: today() });
    expect(made.status).toBe(201);
    expect((await send(csm, requestId, jpg(), "late.jpg")).status).toBe(409);
    expect((await as(csm).delete(`/api/billing/requests/${requestId}/papers/${kept[1]}`)).status).toBe(409);
    const after = await as(csm).get(`/api/billing/orders/${order.id}/papers`);
    expect(after.body.requests).toMatchObject([{ can_edit: false, invoice_no: made.body.invoice_no }]);
    expect(after.body.requests[0].papers).toHaveLength(10);
  });
});

/* ------------------------------------------------------------------ client payments */

const photo = () => ({ name: "slip.jpg", data: jpg().toString("base64") });
const body = (order_id: number, amount: number, over: object = {}) => ({ order_id, kind: "PARTIAL", amount, paid_on: today(), method: "UPI", reference: uniq("utr"), remarks: "Paid by the store manager", photo: photo(), ...over });
const claim = (u: U, order_id: number, amount: number, over: object = {}) => as(u).post("/api/billing/claims").send(body(order_id, amount, over));
const approve = (u: U, c: { id: number; updated_at: string }, over: object = {}) => as(u).post(`/api/billing/claims/${c.id}/approve`).send({ seen_at: c.updated_at, ...over });
const reject = (u: U, c: { id: number; updated_at: string }, reason: string) => as(u).post(`/api/billing/claims/${c.id}/reject`).send({ seen_at: c.updated_at, reason });
const bill = async (id: number, bill_amount: number, over: object = {}) =>
  (await as(accounts).post(`/api/orders/${id}/invoices`).send({ invoice_no: uniq("C-"), bill_amount, billing_date: today(), store_ids: [], ...over })).body;
const figures = async (id: number) => (await as(accounts).get(`/api/orders/${id}/payments`)).body;
const row = (id: number) => prisma.clientPaymentClaim.findUniqueOrThrow({ where: { id }, include: { orderPayment: true } });

describe("client payments entered by the CSM", () => {
  it("changes no figure while pending, then records the payment on approval", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    await bill(order.id, 1000, { tax_amount: 180 });
    const look = async () => ({
      picture: await figures(order.id),
      detail: (await as(accounts).get(`/api/orders/${order.id}`)).body.billing,
      list: (await as(accounts).get(`/api/billing/payment-orders?q=${order.order_no}`)).body.orders,
      status: await status(order.id),
      bills: (await as(accounts).get("/api/billing/bills?view=all")).body.bills.find((b: any) => b.order_id === order.id),
    });
    const before = await look();
    const c = await claim(csm, order.id, 1180);
    expect(c.status, c.body.message).toBe(201);
    expect(JSON.stringify(c.body)).not.toMatch(/photo_data|photo_key/);
    expect(await look()).toEqual(before);

    const told = await prisma.notification.findMany({ where: { user_id: accounts.id, link: `payment-claims/${c.body.id}` } });
    expect(told).toHaveLength(1);
    const list = await as(accounts).get("/api/billing/claims?view=waiting");
    expect(list.body.claims.find((x: any) => x.id === c.body.id)).toMatchObject({ can_decide: true, remarks: "Paid by the store manager", order: { order_no: order.order_no, received: 0, short: 1180 } });
    expect(JSON.stringify(list.body)).not.toMatch(/photo_data|photo_key/);

    expect((await approve(accounts, c.body)).status).toBe(200);
    const after = await look();
    expect(after.picture.figures).toMatchObject({ received: 1180, short: 0, outstanding: 0 });
    expect(after.picture.payments).toMatchObject([{ amount: 1180, method: "UPI", recorded_by: accounts.name }]);
    expect(after.status).toBe("PaymentReceived");
    const saved = await row(c.body.id);
    expect(saved).toMatchObject({ status: "APPROVED", decided_by: accounts.id });
    expect(Number(saved.orderPayment?.amount)).toBe(1180);
    expect(await prisma.notification.count({ where: { user_id: csm.id, order_id: order.id, title: { startsWith: "Client payment approved" } } })).toBe(1);
  });

  it("approves once, however many press it", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    const c = (await claim(csm, order.id, 300, { kind: "ADVANCE" })).body;
    const both = await Promise.all([approve(accounts, c), approve(admin, c), approve(accounts, c), reject(admin, c, "Not in the bank")]);
    expect(both.filter((r) => r.status === 200)).toHaveLength(1);
    expect(both.filter((r) => r.status === 409)).toHaveLength(3);
    const final = await row(c.id);
    expect((await figures(order.id)).payments).toHaveLength(final.status === "APPROVED" ? 1 : 0);
    expect((await approve(accounts, { ...c, updated_at: final.updated_at.toISOString() })).status).toBe(409);
    expect((await as(csm).put(`/api/billing/claims/${c.id}`).send(body(order.id, 200))).status).toBe(final.status === "APPROVED" ? 409 : 200);
  });

  it("holds an advance for the first bill, as a typed payment does", async () => {
    const { order, store } = await makeOrder(csm);
    const c = (await claim(csm, order.id, 400, { kind: "ADVANCE" })).body;
    expect((await approve(admin, c)).status).toBe(200);
    expect((await figures(order.id)).figures).toMatchObject({ advance: 400, received: 400 });
    await prisma.orderStore.update({ where: { id: store.id }, data: { installed_at: new Date() } });
    expect(Number((await bill(order.id, 600)).amount_received)).toBe(400);
  });

  it("puts a bill's payment on that bill, and refuses a bill of another order", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    const { order: second } = await makeOrder(csm, { installed: true });
    await bill(order.id, 400);
    const b = await bill(order.id, 600);
    const foreign = await bill(second.id, 500);
    const wrong = await claim(csm, order.id, 100, { kind: "BILL", invoice_id: foreign.id });
    expect(wrong.status).toBe(400);
    expect(wrong.body.message).toMatch(/not on this order/);
    expect((await claim(csm, order.id, 100, { kind: "BILL" })).status).toBe(400);
    expect((await claim(csm, order.id, 601, { kind: "BILL", invoice_id: b.id })).body.message).toMatch(/Only ₹600 is left to pay on bill/);

    const c = (await claim(csm, order.id, 600, { kind: "BILL", invoice_id: b.id })).body;
    // Even if the row pointed at another order's bill, approving it would be refused.
    await prisma.clientPaymentClaim.update({ where: { id: c.id }, data: { invoice_id: foreign.id } });
    const bad = await approve(accounts, { id: c.id, updated_at: (await row(c.id)).updated_at.toISOString() });
    expect(bad.status).toBe(400);
    expect(await row(c.id)).toMatchObject({ status: "PENDING", decided_by: null, order_payment_id: null });
    await prisma.clientPaymentClaim.update({ where: { id: c.id }, data: { invoice_id: b.id } });

    expect((await approve(accounts, { id: c.id, updated_at: (await row(c.id)).updated_at.toISOString() })).status).toBe(200);
    const now = await figures(order.id);
    expect(now.bills.map((x: any) => x.received)).toEqual([0, 600]);
    expect(now.figures).toMatchObject({ received: 600, advance: 0, short: 400 });
    expect(await status(order.id)).toBe("BillingCompleted");
  });

  it("refuses more than is owed and a closed order, and leaves the claim waiting", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    expect((await claim(csm, order.id, 1000.5)).status).toBe(400);
    const c = (await claim(csm, order.id, 800)).body;
    expect((await as(accounts).post(`/api/orders/${order.id}/payments`).send({ amount: 500, paid_on: today() })).status).toBe(201);
    const over = await approve(accounts, c);
    expect(over.status).toBe(400);
    expect(over.body.message).toMatch(/Only ₹500 of/);

    await prisma.order.update({ where: { id: order.id }, data: { status: "Completed" } });
    const closed = await approve(accounts, c);
    expect(closed.status).toBe(400);
    expect(closed.body.message).toMatch(/closed/);
    expect(await row(c.id)).toMatchObject({ status: "PENDING", order_payment_id: null });
    expect(await prisma.orderPayment.count({ where: { order_id: order.id } })).toBe(1);
    expect((await claim(csm, order.id, 10)).status).toBe(400);
    // It can still be turned down.
    expect((await reject(accounts, c, "The order is closed")).status).toBe(200);
  });

  it("needs a real photo, remarks, an amount and a date not in the future", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    const bad: [string, object][] = [
      ["no photo", { photo: undefined }], ["no remarks", { remarks: " " }], ["zero", { amount: 0 }], ["minus", { amount: -5 }], ["paise", { amount: 1.005 }],
      ["future", { paid_on: "2099-01-01" }], ["kind", { kind: "GIFT" }], ["method", { method: "Barter" }],
    ];
    for (const [what, over] of bad) expect((await claim(csm, order.id, 100, over)).status, what).toBe(400);
    for (const data of ["%PDF-1.4 not a photo at all", "<svg onload=alert(1)>....."])
      expect((await claim(csm, order.id, 100, { photo: { name: "a.jpg", data: Buffer.from(data).toString("base64") } })).status).toBe(415);
    const big = Buffer.concat([jpg(), Buffer.alloc(5 * 1024 * 1024)]).toString("base64");
    expect((await claim(csm, order.id, 100, { photo: { name: "a.jpg", data: big } })).status).toBe(413);
    // The same claim sent twice is kept once.
    const same = body(order.id, 100);
    const twice = await Promise.all([1, 2].map(() => as(csm).post("/api/billing/claims").send(same)));
    expect(twice.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it("is only for the order's CSM and the financial backup", async () => {
    const [yes, no] = [await makeUser("CSM"), await makeUser("CSM")];
    const { order } = await withBackup(csm, yes, true, { installed: true });
    const { order: closedToBackup } = await withBackup(csm, no, false, { installed: true });
    expect((await claim(yes, order.id, 50)).status).toBe(201);
    expect((await claim(no, closedToBackup.id, 50)).status).toBe(403);
    expect((await claim(other, order.id, 50)).status).toBe(403);
    for (const u of [accounts, admin, ops, ...outsiders]) expect((await claim(u, order.id, 50)).status, u.role).toBe(403);

    const c = (await claim(csm, order.id, 70)).body;
    const photoUrl = `/api/billing/claims/${c.id}/photo`;
    for (const u of [csm, yes, accounts, admin, ops]) {
      const p = await as(u).get(photoUrl);
      expect(p.status, u.role).toBe(200);
      expect(p.headers["x-content-type-options"]).toBe("nosniff");
      expect((await as(u).get(`/api/billing/orders/${order.id}/claims`)).body.claims, u.role).toHaveLength(2);
    }
    expect((await as(other).get(photoUrl)).status).toBe(404);
    expect((await as(other).get(`/api/billing/orders/${order.id}/claims`)).status).toBe(403);
    for (const u of outsiders)
      for (const url of [photoUrl, `/api/billing/orders/${order.id}/claims`, "/api/billing/claims"]) expect((await as(u).get(url)).status, `${u.role} ${url}`).toBe(403);
    for (const u of [csm, other]) expect((await as(u).get("/api/billing/claims")).status).toBe(403);

    // Nobody but Accounts and the Admin decides; the Operations Head only looks.
    for (const u of [csm, yes, ops, ...outsiders]) {
      expect((await approve(u, c)).status, u.role).toBe(403);
      expect((await reject(u, c, "No such payment")).status, u.role).toBe(403);
    }
    // Another CSM of the order may see a claim, not change it.
    expect((await as(yes).put(`/api/billing/claims/${c.id}`).send(body(order.id, 60))).status).toBe(403);
    expect((await as(yes).post(`/api/billing/claims/${c.id}/cancel`)).status).toBe(404);
  });

  it("stops a person deciding what they entered themselves", async () => {
    const both = await prisma.user.update({ where: { id: (await makeUser("ACCOUNTS")).id }, data: { extra_roles: ["CSM"] } });
    const { order } = await makeOrder(csm, { installed: true });
    const c = (await claim(csm, order.id, 100)).body;
    await prisma.clientPaymentClaim.update({ where: { id: c.id }, data: { submitted_by: both.id } });
    const mine = { id: c.id, updated_at: (await row(c.id)).updated_at.toISOString() };
    expect((await approve(both, mine)).status).toBe(403);
    expect((await approve(accounts, mine)).status).toBe(200);
  });

  it("is edited while waiting, corrected once rejected, and never decided unseen", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    const first = (await claim(csm, order.id, 100)).body;
    const edited = await as(csm).put(`/api/billing/claims/${first.id}`).send(body(order.id, 150, { photo: undefined }));
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ amount: 150, photo_name: "slip.jpg", status: "PENDING" });
    // The accountant still has ₹100 on screen.
    const stale = await approve(accounts, first);
    expect(stale.status).toBe(409);
    expect(stale.body.message).toMatch(/changed/);
    expect((await as(csm).put(`/api/billing/claims/${first.id}`).send(body(order.id, 5000))).status).toBe(400);
    expect(Number((await row(first.id)).amount)).toBe(150);

    expect((await reject(accounts, edited.body, "")).status).toBe(400);
    expect((await reject(accounts, edited.body, "Not in the bank yet")).status).toBe(200);
    expect(await prisma.notification.count({ where: { user_id: csm.id, order_id: order.id, title: { startsWith: "Client payment rejected" }, body: { contains: "Not in the bank yet" } } })).toBe(1);
    expect((await as(csm).post(`/api/billing/claims/${first.id}/cancel`)).status).toBe(409);

    const again = await as(csm).put(`/api/billing/claims/${first.id}`).send(body(order.id, 140));
    expect(again.body).toMatchObject({ status: "PENDING", decision_note: null, decider: null });
    expect((await as(csm).post(`/api/billing/claims/${first.id}/cancel`)).status).toBe(200);
    expect((await approve(accounts, { id: first.id, updated_at: (await row(first.id)).updated_at.toISOString() })).status).toBe(409);
    expect((await as(csm).put(`/api/billing/claims/${first.id}`).send(body(order.id, 10))).status).toBe(409);
    expect((await figures(order.id)).payments).toEqual([]);
  });

  it("goes with its order when two orders are combined, and is approved there", async () => {
    const [a, b] = [await makeOrder(csm), await makeOrder(csm)];
    const c = (await claim(csm, b.order.id, 100)).body;
    const ask = await as(csm).post(`/api/orders/${a.order.id}/change-requests`).send({ kind: "COMBINE_ORDERS", other_order_id: b.order.id, reason: "Same visit" });
    expect((await as(admin).post(`/api/change-requests/${ask.body.request.id}/approve`).send({})).status).toBe(200);
    const moved = await row(c.id);
    expect(moved).toMatchObject({ order_id: a.order.id, status: "PENDING" });
    expect((await approve(accounts, { id: c.id, updated_at: moved.updated_at.toISOString() })).status).toBe(200);
    expect((await figures(a.order.id)).payments).toHaveLength(1);
    expect((await figures(b.order.id)).payments).toEqual([]);
  });

  it("counts its photo as in use when a year is archived", async () => {
    const { order } = await makeOrder(csm, { installed: true });
    const c = (await claim(csm, order.id, 100)).body;
    const { photo_key } = await row(c.id);
    expect(photo_key).toBeTruthy();
    expect([...(await prisma.$transaction((tx) => keysInUse(tx as any, [photo_key!])))]).toEqual([photo_key]);
  });
});
