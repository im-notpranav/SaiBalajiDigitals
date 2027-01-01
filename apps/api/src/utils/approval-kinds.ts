/**
 * Who may approve what (owner, 2026-12-27). The Operations Head approves the main kinds of
 * request, with the Admin as backup; the super admin gives any other person a kind, or takes one
 * away, in Master Library > Permission. The remaining kinds stay with the Admin until given.
 *
 * Money (owner's rule): of the roles that see no money, only the Production Manager may be given
 * a money approval. The Production Executive, operators, designers and field staff may not. Cost
 * Control decides a payment's second stage, so it may not also decide the first.
 */
import { peopleOf } from "./branch-scope";
import type { Prisma, Role } from "@prisma/client";
import { prisma } from "./prisma";
import { rolesOf } from "./roles";

type Db = Prisma.TransactionClient | typeof prisma;

export const APPROVAL_KINDS = [
  { key: "AREA_NAME", label: "Area name", hint: "A new location asked for from an order or a recce", head: true },
  { key: "LINE_ITEM", label: "Line item", hint: "A new line item name for the Master Library", head: true },
  { key: "NEW_CLIENT", label: "New client", hint: "A new client name and its details", head: true },
  { key: "RATE_CARD", label: "Rate card", hint: "A client's rates below the allowed rate", head: true, money: true },
  { key: "PAYMENT_NO_DETAILS", label: "Payment: no need to submit details", hint: "The first check, before Cost Control", head: true, money: true, payment: true },
  { key: "LESS_AMOUNT", label: "Less amount", hint: "Money taken off an order", head: true, money: true },
  { key: "EXTRA_AMOUNT", label: "Extra amount", hint: "Money added to an order", head: true, money: true },
  { key: "UNDER_WARRANTY", label: "Under warranty", hint: "A line redone without a charge", head: true },
  { key: "FREE_OF_COST", label: "Free of cost", hint: "A line not billed", head: true },
  { key: "REPRINT", label: "Reprint", hint: "A line printed again", head: true },
  { key: "SAMPLE", label: "Sample", hint: "A sample line", head: true },
  { key: "RECCE_ORDER", label: "Recce order", hint: "A survey visit, not billed", head: true },
  { key: "ORDER_CHANGE", label: "Order change", hint: "Edits to a saved order, rates included", money: true },
  { key: "COMBINE_ORDERS", label: "Combine orders", hint: "Two orders of one client made one" },
  { key: "REOPEN_ORDER", label: "Reopen order", hint: "A closed order opened again" },
  // Its own kind, not REOPEN_ORDER's or OTHER_REQUEST's: whoever was given one of those was not given this.
  { key: "CANCEL_ORDER", label: "Cancel order", hint: "An order stopped before its bill" },
  { key: "OTHER_REQUEST", label: "Other request", hint: "Anything a CSM wrote in their own words" },
  { key: "CLIENT_HOLD", label: "Client on hold", hint: "One new order for a client on hold" },
  { key: "CLIENT_ACCESS", label: "Borrow a client", hint: "One order on another CSM's client" },
  { key: "CLOSE_SHORT", label: "Close short", hint: "An order closed with money not received", money: true },
  { key: "CREDIT_NOTE", label: "Credit note", hint: "Money taken off a bill already made", money: true },
  { key: "CSM_VISIT", label: "Client or site visit", hint: "A CSM's visit, logged in and out with a photo" },
  { key: "NO_UNIFORM", label: "No-uniform day", hint: "A CSM's day without the uniform" },
  { key: "CSM_LEAVE", label: "CSM leave", hint: "Once another CSM has agreed to cover the work" },
  { key: "LUMP_SUM", label: "Lump-sum order", hint: "An order agreed as one figure", money: true },
  { key: "PAYMENT_OVER_LIMIT", label: "Payment over the Admin limit", hint: "Details to be submitted, above the limit in Settings", money: true, payment: true },
] as const satisfies readonly { key: string; label: string; hint: string; head?: boolean; money?: boolean; payment?: boolean }[];

export type ApprovalKind = (typeof APPROVAL_KINDS)[number]["key"];
type KindDef = { key: ApprovalKind; label: string; hint: string; head?: boolean; money?: boolean; payment?: boolean };
const DEFS = new Map<string, KindDef>(APPROVAL_KINDS.map((k) => [k.key, k]));

export const isApprovalKind = (k: unknown): k is ApprovalKind => typeof k === "string" && DEFS.has(k);
export const approvalLabel = (k: ApprovalKind) => DEFS.get(k)!.label;
/** The kinds the Operations Head approves unless told otherwise. */
export const isHeadKind = (k: ApprovalKind) => !!DEFS.get(k)!.head;

/** Roles that see no money anywhere and may not be given a money approval. */
const NO_MONEY: string[] = ["PRODUCTION_MANAGER", "PRODUCTION", "DESIGNER", "PASTER", "HELPER", "DRIVER", "TELECALLER"];

/** One list and one set of rates for every branch, so head office decides these (owner, 2026-12-29). */
const HEAD_OFFICE_ONLY: ApprovalKind[] = ["LINE_ITEM", "NEW_CLIENT", "RATE_CARD"];

/** Why a role may not hold a kind, or null when it may. An Operations Head with a branch is a Branch Head. */
export function blockedReason(role: string, kind: ApprovalKind, branch: number | null = null): string | null {
  const def = DEFS.get(kind)!;
  if (role === "OPERATIONS_HEAD" && branch !== null && HEAD_OFFICE_ONLY.includes(kind)) return "Head office decides this for every branch.";
  if (role === "CLIENT") return "Client logins approve nothing.";
  if (def.money && NO_MONEY.includes(role)) return "This role does not see money.";
  if (def.payment && role === "COST_CONTROL_MANAGER") return "Cost Control decides the next stage of the same payment.";
  return null;
}

/** How the person who decided is named to whoever asked: an Admin as "The admin", anyone else by name. */
export const deciderSays = (u: { name?: string; acting_role?: string }, startsSentence = true) =>
  u.acting_role && u.name ? u.name : startsSentence ? "The admin" : "the admin";

/** True when an approver in this role must not be shown a line's rate or amount. */
export const approverSeesMoney = (role: string) => !NO_MONEY.includes(role);

const defaultFor = (role: string, kind: ApprovalKind) => role === "OPERATIONS_HEAD" && isHeadKind(kind);

/** What one role of a person allows, given what the super admin saved for them. */
const allowedAs = (role: string, kind: ApprovalKind, saved: Map<string, boolean>, branch: number | null = null) =>
  !blockedReason(role, kind, branch) && (saved.get(kind) ?? defaultFor(role, kind));

/** The kinds a signed-in person may approve in the role they act in now. */
export async function kindsOf(user: { id: number; role: string; branch_id?: number | null }, db: Db = prisma): Promise<ApprovalKind[]> {
  if (user.role === "CLIENT") return [];
  const saved = new Map((await db.approvalPermission.findMany({ where: { user_id: user.id } })).map((r) => [r.kind, r.allowed]));
  return APPROVAL_KINDS.map((k) => k.key).filter((k) => allowedAs(user.role, k, saved, user.branch_id));
}

/** One person's row in the Permission menu: each kind, whether it is on, and why it cannot be. */
export function permissionRow(u: { role: string; extra_roles?: readonly string[] | null; branch_id?: number | null }, saved: Map<string, boolean>) {
  const roles = rolesOf(u);
  return Object.fromEntries(
    APPROVAL_KINDS.map(({ key }) => {
      const reasons = roles.map((r) => blockedReason(r, key, u.branch_id));
      const blocked = reasons.every(Boolean) ? reasons[0]! : null;
      return [key, { allowed: roles.some((r) => allowedAs(r, key, saved, u.branch_id)), by_default: roles.some((r) => defaultFor(r, key)), blocked }];
    }),
  ) as Record<ApprovalKind, { allowed: boolean; by_default: boolean; blocked: string | null }>;
}

/** Everyone active who holds any of these kinds. An Admin is among them only when also the Operations Head. */
export async function approversOf(kinds: ApprovalKind[], except: number[] = [], db: Db = prisma, branch: number | null = null) {
  if (!kinds.length) return [];
  const people = await db.user.findMany({
    where: {
      ...peopleOf(branch),
      is_active: true,
      deleted_at: null,
      id: { notIn: except },
      OR: [{ role: "OPERATIONS_HEAD" }, { extra_roles: { has: "OPERATIONS_HEAD" as Role } }, { approvalPermissions: { some: { kind: { in: kinds }, allowed: true } } }],
    },
    select: { id: true, name: true, role: true, extra_roles: true, branch_id: true, approvalPermissions: { select: { kind: true, allowed: true } } },
  });
  return people.filter((p) => {
    const row = permissionRow(p, new Map(p.approvalPermissions.map((r) => [r.kind, r.allowed])));
    return kinds.some((k) => row[k].allowed);
  });
}

/* ------------------------------------------------------------ which kind a request is */

const REMARK_KIND: Record<string, ApprovalKind> = {
  Reprint: "REPRINT",
  Sample: "SAMPLE",
  UnderWarranty: "UNDER_WARRANTY",
  FreeOfCost: "FREE_OF_COST",
  Recce: "RECCE_ORDER",
  ExtraAmount: "EXTRA_AMOUNT",
  LessAmount: "LESS_AMOUNT",
  Revised: "ORDER_CHANGE",
};
/** A line's remark, or the type of a whole-order amount. */
export const kindOfRemark = (remark: string): ApprovalKind => REMARK_KIND[remark] ?? "OTHER_REQUEST";

const CHANGE_KIND: Record<string, ApprovalKind> = {
  LINE_EDIT: "ORDER_CHANGE",
  RATE_CHANGE: "ORDER_CHANGE",
  COMBINE_ORDERS: "COMBINE_ORDERS",
  REOPEN: "REOPEN_ORDER",
  CANCEL_ORDER: "CANCEL_ORDER",
};
export const kindOfChange = (kind: string): ApprovalKind => CHANGE_KIND[kind] ?? "OTHER_REQUEST";

const NAME_KIND: Record<string, ApprovalKind> = { LOCATION: "AREA_NAME", MEDIA: "LINE_ITEM", CLIENT: "NEW_CLIENT" };
export const kindOfName = (kind: string): ApprovalKind => NAME_KIND[kind]!;

export const kindOfPayment = (r: { bill_details_required: boolean }): ApprovalKind =>
  r.bill_details_required ? "PAYMENT_OVER_LIMIT" : "PAYMENT_NO_DETAILS";
