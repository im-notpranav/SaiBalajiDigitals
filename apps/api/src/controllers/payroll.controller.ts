import { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { getSetting, setSetting, SETTINGS } from "../utils/app-settings";
import { moveMoney } from "../utils/bank-ledger";
import { attendanceMonth } from "../utils/attendance-month";
import { empCode } from "../utils/emp-code";
import { failPay, PayError } from "../utils/pay-error";
import { contentDisposition } from "../utils/payment-files";
import { istDay } from "../utils/report-range";
import { ROLE_LABEL } from "../utils/roles";
import { dayQuery } from "../utils/validators";
import { addDays, dayKey, formatMinutes, parseDay, todayIST } from "../utils/work-allocation";
import { notifyUser, sentence } from "../services/notifications.service";
import { tellPayRole } from "../services/pay-alerts";
import { LOAN_CUTS, type PayLine } from "../services/payroll";
import { firstOf, isOver, lockPayroll, monthDates, monthKey, monthName, monthSpan, owedBy, refuseIfApproved, runningMonth, salariesOf, salaryWithTarget, withoutAccount, workOut, type PayRow } from "../services/payroll-month";
import { payslipPdf, type Slip } from "../services/payslip-pdf";
import { workbook } from "../services/styled-xlsx";

/**
 * Payroll for the office (owner, 2026-12-30; docs/planning/PAYROLL_PLAN.md). The Admin sets salaries,
 * changes pay and approves; Cost Control prepares the month, pays and keeps the loans; the Accountant
 * reads and downloads. What an employee sees of their own pay is in my-pay.controller.ts.
 */
const MONTH = z.string({ required_error: "Pick the month." }).regex(/^20\d{2}-(0[1-9]|1[0-2])$/, "Pick the month.");
const person = z.number({ required_error: "Pick the person." }).int().positive();
/** Whole rupees, so a payslip's lines always add up. */
const money = z.number({ required_error: "Enter the amount.", invalid_type_error: "Enter the amount." }).int("Enter whole rupees.").min(1, "Enter the amount.").max(9_999_999, "That amount is too large.");
const text = (what: string) => z.string({ required_error: what }).trim().min(3, what).max(500);
const reference = z.string().trim().max(64).nullish();
const idOf = (raw: unknown) => {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id < 1) throw new PayError(400, "Invalid id.");
  return id;
};
type Tx = Prisma.TransactionClient;
/** One change to pay at a time in the whole company, with the person's name on the audit trail. */
const change = <T>(req: Request, run: (tx: Tx) => Promise<T>) =>
  prisma.$transaction(async (tx) => {
    await lockPayroll(tx);
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(req.user!.id)}, true)`;
    return run(tx);
  }, { timeout: 60_000, maxWait: 15_000 });
const handle = (what: string, run: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
  try {
    await run(req, res);
  } catch (err) {
    failPay(res, err, what);
  }
};
const quietly = (p: Promise<unknown>) => p.catch((err) => console.error("[payroll] notify:", err));
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

const bankOf = async (tx: Tx, id: number) => {
  const bank = await tx.bankAccount.findFirst({ where: { id, status: "ACTIVE" }, select: { id: true, short_name: true } });
  if (!bank) throw new PayError(400, "Pick a bank that is in use.");
  return bank;
};
const staffMember = async (tx: Tx, id: number) => {
  const u = await tx.user.findFirst({ where: { id, role: { not: "CLIENT" }, deleted_at: null }, select: { id: true, name: true } });
  if (!u) throw new PayError(404, "Person not found.");
  return u;
};

// ---------------------------------------------------------------------------------------
// People and salaries
// ---------------------------------------------------------------------------------------

/** GET /api/payroll/people */
export const listPeople = handle("listPeople", async (_req, res) => {
  const [people, owed] = await Promise.all([
    prisma.user.findMany({
      where: { role: { not: "CLIENT" }, deleted_at: null, OR: [{ is_active: true }, { salaryRates: { some: {} } }, { loanEntries: { some: {} } }] },
      select: { id: true, name: true, username: true, role: true, is_active: true, is_super_admin: true, created_at: true, payProfile: true },
      orderBy: { name: "asc" },
    }),
    prisma.loanEntry.groupBy({ by: ["user_id"], _sum: { amount: true } }),
  ]);
  const month = runningMonth();
  const ids = people.map((p) => p.id);
  const [salaries, machine, target] = await Promise.all([salariesOf(ids), prisma.bioPerson.findMany({ where: { user_id: { in: ids } }, orderBy: { number: "asc" }, select: { user_id: true, number: true } }), salaryWithTarget(ids, month)]);
  res.json({
    people: people.map((p) => {
      const rates = salaries.get(p.id) ?? [];
      return {
        id: p.id,
        name: p.name,
        emp_code: empCode(p.username),
        role: p.role,
        is_active: p.is_active,
        on_payroll: p.payProfile?.on_payroll ?? !p.is_super_admin,
        joined_on: p.payProfile?.joined_on ? dayKey(p.payProfile.joined_on) : null,
        /** What counts when no joining date is typed. */
        added_on: istDay(p.created_at),
        left_on: p.payProfile?.left_on ? dayKey(p.payProfile.left_on) : null,
        /** Given on the Attendance page, under Machines. */
        machine_no: machine.filter((m) => m.user_id === p.id).map((m) => m.number).join(", ") || null,
        /** The Super Admin sets it with the CSM target, so it is not typed here. */
        with_target: target.some((t) => t.id === p.id),
        ot_rate: p.payProfile?.ot_rate == null ? null : Number(p.payProfile.ot_rate),
        salary: rates.find((r) => r.from_month <= month)?.amount ?? null,
        rates,
        owed: Number(owed.find((o) => o.user_id === p.id)?._sum.amount ?? 0),
      };
    }),
  });
});

const profileSchema = z.object({
  on_payroll: z.boolean(),
  joined_on: dayQuery.nullable(),
  left_on: dayQuery.nullable(),
  ot_rate: z.number().min(0).max(5000, "That rate is too large.").nullable(),
});
/** PUT /api/payroll/people/:id (Admin) */
export const saveProfile = handle("saveProfile", async (req, res) => {
  const user_id = idOf(req.params.id);
  const { joined_on, left_on, ...rest } = profileSchema.partial().parse(req.body);
  const row = {
    ...rest,
    ...(joined_on !== undefined ? { joined_on: joined_on && parseDay(joined_on) } : {}),
    ...(left_on !== undefined ? { left_on: left_on && parseDay(left_on) } : {}),
  };
  await change(req, async (tx) => {
    await staffMember(tx, user_id);
    const saved = await tx.payProfile.upsert({ where: { user_id }, create: { user_id, ...row }, update: row });
    if (saved.joined_on && saved.left_on && saved.left_on < saved.joined_on) throw new PayError(400, "The last working day is before the joining date.");
  });
  res.json({ ok: true });
});

/** PUT /api/payroll/salaries (Admin): one or many people's monthly salary from a month on. */
export const saveSalaries = handle("saveSalaries", async (req, res) => {
  const b = z.object({ from_month: MONTH, rows: z.array(z.object({ user_id: person, amount: money })).min(1, "Type at least one salary.").max(500) }).parse(req.body);
  const from_month = firstOf(b.from_month);
  await change(req, async (tx) => {
    await refuseIfApproved(b.from_month, tx);
    const fixed = await salaryWithTarget(b.rows.map((r) => r.user_id), b.from_month, tx);
    if (fixed.length) throw new PayError(409, `The Super Admin sets the salary of ${fixed.map((u) => u.name).join(", ")} with the CSM target, so it cannot be typed here.`);
    for (const r of b.rows) {
      await staffMember(tx, r.user_id);
      await tx.salaryRate.upsert({
        where: { user_id_from_month: { user_id: r.user_id, from_month } },
        create: { user_id: r.user_id, from_month, amount: r.amount, set_by: req.user!.id },
        update: { amount: r.amount, set_by: req.user!.id },
      });
    }
  });
  res.json({ ok: true, count: b.rows.length });
});

// ---------------------------------------------------------------------------------------
// The month
// ---------------------------------------------------------------------------------------

const slipInclude = { user: { select: { name: true, username: true, role: true } }, bank: { select: { short_name: true } } } satisfies Prisma.PayslipInclude;
type SlipRow = Prisma.PayslipGetPayload<{ include: typeof slipInclude }>;
const slipOut = (s: SlipRow) => ({
  user_id: s.user_id,
  name: s.user.name,
  emp_code: empCode(s.user.username),
  role: s.user.role as string,
  line: s.line as unknown as PayLine,
  problems: [] as string[],
  notes: [] as string[],
  payslip_id: s.id as number | null,
  paid_at: s.paid_at,
  bank: s.bank?.short_name ?? null,
  reference: s.reference,
});
const slipsOf = (month: string, user_id?: number) =>
  prisma.payslip.findMany({ where: { month: firstOf(month), ...(user_id ? { user_id } : {}) }, include: slipInclude, orderBy: { user: { name: "asc" } } });
const draftOut = ({ advance_ids: _ids, ...r }: PayRow) => ({ ...r, payslip_id: null as number | null, paid_at: null as Date | null, bank: null as string | null, reference: null as string | null });

const monthParam = (req: Request) => {
  const m = MONTH.safeParse(req.params.month);
  if (!m.success) throw new PayError(400, "Pick the month.");
  return m.data;
};
async function monthRows(month: string) {
  if (month < (await getSetting("payroll_start_month"))) throw new PayError(400, `Payroll starts in ${monthName(await getSetting("payroll_start_month"))}.`);
  if (month > runningMonth()) throw new PayError(400, "That month has not come yet.");
  const state = await prisma.payrollMonth.findUnique({ where: { month: firstOf(month) } });
  const rows = state?.status === "APPROVED" ? (await slipsOf(month)).map(slipOut) : (await workOut(month)).map(draftOut);
  return { state, rows };
}
const netOf = (rows: { line: PayLine | null }[]) => rows.reduce((s, r) => s + (r.line?.net ?? 0), 0);

/** GET /api/payroll/months: every payroll month so far, newest first. */
export const listMonths = handle("listMonths", async (_req, res) => {
  const start = await getSetting("payroll_start_month");
  const [states, sums, paid] = await Promise.all([
    prisma.payrollMonth.findMany(),
    prisma.payslip.groupBy({ by: ["month"], _sum: { net: true }, _count: { _all: true } }),
    prisma.payslip.groupBy({ by: ["month"], where: { paid_at: { not: null } }, _count: { _all: true } }),
  ]);
  const months = [];
  for (let m = runningMonth(); m >= start; m = addDays(`${m}-01`, -1).slice(0, 7)) {
    const is = (r: { month: Date }) => monthKey(r.month) === m;
    const sum = sums.find(is);
    months.push({ month: m, status: states.find(is)?.status ?? "OPEN", people: sum?._count._all ?? null, net: sum ? Number(sum._sum.net) : null, paid: paid.find(is)?._count._all ?? 0 });
  }
  res.json({ start_month: start, months });
});

/** GET /api/payroll/months/:month */
export const getMonth = handle("getMonth", async (req, res) => {
  const month = monthParam(req);
  const { state, rows } = await monthRows(month);
  const messages = await prisma.payMessage.findMany({ where: { month: firstOf(month) }, orderBy: { id: "asc" }, include: { sender: { select: { name: true } } } });
  res.json({
    month,
    status: state?.status ?? "OPEN",
    over: isOver(month),
    rows: rows.map((r) => {
      const talk = messages.filter((m) => m.user_id === r.user_id);
      return { ...r, messages: talk.length, /** The employee wrote last. */ asks: talk.length > 0 && talk.at(-1)!.sender_id === r.user_id };
    }),
    net: netOf(rows),
    no_account: state?.status === "APPROVED" ? [] : await withoutAccount(month),
  });
});

const whoFailed = (rows: PayRow[]) => rows.filter((r) => r.problems.length);
/** Refuses with the first few names, so the person knows where to look. */
function refuseProblems(rows: PayRow[]) {
  const bad = whoFailed(rows);
  if (bad.length) throw new PayError(409, `${bad.length} ${bad.length === 1 ? "person has" : "people have"} something to put right first: ${bad.slice(0, 3).map((r) => `${r.name} (${r.problems[0]!.replace(/\.$/, "")})`).join(", ")}${bad.length > 3 ? " and more" : ""}.`);
  if (!rows.length) throw new PayError(409, "Nobody is on payroll in this month.");
}
/** Loans run from one month to the next, so an earlier month is always closed first. */
async function refuseIfEarlierOpen(month: string) {
  const start = await getSetting("payroll_start_month");
  if (month < start) throw new PayError(400, `Payroll starts in ${monthName(start)}.`);
  const before = addDays(`${month}-01`, -1).slice(0, 7);
  if (before >= start && (await prisma.payrollMonth.findUnique({ where: { month: firstOf(before) } }))?.status !== "APPROVED") throw new PayError(409, `Finish ${monthName(before)} first.`);
}

/** POST /api/payroll/months/:month/send: Cost Control has prepared it. */
export const sendMonth = handle("sendMonth", async (req, res) => {
  const month = monthParam(req);
  if (!isOver(month)) throw new PayError(409, `${monthName(month)} is not over yet.`);
  await refuseIfEarlierOpen(month);
  const rows = await change(req, async (tx) => {
    if (await tx.payrollMonth.findUnique({ where: { month: firstOf(month) } })) throw new PayError(409, "This month was sent already.");
    const rows = await workOut(month);
    refuseProblems(rows);
    await tx.payrollMonth.create({ data: { month: firstOf(month), status: "REVIEW", sent_by: req.user!.id, sent_at: new Date() } });
    return rows;
  });
  await tellPayRole("ADMIN", `Payroll to approve: ${monthName(month)}`, `${req.user!.name} prepared the salaries of ${rows.length} people. Check them and approve.`, `payroll/${month}`);
  await quietly(
    prisma.notification.createMany({
      data: rows.map((r) => ({ user_id: r.user_id, title: `Draft payslip: ${monthName(month)}`, body: "Check your days and pay. Ask on the page if something is not right.", kind: "info", link: "my-pay" })),
    }),
  );
  res.json({ ok: true });
});

/** POST /api/payroll/months/:month/return: the Admin sends it back to Cost Control. */
export const returnMonth = handle("returnMonth", async (req, res) => {
  const month = monthParam(req);
  const { reason } = z.object({ reason: text("Write what to put right.") }).parse(req.body);
  await change(req, async (tx) => {
    if (!(await tx.payrollMonth.deleteMany({ where: { month: firstOf(month), status: "REVIEW" } })).count) throw new PayError(409, "This month is not waiting for approval.");
  });
  await tellPayRole("COST_CONTROL_MANAGER", `Payroll sent back: ${monthName(month)}`, sentence(reason), `payroll/${month}`);
  res.json({ ok: true });
});

/** POST /api/payroll/months/:month/approve {net}: makes the payslips. `net` is the total the Admin saw. */
export const approveMonth = handle("approveMonth", async (req, res) => {
  const month = monthParam(req);
  const { net } = z.object({ net: z.number() }).parse(req.body);
  await refuseIfEarlierOpen(month);
  const at = firstOf(month);
  const lastDay = parseDay(addDays(dayKey(monthSpan(month).to), -1));
  const rows = await change(req, async (tx) => {
    if ((await tx.payrollMonth.findUnique({ where: { month: at } }))?.status !== "REVIEW") throw new PayError(409, "This month is not waiting for approval.");
    const rows = await workOut(month);
    refuseProblems(rows);
    if (netOf(rows) !== net) throw new PayError(409, "The figures changed since you opened this page. Look at them again, then approve.");
    await tx.payrollMonth.update({ where: { month: at }, data: { status: "APPROVED", approved_by: req.user!.id, approved_at: new Date() } });
    for (const { user_id, line, advance_ids } of rows as (PayRow & { line: PayLine })[]) {
      const slip = await tx.payslip.create({ data: { month: at, user_id, line: line as unknown as Prisma.InputJsonValue, net: line.net } });
      const entry = { user_id, day: lastDay, payslip_id: slip.id, created_by: req.user!.id };
      if (line.loan_cut) await tx.loanEntry.create({ data: { ...entry, kind: "CUT", amount: -line.loan_cut } });
      if (line.advances > line.advance_cut) await tx.loanEntry.create({ data: { ...entry, kind: "ADVANCE_LEFT", amount: line.advances - line.advance_cut } });
      if (advance_ids.length) await tx.salaryAdvance.updateMany({ where: { id: { in: advance_ids } }, data: { payslip_id: slip.id } });
    }
    return rows;
  });
  await tellPayRole("COST_CONTROL_MANAGER", `Payroll approved: ${monthName(month)}`, `${rows.length} salaries can be paid now, ${rupees(net)} in all.`, `payroll/${month}`);
  await tellPayRole("ACCOUNTS", `Payslips ready: ${monthName(month)}`, `The payslips of ${rows.length} people can be downloaded.`, `payroll/${month}`);
  await quietly(prisma.notification.createMany({ data: rows.map((r) => ({ user_id: r.user_id, title: `Payslip ready: ${monthName(month)}`, body: "Your payslip is ready to see and download.", kind: "success", link: "my-pay" })) }));
  res.json({ ok: true, people: rows.length });
});

/** POST /api/payroll/months/:month/reopen: only the newest approved month, and only while nobody is paid. */
export const reopenMonth = handle("reopenMonth", async (req, res) => {
  const month = monthParam(req);
  const at = firstOf(month);
  await change(req, async (tx) => {
    if ((await tx.payrollMonth.findUnique({ where: { month: at } }))?.status !== "APPROVED") throw new PayError(409, "This month is not approved.");
    if (await tx.payrollMonth.count({ where: { month: { gt: at } } })) throw new PayError(409, "A later month was sent already, so this one stays as it is.");
    if (await tx.payslip.count({ where: { month: at, paid_at: { not: null } } })) throw new PayError(409, "Some salaries of this month are paid, so it stays as it is. Use a change in the next month instead.");
    // The loan cuts go with the payslips, and the advances wait to be cut again.
    await tx.payslip.deleteMany({ where: { month: at } });
    await tx.payrollMonth.update({ where: { month: at }, data: { status: "REVIEW", approved_by: null, approved_at: null } });
  });
  res.json({ ok: true });
});

/** POST /api/payroll/months/:month/adjustments (Admin): adds to or takes off one person's pay. */
export const addAdjustment = handle("addAdjustment", async (req, res) => {
  const month = monthParam(req);
  const b = z.object({ user_id: person, amount: z.number().int("Enter whole rupees.").min(-9_999_999).max(9_999_999).refine((n) => n !== 0, "Enter the amount."), reason: text("Write the reason.") }).parse(req.body);
  await change(req, async (tx) => {
    await refuseIfApproved(month, tx);
    await staffMember(tx, b.user_id);
    await tx.payAdjustment.create({ data: { ...b, month: firstOf(month), created_by: req.user!.id } });
  });
  // While Cost Control is still preparing it, there is no draft for the person to look at.
  if (await prisma.payrollMonth.count({ where: { month: firstOf(month) } }))
    await quietly(notifyUser(b.user_id, `Pay changed: ${monthName(month)}`, `${rupees(Math.abs(b.amount))} ${b.amount > 0 ? "added" : "taken off"}. Reason: ${sentence(b.reason)}`, "info", null, "my-pay"));
  res.status(201).json({ ok: true });
});
/** DELETE /api/payroll/adjustments/:id */
export const removeAdjustment = handle("removeAdjustment", async (req, res) => {
  await change(req, async (tx) => {
    const a = await tx.payAdjustment.findUnique({ where: { id: idOf(req.params.id) } });
    if (!a) throw new PayError(404, "It is removed already.");
    await refuseIfApproved(monthKey(a.month), tx);
    await tx.payAdjustment.delete({ where: { id: a.id } });
  });
  res.json({ ok: true });
});

/** GET /api/payroll/months/:month/messages/:userId, and POST by the Admin. */
export const listMessages = handle("listMessages", async (req, res) => {
  const messages = await prisma.payMessage.findMany({ where: { month: firstOf(monthParam(req)), user_id: idOf(req.params.userId) }, orderBy: { id: "asc" }, include: { sender: { select: { name: true } } } });
  res.json({ messages: messages.map(({ month: _m, ...m }) => m) });
});
export const answerMessage = handle("answerMessage", async (req, res) => {
  const month = monthParam(req);
  const user_id = idOf(req.params.userId);
  const { body } = z.object({ body: z.string().trim().min(1, "Write a message.").max(1000) }).parse(req.body);
  await staffMember(prisma, user_id);
  await prisma.payMessage.create({ data: { month: firstOf(month), user_id, sender_id: req.user!.id, body } });
  await quietly(notifyUser(user_id, `About your pay: ${monthName(month)}`, sentence(body), "info", null, "my-pay"));
  res.status(201).json({ ok: true });
});

const company = async () => (await getSetting("quotation_text")).from_company;
const asSlip = (s: SlipRow): Slip => ({ id: s.id, month: monthKey(s.month), name: s.user.name, emp_code: empCode(s.user.username), role: s.user.role, line: s.line as unknown as PayLine, paid_at: s.paid_at, reference: s.reference });
/** One person's payslip, or everyone's in one file. Shared with the employee's own page. */
export async function sendSlips(res: Response, month: string, user_id?: number) {
  const slips = await slipsOf(month, user_id);
  if (!slips.length) throw new PayError(404, `There are no payslips for ${monthName(month)} yet. They are made when the Admin approves the month.`);
  const file = await payslipPdf(slips.map(asSlip), await company());
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Disposition", contentDisposition(`${user_id ? `Payslip ${slips[0]!.user.name}` : "Payslips"} ${monthName(month)}.pdf`, true));
  return res.status(200).end(file);
}
/** GET /api/payroll/months/:month/payslips[?user_id=] */
export const downloadSlips = handle("downloadSlips", async (req, res) => {
  await sendSlips(res, monthParam(req), req.query.user_id ? idOf(req.query.user_id) : undefined);
});

/** GET /api/payroll/months/:month/excel: the salary sheet, as it stands now. */
export const downloadSheet = handle("downloadSheet", async (req, res) => {
  const month = monthParam(req);
  const { state, rows } = await monthRows(month);
  const money = (n: number) => ({ inr: n });
  const cols: [string, number, (l: PayLine) => number][] = [
    ["Salary", 13, (l) => l.salary], ["Absent and leave cut", 13, (l) => -l.cut], ["Overtime", 12, (l) => l.overtime], ["Changes", 12, (l) => l.adjustment],
    ["Advance cut", 12, (l) => -l.advance_cut], ["Loan cut", 12, (l) => -l.loan_cut], ["Net pay", 14, (l) => l.net], ["Loan left", 13, (l) => l.owed_after],
  ];
  const file = await workbook([
    {
      name: "Salaries",
      title: `Salaries of ${monthName(month)}`,
      note: `${monthDates(month)}. ${state?.status === "APPROVED" ? "Approved." : "Not approved yet. The figures may still change."}`,
      report: true,
      landscape: true,
      freeze: 3,
      head: ["S.No", "Code", "Name", "Role", "Present", "Half days", "Leave", "Absent", "Overtime hours", ...cols.map((c) => c[0]), "Paid on", "Remarks"],
      widths: [6, 9, 26, 18, 9, 9, 8, 8, 11, ...cols.map((c) => c[1]), 12, 40],
      left: [2, 3, 10 + cols.length],
      rows: rows.map((r, i) => [
        i + 1, r.emp_code, r.name, ROLE_LABEL[r.role] ?? r.role,
        ...(r.line ? [r.line.days.present, r.line.days.half_days, r.line.days.leave, r.line.days.absent, r.line.ot_minutes ? formatMinutes(r.line.ot_minutes) : "", ...cols.map((c) => money(c[2](r.line!)))] : Array(5 + cols.length).fill("")),
        r.paid_at ? { day: dayKey(new Date(r.paid_at.getTime() + 330 * 60_000)) } : "",
        [...r.problems, ...r.notes].join(" "),
      ]),
      total: ["", "", "Total", "", "", "", "", "", "", ...cols.map((c) => money(rows.reduce((s, r) => s + (r.line ? c[2](r.line) : 0), 0))), "", ""],
      empty: "Nobody is on payroll in this month.",
    },
  ]);
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", contentDisposition(`Salaries ${monthName(month)}.xlsx`, true));
  res.status(200).end(file);
});

/** POST /api/payroll/payslips/pay (Cost Control): records salaries paid from a bank. */
export const paySlips = handle("paySlips", async (req, res) => {
  const b = z.object({ ids: z.array(person).min(1, "Tick at least one salary.").max(500), bank_id: z.number({ required_error: "Pick the bank." }).int().positive(), reference }).parse(req.body);
  const ids = [...new Set(b.ids)];
  const slips = await change(req, async (tx) => {
    const bank = await bankOf(tx, b.bank_id);
    const slips = await tx.payslip.findMany({ where: { id: { in: ids }, paid_at: null } });
    if (slips.length !== ids.length) throw new PayError(409, "Some of these are paid already. Reload the page.");
    await tx.payslip.updateMany({ where: { id: { in: ids } }, data: { paid_at: new Date(), paid_by: req.user!.id, bank_id: bank.id, reference: b.reference || null } });
    // The bank list is read by people who do not see pay, so the entry names the payslip and not the person.
    for (const s of slips) if (Number(s.net)) await moveMoney(tx, { bankId: bank.id, kind: "PAYMENT", amount: -Number(s.net), reference: b.reference || null, note: `Salary, payslip ${s.id}`, userId: req.user!.id });
    return slips;
  });
  await quietly(prisma.notification.createMany({ data: slips.map((s) => ({ user_id: s.user_id, title: "Salary paid", body: `Your salary for ${monthName(monthKey(s.month))} is paid.`, kind: "success", link: "my-pay" })) }));
  res.json({ ok: true, count: slips.length });
});

// ---------------------------------------------------------------------------------------
// Advances
// ---------------------------------------------------------------------------------------

/** GET /api/payroll/advances: those waiting first, then the last ones decided. */
export const listAdvances = handle("listAdvances", async (_req, res) => {
  const include = { user: { select: { name: true, username: true, role: true } }, bank: { select: { short_name: true } } } as const;
  const [open, done, owed] = await Promise.all([
    prisma.salaryAdvance.findMany({ where: { status: { in: ["PENDING", "APPROVED"] } }, include, orderBy: { id: "asc" } }),
    prisma.salaryAdvance.findMany({ where: { status: { in: ["PAID", "REJECTED"] } }, include, orderBy: { id: "desc" }, take: 300 }),
    prisma.loanEntry.groupBy({ by: ["user_id"], _sum: { amount: true } }),
  ]);
  const month = runningMonth();
  const salaries = await salariesOf([...new Set(open.map((a) => a.user_id))]);
  res.json({
    advances: [...open, ...done].map(({ user, bank, amount, ...a }) => ({
      ...a,
      amount: Number(amount),
      name: user.name,
      emp_code: empCode(user.username),
      role: user.role,
      bank: bank?.short_name ?? null,
      salary: salaries.get(a.user_id)?.find((r) => r.from_month <= month)?.amount ?? null,
      owed: Number(owed.find((o) => o.user_id === a.user_id)?._sum.amount ?? 0),
    })),
  });
});

/** POST /api/payroll/advances/:id/decision (Admin) */
export const decideAdvance = handle("decideAdvance", async (req, res) => {
  const d = z
    .object({ status: z.enum(["APPROVED", "REJECTED"]), note: z.string().trim().max(300).nullish() })
    .refine((x) => x.status === "APPROVED" || (x.note?.length ?? 0) >= 3, "Write why it is rejected.")
    .parse(req.body);
  const id = idOf(req.params.id);
  const row = await change(req, async (tx) => {
    if (!(await tx.salaryAdvance.updateMany({ where: { id, status: "PENDING" }, data: { status: d.status, decision_note: d.note || null, decided_by: req.user!.id, decided_at: new Date() } })).count)
      throw new PayError(409, "This request is already decided or cancelled.");
    return tx.salaryAdvance.findUniqueOrThrow({ where: { id }, include: { user: { select: { name: true } } } });
  });
  const amount = rupees(Number(row.amount));
  if (d.status === "APPROVED") await tellPayRole("COST_CONTROL_MANAGER", `Advance to pay: ${row.user.name}`, `${amount} is approved. Pay it and mark it paid.`, `salary-advances/${id}`);
  await quietly(notifyUser(row.user_id, d.status === "APPROVED" ? "Advance approved" : "Advance rejected", d.status === "APPROVED" ? `${amount} is approved. Cost Control will pay it.` : `Your request for ${amount} is rejected. Reason: ${sentence(d.note!)}`, d.status === "APPROVED" ? "success" : "warning", null, "my-pay"));
  res.json({ ok: true });
});

/** POST /api/payroll/advances/:id/pay (Cost Control) */
export const payAdvance = handle("payAdvance", async (req, res) => {
  const b = z.object({ bank_id: z.number({ required_error: "Pick the bank." }).int().positive(), reference }).parse(req.body);
  const id = idOf(req.params.id);
  const row = await change(req, async (tx) => {
    const bank = await bankOf(tx, b.bank_id);
    if (!(await tx.salaryAdvance.updateMany({ where: { id, status: "APPROVED" }, data: { status: "PAID", bank_id: bank.id, reference: b.reference || null, paid_at: new Date(), paid_by: req.user!.id } })).count)
      throw new PayError(409, "This advance is not waiting to be paid.");
    const row = await tx.salaryAdvance.findUniqueOrThrow({ where: { id } });
    await moveMoney(tx, { bankId: bank.id, kind: "PAYMENT", amount: -Number(row.amount), reference: b.reference || null, note: `Salary advance ${id}`, userId: req.user!.id });
    return row;
  });
  await quietly(notifyUser(row.user_id, "Advance paid", `${rupees(Number(row.amount))} is paid. It comes off your salary for ${monthName(runningMonth())}.`, "success", null, "my-pay"));
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------------------
// Loans
// ---------------------------------------------------------------------------------------

/** GET /api/payroll/loans/:userId: every entry of one person. */
export const personLoan = handle("personLoan", async (req, res) => {
  const user_id = idOf(req.params.userId);
  const entries = await prisma.loanEntry.findMany({ where: { user_id }, orderBy: [{ day: "desc" }, { id: "desc" }], include: { bank: { select: { short_name: true } } } });
  res.json({ owed: await owedBy(user_id), entries: entries.map(({ bank, ...e }) => ({ ...e, amount: Number(e.amount), day: dayKey(e.day), bank: bank?.short_name ?? null })) });
});

/** POST /api/payroll/loans (Cost Control): an amount owed, or money given back outside the salary. */
export const addLoan = handle("addLoan", async (req, res) => {
  const b = z
    .object({ user_id: person, kind: z.enum(["GIVEN", "REPAID"]), amount: money, day: dayQuery, note: z.string().trim().max(300).nullish(), bank_id: z.number().int().positive().nullish() })
    .parse(req.body);
  if (b.day > todayIST()) throw new PayError(400, "That day has not come yet.");
  await change(req, async (tx) => {
    await staffMember(tx, b.user_id);
    await refuseIfApproved(attendanceMonth(b.day), tx);
    const owed = await owedBy(b.user_id, tx);
    if (b.kind === "REPAID" && b.amount > owed) throw new PayError(400, `Only ${rupees(owed)} is owed.`);
    const sign = b.kind === "GIVEN" ? 1 : -1;
    const bank = b.bank_id ? await bankOf(tx, b.bank_id) : null;
    const entry = await tx.loanEntry.create({ data: { user_id: b.user_id, kind: b.kind, amount: sign * b.amount, day: parseDay(b.day), note: b.note || null, bank_id: bank?.id ?? null, created_by: req.user!.id } });
    if (bank) await moveMoney(tx, { bankId: bank.id, kind: b.kind === "GIVEN" ? "PAYMENT" : "MONEY_IN", amount: -sign * b.amount, note: `Staff loan, entry ${entry.id}`, userId: req.user!.id });
  });
  res.status(201).json({ ok: true });
});

/** DELETE /api/payroll/loans/entries/:id: a wrong entry that moved no money. */
export const removeLoan = handle("removeLoan", async (req, res) => {
  await change(req, async (tx) => {
    const e = await tx.loanEntry.findUnique({ where: { id: idOf(req.params.id) } });
    if (!e) throw new PayError(404, "It is removed already.");
    if (e.payslip_id) throw new PayError(409, "This came from a payslip, so it stays.");
    if (e.bank_id) throw new PayError(409, "This moved money in a bank, so it stays. Enter the opposite amount instead.");
    await refuseIfApproved(attendanceMonth(dayKey(e.day)), tx);
    if ((await owedBy(e.user_id, tx)) - Number(e.amount) < 0) throw new PayError(409, "Removing this would leave less than nothing owed.");
    await tx.loanEntry.delete({ where: { id: e.id } });
  });
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------

const KEYS = ["payroll_start_month", "payroll_paid_leave", "payroll_ot_rates"] as const;
const WRONG: Record<(typeof KEYS)[number], string> = {
  payroll_start_month: "Pick the first month.",
  payroll_paid_leave: "Paid leave is 0 to 5 days a month.",
  payroll_ot_rates: "Type an hourly rate up to 5,000 for each role.",
};
/** GET /api/payroll/settings */
export const getPaySettings = handle("getPaySettings", async (_req, res) => {
  const values = await Promise.all(KEYS.map((k) => getSetting(k)));
  res.json({ ...Object.fromEntries(KEYS.map((k, i) => [k, values[i]])), loan_cuts: LOAN_CUTS.map((c) => ({ ...c, to: Number.isFinite(c.to) ? c.to : null })), started: (await prisma.payrollMonth.count()) > 0 });
});
/** PUT /api/payroll/settings (Admin) */
export const savePaySettings = handle("savePaySettings", async (req, res) => {
  const given = KEYS.filter((k) => req.body?.[k] !== undefined);
  for (const k of given) if (!SETTINGS[k].valid(req.body[k])) throw new PayError(400, WRONG[k]);
  if (given.includes("payroll_start_month") && req.body.payroll_start_month !== (await getSetting("payroll_start_month")) && (await prisma.payrollMonth.count()))
    throw new PayError(409, "The first month cannot change once a month was sent.");
  for (const k of given) await setSetting(k, req.body[k], req.user!.id);
  res.json({ ok: true });
});
