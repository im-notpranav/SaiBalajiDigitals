import type { Request, Response } from "express";
import * as xlsx from "xlsx";
import { z } from "zod";
import { workbook, type Cell } from "../services/styled-xlsx";
import { fyStartOf, monthsOf, parseRange, round2, todayIst } from "../utils/report-range";
import { prisma } from "../utils/prisma";

/**
 * What it costs to make each line item, and the fixed monthly costs (owner, 2026-12-28). Every
 * route is behind requireSuperAdmin: nobody else may learn that these figures exist.
 */
const nameKey = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (s: string) => DAY.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const dateOf = (s: string) => new Date(`${s}T00:00:00Z`);
const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const fail = (res: Response, err: unknown, where: string) => {
  console.error(where, err);
  return res.status(500).json({ message: "Internal server error" });
};
const bad = (res: Response, message: string) => res.status(400).json({ message });

async function items() {
  const [media, used] = await Promise.all([
    prisma.media.findMany({ select: { id: true, name: true, is_active: true, per_piece: true, rate_varies: true, standard_rate: true, is_transport: true, productionRates: { orderBy: { effective_from: "desc" } } }, orderBy: { name: "asc" } }),
    prisma.orderItem.groupBy({ by: ["media"], _count: { _all: true } }),
  ]);
  const lines = new Map<string, number>();
  for (const u of used) lines.set(nameKey(u.media), (lines.get(nameKey(u.media)) ?? 0) + u._count._all);
  const today = todayIst();
  return media
    .map((m) => {
      const history = m.productionRates.map((r) => ({ id: r.id, rate: Number(r.rate), per_piece: r.per_piece, from: dayOf(r.effective_from), note: r.note }));
      // What stands in while no cost is typed (services/profit.ts): the standard rate, unless it is 1.
      const standard = m.standard_rate == null || m.rate_varies || Number(m.standard_rate) === 1 ? null : Number(m.standard_rate);
      return { id: m.id, name: m.name, is_active: m.is_active, per_piece: m.per_piece, rate_varies: m.rate_varies, is_transport: m.is_transport, instead: history.length || m.is_transport ? null : standard, lines: lines.get(nameKey(m.name)) ?? 0, now: history.find((h) => h.from <= today) ?? history[history.length - 1] ?? null, history };
    })
    .filter((m) => m.is_active || m.lines > 0 || m.history.length > 0);
}

export const listCosts = async (_req: Request, res: Response) => {
  try {
    return res.json({ items: await items() });
  } catch (err) {
    return fail(res, err, "listCosts");
  }
};

const rateSchema = z.object({
  rate: z.number().min(0, "The cost cannot be below zero.").max(9_999_999),
  from: z.string().refine(isDay, "Pick the date it starts.").optional(),
  note: z.string().trim().max(300).optional().nullable(),
});

type Save = { media_id: number; per_piece: boolean; rate: number; from: string; note?: string | null };
const saveRate = (s: Save, by: number) => {
  const data = { rate: round2(s.rate), per_piece: s.per_piece, note: s.note || null, created_by: by };
  return prisma.productionRate.upsert({
    where: { media_id_effective_from: { media_id: s.media_id, effective_from: dateOf(s.from) } },
    create: { media_id: s.media_id, effective_from: dateOf(s.from), ...data },
    update: data,
  });
};

/** PUT /:mediaId {rate, from?, note?}: a new cost from a date, or a correction of the one from that date. */
export const setCost = async (req: Request, res: Response) => {
  try {
    const parsed = rateSchema.safeParse(req.body);
    if (!parsed.success) return bad(res, parsed.error.issues[0]?.message ?? "Type the cost.");
    const media = await prisma.media.findUnique({ where: { id: Number(req.params.mediaId) || 0 }, select: { id: true, per_piece: true } });
    if (!media) return res.status(404).json({ message: "That line item is no longer in the Master Library." });
    await saveRate({ media_id: media.id, per_piece: media.per_piece, rate: parsed.data.rate, from: parsed.data.from ?? todayIst(), note: parsed.data.note }, req.user!.id);
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "setCost");
  }
};

export const removeCost = async (req: Request, res: Response) => {
  try {
    const { count } = await prisma.productionRate.deleteMany({ where: { id: Number(req.params.id) || 0 } });
    return count ? res.json({ ok: true }) : res.status(404).json({ message: "It is removed already." });
  } catch (err) {
    return fail(res, err, "removeCost");
  }
};

const lineSchema = z.object({ rate: rateSchema.shape.rate, per_piece: z.boolean() });

/** PUT /lines/:itemId {rate, per_piece}: what this one line of an order cost, in place of the usual cost. */
export const setLineCost = async (req: Request, res: Response) => {
  try {
    const parsed = lineSchema.safeParse(req.body);
    if (!parsed.success) return bad(res, parsed.error.issues[0]?.message ?? "Type the cost.");
    const line = await prisma.orderItem.findUnique({ where: { id: Number(req.params.itemId) || 0 }, select: { id: true, qty: true, total_sft: true } });
    if (!line) return res.status(404).json({ message: "This line is no longer on the order." });
    if (parsed.data.rate > 0 && !Number(parsed.data.per_piece ? line.qty : line.total_sft)) return bad(res, "This line has no size. Give its cost per piece.");
    const data = { rate: round2(parsed.data.rate), per_piece: parsed.data.per_piece, created_by: req.user!.id, updated_at: new Date() };
    await prisma.orderItemCost.upsert({ where: { order_item_id: line.id }, create: { order_item_id: line.id, ...data }, update: data });
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "setLineCost");
  }
};

/** DELETE /lines/:itemId: the line goes back to the usual cost of its line item. */
export const removeLineCost = async (req: Request, res: Response) => {
  try {
    await prisma.orderItemCost.deleteMany({ where: { order_item_id: Number(req.params.itemId) || 0 } });
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "removeLineCost");
  }
};

const HEAD = ["Line item", "Charged by", "Present cost", "New cost", "Valid from (dd-mm-yyyy)"];

export const costTemplate = async (_req: Request, res: Response) => {
  try {
    const list = await items();
    const rows = list.map((m): Cell[] => [m.name, m.per_piece ? "Piece" : "Sq ft", m.now ? { inr: m.now.rate } : "", "", ""]);
    const file = await workbook([
      { name: "Production costs", title: "Sai Balaji Digitals - Production costs (confidential)", note: "Type the cost in the New cost column. Leave a row's New cost empty to skip it. An empty date means today. 0 means it costs nothing to make.", head: HEAD, widths: [40, 12, 16, 16, 24], left: [0], rows, empty: "No line items", freeze: 1, report: true },
    ]);
    res.setHeader("Content-Disposition", `attachment; filename="Production costs ${todayIst()}.xlsx"`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    return res.send(file);
  } catch (err) {
    return fail(res, err, "costTemplate");
  }
};

/** One row as typed. `row` is its place in the sheet, so the page can point at it. */
interface Typed {
  row: number;
  media: string;
  rate: string;
  from: string;
}

/** A date as typed: 28-12-2026, 28/12/2026, 2026-12-28, or the number Excel keeps for one. */
function dayFrom(v: string): string | null {
  const s = v.trim();
  if (!s) return todayIst();
  if (isDay(s)) return s;
  if (/^\d{5}(\.0+)?$/.test(s)) return dayOf(new Date((Number(s) - 25_569) * 86_400_000));
  const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  const day = m ? `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}` : "";
  return isDay(day) ? day : null;
}

async function check(rows: Typed[]) {
  const media = new Map((await prisma.media.findMany({ select: { id: true, name: true, per_piece: true } })).map((m) => [nameKey(m.name), m]));
  const seen = new Set<string>();
  const good: (Save & { row: number; media: string })[] = [];
  const wrong: (Typed & { problem: string })[] = [];
  for (const r of rows) {
    const m = media.get(nameKey(r.media));
    const typed = r.rate.replace(/[₹,\s]/g, "");
    const from = dayFrom(r.from);
    const key = `${m?.id}|${from}`;
    const problem =
      !m ? "This line item is not in the Master Library."
      : !/^\d+(\.\d+)?$/.test(typed) || Number(typed) > 9_999_999 ? "The cost must be a number, 0 or more."
      : !from ? "Write the date as dd-mm-yyyy."
      : seen.has(key) ? "This line item is on the sheet twice for the same date."
      : null;
    if (problem) wrong.push({ ...r, problem });
    else {
      seen.add(key);
      good.push({ row: r.row, media: m!.name, media_id: m!.id, per_piece: m!.per_piece, rate: round2(Number(typed)), from: from! });
    }
  }
  return { good, wrong };
}

/** POST /preview: reads the sheet and saves nothing. */
export const previewCosts = async (req: Request, res: Response) => {
  try {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return bad(res, "No file received.");
    let grid: unknown[][];
    try {
      const wb = xlsx.read(req.body, { type: "buffer", sheetRows: 10_000, cellFormula: false, cellHTML: false });
      grid = xlsx.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]!]!, { header: 1, defval: "", raw: true, blankrows: true });
    } catch {
      return bad(res, "This file could not be read. Upload the Excel sheet downloaded from this page.");
    }
    const at = grid.findIndex((r) => r.some((c) => nameKey(String(c)) === "line item") && r.some((c) => nameKey(String(c)) === "new cost"));
    if (at < 0) return bad(res, "The headings Line item and New cost were not found. Use the sheet downloaded from this page.");
    const col = (test: (h: string) => boolean) => grid[at]!.findIndex((c) => test(nameKey(String(c))));
    const [media, rate, from] = [col((h) => h === "line item"), col((h) => h === "new cost"), col((h) => h.startsWith("valid from"))];
    const typed = grid.slice(at + 1).flatMap((r, i): Typed[] => {
      const text = (c: number) => (c < 0 ? "" : String(r[c] ?? "").trim());
      return text(rate) ? [{ row: at + 2 + i, media: text(media), rate: text(rate), from: text(from) }] : [];
    });
    if (!typed.length) return bad(res, "No new cost is typed on the sheet.");
    if (typed.length > 5000) return bad(res, "At most 5,000 rows in one sheet.");
    return res.json(await check(typed));
  } catch (err) {
    return fail(res, err, "previewCosts");
  }
};

const uploadSchema = z.object({ rows: z.array(z.object({ row: z.number().int(), media: z.string().max(300), rate: z.string().max(40), from: z.string().max(40) })).min(1).max(5000), save: z.boolean() });

/** POST /rows {rows, save}: checks corrected rows, and saves them once every one is right. */
export const saveCosts = async (req: Request, res: Response) => {
  try {
    const parsed = uploadSchema.safeParse(req.body);
    if (!parsed.success) return bad(res, "The rows could not be read. Upload the sheet again.");
    const checked = await check(parsed.data.rows);
    if (!parsed.data.save || checked.wrong.length) return res.status(parsed.data.save ? 400 : 200).json({ ...checked, ...(parsed.data.save ? { message: "Correct or remove the wrong rows first." } : {}) });
    await prisma.$transaction(checked.good.map((g) => saveRate(g, req.user!.id)));
    return res.json({ saved: checked.good.length });
  } catch (err) {
    return fail(res, err, "saveCosts");
  }
};

// ---------------------------------------------------------------------------------------
// Fixed monthly costs
// ---------------------------------------------------------------------------------------

const MONTH = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Pick the month.");
const overheadSchema = z.object({ month: MONTH, label: z.string().trim().min(2, "Write what the cost is.").max(120), amount: z.number().positive("The amount must be more than zero.").max(9_999_999_999), note: z.string().trim().max(300).optional().nullable(), /** Null for a head office cost. Left out, it stays as it was. */ branch_id: z.number().int().positive().nullable().optional() });

/** The financial year's months, each with its costs and the salaries already paid through payment requests. */
export const listOverheads = async (req: Request, res: Response) => {
  try {
    const from = req.fy ? `${req.fy.start_year}-04-01` : fyStartOf(todayIst());
    const r = parseRange({ from, to: `${Number(from.slice(0, 4)) + 1}-03-31` });
    const paidThen = { gte: r.start, lt: r.end };
    const [rows, salaries, payslips, advances] = await Promise.all([
      prisma.overheadCost.findMany({ where: { month: { gte: r.dateFrom, lte: r.dateTo } }, orderBy: [{ amount: "desc" }, { id: "asc" }], include: { branch: { select: { name: true } } } }),
      prisma.paymentRequest.findMany({ where: { status: { in: ["PAID", "CLOSED"] }, category: { in: ["SALARY_ADVANCE", "SALARY_AMOUNT"] }, paid_at: { gte: r.start, lt: r.end } }, select: { paid_at: true, paid_amount: true, amount: true } }),
      // Payroll's own (2026-12-30): an advance when it was paid, and the rest of the salary with the payslip.
      prisma.payslip.findMany({ where: { paid_at: paidThen }, select: { paid_at: true, net: true } }),
      prisma.salaryAdvance.findMany({ where: { status: "PAID", paid_at: paidThen }, select: { paid_at: true, amount: true } }),
    ]);
    const months = monthsOf(r).map((month) => {
      const own = rows.filter((x) => dayOf(x.month).startsWith(month)).map((x) => ({ id: x.id, label: x.label, amount: Number(x.amount), note: x.note, branch_id: x.branch_id, branch: x.branch?.name ?? null }));
      const paid = [...salaries.map((s) => ({ at: s.paid_at!, amount: s.paid_amount ?? s.amount })), ...payslips.map((s) => ({ at: s.paid_at!, amount: s.net })), ...advances.map((s) => ({ at: s.paid_at!, amount: s.amount }))]
        .filter((s) => new Date(s.at.getTime() + 330 * 60_000).toISOString().startsWith(month));
      return { month, total: round2(own.reduce((s, x) => s + x.amount, 0)), rows: own, salary_paid: round2(paid.reduce((s, x) => s + Number(x.amount), 0)) };
    });
    return res.json({ months });
  } catch (err) {
    return fail(res, err, "listOverheads");
  }
};

/** POST adds a cost; PUT /:id changes one. */
export const saveOverhead = async (req: Request, res: Response) => {
  try {
    const parsed = overheadSchema.safeParse(req.body);
    if (!parsed.success) return bad(res, parsed.error.issues[0]?.message ?? "Type the cost.");
    const { month, label, amount, note, branch_id } = parsed.data;
    if (branch_id && !(await prisma.branch.count({ where: { id: branch_id } }))) return bad(res, "That branch is not in the list. Reload and try again.");
    const data = { month: dateOf(`${month}-01`), label, amount: round2(amount), note: note || null, branch_id };
    if (!req.params.id) await prisma.overheadCost.create({ data: { ...data, created_by: req.user!.id } });
    else if (!(await prisma.overheadCost.updateMany({ where: { id: Number(req.params.id) || 0 }, data })).count) return res.status(404).json({ message: "It was removed." });
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "saveOverhead");
  }
};

export const removeOverhead = async (req: Request, res: Response) => {
  try {
    const { count } = await prisma.overheadCost.deleteMany({ where: { id: Number(req.params.id) || 0 } });
    return count ? res.json({ ok: true }) : res.status(404).json({ message: "It is removed already." });
  } catch (err) {
    return fail(res, err, "removeOverhead");
  }
};

/** POST /overheads/copy {month}: the month before's costs, for those names not typed yet. */
export const copyOverheads = async (req: Request, res: Response) => {
  try {
    const parsed = MONTH.safeParse(req.body?.month);
    if (!parsed.success) return bad(res, "Pick the month.");
    const to = dateOf(`${parsed.data}-01`);
    const from = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth() - 1, 1));
    const [before, now] = await Promise.all([prisma.overheadCost.findMany({ where: { month: from } }), prisma.overheadCost.findMany({ where: { month: to } })]);
    // Two branches may each have a "Rent".
    const key = (x: { label: string; branch_id: number | null }) => `${x.branch_id ?? ""}|${nameKey(x.label)}`;
    const have = new Set(now.map(key));
    const add = before.filter((x) => !have.has(key(x)));
    if (!add.length) return bad(res, before.length ? "Every cost of the month before is here already." : "The month before has no costs to copy.");
    await prisma.overheadCost.createMany({ data: add.map((x) => ({ month: to, label: x.label, amount: x.amount, note: x.note, branch_id: x.branch_id, created_by: req.user!.id })) });
    return res.json({ copied: add.length });
  } catch (err) {
    return fail(res, err, "copyOverheads");
  }
};
