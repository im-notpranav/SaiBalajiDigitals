/**
 * Payment requests: when an order is open to them, and every move a request can make.
 *
 * Both are pure functions over plain rows, in the style of order-derive.ts, so the rules
 * live in one place and every controller asks the same question. A payment request is
 * money the company pays out to the requester by UPI; it never touches order status or
 * order revenue.
 *
 * Routes (decided 2026-10-20), fixed at submission by the requester's choice:
 *   No need to submit details (ADMIN_THEN_CCM): ADMIN_REVIEW → CCM_REVIEW → PAYMENT_PENDING → PAID → CLOSED
 *   Need to submit details    (CCM_ONLY):       CCM_REVIEW → PAYMENT_PENDING → PAID → CLOSED
 * Either review stage can reject (→ REJECTED) or send back for a correction (→ INFO_REQUESTED,
 * and back to the same stage when the requester resubmits). Cost Control can still do both
 * after approving, until the request is marked paid.
 *
 * Gap-review decisions (2026-10-22, the bill rule changed 2026-11-07): a bill request can be
 * approved and paid before its bill arrives, but cannot close without it; any request above
 * the Admin threshold starts with the Admin; a resubmission
 * asking for more or naming a new payee starts review again; once approved for payment only
 * Cost Control cancels; the Admin acts for Cost Control while none is active.
 */

import type { OrderStatus, PaymentAction, PaymentRequestStatus, PaymentRoute, Role } from "@prisma/client";
import { givenLines, type GivenLine } from "./given-lines";
import { isBillingStarted } from "./order-status";
import { FIELD_ROLES } from "./roles";

/* ------------------------------------------------------------------ eligibility */

export interface EligibilityOrder {
  status: OrderStatus;
  /** Closed by itself because there was nothing to bill. */
  closed_auto?: boolean;
  cancelled_at?: Date | null;
  items: (GivenLine & { production_completed?: boolean | null; order_store_id?: number | null; machine?: { no_production: boolean } | null })[];
  stores?: { id?: number; no_printing?: boolean | null; invoice_id: number | null }[];
  invoices?: unknown[];
}

export interface Eligibility {
  eligible: boolean;
  reason: string;
}

const CANCELLED_ORDER = "This order is cancelled, so it takes no new payment requests.";

/**
 * Whether an order accepts *new* payment requests.
 *
 * Opens once production is finished: every item sent to production is produced, or the
 * order is already Installed. An order with nothing sent to production has nothing to wait
 * for and is open. Closes for good once billing starts, which is the first invoice on any
 * store, not only the statuses isBillingStarted() lists: a part-billed order can still read
 * "Installed". Requests already raised carry on after billing; only new ones stop.
 *
 * `duringProduction` is for a CSM, who may also ask while the order is still being made, for
 * themselves or for a paster, helper or driver (owner, 2026-12-26).
 */
export function paymentEligibility(order: EligibilityOrder, { duringProduction = false } = {}): Eligibility {
  const invoiced =
    (order.invoices?.length ?? 0) > 0 || (order.stores ?? []).some((s) => s.invoice_id != null);
  if (order.cancelled_at) return { eligible: false, reason: CANCELLED_ORDER };
  // A free order closes by itself at installation, which is when its paster and driver ask to be paid.
  if (order.status === "Completed" && order.closed_auto && !invoiced) {
    return { eligible: true, reason: "Nothing to bill on this order, so requests stay open." };
  }
  if (isBillingStarted(order.status) || invoiced) {
    return { eligible: false, reason: "Billing has started on this order, so it no longer takes new payment requests." };
  }
  if (order.status === "Installed") {
    return { eligible: true, reason: "Installed and not billed yet." };
  }

  // Nothing started yet leaves the order open. Once work starts, the lines still queued count too.
  if (!order.items.some((i) => (i.assignments?.length ?? 0) > 0)) {
    return { eligible: true, reason: "No items are tracked through production, so the order is open." };
  }
  // Installed work is finished, a direct-install store prints nothing, and work given to others is
  // not made here: none of them holds a request up (owner, 2026-12-25).
  const direct = new Set((order.stores ?? []).filter((s) => s.no_printing).map((s) => s.id));
  const assigned = givenLines(order).filter((i) => !direct.has(i.order_store_id ?? -1) && !((i.assignments?.length ?? 0) === 0 && i.machine?.no_production));
  const done = assigned.filter((i) => i.production_completed || i.installed_at).length;
  if (done < assigned.length) {
    if (duringProduction) {
      return { eligible: true, reason: `Still in production (${done} of ${assigned.length} items done).` };
    }
    return {
      eligible: false,
      reason: `Production is still running (${done} of ${assigned.length} items done). Requests open once it finishes.`,
    };
  }
  return { eligible: true, reason: "Production is complete and the order is not billed yet." };
}

/* ------------------------------------------------------------------ who */

/** Roles that raise payment requests: CSMs on their own orders, field staff on their jobs. */
export const REQUESTER_ROLES = ["CSM", ...FIELD_ROLES] as const;
export const REVIEWER_ROLES = ["ADMIN", "COST_CONTROL_MANAGER"] as const;
/** The Production Manager (OPERATION_MANAGER) sees and approves general expense requests, nothing else here. */
export const PAYMENT_ROLES = [...REQUESTER_ROLES, ...REVIEWER_ROLES, "OPERATION_MANAGER"] as const;

export const isReviewerRole = (role: string) => (REVIEWER_ROLES as readonly string[]).includes(role);

export const routeFor = (billDetailsRequired: boolean): PaymentRoute =>
  billDetailsRequired ? "CCM_ONLY" : "ADMIN_THEN_CCM";

/** The review stage a route starts in, before the amount threshold is considered. */
export const firstStage = (route: PaymentRoute): PaymentRequestStatus =>
  route === "CCM_ONLY" ? "CCM_REVIEW" : "ADMIN_REVIEW";

/**
 * The stage a request enters on submission, or on a resubmission that changed what is paid
 * or to whom (decision D-07): above the Admin threshold every request starts with the
 * Admin, whatever the bill choice; below it, the route decides.
 */
export const entryStage = (route: PaymentRoute, amount: number, adminThreshold: number): PaymentRequestStatus =>
  amount > adminThreshold + 0.005 ? "ADMIN_REVIEW" : firstStage(route);

/** Who decides at each review stage. */
export const STAGE_REVIEWER: Partial<Record<PaymentRequestStatus, Role>> = {
  ADMIN_REVIEW: "ADMIN",
  CCM_REVIEW: "COST_CONTROL_MANAGER",
};

/** Statuses a request can still move out of. */
export const OPEN_PAYMENT_STATUSES: PaymentRequestStatus[] = [
  "ADMIN_REVIEW",
  "CCM_REVIEW",
  "INFO_REQUESTED",
  "PAYMENT_PENDING",
  "PAID",
];
/** Requests that count towards an order's total asked for. */
export const LIVE_PAYMENT_STATUSES: PaymentRequestStatus[] = [...OPEN_PAYMENT_STATUSES, "CLOSED"];

/* ------------------------------------------------------------------ transitions */

export interface WorkflowRequest {
  status: PaymentRequestStatus;
  route: PaymentRoute;
  requested_by: number;
  /** Someone else the CSM asked for; they and the requester never approve or pay it. */
  payee_id?: number | null;
  returned_from: PaymentRequestStatus | null;
  bill_details_required: boolean;
  /** A general expense (owner, 2026-12-25): no bill, one approval, then it is paid and closed. */
  order?: { is_general: boolean; cancelled_at?: Date | null };
  paid_at?: Date | null;
}

const isGeneral = (r: WorkflowRequest) => !!r.order?.is_general;

/** Facts about a request that live outside its row, gathered by the caller when needed. */
export interface TransitionContext {
  /** Bills attached and not removed. */
  billCount?: number;
  /** The Admin has approved this request at Admin review at some point. */
  adminApproved?: boolean;
  /** No active Cost Control Manager exists, so the Admin acts for Cost Control (D-05). */
  noActiveCcm?: boolean;
  /** False while what was spent is not entered and accepted yet (owner, 2026-12-22). */
  expenseAccepted?: boolean;
  /** An expense was entered and waits for Cost Control. */
  expenseWaiting?: boolean;
  /** On resubmit: the amount went up or the payee changed (GAP-D02). */
  materialChange?: boolean;
  /** On resubmit after a material change: the stage the request enters again. */
  entryStage?: PaymentRequestStatus;
}

export interface Actor {
  id: number;
  role: Role | string;
}

type Check = { ok: true; to: PaymentRequestStatus } | { ok: false; status: 400 | 403 | 409; message: string };

interface Rule {
  /** Statuses the action may start from. */
  from: PaymentRequestStatus[];
  /** Whether this actor may take the action on this request (status already checked). */
  allowed: (r: WorkflowRequest, a: Actor, ctx: TransitionContext) => boolean;
  to: (r: WorkflowRequest, a: Actor, ctx: TransitionContext) => PaymentRequestStatus;
  /** A note the actor must give. */
  noteRequired?: (r: WorkflowRequest, a: Actor) => boolean;
  /** Who may do it, for the error message. */
  who: string;
  /** Why the action cannot happen yet, even though this actor may take it. */
  blockedBy?: (r: WorkflowRequest, ctx: TransitionContext) => string | null;
}

/**
 * Acts for Cost Control: the Cost Control Manager, or the Admin while no Cost Control
 * Manager is active (D-05), so payouts never stall for want of a person.
 */
const actsForCcm = (a: Actor, ctx: TransitionContext) =>
  a.role === "COST_CONTROL_MANAGER" || (a.role === "ADMIN" && !!ctx.noActiveCcm);

const isStageReviewer = (r: WorkflowRequest, a: Actor, ctx: TransitionContext) =>
  !isParty(r, a) &&
  (STAGE_REVIEWER[r.status] === a.role ||
    (r.status === "ADMIN_REVIEW" && isGeneral(r) && a.role === "OPERATION_MANAGER") ||
    (r.status === "CCM_REVIEW" && actsForCcm(a, ctx)));
const isRequester = (r: WorkflowRequest, a: Actor) => r.requested_by === a.id;
const isParty = (r: WorkflowRequest, a: Actor) => isRequester(r, a) || (r.payee_id != null && r.payee_id === a.id);
/** The step a request is at: for one sent back, the step it left and returns to. */
export const stepOf = (r: Pick<WorkflowRequest, "status" | "route" | "returned_from">): PaymentRequestStatus =>
  r.status === "INFO_REQUESTED" ? (r.returned_from ?? firstStage(r.route)) : r.status;
/** May reject a request at its step, or send it back: its reviewer, and Cost Control until it is paid. */
const mayRefuse = (r: WorkflowRequest, a: Actor, ctx: TransitionContext) => {
  const at = { ...r, status: stepOf(r) };
  return at.status === "PAYMENT_PENDING" ? !isParty(at, a) && actsForCcm(a, ctx) : isStageReviewer(at, a, ctx);
};

/**
 * Whether anyone has approved the request yet. Approval at Admin review is recorded in its
 * history (ctx.adminApproved); without that, a request in Cost Control review on the
 * no-bill route must have come through the Admin.
 */
const approvedYet = (r: WorkflowRequest, ctx: TransitionContext) => {
  if (r.status === "ADMIN_REVIEW") return false;
  if (r.status === "CCM_REVIEW") return ctx.adminApproved ?? r.route === "ADMIN_THEN_CCM";
  return true;
};

/**
 * Every move a payment request can make: the one table the API consults. A rule passes
 * only when the request is in a `from` status and `allowed` holds for the actor.
 */
export const PAYMENT_RULES: Record<Exclude<PaymentAction, "SUBMIT" | "ATTACH" | "DETACH" | "EXPENSE_SENT" | "EXPENSE_ACCEPTED" | "EXPENSE_RETURNED" | "EXTRA_PAID" | "MONEY_RETURNED">, Rule> = {
  APPROVE: {
    from: ["ADMIN_REVIEW", "CCM_REVIEW"],
    allowed: isStageReviewer,
    to: (r) => (r.status === "ADMIN_REVIEW" && !isGeneral(r) ? "CCM_REVIEW" : "PAYMENT_PENDING"),
    who: "the reviewer for this stage",
  },
  REJECT: {
    // Once approved for payment, Cost Control can still reject until it is marked paid.
    // After that the money has gone, and payout errors are handled outside the app (D-09).
    // One sent back can be rejected too, so it is not left waiting for a correction that never comes.
    from: ["ADMIN_REVIEW", "CCM_REVIEW", "INFO_REQUESTED", "PAYMENT_PENDING"],
    allowed: mayRefuse,
    to: () => "REJECTED",
    noteRequired: () => true,
    who: "the reviewer for this stage",
  },
  RETURN: {
    // Sent back with what to correct (owner, 2027-01-01), by whoever could reject it here. The
    // request keeps its approvals and comes back to the step it left.
    from: ["ADMIN_REVIEW", "CCM_REVIEW", "PAYMENT_PENDING"],
    allowed: mayRefuse,
    to: () => "INFO_REQUESTED",
    noteRequired: () => true,
    who: "the reviewer for this stage",
  },
  RESUBMIT: {
    // A rejected request is reviewed again from the start; one sent back returns to its step.
    from: ["REJECTED", "INFO_REQUESTED"],
    allowed: isRequester,
    // Asking for more, or to be paid somewhere else, is reviewed again from the start
    // (GAP-D02); other corrections go back to whoever returned it.
    to: (r, _a, ctx) =>
      ctx.materialChange || r.status === "REJECTED" ? (ctx.entryStage ?? firstStage(r.route)) : (r.returned_from ?? firstStage(r.route)),
    who: "the requester",
    blockedBy: (r, ctx) =>
      // A rejected request sent again is a new ask; one sent back was already being dealt with.
      r.status === "REJECTED" && r.order?.cancelled_at
        ? CANCELLED_ORDER
        : !r.bill_details_required && !isGeneral(r) && ctx.billCount === 0
          ? "Add the bill photo before sending it again."
          : null,
  },
  CANCEL: {
    // The requester may withdraw before anyone has approved it, or while it is sent back to them and
    // nothing is paid. Reviewers reject instead.
    from: ["ADMIN_REVIEW", "CCM_REVIEW", "INFO_REQUESTED"],
    allowed: (r, a, ctx) => isRequester(r, a) && (r.status === "INFO_REQUESTED" ? !r.paid_at : !approvedYet(r, ctx)),
    to: () => "CANCELLED",
    who: "the requester, before it is approved or while it is sent back,",
  },
  MARK_PAID: {
    from: ["PAYMENT_PENDING"],
    allowed: (r, a, ctx) => !isParty(r, a) && actsForCcm(a, ctx),
    // With its bill already in, nothing is left to do once the money is sent.
    to: (r) => (r.bill_details_required ? "PAID" : "CLOSED"),
    who: "the Cost Control Manager",
  },
  CLOSE: {
    from: ["PAID"],
    allowed: (r, a, ctx) => !isParty(r, a) && actsForCcm(a, ctx),
    to: () => "CLOSED",
    who: "the Cost Control Manager",
    // A request raised with bill details cannot close until a bill is attached.
    blockedBy: (r, ctx) =>
      r.bill_details_required && !ctx.billCount
        ? "Attach the bill before closing: this request needs details submitted."
        : ctx.expenseWaiting
          ? "Check the expenses before closing."
          : r.bill_details_required && ctx.expenseAccepted === false
            ? "The requester has not entered the expenses yet."
            : null,
  },
};

export type WorkflowAction = keyof typeof PAYMENT_RULES;

export const STATUS_LABELS: Record<PaymentRequestStatus, string> = {
  ADMIN_REVIEW: "Admin review",
  CCM_REVIEW: "Cost Control review",
  INFO_REQUESTED: "Sent back",
  PAYMENT_PENDING: "Payment pending",
  PAID: "Paid",
  CLOSED: "Closed",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled",
};

/** May this actor take this action on this request now? */
export function checkTransition(
  r: WorkflowRequest,
  action: WorkflowAction,
  a: Actor,
  note?: string | null,
  ctx: TransitionContext = {},
): Check {
  const rule = PAYMENT_RULES[action];
  if (!rule.from.includes(r.status)) {
    return { ok: false, status: 409, message: `This request is ${STATUS_LABELS[r.status].toLowerCase()}, so it cannot be ${pastTense(action)} now.` };
  }
  if (!rule.allowed(r, a, ctx)) {
    return { ok: false, status: 403, message: `Only ${rule.who} can do that.` };
  }
  if (rule.noteRequired?.(r, a) && !note?.trim()) {
    return { ok: false, status: 400, message: action === "RETURN" ? "Say what needs to be corrected." : "Give a reason." };
  }
  const blocked = rule.blockedBy?.(r, ctx);
  if (blocked) return { ok: false, status: 409, message: blocked };
  return { ok: true, to: rule.to(r, a, ctx) };
}

/** The actions this actor could take on this request now, for the UI. */
export function availableActions(r: WorkflowRequest, a: Actor, ctx: TransitionContext = {}): WorkflowAction[] {
  return (Object.keys(PAYMENT_RULES) as WorkflowAction[]).filter((action) => {
    const rule = PAYMENT_RULES[action];
    return rule.from.includes(r.status) && rule.allowed(r, a, ctx);
  });
}

/** Actions this actor may take but that are held up for now, with the reason, for the UI. */
export function blockedActions(r: WorkflowRequest, a: Actor, ctx: TransitionContext = {}): Partial<Record<WorkflowAction, string>> {
  const out: Partial<Record<WorkflowAction, string>> = {};
  for (const action of availableActions(r, a, ctx)) {
    const reason = PAYMENT_RULES[action].blockedBy?.(r, ctx);
    if (reason) out[action] = reason;
  }
  return out;
}

/**
 * Whether a resubmission changes what is paid or to whom: more money, or a different
 * payee. Lowering the amount, or editing the purpose, category or remarks, is not.
 */
export function isMaterialChange(
  before: { amount: number; upi_method: string; upi_id?: string | null; qr_id?: number | null },
  after: { amount: number; upi_method: string; upi_id?: string | null; qr_id?: number | null },
): boolean {
  return (
    after.amount > before.amount + 0.005 ||
    after.upi_method !== before.upi_method ||
    (after.upi_id ?? null) !== (before.upi_id ?? null) ||
    (after.qr_id ?? null) !== (before.qr_id ?? null)
  );
}

function pastTense(action: WorkflowAction): string {
  return {
    APPROVE: "approved",
    REJECT: "rejected",
    RETURN: "sent back",
    RESUBMIT: "sent again",
    CANCEL: "cancelled",
    MARK_PAID: "marked paid",
    CLOSE: "closed",
  }[action];
}

/* ------------------------------------------------------------------ format */

/** A UPI handle, name@bank (a phone number before the @ is fine). Not a full VPA check. */
export const UPI_PATTERN = /^[a-z0-9][a-z0-9._-]{1,255}@[a-z][a-z0-9.-]{1,63}$/;

export const formatRupees = (n: number) =>
  `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
