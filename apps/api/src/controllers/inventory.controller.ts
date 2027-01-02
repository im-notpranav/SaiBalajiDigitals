import type { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import {
  dayOf, giveOut, orderFor, quantity, seesStockCost, setCount, stockBy, storeOf, takeBack, takeIn,
} from "../services/inventory";
import { notifyRole } from "../services/notifications.service";
import { acrossBranches } from "../utils/branch-scope";
import { searchGeneralOrders } from "../utils/general-expenses";
import { prisma } from "../utils/prisma";
import { round2, todayIst } from "../utils/report-range";
import { holdsRole } from "../utils/roles";
import { fail, HttpError, idOf, read, setActor } from "./accounts.controller";

/**
 * The stock of the office (owner, 2027-01-02; docs/planning/JAN2_CHANGES.md part C): what is there,
 * what comes in, and what is given to an order. The Inventory Executive keeps it; the Admin, Cost
 * Control and the Accountant look at it. What an item costs is sent to the Admin alone, so every
 * reply that could hold it goes through `seesStockCost`.
 */

const STORE_ROLES = ["PASTER", "HELPER"] as const;
const UNITS = ["PIECE", "METER", "SFT"] as const;

const dayText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the date.").refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), "Pick the date.");
const upToTwo = (v: number) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
const amountOf = (what: string) =>
  z.number({ required_error: `Enter the ${what}.`, invalid_type_error: `Enter the ${what}.` }).positive(`The ${what} must be more than 0.`).max(9_999_999, `The ${what} is too large.`).refine(upToTwo, `The ${what} can have at most 2 decimal places.`);
export const stockLine = z.object({ item_id: z.number({ required_error: "Pick the item.", invalid_type_error: "Pick the item." }).int().positive("Pick the item."), qty: amountOf("quantity"), size: amountOf("size").default(1) });
const stockLines = z.array(stockLine, { required_error: "Add an item." }).min(1, "Add an item.").max(100, "Enter at most 100 items at a time.");
const note = (max = 300) => z.string().trim().max(max, `Use at most ${max} letters.`).nullish().transform((v) => v || null);
const branchId = z.number().int().positive().nullish();

const DECIMAL = (v: Prisma.Decimal | null) => (v === null ? null : Number(v));

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

/** GET /api/inventory/items: every item with what is in stock, by branch when there are several. */
export const listItems = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const [items, stock, branches] = await Promise.all([
      prisma.stockItem.findMany({ orderBy: [{ is_active: "desc" }, { name: "asc" }], include: { _count: { select: { moves: true, lines: true } } } }),
      stockBy(prisma),
      prisma.branch.findMany({ where: { is_active: true }, select: { id: true, name: true, code: true }, orderBy: { id: "asc" } }),
    ]);
    const cost = seesStockCost(user);
    return res.json({
      items: items.map((i) => {
        const at = stock.get(i.id) ?? new Map<number, number>();
        const in_stock = round2([...at.values()].reduce((s, n) => s + n, 0));
        const low_at = DECIMAL(i.low_at);
        return {
          id: i.id, name: i.name, unit: i.unit, low_at, is_active: i.is_active, in_stock,
          low: i.is_active && low_at !== null && in_stock <= low_at,
          by_branch: [...at].map(([branch_id, qty]) => ({ branch_id, qty })).filter((b) => b.qty !== 0),
          // The unit means something else once material was counted in it.
          unit_fixed: i._count.moves + i._count.lines > 0,
          ...(cost ? { cost_rate: DECIMAL(i.cost_rate) } : {}),
        };
      }),
      // Someone of one branch has one store, so nothing to pick.
      branches: user.branch_id === null && branches.length > 1 ? branches : [],
      can_edit: mayKeep(user),
      sees_cost: cost,
    });
  } catch (err) {
    return fail(res, err, "listItems");
  }
};
const mayKeep = (user: { role: string; view_only?: boolean }) => (user.role === "INVENTORY_EXECUTIVE" || user.role === "ADMIN") && !user.view_only;

const itemBody = z.object({
  name: z.string({ required_error: "Enter the name of the item." }).trim().min(2, "Enter the name of the item.").max(120, "Use at most 120 letters.").transform((v) => v.replace(/\s+/g, " ")),
  unit: z.enum(UNITS, { errorMap: () => ({ message: "Pick piece, metre or square foot." }) }),
  low_at: z.number().min(0, "Low stock cannot be below 0.").max(9_999_999).refine(upToTwo, "Use at most 2 decimal places.").nullish(),
  is_active: z.boolean().optional(),
  cost_rate: z.number().min(0, "The cost cannot be below 0.").max(9_999_999, "The cost is too large.").refine(upToTwo, "Use at most 2 decimal places.").nullish(),
});

/** Names differ by more than their capitals. */
async function checkName(tx: Prisma.TransactionClient, name: string, except?: number) {
  const same = await tx.stockItem.findFirst({ where: { name: { equals: name.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" }, ...(except ? { id: { not: except } } : {}) }, select: { name: true, is_active: true } });
  if (same) throw new HttpError(409, `${same.name} is already in the list${same.is_active ? "" : ", among the items no longer used"}.`);
}
/** Only the Admin sends one: anyone else's would be a guess at what they may not see. */
function costIn(req: Request, cost: number | null | undefined) {
  if (cost !== undefined && !seesStockCost(req.user!)) throw new HttpError(403, "Only the Admin sets what an item costs.");
}

const newItemBody = itemBody.extend({
  /** What is on the shelf already: counted in the same step, so an item is never saved without it. */
  opening: z.object({ counted: z.number().min(0, "The opening stock cannot be below 0.").max(9_999_999, "The opening stock is too large.").refine(upToTwo, "Use at most 2 decimal places."), branch_id: branchId }).nullish(),
});

/** POST /api/inventory/items */
export const addItem = async (req: Request, res: Response) => {
  try {
    const b = read(newItemBody, req.body);
    costIn(req, b.cost_rate);
    const counted = b.opening?.counted ?? 0;
    const branch = counted ? await storeOf(req.user!, b.opening!.branch_id) : 0;
    const item = await prisma.$transaction(async (tx) => {
      await setActor(tx, req.user!.id);
      await checkName(tx, b.name);
      const made = await tx.stockItem.create({ data: { name: b.name, unit: b.unit, low_at: b.low_at ?? null, ...(b.cost_rate !== undefined ? { cost_rate: b.cost_rate } : {}) }, select: { id: true, name: true } });
      if (counted) await setCount(tx, made.id, counted, { branch, day: dayOf(undefined, todayIst()), note: "Opening stock", userId: req.user!.id });
      return made;
    });
    return res.status(201).json(item);
  } catch (err) {
    return fail(res, err, "addItem");
  }
};

/** PUT /api/inventory/items/:id */
export const editItem = async (req: Request, res: Response) => {
  try {
    const id = idOf(req.params.id);
    const b = read(itemBody.partial(), req.body);
    costIn(req, b.cost_rate);
    await acrossBranches(() =>
      prisma.$transaction(async (tx) => {
        await setActor(tx, req.user!.id);
        await tx.$queryRaw`SELECT id FROM "StockItem" WHERE id = ${id} FOR UPDATE`;
        const was = await tx.stockItem.findUnique({ where: { id }, include: { _count: { select: { moves: true, lines: true } } } });
        if (!was) throw new HttpError(404, "Item not found.");
        if (b.name && b.name !== was.name) await checkName(tx, b.name, id);
        if (b.unit && b.unit !== was.unit && was._count.moves + was._count.lines > 0) throw new HttpError(409, `${was.name} already has entries counted in ${quantity(2, was.unit).replace(/^2 /, "")}. Add a new item for the other unit.`);
        if (b.is_active === false && was.is_active) {
          const left = [...((await stockBy(tx, { item_id: id })).get(id)?.values() ?? [])].find((n) => n !== 0);
          if (left) throw new HttpError(409, `${quantity(left, was.unit)} of ${was.name} ${left === 1 ? "is" : "are"} still in stock. Give it out or correct the count first.`);
        }
        await tx.stockItem.update({ where: { id }, data: { name: b.name, unit: b.unit, low_at: b.low_at, is_active: b.is_active, cost_rate: b.cost_rate } });
        // Material given out before anyone had set its cost gets this one; the rest keep the cost of their day.
        if (b.cost_rate != null && was.cost_rate === null) await tx.stockMove.updateMany({ where: { item_id: id, cost_rate: null }, data: { cost_rate: b.cost_rate } });
      }),
    );
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "editItem");
  }
};

// ---------------------------------------------------------------------------
// In, out, back and counted
// ---------------------------------------------------------------------------

const inBody = z.object({ day: dayText.optional(), branch_id: branchId, note: note(), lines: stockLines });

/** POST /api/inventory/in: material that came without a bill. */
export const addIn = async (req: Request, res: Response) => {
  try {
    const b = read(inBody, req.body);
    const branch = await storeOf(req.user!, b.branch_id);
    const day = dayOf(b.day, todayIst());
    await prisma.$transaction(async (tx) => {
      await setActor(tx, req.user!.id);
      await takeIn(tx, b.lines, { branch, day, note: b.note, userId: req.user!.id });
    });
    return res.status(201).json({ ok: true });
  } catch (err) {
    return fail(res, err, "addIn");
  }
};

const orderBody = inBody.extend({
  order_id: z.number({ required_error: "Pick the order.", invalid_type_error: "Pick the order." }).int().positive("Pick the order."),
  person_id: z.number().int().positive().nullish(),
  person_name: note(120),
});

/** Who takes or brings the material: someone of the company, or a name typed for anyone else. */
async function personOf(b: { person_id?: number | null; person_name: string | null }, needed: string | null) {
  if (b.person_id) {
    const u = await prisma.user.findFirst({ where: { id: b.person_id, is_active: true, deleted_at: null, role: { not: "CLIENT" } }, select: { id: true, name: true } });
    if (!u) throw new HttpError(400, "That person is no longer in the list. Pick again.");
    return { taken_by_id: u.id, taken_by_name: u.name };
  }
  if (!b.person_name && needed) throw new HttpError(400, needed);
  return { taken_by_id: null, taken_by_name: b.person_name };
}

/** POST /api/inventory/out: material given to an order, and to whoever goes there. */
export const addOut = async (req: Request, res: Response) => {
  try {
    const b = read(orderBody, req.body);
    const user = req.user!;
    const [branch, order, taken] = [await storeOf(user, b.branch_id), await orderFor(b.order_id, "give"), await personOf(b, "Pick who takes the material.")];
    const day = dayOf(b.day, todayIst());
    const low = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      const gone = await giveOut(tx, order.id, b.lines, { branch, day, note: b.note, userId: user.id, taken });
      // What this took to its low mark, not what was there already.
      return gone.filter((g) => g.item.low_at !== null && g.after <= Number(g.item.low_at) && g.before > Number(g.item.low_at)).map((g) => `${g.item.name}: ${quantity(g.after, g.item.unit)} left`);
    });
    if (low.length) await notifyRole("INVENTORY_EXECUTIVE", "Stock is low", low.join(", "), "warning", null, "stock", branch).catch((err) => console.error("[notify] stock:", err));
    return res.status(201).json({ ok: true, low });
  } catch (err) {
    return fail(res, err, "addOut");
  }
};

/** POST /api/inventory/return: unused material brought back from an order. */
export const addReturn = async (req: Request, res: Response) => {
  try {
    const b = read(orderBody, req.body);
    const user = req.user!;
    const [branch, order, taken] = [await storeOf(user, b.branch_id), await orderFor(b.order_id, "return"), await personOf(b, null)];
    const day = dayOf(b.day, todayIst());
    // What was given is counted over every store: another branch may have given it.
    await acrossBranches(() =>
      prisma.$transaction(async (tx) => {
        await setActor(tx, user.id);
        await takeBack(tx, order.id, b.lines, { branch, day, note: b.note, userId: user.id, taken });
      }),
    );
    return res.status(201).json({ ok: true });
  } catch (err) {
    return fail(res, err, "addReturn");
  }
};

const countBody = z.object({
  item_id: z.number().int().positive("Pick the item."),
  branch_id: branchId,
  counted: z.number({ required_error: "Enter what you counted.", invalid_type_error: "Enter what you counted." }).min(0, "The count cannot be below 0.").max(9_999_999, "The count is too large.").refine(upToTwo, "Use at most 2 decimal places."),
  reason: z.string({ required_error: "Write why the count is corrected." }).trim().min(3, "Write why the count is corrected.").max(300, "Use at most 300 letters."),
});

/** POST /api/inventory/count: what was counted on the shelf, which the opening stock is as well. */
export const addCount = async (req: Request, res: Response) => {
  try {
    const b = read(countBody, req.body);
    const user = req.user!;
    const branch = await storeOf(user, b.branch_id);
    const done = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      return setCount(tx, b.item_id, b.counted, { branch, day: dayOf(undefined, todayIst()), note: b.reason, userId: user.id });
    });
    return res.status(201).json(done);
  } catch (err) {
    return fail(res, err, "addCount");
  }
};

// ---------------------------------------------------------------------------
// The stock book
// ---------------------------------------------------------------------------

const PAGE = 50;
const movesQuery = z.object({
  item_id: z.coerce.number().int().positive().optional(),
  order_id: z.coerce.number().int().positive().optional(),
  kind: z.enum(["IN", "OUT", "RETURN", "ADJUST"]).optional(),
  from: dayText.optional(),
  to: dayText.optional(),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

/** GET /api/inventory/moves: every movement, the latest first. */
export const listMoves = async (req: Request, res: Response) => {
  try {
    const f = read(movesQuery, req.query);
    const like = { contains: f.q, mode: "insensitive" as const };
    const where: Prisma.StockMoveWhereInput = {
      item_id: f.item_id, order_id: f.order_id, kind: f.kind,
      ...(f.from || f.to ? { day: { ...(f.from ? { gte: new Date(`${f.from}T00:00:00Z`) } : {}), ...(f.to ? { lte: new Date(`${f.to}T00:00:00Z`) } : {}) } } : {}),
      ...(f.q ? { OR: [{ item: { name: like } }, { taken_by_name: like }, { note: like }, { order: { is: { OR: [{ order_no: like }, { client_name: like }] } } }, { purchaseLine: { is: { purchase: { bill_no: like } } } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      prisma.stockMove.findMany({
        where, orderBy: [{ day: "desc" }, { id: "desc" }], skip: (f.page - 1) * PAGE, take: PAGE,
        select: {
          id: true, kind: true, day: true, qty: true, size: true, total: true, taken_by_name: true, note: true, cost_rate: true,
          item: { select: { id: true, name: true, unit: true } }, order: { select: { id: true, order_no: true, client_name: true, is_general: true } },
          branch: { select: { name: true } }, creator: { select: { name: true } },
          purchaseLine: { select: { purchase: { select: { id: true, bill_no: true, supplier: { select: { name: true } } } } } },
        },
      }),
      prisma.stockMove.count({ where }),
    ]);
    const cost = seesStockCost(req.user!);
    return res.json({
      rows: rows.map(({ purchaseLine, cost_rate, branch, creator, ...m }) => ({
        ...m, day: m.day.toISOString().slice(0, 10), qty: Number(m.qty), size: Number(m.size), total: Number(m.total), branch: branch?.name ?? null, by: creator?.name ?? null,
        bill: purchaseLine ? { id: purchaseLine.purchase.id, bill_no: purchaseLine.purchase.bill_no, supplier: purchaseLine.purchase.supplier.name } : null,
        ...(cost ? { cost_rate: DECIMAL(cost_rate) } : {}),
      })),
      total, page: f.page, pages: Math.max(1, Math.ceil(total / PAGE)),
    });
  } catch (err) {
    return fail(res, err, "listMoves");
  }
};

/** Orders with material still out, over every store. A cancelled order is among them: what it was given comes back. */
async function materialOut(like: Prisma.StringFilter | null): Promise<number[]> {
  const sums = await acrossBranches(async () =>
    prisma.stockMove.groupBy({ by: ["order_id", "item_id", "kind"], where: { kind: { in: ["OUT", "RETURN"] }, order: { is: { merged_into_id: null, ...(like ? { OR: [{ order_no: like }, { client_name: like }] } : {}) } } }, _sum: { total: true } }),
  );
  const left = new Map<string, number>();
  for (const s of sums) left.set(`${s.order_id} ${s.item_id}`, round2((left.get(`${s.order_id} ${s.item_id}`) ?? 0) + (s.kind === "OUT" ? 1 : -1) * Number(s._sum.total ?? 0)));
  return [...new Set([...left].filter(([, n]) => n > 0).map(([k]) => Number(k.split(" ")[0])))];
}

/** GET /api/inventory/orders?q=&back=1: an order to give material to or to put a bill on, or with `back` one that has material to bring back. No figures of money. */
export const findOrders = async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q ?? "").trim().slice(0, 80);
    const like = { contains: q, mode: "insensitive" as const };
    if (req.query.back === "1") {
      const out = await prisma.order.findMany({
        where: { id: { in: await materialOut(q ? like : null) } },
        select: { id: true, order_no: true, client_name: true, is_general: true, cancelled_at: true },
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        take: 20,
      });
      return res.json({ orders: out.map(({ cancelled_at, ...o }) => ({ ...o, cancelled: cancelled_at !== null })) });
    }
    const [general, orders] = await Promise.all([
      q ? searchGeneralOrders(q) : [],
      prisma.order.findMany({
        where: { merged_into_id: null, cancelled_at: null, is_general: false, ...(q ? { OR: [{ order_no: like }, { client_name: like }] } : {}) },
        select: { id: true, order_no: true, client_name: true },
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        take: 20,
      }),
    ]);
    return res.json({
      orders: [...general.map(({ id, order_no, client_name }) => ({ id, order_no, client_name, is_general: true })), ...orders.map((o) => ({ ...o, is_general: false }))],
    });
  } catch (err) {
    return fail(res, err, "inventory orders");
  }
};

/**
 * GET /api/inventory/going-out?date=: who may be given material. Pasters and helpers with work that
 * day come first, each with the order they go to; everyone else of the company after them. Names and
 * order numbers only: the one who keeps the stock sees no money of an order.
 */
export const goingOut = async (req: Request, res: Response) => {
  try {
    const date = dayText.safeParse(req.query.date).success ? String(req.query.date) : todayIst();
    const day = new Date(`${date}T00:00:00Z`);
    const [people, jobs] = await Promise.all([
      prisma.user.findMany({ where: { is_active: true, deleted_at: null, role: { not: "CLIENT" } }, select: { id: true, name: true, role: true, extra_roles: true }, orderBy: { name: "asc" } }),
      prisma.workJob.findMany({
        where: { status: { not: "CANCELLED" }, start_date: { lte: day }, end_date: { gte: day } },
        select: {
          custom_name: true, area: { select: { name: true } }, order: { select: { id: true, order_no: true, client_name: true, is_general: true } },
          members: { select: { user_id: true, slot_role: true } },
        },
        orderBy: { id: "asc" },
      }),
    ]);
    const work = new Map<number, { order: (typeof jobs)[number]["order"]; label: string }[]>();
    for (const j of jobs) for (const id of new Set(j.members.map((m) => m.user_id))) work.set(id, [...(work.get(id) ?? []), { order: j.order, label: [j.custom_name ?? j.order?.client_name, j.area?.name].filter(Boolean).join(", ") }]);
    const field = (u: (typeof people)[number]) => STORE_ROLES.some((r) => holdsRole(u, r));
    const rank = (u: (typeof people)[number]) => (work.has(u.id) ? (field(u) ? 0 : 1) : field(u) ? 2 : 3);
    return res.json({
      date,
      people: [...people].sort((a, b) => rank(a) - rank(b)).map((u) => ({ id: u.id, name: u.name, role: u.role, today: work.get(u.id) ?? [] })),
    });
  } catch (err) {
    return fail(res, err, "goingOut");
  }
};

/** GET /api/inventory/orders/:id/material: what was given to an order, what came back and what it still has. */
export const orderMaterial = async (req: Request, res: Response) => {
  try {
    const id = idOf(req.params.id);
    const order = await prisma.order.findUnique({ where: { id }, select: { id: true, order_no: true, client_name: true, is_general: true } });
    if (!order) throw new HttpError(404, "Order not found.");
    const moves = await acrossBranches(() =>
      prisma.stockMove.findMany({
        where: { order_id: id, kind: { in: ["OUT", "RETURN"] } }, orderBy: [{ day: "asc" }, { id: "asc" }],
        select: { id: true, kind: true, day: true, total: true, cost_rate: true, taken_by_name: true, note: true, item: { select: { id: true, name: true, unit: true } }, creator: { select: { name: true } } },
      }),
    );
    const cost = seesStockCost(req.user!);
    const items = new Map<number, { item_id: number; name: string; unit: string; given: number; returned: number; left: number; amount?: number | null }>();
    for (const m of moves) {
      const i = items.get(m.item.id) ?? { item_id: m.item.id, name: m.item.name, unit: m.item.unit, given: 0, returned: 0, left: 0, ...(cost ? { amount: 0 } : {}) };
      const n = Number(m.total);
      if (m.kind === "OUT") i.given = round2(i.given + n);
      else i.returned = round2(i.returned + n);
      i.left = round2(i.given - i.returned);
      // One given before its cost was known makes the whole unknown.
      if (cost) i.amount = i.amount == null || m.cost_rate === null ? null : round2(i.amount + (m.kind === "OUT" ? n : -n) * Number(m.cost_rate));
      items.set(m.item.id, i);
    }
    return res.json({
      order,
      items: [...items.values()].sort((a, b) => a.name.localeCompare(b.name)),
      moves: moves.reverse().map((m) => ({ id: m.id, kind: m.kind, day: m.day.toISOString().slice(0, 10), item: m.item.name, unit: m.item.unit, total: Number(m.total), person: m.taken_by_name, note: m.note, by: m.creator?.name ?? null })),
      sees_cost: cost,
    });
  } catch (err) {
    return fail(res, err, "orderMaterial");
  }
};
