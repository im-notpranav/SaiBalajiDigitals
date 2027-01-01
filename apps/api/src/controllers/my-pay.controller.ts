import { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { acrossBranches } from "../utils/branch-scope";
import { failPay, PayError } from "../utils/pay-error";
import { dayKey } from "../utils/work-allocation";
import { sentence } from "../services/notifications.service";
import { tellPayRole } from "../services/pay-alerts";
import type { PayLine } from "../services/payroll";
import { firstOf, monthKey, monthName, owedBy, workOut } from "../services/payroll-month";
import { sendSlips } from "./payroll.controller";

/** An employee's own pay (owner, 2026-12-30): payslips, advances and what they owe. Never anyone else's. */
const handle = (what: string, run: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
  try {
    // Every query below names the person, so their own records in another branch count too.
    await acrossBranches(() => run(req, res));
  } catch (err) {
    failPay(res, err, what);
  }
};
const MONTH = z.string({ required_error: "Pick the month." }).regex(/^20\d{2}-(0[1-9]|1[0-2])$/, "Pick the month.");

/** GET /api/my-pay */
export const myPay = handle("myPay", async (req, res) => {
  const user_id = req.user!.id;
  const [review, slips, advances, entries, messages] = await Promise.all([
    prisma.payrollMonth.findMany({ where: { status: "REVIEW" }, orderBy: { month: "desc" } }),
    prisma.payslip.findMany({ where: { user_id }, orderBy: { month: "desc" } }),
    prisma.salaryAdvance.findMany({ where: { user_id }, orderBy: { id: "desc" }, take: 50 }),
    prisma.loanEntry.findMany({ where: { user_id }, orderBy: [{ day: "desc" }, { id: "desc" }], take: 100 }),
    prisma.payMessage.findMany({ where: { user_id }, orderBy: { id: "asc" }, include: { sender: { select: { name: true } } } }),
  ]);
  const drafts = await Promise.all(review.map(async (r) => ({ month: monthKey(r.month), row: (await workOut(monthKey(r.month), user_id))[0] })));
  res.json({
    months: [
      ...drafts.filter((d) => d.row?.line).map((d) => ({ month: d.month, status: "DRAFT", line: d.row!.line!, paid_at: null })),
      ...slips.map((s) => ({ month: monthKey(s.month), status: s.paid_at ? "PAID" : "APPROVED", line: s.line as unknown as PayLine, paid_at: s.paid_at })),
    ],
    advances: advances.map((a) => ({ id: a.id, amount: Number(a.amount), reason: a.reason, status: a.status, decision_note: a.decision_note, paid_at: a.paid_at, cut: a.payslip_id !== null, created_at: a.created_at })),
    owed: await owedBy(user_id),
    loan_entries: entries.map((e) => ({ id: e.id, kind: e.kind, amount: Number(e.amount), day: dayKey(e.day), note: e.note })),
    messages: messages.map((m) => ({ id: m.id, month: monthKey(m.month), body: m.body, sender: m.sender.name, mine: m.sender_id === user_id, created_at: m.created_at })),
  });
});

/** GET /api/my-pay/payslips/:month */
export const myPayslip = handle("myPayslip", async (req, res) => {
  await sendSlips(res, MONTH.parse(req.params.month), req.user!.id);
});

/** POST /api/my-pay/advances */
export const askAdvance = handle("askAdvance", async (req, res) => {
  const b = z
    .object({
      amount: z.number({ required_error: "Enter the amount.", invalid_type_error: "Enter the amount." }).int("Enter whole rupees.").min(1, "Enter the amount.").max(9_999_999, "That amount is too large."),
      reason: z.string({ required_error: "Write the reason." }).trim().min(3, "Write the reason.").max(500),
    })
    .parse(req.body);
  const row = await prisma.$transaction(async (tx) => {
    // One at a time per person, so a double tap makes one request.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7341, ${req.user!.id}::int)`;
    if (await tx.salaryAdvance.count({ where: { user_id: req.user!.id, status: "PENDING" } })) throw new PayError(409, "You have a request waiting already. Cancel it to ask for a different amount.");
    return tx.salaryAdvance.create({ data: { ...b, user_id: req.user!.id } });
  });
  await tellPayRole("ADMIN", `Salary advance: ${req.user!.name}`, `${req.user!.name} asks for ₹${b.amount.toLocaleString("en-IN")}. ${sentence(b.reason)}`, `salary-advances/${row.id}`);
  res.status(201).json({ ok: true });
});
/** POST /api/my-pay/advances/:id/cancel */
export const cancelAdvance = handle("cancelAdvance", async (req, res) => {
  const { count } = await prisma.salaryAdvance.updateMany({ where: { id: Number(req.params.id) || 0, user_id: req.user!.id, status: "PENDING" }, data: { status: "CANCELLED" } });
  if (!count) throw new PayError(409, "This request is already decided or cancelled.");
  res.json({ ok: true });
});

/** POST /api/my-pay/messages {month, body}: a question to the Admin about a payslip. */
export const askAboutPay = handle("askAboutPay", async (req, res) => {
  const b = z.object({ month: MONTH, body: z.string({ required_error: "Write your question." }).trim().min(2, "Write your question.").max(1000) }).parse(req.body);
  const month = firstOf(b.month);
  if (!(await prisma.payrollMonth.count({ where: { month } }))) throw new PayError(409, `There is no payslip for ${monthName(b.month)} yet.`);
  await prisma.payMessage.create({ data: { month, user_id: req.user!.id, sender_id: req.user!.id, body: b.body } });
  await tellPayRole("ADMIN", `Question about pay: ${req.user!.name}`, `${monthName(b.month)}: ${sentence(b.body)}`, `payroll/${b.month}/${req.user!.id}`);
  res.status(201).json({ ok: true });
});
