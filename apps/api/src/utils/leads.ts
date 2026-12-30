/**
 * Lead rules (owner, 2026-12-27): numbering, who sees which lead, how it moves from new to
 * converted or lost, and how long each stage took against the limits in Settings.
 */
import { csmFilter, isTheirs } from "./csm-cover";
import type { Lead, LeadStatus, Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import type { SETTINGS } from "./app-settings";
import { withRole } from "./roles";

type Db = Prisma.TransactionClient | typeof prisma;
type Viewer = { id: number; role: string };

export const OPEN_LEAD: LeadStatus[] = ["NEW", "ASSIGNED", "FOLLOW_UP", "RECCE", "QUOTED"];
export const isOpenLead = (s: LeadStatus) => OPEN_LEAD.includes(s);

export const FOLLOW_UP_METHODS = ["CALL", "WHATSAPP", "VISIT", "EMAIL"] as const;

export const LOST_REASONS = {
  PRICE: "Price too high",
  COMPETITOR: "Went to a competitor",
  NO_RESPONSE: "No response",
  NOT_INTERESTED: "Not interested",
  WRONG_ENQUIRY: "Wrong enquiry",
  OTHER: "Other",
} as const;
export type LostReason = keyof typeof LOST_REASONS;

/** The next lead number: SBDL0001, SBDL0002 ... in one series. Past 9999 it takes a fifth digit. */
export async function nextLeadNo(tx: Prisma.TransactionClient): Promise<string> {
  const rows = await tx.$queryRaw<{ last_number: number }[]>`
    INSERT INTO "LeadSequence" ("id", "last_number") VALUES (1, 1)
    ON CONFLICT ("id") DO UPDATE SET "last_number" = "LeadSequence"."last_number" + 1
    RETURNING "last_number"`;
  return `SBDL${String(rows[0].last_number).padStart(4, "0")}`;
}

/**
 * Which leads a person sees: the Admin (and the Operations Head, who reads as the Admin) all, a
 * Telecaller those they added, a CSM those given to them.
 */
export function leadScope(u: Viewer): Prisma.LeadWhereInput {
  if (u.role === "ADMIN") return {};
  if (u.role === "TELECALLER") return { created_by: u.id };
  if (u.role === "CSM") return { csm_user_id: csmFilter(u.id) };
  return { id: -1 };
}

/** Holds the lead's row until the transaction ends, so two people cannot move it at once. */
export async function lockLead(tx: Prisma.TransactionClient, id: number): Promise<Lead | null> {
  await tx.$queryRaw`SELECT id FROM "Lead" WHERE id = ${id} FOR UPDATE`;
  return tx.lead.findUnique({ where: { id } });
}

export const addLeadEvent = (tx: Prisma.TransactionClient, leadId: number, kind: string, text: string, actorId: number | null) =>
  tx.leadEvent.create({ data: { lead_id: leadId, kind, text, actor_id: actorId } });

/** A reason a lead cannot take this step, for the person who tried it. */
export class LeadRefused extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The lead when this person works it (its CSM or an Admin) and it is still open. Locks it. */
export async function workableLead(tx: Prisma.TransactionClient, id: number, u: Viewer): Promise<Lead> {
  const lead = await lockLead(tx, id);
  if (!lead || !(u.role === "ADMIN" || (u.role === "CSM" && isTheirs(lead.csm_user_id, u.id)))) throw new LeadRefused(404, "Lead not found.");
  if (lead.status === "LOST") throw new LeadRefused(409, `Lead ${lead.lead_no} is closed as lost. It must be reopened first.`);
  if (lead.status === "CONVERTED") throw new LeadRefused(409, `Lead ${lead.lead_no} is already converted${lead.order_no ? ` to order ${lead.order_no}` : ""}.`);
  return lead;
}

const RANK: Record<string, number> = { NEW: 0, ASSIGNED: 1, FOLLOW_UP: 2, RECCE: 3, QUOTED: 4 };
/** An open lead's status after this step: it never goes back. */
export const advanced = (now: LeadStatus, to: LeadStatus): LeadStatus => (RANK[to] > (RANK[now] ?? 99) ? to : now);

/** A Recce was given out or a quotation sent. Does nothing on a closed lead. */
export async function markProposal(tx: Prisma.TransactionClient, leadId: number, to: "RECCE" | "QUOTED", text: string, actorId: number) {
  const lead = await lockLead(tx, leadId);
  if (!lead || !isOpenLead(lead.status)) return;
  await tx.lead.update({ where: { id: leadId }, data: { status: advanced(lead.status, to), proposal_at: lead.proposal_at ?? new Date() } });
  await addLeadEvent(tx, leadId, to, text, actorId);
}

/**
 * The lead's order was just made: the lead is converted, and its quotations and Recces now belong
 * to the order's client. A lead converted before keeps its first order. True when it converted now.
 */
export async function convertLead(
  tx: Prisma.TransactionClient,
  leadId: number,
  order: { id: number; order_no: string; client_id: number | null; client_name: string },
  u: Viewer,
): Promise<boolean> {
  const lead = await lockLead(tx, leadId);
  if (!lead) throw new LeadRefused(404, "Lead not found.");
  if (lead.status === "CONVERTED") return false;
  await workableLead(tx, leadId, u);
  await tx.lead.update({
    where: { id: leadId },
    data: { status: "CONVERTED", order_id: order.id, order_no: order.order_no, closed_at: new Date(), next_follow_up: null },
  });
  if (order.client_id) {
    const theirs = { where: { lead_id: leadId, client_id: null }, data: { client_id: order.client_id, client_name: order.client_name } };
    await tx.quotation.updateMany(theirs);
    await tx.recce.updateMany(theirs);
  }
  await addLeadEvent(tx, leadId, "CONVERTED", `Order ${order.order_no} created for ${order.client_name}`, u.id);
  return true;
}

/** Refuses an order on a lead that is not this person's, or is lost, before the order is made. */
export async function leadOrderProblem(leadId: number, u: Viewer): Promise<LeadRefused | null> {
  const lead = await prisma.lead.findFirst({ where: { AND: [{ id: leadId }, leadScope(u)] }, select: { status: true, lead_no: true } });
  if (!lead) return new LeadRefused(403, "This lead is not yours. Reload and try again.");
  if (lead.status === "LOST") return new LeadRefused(409, `Lead ${lead.lead_no} is closed as lost. It must be reopened first.`);
  return null;
}

/** Whoever oversees leads: the Operations Head, or the Admins while there is none. */
export async function leadOverseers(db: Db = prisma): Promise<number[]> {
  const active = { is_active: true, deleted_at: null };
  const heads = await db.user.findMany({ where: { ...withRole("OPERATIONS_HEAD"), ...active }, select: { id: true } });
  const who = heads.length ? heads : await db.user.findMany({ where: { ...withRole("ADMIN"), ...active }, select: { id: true } });
  return who.map((x) => x.id);
}

/* ------------------------------------------------------------------ turnaround times */

export type LeadLimits = (typeof SETTINGS)["lead_tat_limits"]["default"];
export const STAGES = ["assign", "follow_up", "proposal", "order"] as const;
export type StageKey = (typeof STAGES)[number];
export const STAGE_LABEL: Record<StageKey, string> = {
  assign: "Assigned to a CSM",
  follow_up: "First follow-up",
  proposal: "Quotation or Recce",
  order: "Order or closed",
};

const HOUR = 3_600_000;
/** Clock hours, nights and Sundays included. */
const limitHours = (l: LeadLimits): Record<StageKey, number> => ({
  assign: l.assign_hours,
  follow_up: l.follow_up_hours,
  proposal: l.proposal_days * 24,
  order: l.order_days * 24,
});

export type LeadTimes = Pick<Lead, "status" | "round_started_at" | "first_assigned_at" | "assigned_at" | "first_follow_up_at" | "proposal_at" | "closed_at">;

export interface LeadStage {
  key: StageKey;
  label: string;
  /** waiting: not started; running; done; skipped: the lead closed before this stage finished. */
  state: "waiting" | "running" | "done" | "skipped";
  started_at: Date | null;
  ended_at: Date | null;
  hours: number | null;
  limit_hours: number;
  late: boolean;
}

/** The four stages of the lead's present round, each with its time and whether it ran late. */
export function leadStages(l: LeadTimes, limits: LeadLimits, now = new Date()): LeadStage[] {
  const limit = limitHours(limits);
  const closed = !isOpenLead(l.status);
  // A quotation or Recce before any follow-up is contact too, so it ends that wait.
  const contacted = [l.first_follow_up_at, l.proposal_at].filter((d): d is Date => !!d).sort((a, b) => +a - +b)[0] ?? null;
  const spans: Record<StageKey, [Date | null, Date | null]> = {
    assign: [l.round_started_at, l.first_assigned_at],
    follow_up: [l.assigned_at, contacted],
    proposal: [contacted, l.proposal_at],
    order: [l.round_started_at, l.closed_at],
  };
  return STAGES.map((key) => {
    const [start, end] = spans[key];
    const state = !start ? (closed ? "skipped" : "waiting") : end ? "done" : closed ? "skipped" : "running";
    const hours = start && state !== "skipped" ? Math.max(0, +(end ?? now) - +start) / HOUR : null;
    return {
      key,
      label: STAGE_LABEL[key],
      state,
      started_at: start,
      ended_at: end,
      hours: hours == null ? null : Math.round(hours * 100) / 100,
      limit_hours: limit[key],
      late: hours != null && hours > limit[key],
    };
  });
}

/** Open leads now past the limit of this stage: the same rule as leadStages, for the database. */
export function lateWhere(stage: StageKey, limits: LeadLimits, now = new Date()): Prisma.LeadWhereInput {
  const before = { lt: new Date(+now - limitHours(limits)[stage] * HOUR) };
  const open = { status: { in: OPEN_LEAD } };
  switch (stage) {
    case "assign":
      return { ...open, first_assigned_at: null, round_started_at: before };
    case "follow_up":
      return { ...open, assigned_at: before, first_follow_up_at: null, proposal_at: null };
    case "proposal":
      return { ...open, first_follow_up_at: before, proposal_at: null };
    case "order":
      return { ...open, round_started_at: before };
  }
}
export const anyLate = (limits: LeadLimits, now = new Date()): Prisma.LeadWhereInput => ({ OR: STAGES.map((s) => lateWhere(s, limits, now)) });

const IST_MS = 330 * 60_000;
/** Today's date in India, as a @db.Date value. */
export const istToday = (now = new Date()) => new Date(new Date(+now + IST_MS).toISOString().slice(0, 10));
