/**
 * Leads (owner, 2026-12-27). A Telecaller adds an enquiry and gives it to a CSM; the CSM follows
 * it up, sends a Recce or a quotation and makes the order, which converts it (utils/leads.ts).
 *
 * - The Telecaller who added a lead assigns it once; after that the Operations Head or an Admin
 *   moves it to another CSM.
 * - Follow-ups are recorded by the lead's CSM (or an Admin), numbered here, each with the next date.
 * - A CSM closes a lead that is lost, with a reason; its Telecaller may reopen it, which starts a
 *   new round of turnaround times.
 * - Everyone on the lead talks in one chat. The Operations Head reads as the Admin and may only
 *   assign and write in the chat (OPS_HEAD_WRITES in auth.middleware.ts).
 * - A Telecaller sees a quotation's number and status, never its amount.
 */
import { currentBranch } from "../utils/branch-scope";
import type { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { getSetting, setSetting } from "../utils/app-settings";
import { holdsRole, withRole } from "../utils/roles";
import { indianMobile } from "../utils/validators";
import {
  FOLLOW_UP_METHODS,
  LOST_REASONS,
  LeadRefused,
  OPEN_LEAD,
  STAGES,
  STAGE_LABEL,
  addLeadEvent,
  advanced,
  anyLate,
  isOpenLead,
  istToday,
  leadOverseers,
  leadScope,
  leadStages,
  lockLead,
  nextLeadNo,
  workableLead,
  type LeadLimits,
  type LostReason,
  type StageKey,
} from "../utils/leads";
import { notifyUser } from "../services/notifications.service";
import { activeAreas, findArea, surveyors } from "./recce.controller";

const fail = (res: Response, status: number, message: string) => res.status(status).json({ message });
const failed = (res: Response, where: string, err: unknown) => {
  if (err instanceof LeadRefused) return fail(res, err.status, err.message);
  console.error(`[leads] ${where}:`, err);
  return fail(res, 500, "Something went wrong. Please try again.");
};
const idOf = (v: unknown) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const actor = (req: Request) => ({ id: req.user!.id, role: req.user!.role });
const firstIssue = (e: z.ZodError) => e.issues[0]?.message || "Check what you entered.";
const dayOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** Tells people about a lead, never the person who did it, each once. */
async function tell(ids: (number | null | undefined)[], by: number, title: string, body: string, kind: string, leadId: number) {
  const who = [...new Set(ids)].filter((id): id is number => !!id && id !== by);
  await Promise.all(who.map((id) => notifyUser(id, title, body, kind, null, `lead/${leadId}`).catch(() => undefined)));
}

const activeCsms = () =>
  prisma.user.findMany({ where: { ...withRole("CSM"), is_active: true, deleted_at: null }, select: { id: true, name: true }, orderBy: { name: "asc" } });

async function csmOr400(id: number) {
  const u = await prisma.user.findUnique({ where: { id }, select: { id: true, name: true, role: true, extra_roles: true, is_active: true } });
  if (!u || !u.is_active || !holdsRole(u, "CSM")) throw new LeadRefused(400, "Pick an active CSM.");
  return u;
}

/* ------------------------------------------------------------------ pick-lists */

export async function leadOptions(req: Request, res: Response) {
  try {
    const [sources, limits, csms, areas, people] = await Promise.all([
      getSetting("lead_sources"),
      getSetting("lead_tat_limits"),
      activeCsms(),
      activeAreas(),
      // Who can do a Recce: only for those who may ask for one.
      req.user!.role === "TELECALLER" ? [] : surveyors(),
    ]);
    res.json({
      sources,
      limits,
      csms,
      areas: areas.map((a) => a.name),
      lost_reasons: Object.entries(LOST_REASONS).map(([value, label]) => ({ value, label })),
      surveyors: people.map((p) => ({ id: p.id, name: p.name, username: p.username })),
    });
  } catch (err) {
    failed(res, "options", err);
  }
}

/** Leads and clients that already have this mobile number, for the warning on the form. */
export async function checkMobile(req: Request, res: Response) {
  const mobile = indianMobile.safeParse(String(req.query.mobile ?? ""));
  if (!mobile.success) return res.json({ matches: [] });
  const except = idOf(req.query.except) ?? 0;
  try {
    const [leads, clients] = await Promise.all([
      prisma.lead.findMany({
        where: { mobile: mobile.data, id: { not: except } },
        orderBy: { id: "desc" },
        take: 5,
        select: { lead_no: true, company_name: true, status: true, csm: { select: { name: true } } },
      }),
      prisma.$queryRaw<{ name: string; csm: string | null }[]>`
        SELECT c.name, (SELECT string_agg(u.name, ', ' ORDER BY o.branch_id) FROM "ClientBranchCsm" o JOIN "User" u ON u.id = o.csm_user_id
                         WHERE o.client_id = c.id AND (${currentBranch()}::int IS NULL OR o.branch_id = ${currentBranch()}::int)) AS csm
        FROM "Client" c
        WHERE right(regexp_replace(coalesce(c.contact_number, ''), '[^0-9]', '', 'g'), 10) = ${mobile.data.slice(-10)}
        ORDER BY c.name LIMIT 5`,
    ]);
    res.json({
      matches: [
        ...clients.map((c) => ({ kind: "client", lead_no: null, company_name: c.name, csm: c.csm, status: null })),
        ...leads.map((l) => ({ kind: "lead", lead_no: l.lead_no, company_name: l.company_name, csm: l.csm?.name ?? null, status: l.status })),
      ],
    });
  } catch (err) {
    failed(res, "check mobile", err);
  }
}

/* ------------------------------------------------------------------ list and summary */

const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(["OPEN", "NEW", "ASSIGNED", "FOLLOW_UP", "RECCE", "QUOTED", "CONVERTED", "LOST"]).optional(),
  csm: z.coerce.number().int().positive().optional(),
  source: z.string().trim().max(60).optional(),
  /** Past a limit now. */
  late: z.literal("1").optional(),
  /** The follow-up date has come or passed. */
  due: z.literal("1").optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(50),
});

/** The leads this person sees in the picked year: added in it or, in the current one, still open. */
function seenLeads(req: Request): Prisma.LeadWhereInput[] {
  const and: Prisma.LeadWhereInput[] = [leadScope(actor(req))];
  if (req.fy) {
    const inYear = { created_at: { gte: req.fy.start, lt: req.fy.end } };
    and.push(req.fy.current ? { OR: [inYear, { status: { in: OPEN_LEAD } }] } : inYear);
  }
  return and;
}
const dueWhere = (): Prisma.LeadWhereInput => ({ status: { in: OPEN_LEAD }, next_follow_up: { lte: istToday() } });

const ROW = {
  creator: { select: { id: true, name: true } },
  csm: { select: { id: true, name: true } },
  _count: { select: { followUps: true } },
} satisfies Prisma.LeadInclude;
type Row = Prisma.LeadGetPayload<{ include: typeof ROW }>;

function rowView(l: Row, limits: LeadLimits, now: Date) {
  const stages = leadStages(l, limits, now);
  return {
    id: l.id,
    lead_no: l.lead_no,
    status: l.status,
    company_name: l.company_name,
    contact_name: l.contact_name,
    mobile: l.mobile,
    email: l.email,
    area_name: l.area_name,
    source: l.source,
    requirements: l.requirements,
    remarks: l.remarks,
    creator: l.creator,
    csm: l.csm,
    created_at: l.created_at,
    round: l.round,
    follow_ups: l._count.followUps,
    next_follow_up: dayOf(l.next_follow_up),
    follow_up_due: isOpenLead(l.status) && !!l.next_follow_up && l.next_follow_up <= istToday(now),
    order_no: l.order_no,
    closed_at: l.closed_at,
    lost_reason: l.lost_reason ? (LOST_REASONS[l.lost_reason as LostReason] ?? l.lost_reason) : null,
    lost_remark: l.lost_remark,
    /** Hours since it was added (or reopened), until it closed. */
    age_hours: stages.find((s) => s.key === "order")!.hours,
    /** The stages it is late in now. */
    late: stages.filter((s) => s.state === "running" && s.late).map((s) => s.label),
  };
}

export async function listLeads(req: Request, res: Response) {
  const parsed = listQuery.safeParse(req.query);
  if (!parsed.success) return fail(res, 400, "Invalid filters.");
  const f = parsed.data;
  try {
    const limits = await getSetting("lead_tat_limits");
    const now = new Date();
    const and = seenLeads(req);
    if (f.status) and.push({ status: f.status === "OPEN" ? { in: OPEN_LEAD } : f.status });
    if (f.csm) and.push({ csm_user_id: f.csm });
    if (f.source) and.push({ source: f.source });
    if (f.late) and.push(anyLate(limits, now));
    if (f.due) and.push(dueWhere());
    if (f.q) {
      const has = { contains: f.q, mode: "insensitive" as const };
      const digits = f.q.replace(/\D/g, "");
      and.push({
        OR: [
          { lead_no: has },
          { company_name: has },
          { contact_name: has },
          { area_name: has },
          { order_no: has },
          { csm: { name: has } },
          ...(digits.length >= 4 ? [{ mobile: { contains: digits.slice(-10) } }] : []),
        ],
      });
    }
    const where = { AND: and };
    const [total, rows] = await Promise.all([
      prisma.lead.count({ where }),
      prisma.lead.findMany({ where, include: ROW, orderBy: { id: "desc" }, skip: (f.page - 1) * f.page_size, take: f.page_size }),
    ]);
    res.json({ total, page: f.page, page_size: f.page_size, leads: rows.map((l) => rowView(l, limits, now)) });
  } catch (err) {
    failed(res, "list", err);
  }
}

/** The numbers above the list: how many in each status, how long each stage takes, and per CSM. */
export async function leadSummary(req: Request, res: Response) {
  try {
    const limits = await getSetting("lead_tat_limits");
    const now = new Date();
    const rows = await prisma.lead.findMany({
      where: { AND: seenLeads(req) },
      select: {
        status: true,
        source: true,
        next_follow_up: true,
        round_started_at: true,
        first_assigned_at: true,
        assigned_at: true,
        first_follow_up_at: true,
        proposal_at: true,
        closed_at: true,
        csm: { select: { id: true, name: true } },
      },
    });
    const by_status = { NEW: 0, ASSIGNED: 0, FOLLOW_UP: 0, RECCE: 0, QUOTED: 0, CONVERTED: 0, LOST: 0 };
    const took = Object.fromEntries(STAGES.map((s) => [s, { n: 0, hours: 0, late: 0 }])) as Record<StageKey, { n: number; hours: number; late: number }>;
    const tally = () => ({ total: 0, open: 0, late: 0, converted: 0, lost: 0 });
    const csms = new Map<number, { id: number; name: string } & ReturnType<typeof tally>>();
    const sources = new Map<string, { source: string } & ReturnType<typeof tally>>();
    let late = 0;
    let due = 0;
    const today = istToday(now);
    for (const l of rows) {
      by_status[l.status]++;
      const open = isOpenLead(l.status);
      let lateNow = false;
      for (const s of leadStages(l, limits, now)) {
        if (s.state === "running" && s.late) lateNow = true;
        if (s.state !== "done") continue;
        took[s.key].n++;
        took[s.key].hours += s.hours!;
        if (s.late) took[s.key].late++;
      }
      if (lateNow) late++;
      if (open && l.next_follow_up && l.next_follow_up <= today) due++;
      if (!sources.has(l.source)) sources.set(l.source, { source: l.source, ...tally() });
      if (l.csm && !csms.has(l.csm.id)) csms.set(l.csm.id, { ...l.csm, ...tally() });
      for (const t of [sources.get(l.source)!, l.csm ? csms.get(l.csm.id)! : null]) {
        if (!t) continue;
        t.total++;
        if (open) t.open++;
        if (lateNow) t.late++;
        if (l.status === "CONVERTED") t.converted++;
        if (l.status === "LOST") t.lost++;
      }
    }
    const most = (a: { total: number }, b: { total: number }) => b.total - a.total;
    res.json({
      total: rows.length,
      by_status,
      late,
      follow_ups_due: due,
      stages: STAGES.map((key) => ({
        key,
        label: STAGE_LABEL[key],
        average_hours: took[key].n ? Math.round((took[key].hours / took[key].n) * 10) / 10 : null,
        done: took[key].n,
        done_late: took[key].late,
        limit_hours: leadStages({ status: "NEW", round_started_at: now, first_assigned_at: null, assigned_at: null, first_follow_up_at: null, proposal_at: null, closed_at: null }, limits, now).find((s) => s.key === key)!.limit_hours,
      })),
      csms: [...csms.values()].sort(most),
      sources: [...sources.values()].sort(most),
    });
  } catch (err) {
    failed(res, "summary", err);
  }
}

/* ------------------------------------------------------------------ one lead */

async function present(req: Request, id: number) {
  const u = actor(req);
  const lead = await prisma.lead.findFirst({
    where: { AND: [{ id }, leadScope(u)] },
    include: {
      ...ROW,
      assigner: { select: { name: true } },
      followUps: { orderBy: { seq: "asc" }, include: { author: { select: { name: true } } } },
      messages: { orderBy: { id: "asc" } },
      events: { orderBy: { id: "asc" }, include: { actor: { select: { name: true } } } },
      quotations: { orderBy: { id: "asc" }, select: { id: true, quote_no: true, revision: true, status: true, grand_total: true, sent_at: true } },
      recces: { orderBy: { id: "asc" }, select: { id: true, recce_no: true, status: true, store_name: true, submitted_at: true, creator: { select: { name: true } } } },
    },
  });
  if (!lead) return null;
  const now = new Date();
  const limits = await getSetting("lead_tat_limits");
  const open = isOpenLead(lead.status);
  const caller = u.role === "TELECALLER";
  const viewOnly = !!req.user!.view_only;
  const works = open && !viewOnly && (u.role === "ADMIN" || u.role === "CSM");
  return {
    ...rowView(lead, limits, now),
    assigned_by: lead.assigner?.name ?? null,
    assigned_at: lead.first_assigned_at,
    /** Null for a Telecaller, who cannot open the order. */
    order_id: caller ? null : lead.order_id,
    stages: leadStages(lead, limits, now),
    history: lead.events.map((e) => ({ id: e.id, kind: e.kind, text: e.text, by: e.actor?.name ?? null, at: e.created_at })),
    follow_up_list: lead.followUps.map((f) => ({ id: f.id, seq: f.seq, round: f.round, method: f.method, notes: f.notes, next_date: dayOf(f.next_date), by: f.author?.name ?? null, at: f.created_at })),
    messages: lead.messages.map((m) => ({ id: m.id, author_id: m.author_id, author_name: m.author_name, author_role: m.author_role, body: m.body, at: m.created_at })),
    quotations: lead.quotations.map((q) => ({
      id: q.id,
      quote_no: q.quote_no,
      revision: q.revision,
      status: q.status,
      sent_at: q.sent_at,
      ...(caller ? {} : { grand_total: Number(q.grand_total) }),
    })),
    recces: lead.recces.map((r) => ({ id: r.id, recce_no: r.recce_no, status: r.status, store_name: r.store_name, by: r.creator.name, submitted_at: r.submitted_at })),
    can: {
      edit: open && !viewOnly && u.role !== "CSM",
      // Its Telecaller assigns it once; the Operations Head and the Admin may move it.
      assign: open && (u.role === "ADMIN" || (caller && !lead.csm_user_id && lead.status === "NEW")),
      follow_up: works && !!lead.csm_user_id,
      recce: works,
      quote: works,
      order: works,
      lose: works,
      reopen: lead.status === "LOST" && !viewOnly && u.role !== "CSM",
      message: true,
    },
  };
}

async function send(req: Request, res: Response, id: number, status = 200) {
  const view = await present(req, id);
  // A CSM no longer sees a lead they were moved off; the change itself went through.
  return view ? res.status(status).json(view) : res.status(status).json({ id });
}

export async function getLead(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid lead.");
  try {
    const view = await present(req, id);
    if (!view) return fail(res, 404, "Lead not found.");
    res.json(view);
  } catch (err) {
    failed(res, "get", err);
  }
}

/* ------------------------------------------------------------------ add, edit, assign */

const blankToNull = (v: unknown) => (typeof v === "string" && !v.trim() ? null : v);
const detailsBody = z.object({
  company_name: z.string().trim().min(1, "Enter the company name.").max(100),
  contact_name: z.string().trim().min(1, "Enter the person's name.").max(100),
  mobile: indianMobile,
  email: z.preprocess(blankToNull, z.string().trim().toLowerCase().email("Enter a valid email address.").max(200).nullish()),
  area_name: z.string().trim().min(1, "Enter the area name.").max(100),
  source: z.string().trim().min(1, "Pick where the lead came from.").max(60),
  requirements: z.string().trim().min(1, "Write what the client needs.").max(2000),
  remarks: z.preprocess(blankToNull, z.string().trim().max(2000).nullish()),
});
const createBody = detailsBody.extend({ csm_user_id: z.number().int().positive().nullish() });

/** The source as the list in Settings spells it. */
async function listedSource(name: string): Promise<string> {
  const found = (await getSetting("lead_sources")).find((s) => s.toLowerCase() === name.toLowerCase());
  if (!found) throw new LeadRefused(400, "Pick where the lead came from, from the list.");
  return found;
}

export async function createLead(req: Request, res: Response) {
  const parsed = createBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, firstIssue(parsed.error));
  const { csm_user_id, ...b } = parsed.data;
  const me = req.user!;
  try {
    const source = await listedSource(b.source);
    const csm = csm_user_id ? await csmOr400(csm_user_id) : null;
    const now = new Date();
    const lead = await prisma.$transaction(async (tx) => {
      const made = await tx.lead.create({
        data: {
          ...b,
          source,
          email: b.email ?? null,
          remarks: b.remarks ?? null,
          lead_no: await nextLeadNo(tx),
          created_by: me.id,
          created_at: now,
          round_started_at: now,
          ...(csm ? { status: "ASSIGNED" as const, csm_user_id: csm.id, assigned_by: me.id, first_assigned_at: now, assigned_at: now } : {}),
        },
      });
      await addLeadEvent(tx, made.id, "ADDED", `Lead added from ${source}`, me.id);
      if (csm) await addLeadEvent(tx, made.id, "ASSIGNED", `Assigned to ${csm.name}`, me.id);
      return made;
    });
    if (csm) await tell([csm.id], me.id, `New lead: ${lead.lead_no}`, `${lead.company_name}, ${lead.area_name}. Contact ${lead.contact_name} on ${lead.mobile}.`, "info", lead.id);
    else await tell(await leadOverseers(), me.id, `Lead to assign: ${lead.lead_no}`, `${me.name} added ${lead.company_name}, ${lead.area_name}. It has no CSM yet.`, "info", lead.id);
    return send(req, res, lead.id, 201);
  } catch (err) {
    failed(res, "create", err);
  }
}

const FIELD_NAME: Record<string, string> = {
  company_name: "company name",
  contact_name: "person name",
  mobile: "mobile number",
  email: "email",
  area_name: "area",
  source: "lead from",
  requirements: "requirements",
  remarks: "remarks",
};

/** The Telecaller who added it, or an Admin, corrects an open lead. */
export async function updateLead(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid lead.");
  const parsed = detailsBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, firstIssue(parsed.error));
  const me = actor(req);
  try {
    const done = await prisma.$transaction(async (tx) => {
      const lead = await lockLead(tx, id);
      if (!lead || (me.role !== "ADMIN" && lead.created_by !== me.id)) throw new LeadRefused(404, "Lead not found.");
      if (!isOpenLead(lead.status)) throw new LeadRefused(409, "A closed lead cannot be changed.");
      const b = parsed.data;
      // A source since taken off the list may stay on the lead that has it.
      const source = b.source === lead.source ? b.source : await listedSource(b.source);
      const next = { ...b, source, email: b.email ?? null, remarks: b.remarks ?? null };
      const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== lead[k]);
      if (!changed.length) return null;
      await tx.lead.update({ where: { id }, data: next });
      if (changed.includes("company_name")) {
        const theirs = { where: { lead_id: id, client_id: null }, data: { client_name: next.company_name } };
        await tx.quotation.updateMany(theirs);
        await tx.recce.updateMany(theirs);
      }
      const names = changed.map((k) => FIELD_NAME[k]).join(", ");
      await addLeadEvent(tx, id, "EDITED", `Changed ${names}`, me.id);
      return { lead, names };
    });
    if (done) await tell([done.lead.csm_user_id], me.id, `Lead changed: ${done.lead.lead_no}`, `${req.user!.name} changed ${done.names} on ${parsed.data.company_name}.`, "info", id);
    return send(req, res, id);
  } catch (err) {
    failed(res, "update", err);
  }
}

export async function assignLead(req: Request, res: Response) {
  const id = idOf(req.params.id);
  const parsed = z.object({ csm_user_id: z.number().int().positive() }).safeParse(req.body);
  if (!id || !parsed.success) return fail(res, 400, "Pick a CSM.");
  const me = req.user!;
  try {
    const csm = await csmOr400(parsed.data.csm_user_id);
    const { lead, was } = await prisma.$transaction(async (tx) => {
      const old = await lockLead(tx, id);
      if (!old || (me.role !== "ADMIN" && old.created_by !== me.id)) throw new LeadRefused(404, "Lead not found.");
      if (!isOpenLead(old.status)) throw new LeadRefused(409, "A closed lead cannot be assigned.");
      if (me.role !== "ADMIN" && old.first_assigned_at) throw new LeadRefused(403, "This lead already has a CSM. Ask the Operations Head or the Admin to change it.");
      if (old.csm_user_id === csm.id) throw new LeadRefused(409, `${csm.name} already has this lead.`);
      const now = new Date();
      const contacted = !!old.first_follow_up_at || !!old.proposal_at;
      const lead = await tx.lead.update({
        where: { id },
        data: {
          csm_user_id: csm.id,
          assigned_by: me.id,
          status: advanced(old.status, "ASSIGNED"),
          first_assigned_at: old.first_assigned_at ?? now,
          // The new CSM gets the full time for a first follow-up that nobody made yet.
          ...(contacted ? {} : { assigned_at: now, late_alerted: old.late_alerted.filter((s) => s !== "follow_up") }),
          // They have not been reminded of the date the last CSM set.
          reminded_for: null,
        },
        include: { csm: { select: { name: true } } },
      });
      const from = old.csm_user_id ? await tx.user.findUnique({ where: { id: old.csm_user_id }, select: { id: true, name: true } }) : null;
      await addLeadEvent(tx, id, "ASSIGNED", from ? `Moved from ${from.name} to ${csm.name}` : `Assigned to ${csm.name}`, me.id);
      return { lead, was: from };
    });
    await tell([csm.id], me.id, `New lead: ${lead.lead_no}`, `${lead.company_name}, ${lead.area_name}. Contact ${lead.contact_name} on ${lead.mobile}.`, "info", id);
    if (was) await notifyUser(was.id, `Lead moved: ${lead.lead_no}`, `${lead.company_name} is now with ${csm.name}.`, "info").catch(() => undefined);
    return send(req, res, id);
  } catch (err) {
    failed(res, "assign", err);
  }
}

/* ------------------------------------------------------------------ the CSM's work */

const YEAR_MS = 366 * 86_400_000;
const followUpBody = z.object({
  method: z.enum(FOLLOW_UP_METHODS, { errorMap: () => ({ message: "Pick how you contacted the client." }) }),
  notes: z.string().trim().min(1, "Write what the client said.").max(2000),
  next_date: z.string({ required_error: "Pick the next follow-up date." }).regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the next follow-up date."),
});

export async function addFollowUp(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid lead.");
  const parsed = followUpBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, firstIssue(parsed.error));
  const next = new Date(parsed.data.next_date);
  const today = istToday();
  if (Number.isNaN(+next) || next < today || +next > +today + YEAR_MS) return fail(res, 400, "Pick a next follow-up date from today, within a year.");
  const me = actor(req);
  try {
    await prisma.$transaction(async (tx) => {
      const lead = await workableLead(tx, id, me);
      if (!lead.csm_user_id) throw new LeadRefused(409, "Assign the lead to a CSM first.");
      const last = await tx.leadFollowUp.aggregate({ where: { lead_id: id }, _max: { seq: true } });
      const now = new Date();
      await tx.leadFollowUp.create({
        data: { lead_id: id, seq: (last._max.seq ?? 0) + 1, round: lead.round, method: parsed.data.method, notes: parsed.data.notes, next_date: next, created_by: me.id, created_at: now },
      });
      await tx.lead.update({
        where: { id },
        // A CSM who has just picked today needs no reminder of it.
        data: { status: advanced(lead.status, "FOLLOW_UP"), first_follow_up_at: lead.first_follow_up_at ?? now, next_follow_up: next, reminded_for: +next === +today ? next : null },
      });
    });
    return send(req, res, id, 201);
  } catch (err) {
    failed(res, "follow-up", err);
  }
}

const PHONE_RE = /^[+\d][\d\s-]{5,18}$/;
const optional = (max: number) => z.preprocess(blankToNull, z.string().trim().max(max).nullish()).transform((v) => v ?? null);
const recceBody = z.object({
  paster_id: z.number({ required_error: "Pick a Paster or Helper.", invalid_type_error: "Pick a Paster or Helper." }).int().positive(),
  store_name: z.string().trim().min(1, "Enter the store name.").max(120),
  area_name: z.string().trim().min(1, "Pick the area.").max(80),
  address: optional(300),
  manager_name: optional(80),
  manager_phone: optional(20).refine((v) => !v || PHONE_RE.test(v), "Enter a valid phone number."),
  notes: optional(1000),
});

/** Gives a Recce for the lead to a Paster or Helper, in the lead's company name. */
export async function requestRecce(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid lead.");
  const parsed = recceBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, firstIssue(parsed.error));
  const { paster_id, ...b } = parsed.data;
  const me = actor(req);
  try {
    const [areas, people] = await Promise.all([activeAreas(), surveyors()]);
    const area = findArea(areas, b.area_name);
    if (!area) return fail(res, 400, `"${b.area_name}" is not in Locations. Pick the area from the list.`);
    const person = people.find((p) => p.id === paster_id);
    if (!person) return fail(res, 400, "Pick an active Paster or Helper.");
    const { lead, recce } = await prisma.$transaction(async (tx) => {
      const lead = await workableLead(tx, id, me);
      const { notes: _notes, ...asked } = b;
      const recce = await tx.recce.create({ data: { ...b, given: { ...asked, area_name: area.name }, area_name: area.name, created_by: person.id, assigned_by: me.id, lead_id: id, client_name: lead.company_name } });
      await tx.lead.update({ where: { id }, data: { status: advanced(lead.status, "RECCE"), proposal_at: lead.proposal_at ?? new Date() } });
      await addLeadEvent(tx, id, "RECCE", `Recce of ${b.store_name} given to ${person.name}`, me.id);
      return { lead, recce };
    });
    await notifyUser(person.id, "New Recce to do", `${b.store_name}, ${area.name} for ${lead.company_name}.`, "info", null, `/field/recce/${recce.id}`).catch(() => undefined);
    return send(req, res, id, 201);
  } catch (err) {
    failed(res, "recce", err);
  }
}

const lostBody = z.object({
  reason: z.enum(Object.keys(LOST_REASONS) as [LostReason, ...LostReason[]], { errorMap: () => ({ message: "Pick why the lead was lost." }) }),
  remark: z.string().trim().min(1, "Write a remark.").max(1000),
});

export async function loseLead(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid lead.");
  const parsed = lostBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, firstIssue(parsed.error));
  const { reason, remark } = parsed.data;
  const me = req.user!;
  try {
    const lead = await prisma.$transaction(async (tx) => {
      const open = await workableLead(tx, id, me);
      await tx.lead.update({ where: { id }, data: { status: "LOST", lost_reason: reason, lost_remark: remark, closed_at: new Date(), next_follow_up: null } });
      await addLeadEvent(tx, id, "LOST", `Closed as lost: ${LOST_REASONS[reason]}. ${remark}`, me.id);
      return open;
    });
    await tell([lead.created_by, lead.csm_user_id, ...(await leadOverseers())], me.id, `Lead lost: ${lead.lead_no}`, `${lead.company_name}. ${LOST_REASONS[reason]}: ${remark}`, "warning", id);
    return send(req, res, id);
  } catch (err) {
    failed(res, "lose", err);
  }
}

const reopenBody = z.object({
  reason: z.string().trim().min(1, "Write why you are reopening it.").max(1000),
  /** Left out, the lead goes back to the CSM who had it. */
  csm_user_id: z.number().int().positive().nullish(),
});

export async function reopenLead(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid lead.");
  const parsed = reopenBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, firstIssue(parsed.error));
  const me = req.user!;
  try {
    const { lead, csm } = await prisma.$transaction(async (tx) => {
      const old = await lockLead(tx, id);
      if (!old || (me.role !== "ADMIN" && old.created_by !== me.id)) throw new LeadRefused(404, "Lead not found.");
      if (old.status !== "LOST") throw new LeadRefused(409, "Only a lead closed as lost can be reopened.");
      const csmId = parsed.data.csm_user_id ?? old.csm_user_id;
      if (!csmId) throw new LeadRefused(400, "Pick a CSM for this lead.");
      const csm = await csmOr400(csmId);
      const now = new Date();
      // A new round: every clock starts again, and the follow-ups already made stay.
      const lead = await tx.lead.update({
        where: { id },
        data: {
          status: "ASSIGNED",
          csm_user_id: csm.id,
          assigned_by: me.id,
          round: { increment: 1 },
          round_started_at: now,
          first_assigned_at: now,
          assigned_at: now,
          first_follow_up_at: null,
          proposal_at: null,
          closed_at: null,
          next_follow_up: null,
          reminded_for: null,
          late_alerted: [],
          lost_reason: null,
          lost_remark: null,
        },
      });
      await addLeadEvent(tx, id, "REOPENED", `Reopened with ${csm.name}: ${parsed.data.reason}`, me.id);
      return { lead, csm };
    });
    await tell([csm.id], me.id, `Lead reopened: ${lead.lead_no}`, `${lead.company_name}. ${me.name}: ${parsed.data.reason}`, "info", id);
    return send(req, res, id);
  } catch (err) {
    failed(res, "reopen", err);
  }
}

/* ------------------------------------------------------------------ chat */

export async function addMessage(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid lead.");
  const parsed = z.object({ body: z.string().trim().min(1, "Write a message.").max(2000) }).safeParse(req.body);
  if (!parsed.success) return fail(res, 400, firstIssue(parsed.error));
  const me = req.user!;
  try {
    const lead = await prisma.lead.findFirst({
      where: { AND: [{ id }, leadScope(me)] },
      select: { lead_no: true, company_name: true, csm_user_id: true, created_by: true, messages: { distinct: ["author_id"], select: { author_id: true } } },
    });
    if (!lead) return fail(res, 404, "Lead not found.");
    await prisma.leadMessage.create({
      data: { lead_id: id, author_id: me.id, author_name: me.name, author_role: (me.view_only ? "OPERATIONS_HEAD" : me.role) as any, body: parsed.data.body },
    });
    const short = parsed.data.body.length > 120 ? `${parsed.data.body.slice(0, 117)}…` : parsed.data.body;
    // The CSM, the Telecaller, and any Admin or Operations Head already in the chat. A CSM the
    // lead was moved away from is not told: they can no longer open it.
    const wrote = lead.messages.map((m) => m.author_id).filter((x): x is number => !!x);
    const above = wrote.length
      ? await prisma.user.findMany({ where: { id: { in: wrote }, is_active: true, OR: [withRole("ADMIN"), withRole("OPERATIONS_HEAD")] }, select: { id: true } })
      : [];
    await tell([lead.csm_user_id, lead.created_by, ...above.map((a) => a.id)], me.id, `Message on ${lead.lead_no}`, `${me.name} (${lead.company_name}): ${short}`, "info", id);
    return send(req, res, id, 201);
  } catch (err) {
    failed(res, "message", err);
  }
}

/* ------------------------------------------------------------------ settings (Admin) */

export async function getLeadSettings(_req: Request, res: Response) {
  try {
    res.json({ limits: await getSetting("lead_tat_limits"), sources: await getSetting("lead_sources") });
  } catch (err) {
    failed(res, "settings", err);
  }
}

export async function updateLeadSettings(req: Request, res: Response) {
  try {
    if (req.body?.limits !== undefined && !(await setSetting("lead_tat_limits", req.body.limits, req.user!.id)))
      return fail(res, 400, "Each limit must be a whole number: 1 to 720 hours, or 1 to 365 days.");
    if (req.body?.sources !== undefined) {
      const sources = Array.isArray(req.body.sources) ? req.body.sources.map((s: unknown) => (typeof s === "string" ? s.trim() : s)) : null;
      if (!(await setSetting("lead_sources", sources, req.user!.id))) return fail(res, 400, "Keep 1 to 50 different names, each up to 60 letters.");
    }
    res.json({ limits: await getSetting("lead_tat_limits"), sources: await getSetting("lead_sources") });
  } catch (err) {
    failed(res, "settings", err);
  }
}
