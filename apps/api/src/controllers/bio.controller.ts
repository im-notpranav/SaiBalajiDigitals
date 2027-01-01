import { createHash, timingSafeEqual } from "node:crypto";
import { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { machineMonthOf, machineMonthWorkbook } from "../services/bio-month";
import { hintsFor, plainNumber, sharesName } from "../services/bio-people";
import { machineDayOf } from "../services/bio-punches";
import { askedMonth, attendanceMonth } from "../utils/attendance-month";
import { acrossBranches } from "../utils/branch-scope";
import { BIO_KEY } from "../utils/config";
import { empCode } from "../utils/emp-code";
import { prisma } from "../utils/prisma";
import { todayIst } from "../utils/report-range";
import { dayQuery } from "../utils/validators";
import { sendExcel } from "./attendance.controller";

/**
 * Punches from the BioMax machines (owner, 2026-12-31). The receiver beside this API
 * (deploy/oracle/biomax/fkweb.py) speaks the machine's own language, keeps each punch in a file,
 * and hands it on here until it is told the punch is saved.
 */

const fail = (res: Response, err: unknown, what: string) => {
  console.error(what, err);
  return res.status(500).json({ message: "Internal server error" });
};
const digest = (s: string) => createHash("sha256").update(s).digest();
const keyOk = (given: string | undefined) => !!BIO_KEY && !!given && timingSafeEqual(digest(given), digest(BIO_KEY));

const cloudId = z.string().regex(/^[A-Za-z0-9]{1,18}$/);
const time = z.string().datetime({ offset: true });
const batch = z.object({
  machines: z.array(z.object({ cloud_id: cloudId, last_seen: time })).max(50),
  punches: z
    .array(z.object({ cloud_id: cloudId, number: z.string().trim().min(1).max(64), at: time, received_at: time, io_mode: z.string().max(64).nullish(), verify_mode: z.string().max(64).nullish() }))
    .max(500),
});

/** POST /api/bio/punches: from the receiver only. A punch sent twice is saved once. */
export const receivePunches = async (req: Request, res: Response) => {
  try {
    if (!keyOk(req.get("x-bio-key"))) return res.status(401).json({ message: "Not allowed." });
    const b = batch.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Not a list of punches.", issue: b.error.issues[0]?.path.join(".") });
    const { machines, punches } = b.data;
    const ids = [...new Set([...machines, ...punches].map((m) => m.cloud_id))];
    await prisma.bioMachine.createMany({ data: ids.map((cloud_id) => ({ cloud_id, name: `Machine ${cloud_id.slice(-4)}` })), skipDuplicates: true });
    const known = new Map((await prisma.bioMachine.findMany({ where: { cloud_id: { in: ids } }, select: { id: true, cloud_id: true } })).map((m) => [m.cloud_id, m.id]));
    const { count } = await prisma.bioPunch.createMany({
      data: punches.map(({ cloud_id, number, at, received_at, io_mode, verify_mode }) => ({
        machine_id: known.get(cloud_id)!,
        number,
        at: new Date(at),
        day: new Date(todayIst(new Date(at))),
        received_at: new Date(received_at),
        io_mode,
        verify_mode,
      })),
      skipDuplicates: true,
    });
    for (const m of machines) await prisma.bioMachine.update({ where: { cloud_id: m.cloud_id }, data: { last_seen: new Date(m.last_seen) } });
    return res.json({ saved: count });
  } catch (err) {
    return fail(res, err, "receivePunches");
  }
};

/** GET /api/attendance/machine?date=: everyone who punched that day, first and last. */
export const machineDay = async (req: Request, res: Response) => {
  try {
    const today = todayIst();
    const asked = dayQuery.safeParse(req.query.date);
    const day = asked.success && asked.data <= today ? asked.data : today;
    return res.json({ day, today, ...(await machineDayOf(day)) });
  } catch (err) {
    return fail(res, err, "machineDay");
  }
};

/** ?month=YYYY-MM, this month when it is not given or has not come yet. */
const monthOf = (raw: unknown) => {
  const asked = askedMonth(raw);
  return asked.month <= attendanceMonth(todayIst()) ? asked : askedMonth(undefined);
};

/** GET /api/attendance/machine/month?month=: everyone's month, a mark for each day. */
export const machineMonth = async (req: Request, res: Response) => {
  try {
    const { month, from, to } = monthOf(req.query.month);
    return res.json({ month, today: todayIst(), ...(await machineMonthOf(from, to)) });
  } catch (err) {
    return fail(res, err, "machineMonth");
  }
};

/** GET /api/attendance/machine/month/excel?month=&office= */
export const machineMonthExcel = async (req: Request, res: Response) => {
  try {
    const { month, from, to } = monthOf(req.query.month);
    const office = typeof req.query.office === "string" ? req.query.office.slice(0, 100) : null;
    return sendExcel(res, `Machine Attendance ${month}.xlsx`, await machineMonthWorkbook(from, await machineMonthOf(from, to), office));
  } catch (err) {
    return fail(res, err, "machineMonthExcel");
  }
};

const staffNow = { is_active: true, role: { not: "CLIENT" } } as const;

/** GET /api/attendance/machine/setup: the machines, everyone's number, and who each may be in the CRM. */
export const machineSetup = async (_req: Request, res: Response) => {
  try {
    const [machines, branches, seen, listed, staff] = await Promise.all([
      prisma.bioMachine.findMany({ select: { id: true, cloud_id: true, name: true, branch_id: true }, orderBy: { id: "asc" } }),
      prisma.branch.findMany({ select: { id: true, name: true }, orderBy: { id: "asc" } }),
      prisma.bioPunch.groupBy({ by: ["machine_id", "number"], _max: { at: true } }),
      prisma.bioPerson.findMany({ select: { number: true, name: true, designation: true, user_id: true, user: { select: { name: true } } } }),
      prisma.user.findMany({ where: staffNow, select: { id: true, name: true, username: true, role: true }, orderBy: { name: "asc" } }),
    ]);
    const last = new Map<string, { at: Date; machine_id: number }>();
    for (const s of seen) {
      const number = plainNumber(s.number);
      if (s._max.at! > (last.get(number)?.at ?? new Date(0))) last.set(number, { at: s._max.at!, machine_id: s.machine_id });
    }
    const inList = new Set(listed.map((p) => p.number));
    // A number that punched and is in no list still needs someone.
    const all = [...listed, ...[...last.keys()].filter((n) => !inList.has(n)).map((number) => ({ number, name: null, designation: null, user_id: null, user: null }))];
    const hints = hintsFor(all, staff);
    const people = all
      .map(({ user, user_id, ...p }) => ({
        ...p,
        user: user && { id: user_id!, name: user.name },
        hint: hints.get(p.number) ?? null,
        last_at: last.get(p.number)?.at ?? null,
        last_machine_id: last.get(p.number)?.machine_id ?? null,
      }))
      .sort((a, b) => a.number.localeCompare(b.number, "en", { numeric: true }));
    return res.json({ machines, branches, people, staff: staff.map(({ username, ...u }) => ({ ...u, emp_code: empCode(username) })) });
  } catch (err) {
    return fail(res, err, "machineSetup");
  }
};

const number = z.string().trim().regex(/^[A-Za-z0-9]{1,24}$/, "Write the code in letters and digits only.").transform(plainNumber);
const listBody = z.object({
  rows: z.array(z.object({ number, name: z.string().trim().min(2, "Write the employee's name.").max(80), designation: z.string().trim().max(60).nullish() })).min(1).max(2000),
});

/**
 * POST /api/attendance/machine/setup/people: the office's list of numbers and names. A number not on
 * it stays as it was. One that now has another name loses its CRM link: it may be another person.
 */
export const saveList = async (req: Request, res: Response) => {
  try {
    const b = listBody.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Check the list." });
    const { rows } = b.data;
    const twice = rows.find((r, i) => rows.findIndex((x) => x.number === r.number) !== i);
    if (twice) return res.status(400).json({ message: `Code ${twice.number} is on the list twice.` });
    const now = new Map((await prisma.bioPerson.findMany({ select: { number: true, name: true, designation: true, user: { select: { name: true } } } })).map((p) => [p.number, p]));
    let added = 0, changed = 0, unlinked = 0;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(req.user!.id)}, true)`;
      for (const { number, name, designation: written } of rows) {
        const designation = written || null;
        const was = now.get(number);
        if (!was) {
          await tx.bioPerson.create({ data: { number, name, designation } });
          added++;
        } else if (was.name !== name || was.designation !== designation) {
          const other = !!was.user && was.name !== name && !sharesName(name, was.user.name);
          await tx.bioPerson.update({ where: { number }, data: { name, designation, ...(other && { user_id: null }) } });
          changed++;
          if (other) unlinked++;
        }
      }
    }, { timeout: 30_000 });
    return res.json({ added, changed, unlinked });
  } catch (err) {
    return fail(res, err, "saveList");
  }
};

/**
 * What was asked or worked out under these numbers, and for the accounts they had, follows a change
 * of link. Overtime that still waits is dropped, as the timer makes it again for the right person.
 */
async function moveWithLinks(tx: Prisma.TransactionClient, links: { number: string; user_id: number | null }[]) {
  const before = await tx.bioPerson.findMany({ where: { number: { in: links.map((l) => l.number) } }, select: { number: true, user_id: true } });
  const was = new Map(before.map((p) => [p.number, p.user_id]));
  const changed = links.filter((l) => (was.get(l.number) ?? null) !== l.user_id);
  if (!changed.length) return;
  await tx.overtimeEntry.deleteMany({
    where: { from_punches: true, status: "PENDING", edited_at: null, OR: [{ number: { in: changed.map((l) => l.number) } }, { user_id: { in: changed.flatMap((l) => was.get(l.number) ?? []) } }] },
  });
  for (const { number, user_id } of changed) {
    if (!user_id) continue;
    await tx.attendanceRequest.updateMany({ where: { number }, data: { number: null, user_id } });
    // Not where the account has the same hours already: the database would refuse the whole change.
    await tx.$executeRaw`
      UPDATE "OvertimeEntry" o SET "user_id" = ${user_id}, "number" = NULL, "branch_id" = NULL
      WHERE o."number" = ${number} AND NOT EXISTS (
        SELECT 1 FROM "OvertimeEntry" x WHERE x."user_id" = ${user_id}
          AND (x."work_date" = o."work_date" AND x."from_punches"
            OR x."status" <> 'REJECTED' AND int4range(x."start_minute", x."start_minute" + x."minutes") && int4range(o."start_minute", o."start_minute" + o."minutes")))`;
  }
}

const linkBody = z.object({ links: z.array(z.object({ number, user_id: z.number().int().positive().nullable() })).min(1).max(2000) });

/** PUT /api/attendance/machine/setup/links: which CRM account each number is; null for none. */
export const saveLinks = async (req: Request, res: Response) => {
  try {
    const b = linkBody.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: "Check the number and the person." });
    const { links } = b.data;
    const ids = [...new Set(links.flatMap((l) => (l.user_id === null ? [] : [l.user_id])))];
    const [listed, punched, staff] = await Promise.all([
      prisma.bioPerson.findMany({ select: { number: true, name: true } }),
      prisma.bioPunch.findMany({ distinct: ["number"], select: { number: true } }),
      prisma.user.count({ where: { ...staffNow, id: { in: ids } } }),
    ]);
    const names = new Map(listed.map((p) => [p.number, p.name]));
    const known = new Set([...names.keys(), ...punched.map((p) => plainNumber(p.number))]);
    const strange = links.find((l) => !known.has(l.number));
    if (strange) return res.status(404).json({ message: `Number ${strange.number} is not on the list and has never punched.` });
    if (staff !== ids.length) return res.status(400).json({ message: "Pick someone who works here now." });
    // Someone without an account is in no branch of their own.
    await acrossBranches(() => prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(req.user!.id)}, true)`;
      await moveWithLinks(tx, links);
      for (const { number, user_id } of links) {
        // Without a name of its own, a number that is nobody's is not in the list at all.
        if (user_id === null && !names.get(number)) await tx.bioPerson.deleteMany({ where: { number } });
        else await tx.bioPerson.upsert({ where: { number }, create: { number, user_id }, update: { user_id } });
      }
    }, { timeout: 30_000 }));
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "saveLinks");
  }
};

const machineBody = z.object({ name: z.string().trim().min(1, "Give the machine a name.").max(60), branch_id: z.number().int().positive().nullable() });

/** PATCH /api/attendance/machine/:id: its name and the office it hangs in. */
export const saveMachine = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const b = machineBody.safeParse(req.body);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ message: "Invalid id." });
    if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Check the details." });
    const { branch_id } = b.data;
    if (branch_id !== null && !(await prisma.branch.findUnique({ where: { id: branch_id }, select: { id: true } }))) return res.status(400).json({ message: "Pick a branch from the list." });
    const { count } = await prisma.bioMachine.updateMany({ where: { id }, data: b.data });
    return count ? res.json({ ok: true }) : res.status(404).json({ message: "Machine not found." });
  } catch (err) {
    return fail(res, err, "saveMachine");
  }
};
