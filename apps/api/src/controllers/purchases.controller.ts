import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { dayOf, lineTotal, lockItems, orderFor, stockOfBill, storeOf } from "../services/inventory";
import { likelyPayers, linkTo, maybeTwice, payerOf, PAYER_SELECT, PETTY_MODE, REQUEST_MODE, type Payer } from "../services/bill-payments";
import { purchaseWorkbook } from "../services/purchase-xlsx";
import { checkPaper, opensInBrowser, paperName, PAPERS_PER_BOX } from "../utils/bill-files";
import { acrossBranches } from "../utils/branch-scope";
import { defaultBranchId } from "../utils/branches";
import { fyRangeQuery } from "../utils/fy";
import { objectStore } from "../utils/object-store";
import { contentDisposition } from "../utils/payment-files";
import { prisma } from "../utils/prisma";
import { parseRange, RangeError400, round2, todayIst } from "../utils/report-range";
import { fail as failed, HttpError, idOf, money, read, setActor } from "./accounts.controller";
import { stockLine } from "./inventory.controller";

/**
 * The purchase register (owner, 2027-01-02; docs/planning/JAN2_CHANGES.md part C). A bill on a real
 * order is that order's expense at once and its material never enters the stock. A bill on a
 * general number, or on no order, puts its material in stock, and it costs an order only when it is
 * given to one.
 */

const fail = (res: Response, err: unknown, what: string) => (err instanceof RangeError400 ? res.status(400).json({ message: err.message }) : failed(res, err, what));
type Tx = Prisma.TransactionClient;

/** How a bill was paid. The last two are books of their own, so the bill keeps which entry it was (services/bill-payments.ts). */
export const PAID_MODES = ["Cash", "UPI", "Bank Transfer", "Cheque", "Card", PETTY_MODE, REQUEST_MODE] as const;

const dayText = z.string({ required_error: "Pick the date.", invalid_type_error: "Pick the date." }).regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the date.").refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), "Pick the date.");
const text = (max: number) => z.string().trim().max(max, `Use at most ${max} letters.`).nullish().transform((v) => v || null);
const oneLine = (v: string) => v.replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------

const supplierBody = z.object({
  name: z.string({ required_error: "Enter the supplier's name." }).trim().min(2, "Enter the supplier's name.").max(160, "Use at most 160 letters.").transform(oneLine),
  phone: text(40),
  gstin: text(20).transform((v) => v?.toUpperCase() ?? null),
  is_active: z.boolean().optional(),
});
const sameName = (name: string) => ({ equals: name.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const });

async function checkSupplier(tx: Tx, name: string, except?: number) {
  const same = await tx.supplier.findFirst({ where: { name: sameName(name), ...(except ? { id: { not: except } } : {}) }, select: { name: true } });
  if (same) throw new HttpError(409, `${same.name} is already in the list of suppliers.`);
}

/** GET /api/inventory/suppliers */
export const listSuppliers = async (_req: Request, res: Response) => {
  try {
    return res.json({ suppliers: await prisma.supplier.findMany({ orderBy: [{ is_active: "desc" }, { name: "asc" }], select: { id: true, name: true, phone: true, gstin: true, is_active: true } }) });
  } catch (err) {
    return fail(res, err, "listSuppliers");
  }
};

/** POST /api/inventory/suppliers */
export const addSupplier = async (req: Request, res: Response) => {
  try {
    const b = read(supplierBody, req.body);
    const made = await prisma.$transaction(async (tx) => {
      await setActor(tx, req.user!.id);
      await checkSupplier(tx, b.name);
      return tx.supplier.create({ data: b, select: { id: true, name: true } });
    });
    return res.status(201).json(made);
  } catch (err) {
    return fail(res, err, "addSupplier");
  }
};

/** PUT /api/inventory/suppliers/:id */
export const editSupplier = async (req: Request, res: Response) => {
  try {
    const id = idOf(req.params.id);
    const b = read(supplierBody, req.body);
    await prisma.$transaction(async (tx) => {
      await setActor(tx, req.user!.id);
      if (!(await tx.supplier.count({ where: { id } }))) throw new HttpError(404, "Supplier not found.");
      await checkSupplier(tx, b.name, id);
      await tx.supplier.update({ where: { id }, data: b });
    });
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "editSupplier");
  }
};

/** GET /api/inventory/purchases/options: who may have bought or paid, and how. */
export const purchaseOptions = async (_req: Request, res: Response) => {
  try {
    const people = await prisma.user.findMany({ where: { is_active: true, deleted_at: null, role: { not: "CLIENT" } }, select: { id: true, name: true, role: true }, orderBy: { name: "asc" } });
    // The register's own word for who bought is "Admin", so they come first.
    return res.json({ people: [...people.filter((p) => p.role === "ADMIN"), ...people.filter((p) => p.role !== "ADMIN")], modes: PAID_MODES });
  } catch (err) {
    return fail(res, err, "purchaseOptions");
  }
};

// ---------------------------------------------------------------------------
// The register
// ---------------------------------------------------------------------------

const BILL_SELECT = {
  id: true, bill_date: true, bill_no: true, inward_no: true, amount: true, remarks: true, gst2b_ok: true, branch_id: true,
  paid_on: true, paid_mode: true, paid_ref: true, paid_by_id: true, paid_by_name: true, bought_by_id: true, bought_by_name: true,
  supplier: { select: { id: true, name: true } },
  order: { select: { id: true, order_no: true, client_name: true, is_general: true } },
  branch: { select: { name: true } },
  creator: { select: { name: true } },
  lines: { select: { id: true, item_id: true, qty: true, size: true, total: true, item: { select: { name: true, unit: true } } }, orderBy: { id: "asc" } },
  files: { select: { id: true, file_name: true, mime: true, size_bytes: true }, orderBy: { id: "asc" } },
  ...PAYER_SELECT,
} satisfies Prisma.PurchaseBillSelect;
type Bill = Prisma.PurchaseBillGetPayload<{ select: typeof BILL_SELECT }>;

const day = (d: Date | null) => d && d.toISOString().slice(0, 10);
const ofOffice = (b: Bill) => !b.order || b.order.is_general;
const shown = (b: Bill, repeated: boolean, twice: Payer | undefined) => ({
  ...b,
  pettyEntry: undefined, paymentRequest: undefined,
  /** The petty cash entry or payment request that paid it. */
  paid_from: payerOf(b),
  /** A payment of the same amount that may be this same purchase, and is not linked to it. */
  maybe_twice: twice ?? null,
  branch: b.branch?.name ?? null, creator: undefined, entered_by: b.creator?.name ?? null,
  bill_date: day(b.bill_date)!, paid_on: day(b.paid_on), amount: Number(b.amount),
  lines: b.lines.map((l) => ({ id: l.id, item_id: l.item_id, name: l.item.name, unit: l.item.unit, qty: Number(l.qty), size: Number(l.size), total: Number(l.total) })),
  /** Its material went into stock, and not straight to the order. */
  to_stock: b.lines.length > 0 && ofOffice(b),
  /** The same supplier and bill number stand on another row too: marked red, not refused. */
  repeated,
});
export type ShownBill = ReturnType<typeof shown>;
const twiceOf = (bills: Bill[]) => maybeTwice(bills.map((b) => ({ id: b.id, amount: Number(b.amount), order_id: b.order?.id ?? null, office: ofOffice(b), branch_id: b.branch_id, day: day(b.bill_date)!, linked: !!(b.pettyEntry ?? b.paymentRequest) })));

const numberKey = (supplier: number, no: string) => `${supplier} ${no.replace(/\s+/g, "").toLowerCase()}`;
/** Supplier and bill number pairs entered more than once, over every year and branch. */
async function repeatedBills(suppliers: number[]): Promise<Set<string>> {
  const rows = await acrossBranches(() => prisma.purchaseBill.findMany({ where: { supplier_id: { in: suppliers } }, select: { supplier_id: true, bill_no: true } }));
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const r of rows) {
    const k = numberKey(r.supplier_id, r.bill_no);
    if (seen.has(k)) twice.add(k);
    seen.add(k);
  }
  return twice;
}

const listQuery = z.object({
  supplier_id: z.coerce.number().int().positive().optional(),
  order_id: z.coerce.number().int().positive().optional(),
  paid: z.enum(["paid", "unpaid"]).optional(),
  q: z.string().trim().max(80).optional(),
});

async function registerOf(req: Request) {
  const f = read(listQuery, req.query);
  const r = parseRange(fyRangeQuery(req.query, req.fy));
  const like = { contains: f.q, mode: "insensitive" as const };
  const rows = await prisma.purchaseBill.findMany({
    where: {
      bill_date: { gte: r.dateFrom, lte: r.dateTo }, supplier_id: f.supplier_id, order_id: f.order_id,
      ...(f.paid ? { paid_on: f.paid === "paid" ? { not: null } : null } : {}),
      ...(f.q ? { OR: [{ bill_no: like }, { inward_no: like }, { remarks: like }, { bought_by_name: like }, { paid_by_name: like }, { supplier: { is: { name: like } } }, { order: { is: { OR: [{ order_no: like }, { client_name: like }] } } }, { lines: { some: { item: { is: { name: like } } } } }] } : {}),
    },
    select: BILL_SELECT,
    orderBy: [{ bill_date: "asc" }, { id: "asc" }],
  });
  const [again, twice] = await Promise.all([repeatedBills([...new Set(rows.map((b) => b.supplier.id))]), twiceOf(rows)]);
  const bills = rows.map((b) => shown(b, again.has(numberKey(b.supplier.id, b.bill_no)), twice.get(b.id)));
  const sum = (of: ShownBill[]) => round2(of.reduce((s, b) => s + b.amount, 0));
  const unpaid = bills.filter((b) => !b.paid_on);
  return { from: r.from, to: r.to, bills, totals: { count: bills.length, amount: sum(bills), paid: sum(bills.filter((b) => b.paid_on)), unpaid: sum(unpaid), unpaid_count: unpaid.length } };
}

/** GET /api/inventory/purchases?from=&to=&supplier_id=&paid=&q= */
export const listPurchases = async (req: Request, res: Response) => {
  try {
    return res.json(await registerOf(req));
  } catch (err) {
    return fail(res, err, "listPurchases");
  }
};

/** GET /api/inventory/purchases/export: the same rows in the owner's own format. */
export const exportPurchases = async (req: Request, res: Response) => {
  try {
    const { bills, from, to } = await registerOf(req);
    const file = await purchaseWorkbook(bills, from, to);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", contentDisposition(`Purchase File ${from} to ${to}.xlsx`, true));
    return res.status(200).end(file);
  } catch (err) {
    return fail(res, err, "exportPurchases");
  }
};

async function oneBill(id: number) {
  const b = await prisma.purchaseBill.findUnique({ where: { id }, select: BILL_SELECT });
  if (!b) throw new HttpError(404, "Purchase bill not found.");
  const [again, twice] = await Promise.all([repeatedBills([b.supplier.id]), twiceOf([b])]);
  return shown(b, again.has(numberKey(b.supplier.id, b.bill_no)), twice.get(id));
}

const payersQuery = z.object({
  bill_id: z.coerce.number().int().positive().optional(),
  order_id: z.coerce.number().int().positive().optional(),
  branch_id: z.coerce.number().int().positive().optional(),
  paid_by_id: z.coerce.number().int().positive().optional(),
  amount: z.coerce.number().positive("Enter the amount first."),
  day: dayText,
});

/** GET /api/inventory/purchases/payments: the petty cash entries and payment requests that may have paid a bill. */
export const purchasePayments = async (req: Request, res: Response) => {
  try {
    const { bill_id, ...q } = read(payersQuery, req.query);
    return res.json({ payments: await likelyPayers({ ...q, order_id: q.order_id ?? null, branch_id: q.branch_id ?? req.user!.branch_id, id: bill_id }) });
  } catch (err) {
    return fail(res, err, "purchasePayments");
  }
};

/** GET /api/inventory/purchases/:id */
export const getPurchase = async (req: Request, res: Response) => {
  try {
    return res.json(await oneBill(idOf(req.params.id)));
  } catch (err) {
    return fail(res, err, "getPurchase");
  }
};

const payBody = z.object({
  paid_on: dayText,
  paid_mode: z.enum(PAID_MODES, { errorMap: () => ({ message: "Pick how it was paid." }) }),
  paid_ref: text(120),
  paid_by_id: z.number().int().positive().nullish(),
  paid_by_name: text(120),
  petty_entry_id: z.number().int().positive().nullish(),
  payment_request_id: z.number().int().positive().nullish(),
});
const billBody = z.object({
  bill_date: dayText,
  supplier_id: z.number().int().positive().nullish(),
  /** One not in the list yet: added with the bill. */
  supplier_name: text(160),
  bill_no: z.string({ required_error: "Enter the bill number." }).trim().min(1, "Enter the bill number.").max(60, "Use at most 60 letters.").transform(oneLine),
  inward_no: text(60),
  order_id: z.number().int().positive().nullish(),
  branch_id: z.number().int().positive().nullish(),
  amount: money,
  bought_by_id: z.number().int().positive().nullish(),
  bought_by_name: text(120),
  gst2b_ok: z.boolean().default(false),
  remarks: text(500),
  lines: z.array(stockLine).max(100, "Enter at most 100 items on a bill.").default([]),
  /** Only when the bill is entered as paid; later it has its own button. */
  paid: payBody.nullish(),
});

/** A person picked from the list, or the name typed for someone who has no account. */
async function named(id: number | null | undefined, name: string | null) {
  if (!id) return { id: null, name };
  const u = await prisma.user.findFirst({ where: { id, role: { not: "CLIENT" } }, select: { id: true, name: true } });
  if (!u) throw new HttpError(400, "That person is no longer in the list. Pick again.");
  return u;
}

async function paymentOf(p: z.infer<typeof payBody>) {
  const by = await named(p.paid_by_id, p.paid_by_name);
  if (!by.name) throw new HttpError(400, "Pick who paid.");
  return { paid_on: dayOf(p.paid_on, todayIst()), paid_mode: p.paid_mode, paid_ref: p.paid_ref, paid_by_id: by.id, paid_by_name: by.name };
}

/** What a typed bill is saved as: its order, and the branch that follows from it. */
async function billOf(req: Request, b: z.infer<typeof billBody>) {
  const user = req.user!;
  const order = b.order_id ? await orderFor(b.order_id, "bill") : null;
  // A bill of an order is of that order's branch, whoever enters it.
  const branch_id = order && !order.is_general ? (order.branch_id ?? (await defaultBranchId())) : await storeOf(user, b.branch_id);
  const bought = await named(b.bought_by_id, b.bought_by_name);
  return {
    to_stock: !order || order.is_general,
    data: { bill_date: dayOf(b.bill_date, todayIst()), bill_no: b.bill_no, inward_no: b.inward_no, order_id: order?.id ?? null, branch_id, amount: b.amount, bought_by_id: bought.id, bought_by_name: bought.name, gst2b_ok: b.gst2b_ok, remarks: b.remarks },
  };
}

async function supplierOf(tx: Tx, b: z.infer<typeof billBody>): Promise<number> {
  if (b.supplier_id) {
    if (!(await tx.supplier.count({ where: { id: b.supplier_id } }))) throw new HttpError(400, "That supplier is no longer in the list. Pick again.");
    return b.supplier_id;
  }
  const name = b.supplier_name && oneLine(b.supplier_name);
  if (!name || name.length < 2) throw new HttpError(400, "Pick the supplier.");
  return ((await tx.supplier.findFirst({ where: { name: sameName(name) }, select: { id: true } })) ?? (await tx.supplier.create({ data: { name }, select: { id: true } }))).id;
}

async function writeLines(tx: Tx, purchase_id: number, lines: z.infer<typeof stockLine>[]) {
  if (!lines.length) return;
  const items = await lockItems(tx, lines.map((l) => l.item_id));
  await tx.purchaseLine.createMany({ data: lines.map((l) => ({ ...lineTotal(l, items), purchase_id })) });
}

/** POST /api/inventory/purchases */
export const addPurchase = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const b = read(billBody, req.body);
    const [{ data, to_stock }, paid] = [await billOf(req, b), b.paid ? await paymentOf(b.paid) : {}];
    const id = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      const link = b.paid ? await linkTo(tx, b.paid) : {};
      const bill = await tx.purchaseBill.create({ data: { ...data, ...paid, ...link, supplier_id: await supplierOf(tx, b), created_by: user.id }, select: { id: true } });
      await writeLines(tx, bill.id, b.lines);
      await stockOfBill(tx, { id: bill.id, branch_id: data.branch_id, bill_date: data.bill_date, to_stock }, [], user.id);
      return bill.id;
    });
    return res.status(201).json(await oneBill(id));
  } catch (err) {
    return fail(res, err, "addPurchase");
  }
};

/** The bill is always held before its items, or an edit and a delete at once would wait for each other. */
async function holdBill(tx: Tx, id: number) {
  const [held] = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM "PurchaseBill" WHERE id = ${id} FOR UPDATE`;
  if (!held) throw new HttpError(404, "Purchase bill not found.");
}
/** Takes the lines off a held bill, with the stock they had brought in. */
async function clearLines(tx: Tx, id: number) {
  const lines = await tx.purchaseLine.findMany({ where: { purchase_id: id }, select: { item_id: true, moves: { select: { item_id: true, branch_id: true } } } });
  // Held before their stock is taken away, so nobody gives it out in between.
  await lockItems(tx, lines.map((l) => l.item_id));
  await tx.purchaseLine.deleteMany({ where: { purchase_id: id } });
  return lines.flatMap((l) => l.moves);
}

/** PUT /api/inventory/purchases/:id: the stock follows the bill, unless it has gone out already. */
export const editPurchase = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const b = read(billBody.omit({ paid: true }), req.body);
    await oneBill(id);
    const { data, to_stock } = await billOf(req, b);
    await acrossBranches(() =>
      prisma.$transaction(async (tx) => {
        await setActor(tx, user.id);
        await holdBill(tx, id);
        // Every item of both, in one go and in order, so two bills never wait for each other.
        const old = await tx.purchaseLine.findMany({ where: { purchase_id: id }, select: { item_id: true } });
        await lockItems(tx, [...old, ...b.lines].map((l) => l.item_id));
        const before = await clearLines(tx, id);
        await tx.purchaseBill.update({ where: { id }, data: { ...data, supplier_id: await supplierOf(tx, b) } });
        await writeLines(tx, id, b.lines);
        await stockOfBill(tx, { id, branch_id: data.branch_id, bill_date: data.bill_date, to_stock }, before, user.id);
      }),
    );
    return res.json(await oneBill(id));
  } catch (err) {
    return fail(res, err, "editPurchase");
  }
};

/** DELETE /api/inventory/purchases/:id */
export const deletePurchase = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const bill = await oneBill(id);
    const keys = await acrossBranches(() =>
      prisma.$transaction(async (tx) => {
        await setActor(tx, user.id);
        await holdBill(tx, id);
        const before = await clearLines(tx, id);
        await stockOfBill(tx, { id, branch_id: bill.branch_id ?? 0, bill_date: new Date(bill.bill_date), to_stock: false }, before, user.id);
        const files = await tx.purchaseFile.findMany({ where: { purchase_id: id, storage_key: { not: null } }, select: { storage_key: true } });
        await tx.purchaseBill.delete({ where: { id } });
        return files.map((f) => f.storage_key!);
      }),
    );
    for (const k of keys) await objectStore?.remove(k).catch(() => {});
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "deletePurchase");
  }
};

/** PUT /api/inventory/purchases/:id/pay: paid, with when, how, the reference and by whom. */
export const payPurchase = async (req: Request, res: Response) => {
  try {
    const id = idOf(req.params.id);
    const b = read(payBody, req.body);
    const data = await paymentOf(b);
    await oneBill(id);
    await prisma.$transaction(async (tx) => {
      await setActor(tx, req.user!.id);
      // The payment is held before the bill, as when an entry is deleted and its bills lose their link.
      const link = await linkTo(tx, b, id);
      await holdBill(tx, id);
      await tx.purchaseBill.update({ where: { id }, data: { ...data, ...link } });
    });
    return res.json(await oneBill(id));
  } catch (err) {
    return fail(res, err, "payPurchase");
  }
};

/** DELETE /api/inventory/purchases/:id/pay: marked paid by mistake. */
export const unpayPurchase = async (req: Request, res: Response) => {
  try {
    const id = idOf(req.params.id);
    await change(req, id, { paid_on: null, paid_mode: null, paid_ref: null, paid_by_id: null, paid_by_name: null, petty_entry_id: null, payment_request_id: null });
    return res.json(await oneBill(id));
  } catch (err) {
    return fail(res, err, "unpayPurchase");
  }
};

/** PUT /api/inventory/purchases/:id/gst: seen in GSTR-2B, or not. */
export const gstPurchase = async (req: Request, res: Response) => {
  try {
    const id = idOf(req.params.id);
    await change(req, id, { gst2b_ok: read(z.object({ ok: z.boolean() }), req.body).ok });
    return res.json(await oneBill(id));
  } catch (err) {
    return fail(res, err, "gstPurchase");
  }
};

async function change(req: Request, id: number, data: Prisma.PurchaseBillUncheckedUpdateInput) {
  await oneBill(id);
  await prisma.$transaction(async (tx) => {
    await setActor(tx, req.user!.id);
    await tx.purchaseBill.update({ where: { id }, data });
  });
}

// ---------------------------------------------------------------------------
// The bill itself, as a photo or file
// ---------------------------------------------------------------------------

/** POST /api/inventory/purchases/:id/files?name=: one file, as the request body. */
export const addPurchaseFile = async (req: Request, res: Response) => {
  let stored: string | null = null;
  try {
    const { id } = await oneBill(idOf(req.params.id));
    const data = Buffer.isBuffer(req.body) ? req.body : null;
    if (!data?.length) throw new HttpError(400, "Choose a file to attach.");
    const checked = await checkPaper(data);
    if ("refused" in checked) throw new HttpError(415, checked.refused);
    const { mime } = checked;
    if (objectStore) {
      const key = `purchase-bills/${id}/${randomUUID()}`;
      await objectStore.put(key, data, mime);
      stored = key;
    }
    const file = await prisma.$transaction(async (tx) => {
      await setActor(tx, req.user!.id);
      // Held until this is saved, so two uploads at once cannot overfill it.
      await tx.$queryRaw`SELECT id FROM "PurchaseBill" WHERE id = ${id} FOR UPDATE`;
      if ((await tx.purchaseFile.count({ where: { purchase_id: id } })) >= PAPERS_PER_BOX) throw new HttpError(400, `This bill already has ${PAPERS_PER_BOX} files. Remove one first.`);
      return tx.purchaseFile.create({
        data: { purchase_id: id, file_name: paperName(req.query.name, mime), mime, size_bytes: data.length, uploaded_by: req.user!.id, ...(stored ? { storage: "r2", storage_key: stored } : { storage: "db", data }) },
        select: { id: true, file_name: true, mime: true, size_bytes: true },
      });
    });
    return res.status(201).json(file);
  } catch (err) {
    if (stored && objectStore) await objectStore.remove(stored).catch(() => {});
    return fail(res, err, "addPurchaseFile");
  }
};

/** GET /api/inventory/purchases/:id/files/:fileId?download=1: only photos and PDF ever open in the browser. */
export const getPurchaseFile = async (req: Request, res: Response) => {
  try {
    const file = await prisma.purchaseFile.findFirst({ where: { id: idOf(req.params.fileId), purchase_id: idOf(req.params.id) } });
    const data = file?.data ? Buffer.from(file.data) : file?.storage_key ? await objectStore?.get(file.storage_key) : null;
    if (!file || !data) throw new HttpError(404, "File not found");
    res.setHeader("Content-Type", file.mime);
    res.setHeader("Content-Length", String(data.length));
    res.setHeader("Content-Disposition", contentDisposition(file.file_name, req.query.download === "1" || !opensInBrowser(file.mime)));
    res.setHeader("Cache-Control", "private, max-age=300");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(200).end(data);
  } catch (err) {
    return fail(res, err, "getPurchaseFile");
  }
};

/** DELETE /api/inventory/purchases/:id/files/:fileId */
export const removePurchaseFile = async (req: Request, res: Response) => {
  try {
    const where = { id: idOf(req.params.fileId), purchase_id: idOf(req.params.id) };
    const key = await prisma.$transaction(async (tx) => {
      await setActor(tx, req.user!.id);
      const file = await tx.purchaseFile.findFirst({ where, select: { storage_key: true } });
      if (!file) throw new HttpError(404, "File not found");
      await tx.purchaseFile.deleteMany({ where });
      return file.storage_key;
    });
    if (key && objectStore) await objectStore.remove(key).catch(() => {});
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "removePurchaseFile");
  }
};
