import type { Request, Response } from "express";
import * as xlsx from "xlsx";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { getSetting, setSetting } from "../utils/app-settings";
import { withRole } from "../utils/roles";
import { notifyUser } from "../services/notifications.service";
import { todayIst } from "../utils/report-range";
import { addMonths, fyMonths, incentiveOn, isMonth, monthDate, monthKey, monthSpan, ordersMade, owedBack, targetMonths, thisMonth, topClients } from "../services/csm-targets";

/**
 * CSM targets and incentive (owner, 2026-12-30). The Super Admin types a CSM's salary and the target
 * is that many times it, an amount typed, or a number of orders (owner, 2027-01-02); nobody else ever
 * receives the salary. The Admin sets the slabs, and marks
 * each finished month Eligible or Not Eligible. A CSM sees their own figures.
 */

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const monthName = (m: string) => monthDate(m).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const fail = (res: Response, err: unknown, where: string) => {
  if (err instanceof HttpError) return res.status(err.status).json({ message: err.message });
  if (err instanceof z.ZodError) return res.status(400).json({ message: err.issues[0]?.message ?? "Invalid input" });
  console.error(where, err);
  return res.status(500).json({ message: "Internal server error" });
};
const idOf = (raw: unknown) => {
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(400, "Invalid id");
  return id;
};
const month = z.string().refine(isMonth, "Pick the month.");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the date.").refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), "Pick the date.");

/** Every write in one step at a time per person, so a month is never decided or paid twice. */
async function locked<T>(by: number, userId: number, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${by.toString()}, true)`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7230::int, ${userId}::int)`;
    return fn(tx);
  });
}

// ---------------------------------------------------------------------------------------
// The month's figures
// ---------------------------------------------------------------------------------------

/** GET / ?month= : that month, and the financial year so far for the same people. */
export const listTargets = async (req: Request, res: Response) => {
  try {
    const m = isMonth(req.query.month) ? req.query.month : thisMonth();
    const only = req.user!.role === "CSM" ? req.user!.id : undefined;
    const months = fyMonths(m).filter((x) => x <= thisMonth() || x === m);
    const year = await targetMonths(months, only);
    return res.json({ month: m, rows: year.filter((r) => r.month === m), year, slabs: await getSetting("csm_incentive_slabs"), can_decide: m < thisMonth() });
  } catch (err) {
    return fail(res, err, "listTargets");
  }
};

/** GET /top-clients ?from=&to= (months) : a CSM gets their own clients only. */
export const listTopClients = async (req: Request, res: Response) => {
  try {
    const to = isMonth(req.query.to) ? req.query.to : thisMonth();
    const from = isMonth(req.query.from) ? req.query.from : fyMonths(to)[0]!;
    if (from > to || addMonths(from, 36) <= to) throw new HttpError(400, "Pick up to three years.");
    return res.json({ from, to, clients: await topClients(from, to, req.user!.role === "CSM" ? req.user!.id : null) });
  } catch (err) {
    return fail(res, err, "listTopClients");
  }
};

const decideSchema = z.object({
  user_id: z.number().int().positive(),
  month,
  eligible: z.boolean(),
  reason: z.string().trim().max(500).nullish(),
  /** Left out, the amount the slabs give. */
  amount: z.number().min(0, "The incentive cannot be below zero.").max(99_999_999).nullish(),
});

/** POST /incentives : Eligible or Not Eligible for a finished month, with the figures as they stand. */
export const decideIncentive = async (req: Request, res: Response) => {
  try {
    const d = decideSchema.parse(req.body);
    if (d.month >= thisMonth()) throw new HttpError(400, "This month is not over yet. Decide its incentive once it is.");
    if (!d.eligible && (d.reason?.length ?? 0) < 3) throw new HttpError(400, "Write why the month is not eligible.");
    const saved = await locked(req.user!.id, d.user_id, async (tx) => {
      const old = await tx.csmIncentive.findUnique({ where: { user_id_month: { user_id: d.user_id, month: monthDate(d.month) } } });
      if (old?.paid_on) throw new HttpError(409, "This incentive is already marked paid.");
      const row = (await targetMonths([d.month], d.user_id)).find((r) => r.user_id === d.user_id && !r.past);
      if (!row?.target) throw new HttpError(404, "No target was set for that month.");
      const slabs = await getSetting("csm_incentive_slabs");
      const calculated = incentiveOn(row.excess, slabs);
      const amount = d.eligible ? round2(d.amount ?? calculated) : 0;
      if (d.eligible && Math.abs(amount - calculated) >= 0.005 && (d.reason?.length ?? 0) < 3) throw new HttpError(400, "Write why the amount is different from the calculation.");
      // Counted now, not read from the row: a month decided before shows the count it was decided on.
      const orders = row.basis === "ORDERS" ? { order_target: row.order_target, orders_done: (await ordersMade(monthSpan(d.month), [d.user_id])).length } : { order_target: null, orders_done: null };
      const data = { eligible: d.eligible, reason: d.reason || null, basis: row.basis ?? "SALARY", ...orders, target: row.target, achieved: row.achieved, slabs: slabs as unknown as Prisma.InputJsonValue, calculated, amount, decided_by: req.user!.id, decided_at: new Date() };
      return tx.csmIncentive.upsert({ where: { user_id_month: { user_id: d.user_id, month: monthDate(d.month) } }, create: { user_id: d.user_id, month: monthDate(d.month), ...data }, update: data });
    });
    await notifyUser(
      d.user_id,
      d.eligible ? `Incentive approved for ${monthName(d.month)}` : `No incentive for ${monthName(d.month)}`,
      `${d.eligible ? `Amount: ${inr(Number(saved.amount))}.` : ""} ${d.reason ? `Reason: ${d.reason}` : ""}`.trim(),
      d.eligible ? "success" : "warning", null, `targets/${d.month}`,
    ).catch(() => {});
    return res.json({ id: saved.id });
  } catch (err) {
    return fail(res, err, "decideIncentive");
  }
};

/** POST /incentives/:id/paid {paid_on} : what earlier months were paid too much is taken from it first. */
export const payIncentive = async (req: Request, res: Response) => {
  try {
    const id = idOf(req.params.id);
    const { paid_on } = z.object({ paid_on: day }).parse(req.body);
    if (paid_on > todayIst()) throw new HttpError(400, "The paid date cannot be after today.");
    const found = await prisma.csmIncentive.findUnique({ where: { id }, select: { user_id: true } });
    if (!found) throw new HttpError(404, "Incentive not found");
    const done = await locked(req.user!.id, found.user_id, async (tx) => {
      const d = await tx.csmIncentive.findUniqueOrThrow({ where: { id } });
      if (!d.eligible) throw new HttpError(409, "This month was marked not eligible.");
      if (d.paid_on) throw new HttpError(409, "This incentive is already marked paid.");
      const m = monthKey(d.month);
      const row = (await targetMonths([m], d.user_id)).find((r) => r.incentive.id === id);
      if (row?.incentive.changed) throw new HttpError(409, "This month's figures changed after it was decided. Decide it again first.");
      let left = Number(d.amount), taken = 0;
      for (const o of await owedBack(tx, d.user_id)) {
        const amount = round2(Math.min(left, o.amount));
        if (amount <= 0) break;
        await tx.csmRecovery.create({ data: { from_id: o.id, in_id: id, amount } });
        left = round2(left - amount);
        taken = round2(taken + amount);
      }
      await tx.csmIncentive.update({ where: { id }, data: { paid_on: monthDateOf(paid_on) } });
      return { user_id: d.user_id, month: m, paid: left, recovered: taken };
    });
    await notifyUser(done.user_id, `Incentive paid for ${monthName(done.month)}`, `Paid: ${inr(done.paid)}.${done.recovered ? ` ${inr(done.recovered)} was taken back for credit notes on an earlier month.` : ""}`, "success", null, `targets/${done.month}`).catch(() => {});
    return res.json(done);
  } catch (err) {
    return fail(res, err, "payIncentive");
  }
};
const monthDateOf = (d: string) => new Date(`${d}T00:00:00Z`);

/** POST /incentives/:id/waive {reason} : lets go of what is still to come back. */
export const waiveRecovery = async (req: Request, res: Response) => {
  try {
    const id = idOf(req.params.id);
    const { reason } = z.object({ reason: z.string().trim().min(3, "Write why it is waived.").max(500) }).parse(req.body);
    const found = await prisma.csmIncentive.findUnique({ where: { id }, select: { user_id: true } });
    if (!found) throw new HttpError(404, "Incentive not found");
    const waived = await locked(req.user!.id, found.user_id, async (tx) => {
      const owed = (await owedBack(tx, found.user_id)).find((o) => o.id === id);
      if (!owed) throw new HttpError(409, "Nothing is left to recover for this month.");
      await tx.csmIncentive.update({ where: { id }, data: { waived: { increment: owed.amount }, waive_reason: reason } });
      return owed.amount;
    });
    return res.json({ waived });
  } catch (err) {
    return fail(res, err, "waiveRecovery");
  }
};

// ---------------------------------------------------------------------------------------
// Slabs (Settings) and targets (Master Library)
// ---------------------------------------------------------------------------------------

export const getSlabs = async (_req: Request, res: Response) => {
  try {
    return res.json({ slabs: await getSetting("csm_incentive_slabs") });
  } catch (err) {
    return fail(res, err, "getSlabs");
  }
};

export const updateSlabs = async (req: Request, res: Response) => {
  try {
    if (!(await setSetting("csm_incentive_slabs", req.body?.slabs, req.user!.id)))
      return res.status(400).json({ message: "Each slab must end above the one before it, with a percent from 0 to 100. The last slab has no end." });
    return res.json({ slabs: await getSetting("csm_incentive_slabs") });
  } catch (err) {
    return fail(res, err, "updateSlabs");
  }
};

/** GET /setup : every CSM with their targets, newest first. The salary goes to the Super Admin alone. */
export const targetSetup = async (_req: Request, res: Response) => {
  try {
    const people = await prisma.user.findMany({
      where: { deleted_at: null, AND: [withRole("CSM"), { OR: [{ is_active: true }, { csmTargets: { some: {} } }] }] },
      select: { id: true, name: true, is_active: true, csmTargets: { orderBy: { from_month: "desc" }, include: { setter: { select: { name: true } } } } },
      orderBy: { name: "asc" },
    });
    const now = thisMonth();
    return res.json({
      month: now,
      people: people.map(({ csmTargets, ...p }) => {
        const history = csmTargets.map((t) => ({ id: t.id, from: monthKey(t.from_month), salary: Number(t.salary), multiplier: Number(t.multiplier), basis: t.basis, order_target: t.order_target, target: Number(t.target), set_by: t.setter?.name ?? null }));
        return { ...p, now: history.find((h) => h.from <= now) ?? null, history };
      }),
    });
  } catch (err) {
    return fail(res, err, "targetSetup");
  }
};

const targetSchema = z.object({
  from: month,
  salary: z.number().min(0, "The salary cannot be below zero.").max(9_999_999),
  multiplier: z.number().positive("The multiplier must be more than zero.").max(1000).default(75),
  basis: z.enum(["SALARY", "AMOUNT", "ORDERS"]).default("SALARY"),
  /** AMOUNT only: the target typed in rupees. */
  target: z.number().positive("Type the target amount.").max(9_999_999_999).nullish(),
  /** ORDERS only. */
  order_target: z.number().int("The number of orders must be a whole number.").positive("Type the number of orders.").max(99_999).nullish(),
}).superRefine((d, ctx) => {
  const need = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  // Payroll reads the salary from here, so a target that is not made from it still needs it.
  if (d.basis !== "SALARY" && !d.salary) need("salary", "Type the monthly salary. Payroll uses it.");
  if (d.basis === "AMOUNT" && !d.target) need("target", "Type the target amount.");
  if (d.basis === "ORDERS" && !d.order_target) need("order_target", "Type the number of orders.");
});

/** Months already decided keep the target they were decided on. */
async function openFrom(userId: number, from: string, until: string | null) {
  const decided = await prisma.csmIncentive.findFirst({ where: { user_id: userId, month: { gte: monthDate(from), ...(until ? { lt: monthDate(until) } : {}) } }, orderBy: { month: "asc" } });
  if (decided) throw new HttpError(409, `The incentive for ${monthName(monthKey(decided.month))} is already decided on the old target. Start the new one after it.`);
}

/**
 * PUT /setup/:userId {from, salary, multiplier, basis, target?, order_target?} : stands for every month
 * from then on. On the salary basis, a salary of 0 ends the target. A target in orders keeps the salary
 * times the multiplier as the rupees the incentive slabs work from.
 */
export const saveTarget = async (req: Request, res: Response) => {
  try {
    const user_id = idOf(req.params.userId);
    const d = targetSchema.parse(req.body);
    const person = await prisma.user.findFirst({ where: { id: user_id, deleted_at: null, ...withRole("CSM") }, select: { id: true } });
    if (!person) throw new HttpError(404, "CSM not found");
    const next = await prisma.csmTarget.findFirst({ where: { user_id, from_month: { gt: monthDate(d.from) } }, orderBy: { from_month: "asc" } });
    await openFrom(user_id, d.from, next ? monthKey(next.from_month) : null);
    const target = d.basis === "AMOUNT" ? round2(d.target!) : round2(d.salary * d.multiplier);
    const order_target = d.basis === "ORDERS" ? d.order_target! : null;
    const data = { salary: d.salary, multiplier: d.multiplier, basis: d.basis, target, order_target, set_by: req.user!.id };
    await prisma.csmTarget.upsert({ where: { user_id_from_month: { user_id, from_month: monthDate(d.from) } }, create: { user_id, from_month: monthDate(d.from), ...data }, update: data });
    if (data.target) await notifyUser(user_id, "Your monthly target", `From ${monthName(d.from)} your target is ${order_target ? `${order_target} orders` : inr(target)}.`, "info", null, `targets/${d.from}`).catch(() => {});
    return res.json({ target, order_target });
  } catch (err) {
    return fail(res, err, "saveTarget");
  }
};

export const removeTarget = async (req: Request, res: Response) => {
  try {
    const t = await prisma.csmTarget.findUnique({ where: { id: idOf(req.params.id) } });
    if (!t) throw new HttpError(404, "Target not found");
    const next = await prisma.csmTarget.findFirst({ where: { user_id: t.user_id, from_month: { gt: t.from_month } }, orderBy: { from_month: "asc" } });
    await openFrom(t.user_id, monthKey(t.from_month), next ? monthKey(next.from_month) : null);
    await prisma.csmTarget.delete({ where: { id: t.id } });
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "removeTarget");
  }
};

// ---------------------------------------------------------------------------------------
// The months before the app, from the owner's Excel file
// ---------------------------------------------------------------------------------------

interface PastRow { row: number; name: string; month: string; target: number; billed: number; incentive: number; paid: number | null; remarks: string | null; problem?: string }
const key = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/** "55,000 Paid", "Paid 121000": what was paid, when the remark says so. */
export const paidIn = (remark: string): number | null => {
  if (!/\bpaid\b/i.test(remark)) return null;
  const n = Number((/\d[\d,]*(\.\d+)?/.exec(remark)?.[0] ?? "").replace(/,/g, ""));
  return n > 0 ? n : null;
};

function monthOfCell(v: unknown): string | null {
  // Excel keeps a date as days since 30 December 1899.
  if (typeof v === "number" && v > 36_526 && v < 73_051) return new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86_400_000).toISOString().slice(0, 7);
  const s = String(v ?? "").trim();
  if (isMonth(s as unknown)) return s;
  const d = Date.parse(`1 ${s.replace(/[-']/g, " ")} UTC`);
  return Number.isNaN(d) ? null : new Date(d).toISOString().slice(0, 7);
}

/** Every sheet row with a CSM and a month. The first tab with the headings is read. */
export function readPast(file: Buffer): PastRow[] {
  let wb: xlsx.WorkBook;
  try {
    wb = xlsx.read(file, { type: "buffer", sheetRows: 10_000, cellFormula: false, cellHTML: false });
  } catch {
    throw new HttpError(400, "This file could not be read. Upload the Excel file (.xlsx).");
  }
  for (const tab of wb.SheetNames) {
    const grid = xlsx.utils.sheet_to_json<unknown[]>(wb.Sheets[tab]!, { header: 1, raw: true, defval: null, blankrows: true });
    const at = grid.slice(0, 20).findIndex((r) => ["csm name", "month", "target", "billed"].every((h) => r.some((c) => key(String(c ?? "")) === h)));
    if (at < 0) continue;
    const col = (test: (h: string) => boolean) => grid[at]!.findIndex((c) => test(key(String(c ?? ""))));
    const [name, mon, target, billed, eligible, remarks] = [col((h) => h === "csm name"), col((h) => h === "month"), col((h) => h === "target"), col((h) => h === "billed"), col((h) => h.startsWith("ince.")), col((h) => h === "remarks")];
    const seen = new Set<string>();
    const rows = grid.slice(at + 1).flatMap((r, i): PastRow[] => {
      const who = String(r[name] ?? "").trim().replace(/\s+/g, " ");
      if (!who) return [];
      const m = monthOfCell(r[mon]);
      const num = (c: number) => (c < 0 || r[c] === null || r[c] === "" ? 0 : Number(r[c]));
      const [t, b] = [num(target), num(billed)];
      const note = remarks < 0 ? "" : String(r[remarks] ?? "").trim();
      const k = `${key(who)}|${m}`;
      const problem = !m ? "The month could not be read."
        : m >= thisMonth() ? "Only months that are over can be brought in."
        : !(t >= 0) || !(b >= 0) ? "The target and the billed amount must be numbers."
        : seen.has(k) ? "This CSM is in the file twice for the same month." : undefined;
      seen.add(k);
      return [{ row: at + 2 + i, name: who, month: m ?? "", target: round2(t || 0), billed: round2(b || 0), incentive: Math.max(0, round2(num(eligible) || 0)), paid: paidIn(note), remarks: note || null, ...(problem ? { problem } : {}) }];
    });
    if (rows.length) return rows;
  }
  throw new HttpError(400, "The headings CSM Name, Month, Target and Billed were not found in this file.");
}

/** POST /past/preview : reads the file and saves nothing. */
export const previewPast = async (req: Request, res: Response) => {
  try {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, "No file received.");
    const rows = readPast(req.body);
    const [people, have] = await Promise.all([
      prisma.user.findMany({ where: { ...withRole("CSM"), deleted_at: null }, select: { id: true, name: true } }),
      prisma.csmPastMonth.findMany({ select: { name: true, month: true } }),
    ]);
    const saved = new Set(have.map((h) => `${key(h.name)}|${monthKey(h.month)}`));
    return res.json({
      rows: rows.map((r) => ({ ...r, user_id: people.find((p) => key(p.name) === key(r.name))?.id ?? null, saved: saved.has(`${key(r.name)}|${r.month}`) })),
      people,
    });
  } catch (err) {
    return fail(res, err, "previewPast");
  }
};

const pastSchema = z.object({
  rows: z.array(z.object({
    name: z.string().trim().min(1).max(120), user_id: z.number().int().positive().nullable(), month: month.refine((m) => m < thisMonth(), "Only months that are over can be brought in."),
    target: z.number().min(0).max(9_999_999_999), billed: z.number().min(0).max(9_999_999_999), incentive: z.number().min(0).max(99_999_999), paid: z.number().min(0).max(99_999_999).nullable(), remarks: z.string().trim().max(500).nullable(),
  })).min(1, "Nothing to save.").max(2000),
});

/** POST /past : saves the rows; a CSM and month saved before is written over. */
export const savePast = async (req: Request, res: Response) => {
  try {
    const { rows } = pastSchema.parse(req.body);
    const months = [...new Set(rows.map((r) => r.month))];
    const decided = await prisma.csmIncentive.findFirst({ where: { month: { in: months.map(monthDate) } } });
    if (decided) throw new HttpError(409, `The incentive for ${monthName(monthKey(decided.month))} was decided from the bills here, so its totals cannot be brought in.`);
    const users = new Set((await prisma.user.findMany({ where: { id: { in: rows.flatMap((r) => r.user_id ?? []) } }, select: { id: true } })).map((u) => u.id));
    await prisma.$transaction(rows.map(({ month: m, ...r }) => {
      const data = { ...r, user_id: r.user_id && users.has(r.user_id) ? r.user_id : null };
      return prisma.csmPastMonth.upsert({ where: { name_month: { name: r.name, month: monthDate(m) } }, create: { ...data, month: monthDate(m) }, update: data });
    }));
    return res.json({ saved: rows.length });
  } catch (err) {
    return fail(res, err, "savePast");
  }
};

/** PATCH /past/:id {eligible, paid, reason} : settles a month from the file that nobody had marked. */
export const settlePast = async (req: Request, res: Response) => {
  try {
    const id = idOf(req.params.id);
    const d = z.object({ eligible: z.boolean(), paid: z.number().positive("Type what was paid.").max(99_999_999).nullish(), reason: z.string().trim().max(400).nullish() }).parse(req.body);
    if (d.eligible && !d.paid) throw new HttpError(400, "Type what was paid.");
    const { count } = await prisma.csmPastMonth.updateMany({
      where: { id },
      data: d.eligible ? { paid: d.paid!, remarks: d.reason || `Paid ${inr(d.paid!).slice(1)}` } : { paid: null, remarks: `Not Eligible${d.reason ? `: ${d.reason}` : ""}` },
    });
    if (!count) throw new HttpError(404, "Month not found");
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "settlePast");
  }
};

