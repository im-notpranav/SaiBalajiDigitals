import { randomUUID } from "node:crypto";
import type { MonthlyJob, Prisma, Role } from "@prisma/client";
import { branchWhere } from "../utils/branch-scope";
import { prisma } from "../utils/prisma";
import { withAnyRole } from "../utils/roles";
import { copyOf, dayWindow, GIVEN_MARK, holidaysFrom, istDay, monthlyDue, monthlyNext, REPEAT_MARK, reminderOn, repeatText, takenOff } from "./day-sheet";

/**
 * Jobs the Admin gives (owner, 2027-01-01), and the Accountant (owner, 2027-01-02): one job to several
 * people, or to everyone of some roles. Each person has a copy on their own day sheet. The copies share
 * `batch`, so whoever gave it sees who has done theirs and can withdraw the lot. Someone who joins a
 * role later is not given the old ones.
 */

/** Roles that keep no day sheet of their own to tick: clients, and the two who only look. */
export const NO_SHEET: Role[] = ["CLIENT", "OPERATIONS_HEAD", "BRANCH_MANAGER"];

/** Whom a role may give a job: these roles, or null for anyone. A role not named here gives none. */
const GIVES_TO: Partial<Record<string, Role[] | null>> = { ADMIN: null, ACCOUNTS: ["CSM", "ACCOUNTS", "COST_CONTROL_MANAGER"] };
export const givesTo = (role: string): Role[] | null => {
  const to = GIVES_TO[role];
  return to === undefined ? [] : to;
};
const ONLY_THESE = "You can give jobs to CSMs, Accountants and Cost Control only.";

/**
 * Who may be given a job. In one branch, only the people who work there: the same rule their day
 * sheet rows are held to, so what an Admin gives in a branch is what they see and withdraw in it.
 */
export const receivers = (branch: number | null, only: Role[] | null): Prisma.UserWhereInput => ({
  AND: [
    { is_active: true, deleted_at: null, role: { notIn: NO_SHEET } },
    only ? withAnyRole(only) : {},
    branch === null ? {} : (branchWhere("DaySheetEntry", branch) as { user: Prisma.UserWhereInput }).user,
  ],
});

export interface GivenJob {
  note: string;
  client_name: string | null;
  area: string | null;
  remarks: string | null;
  order_id: number | null;
  /** The day it is for, or the first day of one that repeats. */
  day: string;
  remind_at: Date | null;
  repeat: (Pick<MonthlyJob, "repeat" | "weekdays" | "every_days" | "time">) | null;
}

/** Why nothing was given, in plain words. */
export class GiveError extends Error {
  constructor(message: string, readonly status: 400 | 403 = 400) {
    super(message);
  }
}

/** Gives a job to these people and to everyone active in these roles now, and tells each of them once. */
export async function giveJob(giver: { id: number; name: string; role: string }, to: { user_ids: number[]; roles: Role[] }, branch: number | null, job: GivenJob, now = new Date()) {
  const only = givesTo(giver.role);
  if (only && to.roles.some((r) => !only.includes(r))) throw new GiveError(ONLY_THESE, 403);
  const people = await prisma.user.findMany({
    where: { AND: [receivers(branch, only), { OR: [{ id: { in: to.user_ids } }, ...(to.roles.length ? [withAnyRole(to.roles)] : [])] }] },
    select: { id: true },
  });
  const ids = people.map((p) => p.id);
  const missing = to.user_ids.filter((id) => !ids.includes(id));
  if (only && missing.length && (await prisma.user.count({ where: { id: { in: missing }, NOT: withAnyRole(only) } }))) throw new GiveError(ONLY_THESE, 403);
  if (missing.length) throw new GiveError("Someone you picked is no longer active, or is not in this branch. Load the page again.");
  if (!ids.length) throw new GiveError(branch === null ? "Nobody active has that role." : "Nobody in this branch has that role.");

  const batch = randomUUID();
  const { day, remind_at, repeat, ...text } = job;
  const shared = { ...text, given_by: giver.id, batch };
  await prisma.$transaction(async (tx) => {
    if (repeat) {
      const starts_on = dayWindow(day).date;
      const today = istDay(now);
      const first = { ...repeat, starts_on, last_day: null };
      const due = monthlyDue(first, today, repeat.repeat === "DAILY" ? await holidaysFrom(today) : undefined);
      const jobs = await tx.monthlyJob.createManyAndReturn({ data: ids.map((user_id) => ({ ...shared, ...repeat, user_id, starts_on, last_day: due ? dayWindow(due).date : null })) });
      const at = reminderOn(today, repeat.time);
      if (due) await tx.daySheetEntry.createMany({ data: jobs.map((j) => copyOf(j, due, at <= now ? null : at)) });
    } else {
      await tx.daySheetEntry.createMany({ data: ids.map((user_id) => ({ ...shared, user_id, day: dayWindow(day).date, remind_at })) });
    }
    const when = repeat ? `${repeatText({ ...repeat, starts_on: dayWindow(day).date, last_day: null })}: ` : "";
    await tx.notification.createMany({
      data: ids.filter((id) => id !== giver.id).map((user_id) => ({ user_id, title: `New job from ${giver.name}`, body: `${when}${job.note.slice(0, 200)}`, kind: "info", link: "daysheet" })),
    });
  });
  return { batch, people: ids.length };
}

export type GivenState = "done" | "deleted" | "pending";
export interface GivenBatch {
  batch: string;
  note: string;
  client_name: string | null;
  area: string | null;
  remarks: string | null;
  order_id: number | null;
  given_by: string | null;
  given_at: Date;
  /** The day it is for; for one that repeats, its first day. */
  day: string;
  /** How it repeats, and the next day it comes up; null for a job of one day, or once nobody has it any more. */
  repeat: string | null;
  next_day: string | null;
  /** `state` and `note`, the person's own remark, are those of the latest copy; `done` of `copies` counts them all. */
  people: { id: number; name: string; role: Role; state: GivenState; at: Date | null; note: string | null; copies: number; done: number }[];
}

/** The latest batches listed, beside every one that still repeats for someone. */
const LISTED = 50;

/** What was given, by one person or by everyone, newest first, with how far each person is. A branch sees its own people's. */
export async function givenBatches(by: number | null): Promise<GivenBatch[]> {
  const mine = by === null ? {} : { given_by: by };
  const who = { user: { select: { id: true, name: true, role: true } }, giver: { select: { name: true } } } as const;
  const repeating = await prisma.monthlyJob.findMany({ where: { ...mine, batch: { not: null } }, select: { id: true, batch: true } });
  const stopped = await takenOff(REPEAT_MARK, repeating.map((j) => j.id));
  // One that everybody stopped is listed by its age, as a job of one day is.
  const running = [...new Set(repeating.filter((j) => !stopped.has(j.id)).map((j) => j.batch!))];
  const recent = await prisma.daySheetEntry.groupBy({
    by: ["batch"], where: { ...mine, batch: { not: null, notIn: running } }, _max: { created_at: true }, orderBy: { _max: { created_at: "desc" } }, take: LISTED,
  });
  const keys = [...running, ...recent.map((r) => r.batch!)];
  if (!keys.length) return [];
  const where = { batch: { in: keys } };
  // Each person's latest copy, picked in the database: a daily job has hundreds. The rows themselves
  // are then loaded the usual way, which keeps them to the branch.
  const latest = await prisma.$queryRaw<{ id: number }[]>`
    SELECT DISTINCT ON (batch, user_id) id FROM "DaySheetEntry" WHERE batch = ANY(${keys}) ORDER BY batch, user_id, day DESC, id DESC`;
  const [repeats, last, all, made] = await Promise.all([
    prisma.monthlyJob.findMany({ where, include: who, orderBy: { id: "asc" } }),
    prisma.daySheetEntry.findMany({ where: { id: { in: latest.map((e) => e.id) } }, include: who }),
    prisma.daySheetEntry.groupBy({ by: ["batch", "user_id"], where, _count: { _all: true, completed_at: true } }),
    prisma.daySheetEntry.groupBy({ by: ["batch"], where, _min: { day: true, created_at: true } }),
  ]);
  const marks = await prisma.daySheetRemark.findMany({ where: { kind: GIVEN_MARK, ref_id: { in: last.map((e) => e.id) } }, select: { ref_id: true, remark: true, hidden_at: true } });
  const said = new Map(marks.map((m) => [m.ref_id, m]));
  const today = istDay(new Date());
  const holidays = repeats.some((j) => j.repeat === "DAILY") ? await holidaysFrom(today) : undefined;

  return keys
    .map((batch): GivenBatch => {
      const jobs = repeats.filter((j) => j.batch === batch);
      const copies = last.filter((e) => e.batch === batch);
      const one = (jobs[0] ?? copies[0])!;
      const first = made.find((m) => m.batch === batch)?._min;
      const live = jobs.find((j) => !stopped.has(j.id));
      const users = new Map([...jobs, ...copies].map((r) => [r.user.id, r.user]));
      return {
        batch,
        note: one.note,
        client_name: one.client_name,
        area: one.area,
        remarks: one.remarks,
        order_id: one.order_id,
        given_by: one.giver?.name ?? null,
        given_at: jobs[0]?.created_at ?? first?.created_at ?? one.created_at,
        day: (jobs[0]?.starts_on ?? first?.day ?? copies[0]!.day).toISOString().slice(0, 10),
        repeat: jobs[0] ? repeatText(jobs[0]) : null,
        next_day: live ? monthlyNext(live, today, holidays) : null,
        people: [...users.values()]
          .map((u) => {
            const copy = copies.find((e) => e.user_id === u.id);
            const job = jobs.find((j) => j.user_id === u.id);
            // Someone who stopped it altogether has deleted it, whatever they finished before.
            const quit = (job && stopped.get(job.id)) ?? null;
            const own = copy && said.get(copy.id);
            const off = quit ?? own?.hidden_at ?? null;
            const count = all.find((c) => c.batch === batch && c.user_id === u.id)?._count;
            const state: GivenState = quit ? "deleted" : copy?.completed_at ? "done" : off ? "deleted" : "pending";
            return { ...u, state, at: state === "done" ? copy!.completed_at : off, note: own?.remark || null, copies: count?._all ?? 0, done: count?.completed_at ?? 0 };
          })
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    })
    .sort((a, b) => b.given_at.getTime() - a.given_at.getTime());
}

/** Takes a batch back: the copies nobody finished go, and it stops repeating. Finished ones stay. `by`: only if this person gave it. */
export async function withdrawBatch(batch: string, by: number | null) {
  const mine = by === null ? {} : { given_by: by };
  const [jobs, copies] = await prisma.$transaction([
    prisma.monthlyJob.deleteMany({ where: { ...mine, batch } }),
    prisma.daySheetEntry.deleteMany({ where: { ...mine, batch, completed_at: null } }),
  ]);
  return { jobs: jobs.count, copies: copies.count };
}
