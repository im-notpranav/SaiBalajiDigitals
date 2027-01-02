import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { Prisma, type PettyMode } from "@prisma/client";
import { z } from "zod";
import { pettyWorkbook } from "../services/petty-cash-xlsx";
import {
  balancesOf,
  bookOf,
  CATEGORIES,
  closedThrough,
  costOf,
  daysToClose,
  ENTRY_INCLUDE,
  type EntryRow,
  movesOf,
  purseOf,
  settling,
  shortageOf,
  sum,
} from "../services/petty-cash";
import { checkPaper, opensInBrowser, paperName, PAPERS_PER_BOX } from "../utils/bill-files";
import { acrossBranches } from "../utils/branch-scope";
import { defaultBranchId } from "../utils/branches";
import { searchGeneralOrders } from "../utils/general-expenses";
import { objectStore } from "../utils/object-store";
import { contentDisposition } from "../utils/payment-files";
import { prisma } from "../utils/prisma";
import { withRole } from "../utils/roles";
import { addDays, dayKey, daysBetween, parseDay, todayIST } from "../utils/work-allocation";
import { fail, HttpError, idOf, inr, money, read, setActor } from "./accounts.controller";

/**
 * Petty cash (owner, 2027-01-02; docs/planning/JAN2_CHANGES.md part B). Each Petty Cash Executive
 * keeps a box of their own and sees no other. The Admin, Cost Control and the Accountant look at
 * every box; of them only the Admin changes one, and only the Admin changes a day that is closed.
 * The sums are in services/petty-cash.ts.
 */

type Tx = Prisma.TransactionClient;
interface Box {
  id: number;
  name: string;
  branch_id: number | null;
}
const KEEPER = "PETTY_CASH_EXECUTIVE";
const dmy = (day: string) => day.split("-").reverse().join("-");
const isAdmin = (req: Request) => req.user!.role === "ADMIN" && !req.user!.view_only;
/** Whoever keeps a box now, or kept one before. */
const keepers = { OR: [withRole(KEEPER), { pettyMoves: { some: {} } }] } satisfies Prisma.UserWhereInput;

/** The box a request is about: one's own, or the one a viewer picked. */
async function boxOf(req: Request, id: number = Number(req.query.user_id)): Promise<Box> {
  const user = req.user!;
  const own = user.role === KEEPER;
  if (!own && (!Number.isSafeInteger(id) || id < 1)) throw new HttpError(400, "Pick whose petty cash to open.");
  const box = await prisma.user.findFirst({ where: { id: own ? user.id : id, ...(own ? {} : keepers) }, select: { id: true, name: true, branch_id: true } });
  // Someone held to a branch sees the boxes of that branch, not those kept for all of them.
  if (!box || (!own && user.branch_id !== null && box.branch_id !== user.branch_id)) throw new HttpError(404, "This petty cash box was not found.");
  return box;
}

// ---------------------------------------------------------------------------
// Every change
// ---------------------------------------------------------------------------

interface Change {
  /** What is being paid out, for plain words when the box does not hold it. */
  paying?: { amount: number; mode: PettyMode };
}

/**
 * One change to a box. It waits for any other change of the same box, so two taps cannot both spend
 * the same money, and is undone when it would leave a purse below nothing on any day.
 */
const change = <T>(req: Request, box: Box, run: (tx: Tx, through: string | null) => Promise<T>, { paying }: Change = {}): Promise<T> =>
  acrossBranches(() =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(7350::int, ${box.id}::int)`;
      await setActor(tx, req.user!.id);
      const through = await closedThrough(tx, box.id);
      const done = await run(tx, through);
      const moves = await movesOf(tx, box.id);
      const less = shortageOf(moves);
      if (less) {
        const what = less.purse === "cash" ? "cash" : "UPI and bank";
        const on = less.day === todayIST() ? "" : ` on ${dmy(less.day)}`;
        const had = paying && purseOf(paying.mode) === less.purse ? sum([paying.amount, -less.short]) : -1;
        throw new HttpError(
          409,
          had >= 0
            ? `The box has only ${inr(had)} in ${what}${on}, so ${inr(paying!.amount)} cannot be given. Enter the money received first, or give less.`
            : `This would leave the ${what} of the box ${inr(less.short)} short${on}.`,
        );
      }
      // The Admin corrected a closed day: what was expected on it, and after it, follows the books.
      // The audit log keeps the figures of before.
      if (through && isAdmin(req)) {
        for (const c of await tx.pettyDayClose.findMany({ where: { user_id: box.id } })) {
          const at = balancesOf(moves, dayKey(c.day));
          if (Number(c.cash_expected) !== at.cash || Number(c.bank_expected) !== at.bank)
            await tx.pettyDayClose.update({ where: { id: c.id }, data: { cash_expected: at.cash, bank_expected: at.bank } });
        }
      }
      return done;
    }),
  );

/** Refuses a change dated on a closed day, or before it, to everyone but the Admin. */
function openDay(req: Request, through: string | null, ...days: string[]) {
  if (isAdmin(req) || !through) return;
  const shut = days.find((d) => d <= through);
  if (shut) throw new HttpError(409, `${dmy(shut)} is closed. Only the Admin can change it now.`);
}

/** The same thing sent twice within seconds is a double tap, not a second payment. */
const TWICE_MS = 8_000;
async function once(tx: Tx, where: Prisma.PettyMoveWhereInput) {
  if (await tx.pettyMove.findFirst({ where: { ...where, created_at: { gte: new Date(Date.now() - TWICE_MS) } }, select: { id: true } }))
    throw new HttpError(409, "This was saved a moment ago. Look at the list before you enter it again.");
}

// ---------------------------------------------------------------------------
// What is sent in
// ---------------------------------------------------------------------------

const day = z
  .string({ required_error: "Pick the date.", invalid_type_error: "Pick the date." })
  .regex(/^20\d{2}-\d{2}-\d{2}$/, "Pick the date.")
  .refine((d) => !Number.isNaN(parseDay(d).getTime()) && dayKey(parseDay(d)) === d, "Pick the date.")
  .refine((d) => d <= todayIST(), "The date cannot be after today.");
const mode = z.enum(["CASH", "UPI", "BANK"], { errorMap: () => ({ message: "Pick cash, UPI or bank." }) });
const text = (max: number) => z.string().trim().max(max, `Use at most ${max} letters.`).nullish().transform((v) => v || null);
const ref = z.coerce.number().int().positive().nullish().transform((v) => v ?? null);
const name = z.string({ required_error: "Enter the person's name.", invalid_type_error: "Enter the person's name." }).trim().min(2, "Enter the person's name.").max(120, "Use at most 120 letters.");

const entryBody = z
  .object({
    day,
    person_name: name,
    person_user_id: ref,
    extra_people: z.coerce.number().int("Extra people is a whole number.").min(0, "Extra people cannot be below zero.").max(200, "Enter at most 200 extra people.").default(0),
    order_id: ref,
    category: z.enum(CATEGORIES, { errorMap: () => ({ message: "Pick what it is for." }) }),
    details: z.string().trim().max(500, "Use at most 500 letters.").default(""),
    amount: money,
    mode,
    reference: text(100),
    paid_by_id: ref,
    remarks: text(500),
    fully_spent: z.boolean().default(false),
  })
  .refine((e) => e.category !== "Other" || e.details, { message: "Write what it is for.", path: ["details"] });
const settleBody = z
  .object({
    /** What it cost in the end. Left out with `fully_spent`. */
    spent: z.coerce.number({ invalid_type_error: "Enter how much was spent." }).finite().min(0, "Enter how much was spent.").max(99_999_999).multipleOf(0.01, "Use at most two decimals.").optional(),
    fully_spent: z.boolean().default(false),
    day: day.optional(),
    mode: mode.default("CASH"),
    reference: text(100),
    note: text(300),
  })
  .refine((s) => s.fully_spent || s.spent !== undefined, "Enter how much was spent.");
const moveBody = z.object({ kind: z.enum(["RETURNED", "EXTRA"]), amount: money, mode, day, reference: text(100), note: text(300) });
const receiptBody = z.object({ day, from_name: name, from_user_id: ref, amount: money, mode, reference: text(100), order_id: ref, note: text(300) });
const opening = (word: string) => z.coerce.number({ invalid_type_error: `Enter the ${word}.` }).finite().min(0, "The opening balance cannot be below zero.").max(99_999_999).multipleOf(0.01, "Use at most two decimals.");
const openingBody = z.object({ day, cash: opening("cash"), bank: opening("UPI and bank balance").default(0), note: text(300) });
const closeBody = z.object({ day, cash_counted: z.coerce.number({ invalid_type_error: "Count the cash and enter it." }).finite().min(0, "Count the cash and enter it.").max(99_999_999).multipleOf(0.01, "Use at most two decimals."), note: text(300) });
const rangeQuery = z
  .object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the dates."), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the dates."), person: z.string().trim().max(120).optional() })
  .refine((r) => !Number.isNaN(parseDay(r.from).getTime()) && !Number.isNaN(parseDay(r.to).getTime()) && r.from <= r.to, "The first date comes after the last one.")
  .refine((r) => daysBetween(r.from, r.to) <= 366, "Pick at most one year at a time.");

/** The order, if this person may put money on it. One already on the record stays as it is. */
async function checkOrder(id: number | null, now?: number | null) {
  if (id === null || id === now) return;
  if (!(await prisma.order.findFirst({ where: { id, merged_into_id: null }, select: { id: true } }))) throw new HttpError(400, "That order was not found. Search for it again.");
}
/** A person picked from the list is saved with their own name; anyone else with the one typed. */
async function checkPerson(id: number | null, typed: string): Promise<{ id: number | null; name: string }> {
  if (id === null) return { id, name: typed };
  const person = await prisma.user.findFirst({ where: { id, role: { not: "CLIENT" } }, select: { name: true } });
  if (!person) throw new HttpError(400, "That person was not found. Pick them again, or type the name.");
  return { id, name: person.name };
}
async function checkAdmin(id: number | null, now?: number | null) {
  if (id === null || id === now) return;
  if (!(await prisma.user.findFirst({ where: { id, is_active: true, ...withRole("ADMIN") }, select: { id: true } }))) throw new HttpError(400, "Paid By takes the name of an Admin.");
}
const branchOf = async (box: Box) => box.branch_id ?? (await defaultBranchId());

// ---------------------------------------------------------------------------
// What is sent out
// ---------------------------------------------------------------------------

/** `may`: this person may write in the box at all. */
const entryOut = (e: EntryRow, may: boolean, admin: boolean, through: string | null) => {
  const open = (d: string) => may && (admin || !through || d > through);
  const on = dayKey(e.day);
  const { user_id: _box, person_user_id, moves, paidBy, day: _day, branch_id: _branch, order_id: _order, paid_by_id: _paid, ...rest } = e;
  return {
    ...rest,
    day: on,
    person_user_id,
    paid_by: paidBy,
    ...costOf(moves),
    settled: !!e.closed_at,
    moves: moves.map((m) => ({ id: m.id, kind: m.kind, mode: m.mode, amount: Number(m.amount), day: dayKey(m.day), reference: m.reference, note: m.note, can_remove: m.kind !== "GIVEN" && open(dayKey(m.day)) })),
    can_edit: open(on),
    can_settle: may,
  };
};
async function oneEntry(req: Request, id: number) {
  const e = await acrossBranches(() => prisma.pettyEntry.findUniqueOrThrow({ where: { id }, include: ENTRY_INCLUDE }));
  const may = req.user!.role === KEEPER || isAdmin(req);
  return entryOut(e, may, isAdmin(req), await closedThrough(prisma, e.user_id));
}

/** The box an entry, or a move, is in. Another keeper's is not found. */
async function boxOfEntry(req: Request, raw: unknown): Promise<{ id: number; box: Box }> {
  const id = idOf(raw);
  const e = await acrossBranches(() => prisma.pettyEntry.findUnique({ where: { id }, select: { user_id: true } }));
  if (!e || (req.user!.role === KEEPER && e.user_id !== req.user!.id)) throw new HttpError(404, "This entry was not found.");
  return { id, box: await boxOf(req, e.user_id) };
}
async function boxOfMove(req: Request, raw: unknown): Promise<{ id: number; box: Box }> {
  const id = idOf(raw);
  const m = await acrossBranches(() => prisma.pettyMove.findUnique({ where: { id }, select: { user_id: true } }));
  if (!m || (req.user!.role === KEEPER && m.user_id !== req.user!.id)) throw new HttpError(404, "This amount was not found.");
  return { id, box: await boxOf(req, m.user_id) };
}
/** Read again under the lock: someone may have removed it meanwhile. */
async function entryIn(tx: Tx, id: number) {
  const e = await tx.pettyEntry.findUnique({ where: { id }, include: { moves: { orderBy: { id: "asc" } } } });
  if (!e) throw new HttpError(404, "This entry was not found.");
  return e;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** GET /api/petty-cash/boxes: every box with what it holds, for those who look at all of them. */
export const listBoxes = async (req: Request, res: Response) => {
  try {
    const branch = req.user!.branch_id;
    const people = await prisma.user.findMany({
      where: { AND: [keepers, { OR: [{ is_active: true }, { pettyMoves: { some: {} } }] }, ...(branch === null ? [] : [{ branch_id: branch }])] },
      select: { id: true, name: true, is_active: true },
      orderBy: [{ is_active: "desc" }, { name: "asc" }],
    });
    const boxes = await Promise.all(people.map(async (p) => ({ ...p, balances: balancesOf(await movesOf(prisma, p.id)) })));
    return res.json({ boxes });
  } catch (err) {
    return fail(res, err, "petty boxes");
  }
};

/** GET /api/petty-cash/box?user_id=: what the box holds, what waits, and the days closed. */
export const getBox = async (req: Request, res: Response) => {
  try {
    const box = await boxOf(req);
    const admin = isAdmin(req);
    const may = admin || req.user!.role === KEEPER;
    const [moves, through, waiting, open, closes, start] = await acrossBranches(() =>
      Promise.all([
        movesOf(prisma, box.id),
        closedThrough(prisma, box.id),
        daysToClose(prisma, box.id),
        prisma.pettyEntry.findMany({ where: { user_id: box.id, closed_at: null }, include: ENTRY_INCLUDE, orderBy: [{ day: "asc" }, { id: "asc" }] }),
        prisma.pettyDayClose.findMany({ where: { user_id: box.id }, orderBy: { day: "desc" }, take: 62, include: { closer: { select: { name: true } } } }),
        prisma.pettyMove.findFirst({ where: { user_id: box.id, is_opening: true, mode: "CASH" }, select: { day: true } }),
      ]),
    );
    const entries = open.map((e) => entryOut(e, may, admin, through));
    return res.json({
      box: { id: box.id, name: box.name },
      today: todayIST(),
      balances: balancesOf(moves),
      has_opening: !!start,
      closed_through: through,
      days_to_close: waiting,
      open: entries,
      /** Money out with people, not accounted for yet. */
      with_people: sum(entries.map((e) => e.net)),
      closes: closes.map((c) => ({
        id: c.id,
        day: dayKey(c.day),
        cash_expected: Number(c.cash_expected),
        cash_counted: Number(c.cash_counted),
        difference: sum([c.cash_counted, -Number(c.cash_expected)]),
        bank_expected: Number(c.bank_expected),
        note: c.note,
        closed_by: c.closer?.name ?? null,
        closed_at: c.closed_at,
      })),
      can_write: may,
      is_admin: admin,
    });
  } catch (err) {
    return fail(res, err, "petty box");
  }
};

/** GET /api/petty-cash/book?user_id=&from=&to=&person=: payments and received, with their totals. */
export const getBook = async (req: Request, res: Response) => {
  try {
    const q = read(rangeQuery, req.query);
    const box = await boxOf(req);
    return res.json({ from: q.from, to: q.to, ...(await bookOf(box.id, q.from, q.to, q.person || undefined)) });
  } catch (err) {
    return fail(res, err, "petty book");
  }
};

/** GET /api/petty-cash/export?kind=payments|received|both&view=simple|detailed, with the filters of the book. */
export const exportBook = async (req: Request, res: Response) => {
  try {
    const q = read(rangeQuery, req.query);
    const box = await boxOf(req);
    const kind = req.query.kind === "payments" || req.query.kind === "received" ? req.query.kind : "both";
    const detailed = req.query.view === "detailed";
    const person = q.person || undefined;
    const file = await pettyWorkbook({ name: box.name, from: q.from, to: q.to, person, detailed, book: await bookOf(box.id, q.from, q.to, person) }, kind);
    const what = kind === "both" ? "" : kind === "payments" ? " Payments" : " Received";
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", contentDisposition(`Petty Cash${what} ${box.name} ${dmy(q.from)} to ${dmy(q.to)}.xlsx`, true));
    return res.status(200).end(file);
  } catch (err) {
    return fail(res, err, "petty export");
  }
};

/** GET /api/petty-cash/day?user_id=&day=: what the books say is in the box at the end of a day. */
export const getDay = async (req: Request, res: Response) => {
  try {
    const on = read(day, req.query.day);
    const box = await boxOf(req);
    const at = balancesOf(await movesOf(prisma, box.id), on);
    const unsettled = await acrossBranches(() => prisma.pettyEntry.count({ where: { user_id: box.id, closed_at: null, day: { lte: parseDay(on) } } }));
    return res.json({ day: on, cash_expected: at.cash, bank_expected: at.bank, unsettled });
  } catch (err) {
    return fail(res, err, "petty day");
  }
};

/** GET /api/petty-cash/options: the lists of the forms. */
export const getOptions = async (_req: Request, res: Response) => {
  try {
    const select = { id: true, name: true } as const;
    const [people, admins] = await Promise.all([
      prisma.user.findMany({ where: { is_active: true, role: { not: "CLIENT" } }, select, orderBy: { name: "asc" } }),
      prisma.user.findMany({ where: { is_active: true, ...withRole("ADMIN") }, select, orderBy: { name: "asc" } }),
    ]);
    return res.json({ people, admins, categories: CATEGORIES });
  } catch (err) {
    return fail(res, err, "petty options");
  }
};

/** GET /api/petty-cash/orders?q=: orders to put an amount on, the general expense numbers among them. No figures. */
export const findOrders = async (req: Request, res: Response) => {
  try {
    const q = String(req.query.q ?? "").trim().slice(0, 80);
    const like = { contains: q, mode: "insensitive" as const };
    const [general, orders] = await Promise.all([
      q ? searchGeneralOrders(q) : [],
      prisma.order.findMany({
        where: { merged_into_id: null, is_general: false, ...(q ? { OR: [{ order_no: like }, { client_name: like }] } : {}) },
        select: { id: true, order_no: true, client_name: true },
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        take: 20,
      }),
    ]);
    return res.json({
      orders: [...general.map(({ id, order_no, client_name }) => ({ id, order_no, client_name, is_general: true })), ...orders.map((o) => ({ ...o, is_general: false }))],
    });
  } catch (err) {
    return fail(res, err, "petty orders");
  }
};

/** GET /api/petty-cash/entries/:id */
export const getEntry = async (req: Request, res: Response) => {
  try {
    const { id } = await boxOfEntry(req, req.params.id);
    return res.json(await oneEntry(req, id));
  } catch (err) {
    return fail(res, err, "petty entry");
  }
};

// ---------------------------------------------------------------------------
// Spent
// ---------------------------------------------------------------------------

/** POST /api/petty-cash/entries: money given to someone for an expense. */
export const addEntry = async (req: Request, res: Response) => {
  try {
    const b = read(entryBody, req.body);
    const box = await boxOf(req);
    const [person, branch_id] = await Promise.all([checkPerson(b.person_user_id, b.person_name), branchOf(box), checkOrder(b.order_id), checkAdmin(b.paid_by_id)]);
    const id = await change(
      req,
      box,
      async (tx, through) => {
        openDay(req, through, b.day);
        await once(tx, { user_id: box.id, kind: "GIVEN", mode: b.mode, amount: b.amount, day: parseDay(b.day), entry: { person_name: person.name, category: b.category, details: b.details, order_id: b.order_id } });
        const e = await tx.pettyEntry.create({
          data: {
            user_id: box.id, branch_id, day: parseDay(b.day), person_name: person.name, person_user_id: person.id, extra_people: b.extra_people, order_id: b.order_id,
            category: b.category, details: b.details, paid_by_id: b.paid_by_id, remarks: b.remarks, closed_at: b.fully_spent ? new Date() : null,
            moves: { create: { user_id: box.id, branch_id, kind: "GIVEN", mode: b.mode, amount: b.amount, day: parseDay(b.day), reference: b.reference } },
          },
          select: { id: true },
        });
        return e.id;
      },
      { paying: b },
    );
    return res.status(201).json(await oneEntry(req, id));
  } catch (err) {
    return fail(res, err, "petty add");
  }
};

/** PUT /api/petty-cash/entries/:id: everything about it, the amount given too. */
export const editEntry = async (req: Request, res: Response) => {
  try {
    const b = read(entryBody, req.body);
    const { id, box } = await boxOfEntry(req, req.params.id);
    const was = await acrossBranches(() => prisma.pettyEntry.findUniqueOrThrow({ where: { id }, select: { order_id: true, paid_by_id: true, person_user_id: true, person_name: true } }));
    const same = b.person_user_id !== null && b.person_user_id === was.person_user_id;
    const [person] = await Promise.all([same ? { id: was.person_user_id, name: was.person_name } : checkPerson(b.person_user_id, b.person_name), checkOrder(b.order_id, was.order_id), checkAdmin(b.paid_by_id, was.paid_by_id)]);
    await change(
      req,
      box,
      async (tx, through) => {
        const e = await entryIn(tx, id);
        openDay(req, through, dayKey(e.day), b.day);
        const given = e.moves.find((m) => m.kind === "GIVEN");
        if (!given) throw new HttpError(409, "This entry has no amount given. Delete it and enter it again.");
        const later = e.moves.filter((m) => m.id !== given.id);
        if (later.some((m) => dayKey(m.day) < b.day)) throw new HttpError(409, "Money for this came back, or more was paid, before that date. Pick an earlier date.");
        if (costOf([...later, { kind: "GIVEN", amount: b.amount }]).net < 0) throw new HttpError(409, "More came back than that amount. Remove the returned amount first.");
        await tx.pettyMove.update({ where: { id: given.id }, data: { amount: b.amount, mode: b.mode, day: parseDay(b.day), reference: b.reference } });
        // What was spent was worked out from the old amount, so it waits to be settled again.
        const unsettle = later.length > 0 && Number(given.amount) !== b.amount;
        await tx.pettyEntry.update({
          where: { id },
          data: { ...(unsettle ? { closed_at: null } : {}), day: parseDay(b.day), person_name: person.name, person_user_id: person.id, extra_people: b.extra_people, order_id: b.order_id, category: b.category, details: b.details, paid_by_id: b.paid_by_id, remarks: b.remarks },
        });
      },
      { paying: b },
    );
    return res.json(await oneEntry(req, id));
  } catch (err) {
    return fail(res, err, "petty edit");
  }
};

/** DELETE /api/petty-cash/entries/:id: with its amounts and photos, before its day is closed. */
export const deleteEntry = async (req: Request, res: Response) => {
  try {
    const { id, box } = await boxOfEntry(req, req.params.id);
    const keys = await change(req, box, async (tx, through) => {
      const e = await entryIn(tx, id);
      openDay(req, through, dayKey(e.day), ...e.moves.map((m) => dayKey(m.day)));
      const files = await tx.pettyFile.findMany({ where: { entry_id: id }, select: { storage_key: true } });
      await tx.pettyEntry.delete({ where: { id } });
      return files.flatMap((f) => f.storage_key ?? []);
    });
    for (const k of keys) await objectStore?.remove(k).catch(() => {});
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "petty delete");
  }
};

/**
 * POST /api/petty-cash/entries/:id/settle: what was spent in the end. The rest came back, or the
 * extra is paid to them, by the mode given and on the day it happened: the expense's own day may be
 * closed by then.
 */
export const settleEntry = async (req: Request, res: Response) => {
  try {
    const b = read(settleBody, req.body);
    const { id, box } = await boxOfEntry(req, req.params.id);
    const on = b.day ?? todayIST();
    const paying = { amount: 0, mode: b.mode };
    await change(
      req,
      box,
      async (tx, through) => {
        const e = await entryIn(tx, id);
        if (e.closed_at) throw new HttpError(409, "This is settled already. Open it to add an extra amount or to remove what came back.");
        const { net } = costOf(e.moves);
        const move = b.fully_spent ? null : settling(net, b.spent!);
        if (move) {
          openDay(req, through, on);
          if (on < dayKey(e.day)) throw new HttpError(400, `The money was given on ${dmy(dayKey(e.day))}. Pick that date or a later one.`);
          if (move.kind === "EXTRA") paying.amount = move.amount;
          await tx.pettyMove.create({ data: { user_id: box.id, branch_id: e.branch_id, entry_id: id, ...move, mode: b.mode, day: parseDay(on), reference: b.reference, note: b.note } });
        }
        await tx.pettyEntry.update({ where: { id }, data: { closed_at: new Date() } });
      },
      { paying },
    );
    return res.json(await oneEntry(req, id));
  } catch (err) {
    return fail(res, err, "petty settle");
  }
};

/** POST /api/petty-cash/entries/:id/moves: a part that came back, or an extra amount paid later. */
export const addMove = async (req: Request, res: Response) => {
  try {
    const b = read(moveBody, req.body);
    const { id, box } = await boxOfEntry(req, req.params.id);
    await change(
      req,
      box,
      async (tx, through) => {
        openDay(req, through, b.day);
        const e = await entryIn(tx, id);
        if (b.day < dayKey(e.day)) throw new HttpError(400, `The money was given on ${dmy(dayKey(e.day))}. Pick that date or a later one.`);
        const { net } = costOf(e.moves);
        if (b.kind === "RETURNED" && b.amount > net) throw new HttpError(400, `Only ${inr(net)} is with ${e.person_name}, so more cannot come back.`);
        await once(tx, { entry_id: id, kind: b.kind, mode: b.mode, amount: b.amount, day: parseDay(b.day) });
        await tx.pettyMove.create({ data: { user_id: box.id, branch_id: e.branch_id, entry_id: id, kind: b.kind, mode: b.mode, amount: b.amount, day: parseDay(b.day), reference: b.reference, note: b.note } });
      },
      { paying: b.kind === "EXTRA" ? b : undefined },
    );
    return res.status(201).json(await oneEntry(req, id));
  } catch (err) {
    return fail(res, err, "petty move");
  }
};

/** DELETE /api/petty-cash/moves/:id: money received, returned or paid extra. What was given goes with its entry. */
export const deleteMove = async (req: Request, res: Response) => {
  try {
    const { id, box } = await boxOfMove(req, req.params.id);
    await change(req, box, async (tx, through) => {
      const m = await tx.pettyMove.findUnique({ where: { id } });
      if (!m) throw new HttpError(404, "This amount was not found.");
      if (m.kind === "GIVEN") throw new HttpError(409, "Change or delete the whole entry instead.");
      openDay(req, through, dayKey(m.day));
      if (m.entry_id) {
        const rest = (await entryIn(tx, m.entry_id)).moves.filter((x) => x.id !== id);
        if (costOf(rest).net < 0) throw new HttpError(409, "More came back than that would leave. Remove the returned amount first.");
      }
      await tx.pettyMove.delete({ where: { id } });
      // What was spent is not known any more, so it waits to be settled again.
      if (m.entry_id) await tx.pettyEntry.update({ where: { id: m.entry_id }, data: { closed_at: null } });
    });
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "petty move delete");
  }
};

// ---------------------------------------------------------------------------
// Received
// ---------------------------------------------------------------------------

/** POST /api/petty-cash/opening: what was in the box before the first entry, once for the cash and once for the bank. */
export const addOpening = async (req: Request, res: Response) => {
  try {
    const b = read(openingBody, req.body);
    const box = await boxOf(req);
    const branch_id = await branchOf(box);
    await change(req, box, async (tx, through) => {
      openDay(req, through, b.day);
      // One of the two may have been deleted to be entered again.
      const there = await tx.pettyMove.findMany({ where: { user_id: box.id, is_opening: true }, select: { mode: true } });
      const [hasCash, hasBank] = [there.some((m) => m.mode === "CASH"), there.some((m) => m.mode !== "CASH")];
      if ((hasCash && (hasBank || b.cash > 0)) || (hasBank && b.bank > 0)) throw new HttpError(409, "The opening balance is entered already. Change it in Received.");
      const first = await tx.pettyMove.findFirst({ where: { user_id: box.id, is_opening: false }, orderBy: { day: "asc" }, select: { day: true } });
      if (first && dayKey(first.day) < b.day) throw new HttpError(400, `The box has entries from ${dmy(dayKey(first.day))}. The opening balance is of that date or before.`);
      const common = { user_id: box.id, branch_id, kind: "RECEIVED" as const, day: parseDay(b.day), is_opening: true, from_name: "Opening Balance", note: b.note };
      await tx.pettyMove.createMany({ data: [...(hasCash ? [] : [{ ...common, mode: "CASH" as const, amount: b.cash }]), ...(b.bank > 0 ? [{ ...common, mode: "BANK" as const, amount: b.bank }] : [])] });
    });
    return res.status(201).json({ ok: true });
  } catch (err) {
    return fail(res, err, "petty opening");
  }
};

/** POST /api/petty-cash/receipts: money put in the box. */
export const addReceipt = async (req: Request, res: Response) => {
  try {
    const b = read(receiptBody, req.body);
    const box = await boxOf(req);
    const [from, branch_id] = await Promise.all([checkPerson(b.from_user_id, b.from_name), branchOf(box), checkOrder(b.order_id)]);
    const id = await change(req, box, async (tx, through) => {
      openDay(req, through, b.day);
      await once(tx, { user_id: box.id, kind: "RECEIVED", mode: b.mode, amount: b.amount, day: parseDay(b.day), from_name: from.name, order_id: b.order_id });
      const m = await tx.pettyMove.create({
        data: { user_id: box.id, branch_id, kind: "RECEIVED", mode: b.mode, amount: b.amount, day: parseDay(b.day), from_name: from.name, from_user_id: from.id, reference: b.reference, order_id: b.order_id, note: b.note },
      });
      return m.id;
    });
    return res.status(201).json({ id });
  } catch (err) {
    return fail(res, err, "petty receive");
  }
};

/** PUT /api/petty-cash/receipts/:id */
export const editReceipt = async (req: Request, res: Response) => {
  try {
    const { id, box } = await boxOfMove(req, req.params.id);
    const was = await acrossBranches(() => prisma.pettyMove.findUniqueOrThrow({ where: { id } }));
    if (was.kind !== "RECEIVED") throw new HttpError(409, "Change this in its entry.");
    // An opening balance may be nothing, and is from nobody.
    const b = read(was.is_opening ? receiptBody.extend({ amount: opening("amount"), from_name: z.string().default("Opening Balance") }) : receiptBody, req.body);
    const from = was.is_opening ? { id: null, name: "Opening Balance" } : b.from_user_id !== null && b.from_user_id === was.from_user_id ? { id: was.from_user_id, name: was.from_name! } : await checkPerson(b.from_user_id, b.from_name);
    await checkOrder(b.order_id, was.order_id);
    await change(req, box, async (tx, through) => {
      const m = await tx.pettyMove.findUnique({ where: { id }, select: { day: true } });
      if (!m) throw new HttpError(404, "This amount was not found.");
      openDay(req, through, dayKey(m.day), b.day);
      if (was.is_opening) {
        const first = await tx.pettyMove.findFirst({ where: { user_id: box.id, is_opening: false }, orderBy: { day: "asc" }, select: { day: true } });
        if (first && dayKey(first.day) < b.day) throw new HttpError(400, `The box has entries from ${dmy(dayKey(first.day))}. The opening balance is of that date or before.`);
      }
      await tx.pettyMove.update({ where: { id }, data: { mode: b.mode, amount: b.amount, day: parseDay(b.day), from_name: from.name, from_user_id: from.id, reference: b.reference, order_id: b.order_id, note: b.note } });
    });
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "petty receipt edit");
  }
};

// ---------------------------------------------------------------------------
// Closing a day
// ---------------------------------------------------------------------------

/** POST /api/petty-cash/closes: the cash was counted. That day and every one before it are now closed. */
export const closeDay = async (req: Request, res: Response) => {
  try {
    const b = read(closeBody, req.body);
    const box = await boxOf(req);
    const id = await change(req, box, async (tx, through) => {
      if (through && b.day <= through) throw new HttpError(409, `${dmy(b.day)} is closed already.`);
      const at = balancesOf(await movesOf(tx, box.id), b.day);
      const difference = sum([b.cash_counted, -at.cash]);
      if (difference && !b.note) throw new HttpError(400, `The books say ${inr(at.cash)}, so the cash is ${inr(Math.abs(difference))} ${difference < 0 ? "short" : "too much"}. Write why.`);
      const c = await tx.pettyDayClose.create({ data: { user_id: box.id, day: parseDay(b.day), cash_expected: at.cash, cash_counted: b.cash_counted, bank_expected: at.bank, note: b.note, closed_by: req.user!.id } });
      return c.id;
    });
    return res.status(201).json({ id });
  } catch (err) {
    return fail(res, err, "petty close");
  }
};

/** PUT /api/petty-cash/closes/:id: the Admin puts a wrong count right. */
export const editClose = async (req: Request, res: Response) => {
  try {
    const id = idOf(req.params.id);
    const b = read(closeBody.omit({ day: true }), req.body);
    const c = await prisma.pettyDayClose.findUnique({ where: { id }, select: { user_id: true } });
    if (!c) throw new HttpError(404, "This day was not found.");
    const box = await boxOf(req, c.user_id);
    await change(req, box, async (tx) => {
      const now = await tx.pettyDayClose.findUniqueOrThrow({ where: { id } });
      if (sum([b.cash_counted, -Number(now.cash_expected)]) && !b.note) throw new HttpError(400, "The count is not what the books say. Write why.");
      await tx.pettyDayClose.update({ where: { id }, data: { cash_counted: b.cash_counted, note: b.note } });
    });
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "petty close edit");
  }
};

// ---------------------------------------------------------------------------
// Photos of the bill
// ---------------------------------------------------------------------------

/**
 * POST /api/petty-cash/entries/:id/files?name=: one file, as the request body. Also after the day is
 * closed, since a bill may come back later than the money.
 */
export const addFile = async (req: Request, res: Response) => {
  let stored: string | null = null;
  try {
    const { id, box } = await boxOfEntry(req, req.params.id);
    const data = Buffer.isBuffer(req.body) ? req.body : null;
    if (!data?.length) throw new HttpError(400, "Choose a photo to attach.");
    const checked = await checkPaper(data);
    if ("refused" in checked) throw new HttpError(415, checked.refused);
    const { mime } = checked;
    if (objectStore) {
      const key = `petty-cash/${id}/${randomUUID()}`;
      await objectStore.put(key, data, mime);
      stored = key;
    }
    await change(req, box, async (tx) => {
      await entryIn(tx, id);
      if ((await tx.pettyFile.count({ where: { entry_id: id } })) >= PAPERS_PER_BOX) throw new HttpError(400, `This already has ${PAPERS_PER_BOX} files. Remove one first.`);
      await tx.pettyFile.create({
        data: { entry_id: id, file_name: paperName(req.query.name, mime), mime, size_bytes: data.length, uploaded_by: req.user!.id, ...(stored ? { storage: "r2", storage_key: stored } : { storage: "db", data }) },
      });
    });
    return res.status(201).json(await oneEntry(req, id));
  } catch (err) {
    if (stored && objectStore) await objectStore.remove(stored).catch(() => {});
    return fail(res, err, "petty file");
  }
};

/** DELETE /api/petty-cash/entries/:id/files/:fileId: before the day is closed. */
export const removeFile = async (req: Request, res: Response) => {
  try {
    const { id, box } = await boxOfEntry(req, req.params.id);
    const where = { id: idOf(req.params.fileId), entry_id: id };
    const key = await change(req, box, async (tx, through) => {
      const e = await entryIn(tx, id);
      openDay(req, through, dayKey(e.day));
      const f = await tx.pettyFile.findFirst({ where, select: { storage_key: true } });
      if (!f) throw new HttpError(404, "File not found");
      await tx.pettyFile.deleteMany({ where });
      return f.storage_key;
    });
    if (key) await objectStore?.remove(key).catch(() => {});
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "petty file remove");
  }
};

/** GET /api/petty-cash/entries/:id/files/:fileId?download=1: only photos and PDF ever open in the browser. */
export const getFile = async (req: Request, res: Response) => {
  try {
    const { id } = await boxOfEntry(req, req.params.id);
    const f = await acrossBranches(() => prisma.pettyFile.findFirst({ where: { id: idOf(req.params.fileId), entry_id: id } }));
    const data = f?.data ? Buffer.from(f.data) : f?.storage_key ? await objectStore?.get(f.storage_key) : null;
    if (!f || !data) throw new HttpError(404, "File not found");
    res.setHeader("Content-Type", f.mime);
    res.setHeader("Content-Length", String(data.length));
    res.setHeader("Content-Disposition", contentDisposition(f.file_name, req.query.download === "1" || !opensInBrowser(f.mime)));
    res.setHeader("Cache-Control", "private, max-age=300");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(200).end(data);
  } catch (err) {
    return fail(res, err, "petty file read");
  }
};
