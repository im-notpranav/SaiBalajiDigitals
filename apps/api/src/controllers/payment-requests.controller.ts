import { csmFilter } from "../utils/csm-cover";
import { redoSelect } from "../utils/redo";
import { clientsByShortName } from "../utils/client-short-names";
import { Request, Response } from "express";
import { createHash } from "node:crypto";
import { Prisma, type PaymentAttachmentKind, type PaymentRequestStatus, type Role } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { peopleOf } from "../utils/branch-scope";
import { approversOf, isHeadKind, kindOfPayment, type ApprovalKind } from "../utils/approval-kinds";
import { approverLink } from "../services/approval-alerts";
import { OVERSEER_ROLES, ROLE_LABEL, withAnyRole, withRole } from "../utils/roles";
import { getSetting } from "../utils/app-settings";
import { ownerFor, paymentTimers } from "../utils/payment-timers";
import { queueWhatsApp } from "../services/whatsapp/outbox";
import type { WaEvent } from "../services/whatsapp/templates";
import {
  paymentApproveSchema,
  paymentExtraSchema,
  paymentReturnSchema,
  paymentCloseSchema,
  paymentExpenseSchema,
  paymentMarkPaidSchema,
  paymentNoteSchema,
  paymentRequestSchema,
  paymentResubmitSchema,
} from "../utils/validators";
import { sanitizeZodErrors } from "../utils/sanitize-errors";
import { computeTotals } from "../utils/order-totals";
import {
  LIVE_PAYMENT_STATUSES,
  OPEN_PAYMENT_STATUSES,
  STAGE_REVIEWER,
  STATUS_LABELS,
  availableActions,
  stepOf,
  blockedActions,
  checkTransition,
  entryStage,
  formatRupees,
  isMaterialChange,
  isReviewerRole,
  paymentEligibility,
  routeFor,
  type TransitionContext,
  type WorkflowAction,
} from "../utils/payment-workflow";
import {
  ATTACHMENT_KIND_LABELS,
  MAX_FILES_PER_REQUEST,
  MAX_FILE_BYTES,
  MAX_FILE_LABEL,
  attachKindsFor,
  canRemoveFile,
  cleanFileName,
  contentDisposition,
  currentStore,
  detectFileType,
  storeFor,
} from "../utils/payment-files";
import { moveMoney } from "../utils/bank-ledger";
import { defaultPayTo, keepsPayDetailsOf, otherSavedNumber, partiesOf, payeeAndAsker, payeeName, peopleOnOrders, fieldPeople } from "../utils/payment-payees";
import { discardQr, newestQr, qrProblem, qrSelect, qrView, savedQrs, storeQr, type StoredQr } from "../utils/pay-qr";
import { generalOrderWhere, searchGeneralOrders } from "../utils/general-expenses";
import { deriveYY } from "../utils/order-sequence";
import { billBlockOf, billDueBy, blockedRequesters } from "../utils/payment-bill-block";
import { notifyUser as notifyUserNow } from "../services/notifications.service";

/**
 * Payment requests: money the company pays out to a CSM or field staff member by UPI.
 * Every status change goes through checkTransition() in utils/payment-workflow.ts, is
 * guarded against a concurrent change of the same request, and leaves a history row.
 *
 * Who sees what: a requester sees only their own requests, and those a CSM raised for them; the Admin and the Cost Control
 * Manager see all of them. Notifications carry no order link, because field staff and the
 * Cost Control Manager cannot open orders.
 */

class HttpError extends Error {
  constructor(public status: number, message: string, public body: Record<string, unknown> = {}) {
    super(message);
  }
}

function sendError(res: Response, err: any) {
  if (err instanceof HttpError) return res.status(err.status).json({ message: err.message, ...err.body });
  console.error(err);
  return res.status(500).json({ message: "Internal server error" });
}

const parseId = (raw: unknown) => {
  const id = parseInt(String(raw), 10);
  if (!Number.isInteger(id)) throw new HttpError(400, "Invalid id");
  return id;
};

function parseBody<T>(schema: { safeParse: (b: unknown) => { success: true; data: T } | { success: false; error: any } }, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    throw new HttpError(400, "Invalid input", { errors: sanitizeZodErrors(parsed.error) });
  }
  return parsed.data;
}

async function withAudit<T>(userId: number, fn: (tx: Prisma.TransactionClient) => Promise<T>, options?: { timeout: number }): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;
    return fn(tx);
  }, options);
}

type Db = Prisma.TransactionClient | typeof prisma;
/** `view_only` is the Operations Head, who reads as the Admin but is offered no actions. */
type Actor = { id: number; role: string; name?: string; view_only?: boolean; acting_role?: string };
/** The role written in a request's history: an approver's own, not the Admin's they stand in for. */
const eventRole = (a: Actor) => (a.acting_role ?? a.role) as Role;

/* ------------------------------------------------------------------ shapes */

const requestInclude = {
  order: { select: { id: true, order_no: true, client_name: true, status: true, cancelled_at: true, is_general: true, created_by: true, creator_name: true, stores: { select: { store_name: true, location: true }, orderBy: { s_no: "asc" } } } },
  workJob: { select: { id: true, work_details: true, start_date: true, route: true, area: { select: { name: true } }, stores: { select: { orderStore: { select: { store_name: true, location: true } } } } } },
  // Only the short name is ever shown on a request (owner, 2026-12-22).
  bank: { select: { id: true, short_name: true } },
  bankEntries: {
    where: { kind: { in: ["EXTRA", "RETURN"] } },
    select: { id: true, kind: true, amount: true, reference: true, note: true, created_at: true, bank: { select: { id: true, short_name: true } }, creator: { select: { id: true, name: true } } },
    orderBy: { id: "asc" },
  },
  expenseAccepter: { select: { id: true, name: true } },
  auditor: { select: { id: true, name: true } },
  // The saved UPI number is compared on the server and taken off before a person is sent out.
  requester: { select: { id: true, name: true, role: true, phone: true, emp_code: true, pay_qrs: newestQr, bank: { select: { upi_number: true } } } },
  payee: { select: { id: true, name: true, role: true, phone: true, emp_code: true, pay_qrs: newestQr, bank: { select: { upi_number: true } } } },
  qr: { select: qrSelect },
  payer: { select: { id: true, name: true } },
  closer: { select: { id: true, name: true } },
  // Only the kinds, for the counts and the "bill missing" flag; never the files themselves.
  attachments: { where: { deleted_at: null }, select: { kind: true } },
  // Approvals so far: who may still cancel, and whether a requester's files are frozen.
  events: { where: { action: { in: ["APPROVE", "RESUBMIT", "RETURN"] } }, select: { action: true, from_status: true, to_status: true, actor: { select: { id: true, name: true } } }, orderBy: { id: "asc" } },
} satisfies Prisma.PaymentRequestInclude;

type RequestRow = Prisma.PaymentRequestGetPayload<{ include: typeof requestInclude }>;

const eligibilityInclude = {
  items: { select: { ...redoSelect, production_completed: true, order_store_id: true, machine_id: true, machine: { select: { no_production: true } }, returned_at: true, installed_at: true, assignments: { select: { id: true } } } },
  stores: { select: { id: true, no_printing: true, invoice_id: true } },
  invoices: { select: { id: true } },
} satisfies Prisma.OrderInclude;

interface OrderMoney {
  order_value: number;
  requested: number;
  paid: number;
  requests: number;
  over_value: boolean;
  /** An item on it is ticked "no order value limit" in the Master Library. */
  no_limit: boolean;
}

/** Working days after which a waiting request turns red (Admin → Settings). */
const overdueDays = () => getSetting("payment_overdue_days");

/** True while nobody holds the Cost Control role: the Admin then acts for Cost Control (D-05). */
const noActiveCcm = async (db: Db) =>
  (await db.user.count({ where: { ...withRole("COST_CONTROL_MANAGER"), is_active: true } })) === 0;

/** Who decides at this stage now: Cost Control, or the Admin standing in for it. */
async function reviewerRoleFor(db: Db, status: PaymentRequestStatus | null | undefined): Promise<Role | undefined> {
  const role = status ? STAGE_REVIEWER[status] : undefined;
  if (role === "COST_CONTROL_MANAGER" && (await noActiveCcm(db))) return "ADMIN";
  return role;
}

type ApprovalEvent = { action: string; from_status: PaymentRequestStatus | null; to_status: PaymentRequestStatus };
const STEPS: PaymentRequestStatus[] = ["ADMIN_REVIEW", "CCM_REVIEW", "PAYMENT_PENDING"];
/**
 * The approvals that still stand. A rejected request sent again starts its review afresh; one that
 * was sent back keeps the approvals given before the step it returns to.
 */
const standing = <E extends ApprovalEvent>(events: E[]): E[] =>
  events.reduce<E[]>((kept, e) => {
    if (e.action !== "RESUBMIT") return [...kept, e];
    return e.from_status === "REJECTED" ? [] : kept.filter((k) => STEPS.indexOf(k.from_status!) < STEPS.indexOf(e.to_status));
  }, []);
/**
 * The request with the step it was sent back from, read from its history: the column has a database
 * check that knows the two review steps only, not payment.
 */
const withStepLeft = <R extends { status: PaymentRequestStatus; returned_from: PaymentRequestStatus | null; events: ApprovalEvent[] }>(r: R): R =>
  r.status === "INFO_REQUESTED" ? { ...r, returned_from: r.events.filter((e) => e.action === "RETURN").at(-1)?.from_status ?? r.returned_from } : r;
const adminApprovedIn = (events: ApprovalEvent[]) =>
  standing(events).some((e) => e.action === "APPROVE" && e.from_status === "ADMIN_REVIEW");
/** The money has gone out, so more can be sent or some can come back. */
const MONEY_OUT: PaymentRequestStatus[] = ["PAID", "CLOSED"];
/** Where a request's expenses stand, for the closing rule. */
const expenseCtx = (r: { expense_sent_at: Date | null; expense_accepted_at: Date | null }) => ({
  expenseAccepted: !!r.expense_accepted_at,
  expenseWaiting: !!r.expense_sent_at && !r.expense_accepted_at,
});
const approvedOnceIn = (events: ApprovalEvent[]) => standing(events).some((e) => e.action === "APPROVE");
const approvedOnceOn = async (tx: Prisma.TransactionClient, id: number) =>
  approvedOnceIn(
    await tx.paymentRequestEvent.findMany({
      where: { request_id: id, action: { in: ["APPROVE", "RESUBMIT"] } },
      select: { action: true, from_status: true, to_status: true },
      orderBy: { id: "asc" },
    }),
  );

/** The QR the person paid has saved now; someone given by name has none. */
const savedQrOf = (r: RequestRow) => (r.payee_name ? null : ((r.payee ?? r.requester).pay_qrs[0] ?? null));
/** The QR to pay on: the person's newest until the money is sent, then the one it was sent to. */
const qrToPay = (r: RequestRow) =>
  r.upi_method !== "QR" || !r.qr ? null : r.qr.user_id === null || MONEY_OUT.includes(r.status) ? r.qr : (savedQrOf(r) ?? r.qr);
/** A person as others may see them: neither their QRs nor their saved UPI number goes along. */
const publicPerson = <T extends { pay_qrs: unknown; bank: unknown }>({ pay_qrs: _, bank: _bank, ...person }: T) => person;
/** Cost Control and the Admin, who may see people's bank details; not someone reading or approving in an Admin's place. */
const seesBankDetails = (a: Actor) => isReviewerRole(a.role) && !a.view_only && !a.acting_role;

function serializeRequest(row: RequestRow, actor: Actor, money: OrderMoney | undefined, threshold: number, ccmMissing = false) {
  const r = withStepLeft(row);
  const files: Record<PaymentAttachmentKind, number> = { BILL: 0, PHOTO: 0, RECEIPT: 0 };
  for (const a of r.attachments) files[a.kind]++;
  const timers = paymentTimers(r, files.BILL, threshold);
  const ctx: TransitionContext = { billCount: files.BILL, adminApproved: adminApprovedIn(r.events), noActiveCcm: ccmMissing, ...expenseCtx(r) };
  const { stores, ...order } = r.order;
  const jobStores = (r.workJob?.stores ?? []).flatMap((s) => s.orderStore ?? []);
  const where = jobStores.length ? jobStores : stores;
  const reviewer = isReviewerRole(actor.role);
  const paidOut = r.paid_amount == null ? null : Number(r.paid_amount);
  const spent = r.expense_amount == null ? null : Number(r.expense_amount);
  const party = partiesOf(r).includes(actor.id);
  const actsForCcm = !actor.view_only && !party && (actor.role === "COST_CONTROL_MANAGER" || (actor.role === "ADMIN" && ccmMissing));
  return {
    id: r.id,
    order,
    store_names: where.map((s) => s.store_name),
    /** The field job's route or area, else where the stores are. */
    work_area: r.workJob?.route?.trim() || r.workJob?.area?.name || [...new Set(where.map((s) => s.location.trim()).filter(Boolean))].join(", ") || null,
    ...(reviewer ? { bank: r.bank } : {}),
    /** Money sent after the first payment, and money sent back. `paid_amount` already counts both. */
    money: {
      first_paid: paidOut == null ? null : Math.round((paidOut - Number(r.extra_amount) + Number(r.returned_amount)) * 100) / 100,
      extra: Number(r.extra_amount),
      returned: Number(r.returned_amount),
      can_record: actsForCcm && MONEY_OUT.includes(r.status),
      moves: r.bankEntries.map((e) => ({
        id: e.id,
        kind: e.kind,
        amount: Math.abs(Number(e.amount)),
        reference: e.reference,
        note: e.note,
        created_at: e.created_at,
        by: e.creator,
        ...(reviewer ? { bank: e.bank } : {}),
      })),
    },
    /** Who gave the first approval, before Cost Control's (owner, 2027-01-02). */
    admin_approved_by: standing(r.events).filter((e) => e.action === "APPROVE" && e.from_status === "ADMIN_REVIEW" && !r.order.is_general).at(-1)?.actor ?? null,
    /** Who approved it for payment at Cost Control's stage. */
    approved_by: standing(r.events).filter((e) => e.action === "APPROVE" && (e.from_status === "CCM_REVIEW" || r.order.is_general)).at(-1)?.actor ?? null,
    expense: {
      amount: spent,
      note: r.expense_note,
      sent_at: r.expense_sent_at,
      accepted_at: r.expense_accepted_at,
      accepted_by: r.expenseAccepter,
      /** Paid less spent: above zero is money still with the requester. */
      balance: paidOut == null || spent == null ? null : Math.round((paidOut - spent) * 100) / 100,
      balance_note: r.balance_note,
      can_send: !actor.view_only && party && r.status === "PAID" && !r.expense_accepted_at,
      can_check: actsForCcm && r.status === "PAID" && !!r.expense_sent_at && !r.expense_accepted_at,
    },
    work_job: r.workJob && { id: r.workJob.id, work_details: r.workJob.work_details, start_date: r.workJob.start_date.toISOString().slice(0, 10) },
    requester: publicPerson(r.requester),
    /** Set when a CSM asked for someone else: a person on the order, or a name typed in. */
    payee: r.payee ? publicPerson(r.payee) : (r.payee_name ? { id: null, name: r.payee_name, role: null, phone: null, emp_code: null } : null),
    amount: Number(r.amount),
    upi_method: r.upi_method,
    upi_id: r.upi_id,
    /** The person's saved UPI number, when this request is paid on another one. */
    ...(seesBankDetails(actor) ? { saved_upi_number: otherSavedNumber(r) } : {}),
    /** The QR to pay on. `changed`: it was replaced after the request was made. */
    qr: qrToPay(r) && { ...qrView(qrToPay(r))!, changed: qrToPay(r)!.id !== r.qr_id },
    /** What the person paid has saved, for correcting the request. */
    saved_qr: qrView(savedQrOf(r)),
    category: r.category,
    purpose: r.purpose,
    remarks: r.remarks,
    bill_details_required: r.bill_details_required,
    route: r.route,
    status: r.status,
    returned_from: r.returned_from,
    status_changed_at: r.status_changed_at,
    paid_amount: r.paid_amount == null ? null : Number(r.paid_amount),
    paid_at: r.paid_at,
    payment_reference: r.payment_reference,
    payer: r.payer,
    closed_at: r.closed_at,
    closer: r.closer,
    created_at: r.created_at,
    /** Shown to those who review; a requester is not told. */
    ...(reviewer ? { audited_at: r.audited_at, audited_by: r.auditor } : {}),
    is_mine: r.requested_by === actor.id,
    fallback_reason_required: !actor.view_only && actor.role === "ADMIN" && ccmMissing && ["CCM_REVIEW","PAYMENT_PENDING","PAID"].includes(stepOf(r)),
    actions: actor.view_only ? [] : availableActions(r, actor, ctx),
    /** Actions the viewer may take but that wait on something, with the reason. */
    blocked_actions: actor.view_only ? [] : blockedActions(r, actor, ctx),
    attachment_counts: files,
    /** Still open, raised with bill details, and no bill attached yet: it cannot close like this. */
    bill_missing: r.bill_details_required && files.BILL === 0 && OPEN_PAYMENT_STATUSES.includes(r.status),
    /** Once paid: the day after which a missing bill holds up the person's next payment. */
    bill_due_by: r.bill_details_required && files.BILL === 0 && r.status === "PAID" && r.paid_at ? billDueBy(r.paid_at) : null,
    attach_kinds: attachKindsFor(r, actor),
    /** What it is waiting on and for how many working days; overdue ones show red. */
    timers,
    overdue: timers.some((t) => t.overdue),
    ...(money ? { order_money: money } : {}),
  };
}

/** "their UPI QR", "UPI mobile 9876543210" or an older "name@bank": where the money goes, for messages. */
const payeeLabel = (r: { upi_method: string; upi_id?: string | null }) =>
  r.upi_method === "QR" ? "their UPI QR" : !r.upi_id ? "a number to be entered" : r.upi_method === "MOBILE" ? `UPI mobile ${r.upi_id}` : r.upi_id;

const canSee = (r: { requested_by: number; payee_id: number | null; order: { is_general: boolean } }, actor: Actor) =>
  isReviewerRole(actor.role) || partiesOf(r).includes(actor.id) || (actor.role === "OPERATION_MANAGER" && r.order.is_general);

/** Orders this requester may raise requests on: a CSM's own, or field staff's job orders. */
function requesterOrderWhere(actor: Actor): Prisma.OrderWhereInput {
  if (actor.role === "CSM") return { created_by: csmFilter(actor.id) };
  return { workJobs: { some: jobWhereFor(actor) } };
}

function jobWhereFor(actor: Actor): Prisma.WorkJobWhereInput {
  const live: Prisma.WorkJobWhereInput = { status: { not: "CANCELLED" } };
  return actor.role === "CSM" ? live : { ...live, members: { some: { user_id: actor.id } } };
}

/** Each order's value against what has been asked for and paid out on it so far. */
async function orderMoney(db: Db, orderIds: number[]): Promise<Map<number, OrderMoney>> {
  const ids = [...new Set(orderIds)];
  const out = new Map<number, OrderMoney>();
  if (ids.length === 0) return out;

  const [orders, asked, paid, noLimit] = await Promise.all([
    db.order.findMany({ where: { id: { in: ids }, OR: [{ is_general: true }, { is_general: false }] }, select: { id: true, is_general: true, cancelled_at: true, items: true, adjustments: { where: { status: "Approved" } } } }),
    db.paymentRequest.groupBy({
      by: ["order_id"],
      where: { order_id: { in: ids }, status: { in: LIVE_PAYMENT_STATUSES } },
      _sum: { amount: true, extra_amount: true, returned_amount: true },
      _count: { _all: true },
    }),
    db.paymentRequest.groupBy({
      by: ["order_id"],
      where: { order_id: { in: ids }, status: { in: ["PAID", "CLOSED"] } },
      _sum: { paid_amount: true },
    }),
    db.media.findMany({ where: { payment_no_limit: true }, select: { name: true } }),
  ]);
  const freeItems = new Set(noLimit.map((m) => m.name.trim().toLowerCase()));
  for (const o of orders) {
    const a = asked.find((x) => x.order_id === o.id);
    const p = paid.find((x) => x.order_id === o.id);
    // A cancelled order is worth nothing, and has no value to go over.
    const order_value = o.cancelled_at ? 0 : computeTotals(o.items, o.adjustments).total_amount;
    // Extra money sent later was asked for too; what came back no longer counts.
    const requested = Math.round((Number(a?._sum.amount ?? 0) + Number(a?._sum.extra_amount ?? 0) - Number(a?._sum.returned_amount ?? 0)) * 100) / 100;
    const no_limit = !o.is_general && o.items.some((i) => freeItems.has(i.media.trim().toLowerCase()));
    out.set(o.id, {
      order_value,
      requested,
      paid: Number(p?._sum.paid_amount ?? 0),
      requests: a?._count._all ?? 0,
      // Office expenses have no order value to go over. One line item ticked "no order value limit"
      // in Master Library (recce, rectification) lifts it for the whole order (owner, 2026-12-28).
      over_value: !o.is_general && !o.cancelled_at && requested > order_value + 0.005 && !no_limit,
      no_limit,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ notifications */

const kindFor: Partial<Record<WorkflowAction, string>> = {
  APPROVE: "success",
  MARK_PAID: "success",
  REJECT: "warning",
  RETURN: "warning",
  CANCEL: "warning",
};

/**
 * The branch a payment request is of: its order's, or the asker's on a general expense number. Head
 * office moves it along, so the branch's own people are picked by this and not by who is acting.
 */
async function branchOfPayment(tx: Prisma.TransactionClient, id: number) {
  const r = await tx.paymentRequest.findUnique({ where: { id }, select: { order: { select: { branch_id: true } }, requester: { select: { branch_id: true } } } });
  return r?.order.branch_id ?? r?.requester?.branch_id ?? null;
}

async function notifyReviewers(tx: Prisma.TransactionClient, role: Role | undefined, parties: number[], orderNo: string,
  title: string, body: string, kind: string, id: number, event: WaEvent, params: unknown[], general = false, approval?: ApprovalKind) {
  if (!role) return;
  const link = `pr/${id}`;
  const branch = await branchOfPayment(tx, id);
  // The first check of a payment goes to whoever may approve it (owner, 2026-12-27).
  if (approval && role === "ADMIN") {
    const approvers = (await approversOf([approval], parties, tx, branch)).map((u) => u.id);
    if (approvers.length) {
      const own = approverLink(`payment/${id}`);
      await tx.notification.createMany({ data: approvers.map((user_id) => ({ user_id, title, body, kind, link: own })) });
      await queueWhatsApp(tx, event, approvers, params, { type: "payment_request", id, link: own });
      if (isHeadKind(approval) && !(await getSetting("admin_approval_alerts"))) return;
      const admins = await tx.user.findMany({ where: { ...withRole("ADMIN"), is_active: true, deleted_at: null, id: { notIn: [...parties, ...approvers] } }, select: { id: true } });
      if (!admins.length) return;
      await tx.notification.createMany({ data: admins.map(({ id: user_id }) => ({ user_id, title, body, kind, link })) });
      await queueWhatsApp(tx, event, admins.map((u) => u.id), params, { type: "payment_request", id });
      return;
    }
  }
  // A general expense waits on the Admin or the Production Manager, whoever is first.
  const who = general && role === "ADMIN" ? { OR: [withRole("ADMIN"), withRole("OPERATION_MANAGER")] } : withRole(role);
  const users = await tx.user.findMany({ where: { ...who, ...peopleOf(branch), is_active: true, deleted_at: null, id: { notIn: parties } }, select: { id: true } });
  if (!users.length) {
    const admins = await tx.user.findMany({where:{...withRole("ADMIN"),is_active:true,deleted_at:null},select:{id:true}});
    if (admins.length) await tx.notification.createMany({data: admins.map(({id:user_id})=>({
      user_id, title:"Reviewer needed", body:`The payment request on ${orderNo} needs another ${ROLE_LABEL[role]} to review it. Assign someone who did not raise it.`, kind:"warning",link
    }))});
    return;
  }
  await tx.notification.createMany({data:users.map(({id:user_id})=>({user_id,title,body,kind,link}))});
  await queueWhatsApp(tx,event,users.map(u=>u.id),params,{type:"payment_request",id});
}

async function notifyAfter(
  tx: Prisma.TransactionClient,
  action: WorkflowAction,
  r: RequestRow,
  to: PaymentRequestStatus,
  actor: Actor,
  note: string | null,
  paid?: { amount: number; reference: string | null; shortBy: number; to: string },
) {
  // A request goes by its order's number; the amount tells two on one order apart.
  const no = r.order.order_no;
  const amount = formatRupees(Number(r.amount));
  const forWhom = payeeAndAsker(r);
  const about = `${no}: ${amount} for ${forWhom}.`;
  const payTo = payeeLabel(r);
  const kind = kindFor[action] ?? "info";
  const ref = { type: "payment_request" as const, id: r.id };
  // In-app and WhatsApp go out together, in this transaction: no change, no message.
  const toPeople = async (ids: number[], title: string, body: string, wa: [WaEvent, unknown[]]) => {
    const told = ids.filter((id) => id !== actor.id);
    if (!told.length) return;
    await tx.notification.createMany({ data: told.map((user_id) => ({ user_id, title, body, kind, link: `pr/${r.id}` })) });
    await queueWhatsApp(tx, wa[0], told, wa[1], ref);
  };
  const toRequester = (title: string, body: string, wa: [WaEvent, unknown[]]) => toPeople([r.requested_by], title, body, wa);
  /** The requester and, when someone else is paid, that person too. */
  const toBoth = (title: string, body: string, wa: [WaEvent, unknown[]]) => toPeople(partiesOf(r), title, body, wa);
  // Reviewers are named by stage; Cost Control's stage goes to the Admin while none is active.
  const toReviewers = async (stage: PaymentRequestStatus | null | undefined, title: string, body: string, wa: [WaEvent, unknown[]], k = "info") => {
    const role = await reviewerRoleFor(tx, stage);
    await notifyReviewers(tx, role, partiesOf(r), no, title, body, k, r.id, wa[0], wa[1], r.order.is_general, stage === "ADMIN_REVIEW" && !r.order.is_general ? kindOfPayment(r) : undefined);
  };
  /** Approved and waiting to be paid, it is Cost Control who carries on. */
  const reviewStage = (step: PaymentRequestStatus) => (step === "PAYMENT_PENDING" ? "CCM_REVIEW" : step);
  const who = [no, amount, forWhom];
  const approver = actor.acting_role && actor.name ? actor.name : "the Admin";

  switch (action) {
    case "APPROVE":
      if (to === "CCM_REVIEW") {
        await toReviewers("CCM_REVIEW", "Payment request to review", `${about} Approved by ${approver}.`, [
          "PAYMENT_TO_REVIEW",
          [...who, `Approved by ${approver}`],
        ]);
        await toRequester(actor.acting_role ? "Payment request approved at the first check" : "Payment request approved by Admin", `Your ${amount} request on ${no} is now with Cost Control for review.`, [
          "PAYMENT_UPDATE",
          [no, amount, `approved by ${approver}`, "It is now with Cost Control for review"],
        ]);
      } else {
        if (r.order.is_general) {
          await toReviewers("CCM_REVIEW", "General expense to pay", `${about} Approved by ${actor.name ?? "the Admin"}.`, [
            "PAYMENT_TO_REVIEW",
            [...who, `Approved by ${actor.name ?? "the Admin"}`],
          ]);
        }
        await toBoth("Payment request approved", `${no}: ${amount} will be paid to ${payTo}.`, [
          "PAYMENT_UPDATE",
          [no, amount, "approved", `It will be paid to ${payTo}`],
        ]);
      }
      break;
    case "REJECT":
      await toBoth("Payment request rejected", `${no}: ${note}`, ["PAYMENT_UPDATE", [no, amount, "rejected", note]]);
      break;
    case "RETURN":
      await toRequester("Payment request sent back", `${no}: ${note} Correct it and send it again.`, ["PAYMENT_UPDATE", [no, amount, "sent back to you", note]]);
      break;
    case "RESUBMIT":
      await toReviewers(reviewStage(to), "Payment request corrected and sent again", about, [
        "PAYMENT_TO_REVIEW",
        [...who, "Corrected and sent again"],
      ]);
      break;
    case "CANCEL":
      await toReviewers(reviewStage(stepOf(r)), "Payment request withdrawn", about, ["PAYMENT_WITHDRAWN", who]);
      break;
    case "MARK_PAID":
      await toBoth(
        "Payment sent",
        `${no}: ${formatRupees(paid!.amount)} paid to ${paid!.to}.` +
          (paid!.reference ? ` Reference ${paid!.reference}.` : "") +
          (paid!.shortBy ? ` ${formatRupees(paid!.shortBy)} less than asked: ${note}` : ""),
        ["PAYMENT_PAID", [formatRupees(paid!.amount), paid!.to, no, paid!.reference ?? "not recorded"]],
      );
      break;
    case "CLOSE":
      break;
  }
}

/* ------------------------------------------------------------------ requester */

/** GET /order-options?q= — orders the requester can pick, with whether each is open. */
export const orderOptions = async (req: Request, res: Response) => {
  try {
    const actor = req.user!;
    const q = String(req.query.q ?? "").trim().slice(0, 60);
    const and: Prisma.OrderWhereInput[] = [requesterOrderWhere(actor)];
    if (q) {
      and.push({
        OR: [
          { order_no: { contains: q, mode: "insensitive" } },
          { client_name: { contains: q, mode: "insensitive" } },
          { client_name: { in: await clientsByShortName(q) } },
        ],
      });
    }
    const orders = await prisma.order.findMany({
      where: { AND: and },
      include: {
        ...eligibilityInclude,
        workJobs: {
          where: jobWhereFor(actor),
          select: { id: true, work_details: true, start_date: true, status: true },
          orderBy: { start_date: "desc" },
          take: 10,
        },
      },
      orderBy: { created_at: "desc" },
      take: 30,
    });

    // Who a CSM can ask for, and the number each is paid on (owner, 2026-12-23).
    const people = actor.role === "CSM" ? await peopleOnOrders(prisma, orders.map((o) => o.id)) : new Map();
    // Below the order's own team come all the others in the field (owner, 2026-12-24).
    const others = actor.role === "CSM" ? await fieldPeople(prisma) : [];
    const everyone: number[] = [actor.id, ...[...people.values()].flat().map((p) => p.id), ...others.map((p) => p.id)];
    const [payTo, qrs] = await Promise.all([defaultPayTo(prisma, everyone), savedQrs(prisma, everyone)]);
    // Whoever is held for missing bills cannot be paid more until they bring them (owner, 2026-12-25).
    const held = new Map(actor.role === "CSM" ? (await blockedRequesters()).filter((b) => !b.pass).map((b) => [b.user.id, b.reason]) : []);
    const options = orders.map((o) => ({
      id: o.id,
      order_no: o.order_no,
      client_name: o.client_name,
      status: o.status,
      eligibility: paymentEligibility(o, { duringProduction: actor.role === "CSM" }),
      people: (people.get(o.id) ?? []).map((p: { id: number }) => ({ ...p, pay_to: payTo.get(p.id) ?? null, qr: qrView(qrs.get(p.id)), held: held.get(p.id) ?? null })),
      jobs: o.workJobs.map((j) => ({ ...j, start_date: j.start_date.toISOString().slice(0, 10) })),
    }));
    // Open orders first; newest first within each group.
    options.sort((a, b) => Number(b.eligibility.eligible) - Number(a.eligibility.eligible));
    const general = (q ? await searchGeneralOrders(q) : []).map((o) => ({
      ...o,
      is_general: true,
      eligibility: { eligible: true, reason: "General expense" },
      people: [],
      jobs: [],
    }));
    return res.json({
      orders: [...general, ...options],
      my_pay_to: payTo.get(actor.id) ?? null,
      my_qr: qrView(qrs.get(actor.id)),
      field_people: others.map((p) => ({ ...p, pay_to: payTo.get(p.id) ?? null, qr: qrView(qrs.get(p.id)), held: held.get(p.id) ?? null })),
    });
  } catch (err) {
    return sendError(res, err);
  }
};

/** The bill sent with a request, checked and ready to store. */
function readBill(bill: { name: string; data: string } | null | undefined) {
  if (!bill) return null;
  const data = Buffer.from(bill.data, "base64");
  if (data.length > MAX_FILE_BYTES) throw new HttpError(413, `Files can be up to ${MAX_FILE_LABEL}.`);
  const mime = detectFileType(data);
  if (!mime) throw new HttpError(415, "Only photos (JPG, PNG, WEBP, HEIC) and PDF files can be attached.");
  return { data, mime, name: cleanFileName(bill.name), sha256: createHash("sha256").update(data).digest("hex") };
}

/** The QR photo sent for someone given by name, checked and put in storage. */
async function readQr(qr: { data: string } | null | undefined): Promise<StoredQr | null> {
  if (!qr) return null;
  const data = Buffer.from(qr.data, "base64");
  const problem = qrProblem(data);
  if (problem) throw new HttpError(problem.status, problem.message);
  return storeQr(data);
}

/** The saved QR a field person is paid on; a request cannot ask for a QR nobody has saved. */
async function requireSavedQr(tx: Prisma.TransactionClient, userId: number, own: boolean): Promise<number> {
  const person = (await fieldPeople(tx, userId))[0];
  if (!person) throw new HttpError(400, "Only pasters, helpers and drivers are paid on a saved QR. Enter the mobile number.");
  const qr = (await savedQrs(tx, [userId])).get(userId);
  if (!qr) throw new HttpError(400, own ? "Save your QR first, or enter the mobile number." : `${person.name} has no QR saved yet. They or the Admin can add it, or enter the mobile number.`);
  return qr.id;
}

/**
 * POST / — raise a request. A repeated idempotency key returns the first request. With "No need to
 * submit details" the bill comes in the same call, so no such request exists without one.
 */
export const createRequest = async (req: Request, res: Response) => {
  let storedBill: string | null = null;
  let storedQr: StoredQr | null = null;
  try {
    const actor = req.user!;
    const body = parseBody(paymentRequestSchema, req.body);

    const existing = await prisma.paymentRequest.findUnique({
      where: { idempotency_key: body.idempotency_key },
      include: requestInclude,
    });
    if (existing) {
      if (existing.requested_by !== actor.id) throw new HttpError(409, "This request was already submitted.");
      return res.status(200).json({ request: serializeRequest(existing, actor, undefined, await overdueDays()), duplicate: true });
    }

    const forOther = !!body.payee_name || (!!body.payee_id && body.payee_id !== actor.id);
    // Paid on two orders and no bill for either: that person gets no more money until the bills are in,
    // whoever asks (owner, 2026-12-25), unless the admin allowed one more.
    const paidTo = forOther ? (body.payee_id ?? null) : actor.id;
    const block = paidTo ? await billBlockOf(paidTo) : null;
    if (block?.blocked && !block.pass) throw new HttpError(409, paidTo === actor.id ? block.reason! : `This person cannot be paid yet. ${block.reason}`, { bill_block: block });

    // Asked for by order, not trusted from the form: a general expense needs no bill, now or later.
    const general = !!(await prisma.order.findUnique({ where: { id: body.order_id }, select: { is_general: true } }))?.is_general;
    const billLater = !general && body.bill_details_required;
    if (forOther && actor.role !== "CSM") throw new HttpError(403, "Only a CSM can ask for someone else.");
    const byQr = body.upi_method === "QR";
    if (!byQr && !body.upi_id && !body.payee_name) throw new HttpError(400, "Enter the number to pay.");
    if (byQr && body.payee_name && !body.qr) throw new HttpError(400, "Add the QR photo.");
    const bill = billLater ? null : readBill(body.bill);
    if (!general && !billLater && !bill) throw new HttpError(400, "Add the bill photo. It is needed when no details are to be submitted later.");
    const store = currentStore();
    if (byQr && body.payee_name) storedQr = await readQr(body.qr);
    if (bill) storedBill = await store.prepare("new", bill.data, bill.mime);

    const created = await withAudit(actor.id, async (tx) => {
      // The admin's one extra request is spent by this one.
      if (paidTo && block?.blocked && block.pass) await tx.user.update({ where: { id: paidTo }, data: { payment_bill_pass: false } });
      const order = await tx.order.findFirst({
        where: { AND: [{ id: body.order_id }, general ? generalOrderWhere(deriveYY()) : requesterOrderWhere(actor)] },
        include: eligibilityInclude,
      });
      if (!order) {
        throw new HttpError(404, "Order not found, or it is not one you can raise a payment request for.");
      }
      const eligibility = general ? { eligible: true, reason: "" } : paymentEligibility(order, { duringProduction: actor.role === "CSM" });
      if (!eligibility.eligible) throw new HttpError(409, eligibility.reason, { eligibility });

      if (body.work_job_id) {
        const job = await tx.workJob.findFirst({
          where: { AND: [{ id: body.work_job_id, order_id: order.id }, jobWhereFor(actor)] },
          select: { id: true },
        });
        if (!job) throw new HttpError(400, "That job is not on this order, or you are not on it.");
      }

      let jobId = body.work_job_id ?? null;
      const payeeId = forOther ? (body.payee_id ?? null) : null;
      if (payeeId) {
        const person = (await peopleOnOrders(tx, [order.id])).get(order.id)?.find((p) => p.id === payeeId);
        if (!person && !(await fieldPeople(tx, payeeId)).length) throw new HttpError(400, "Pick an active paster, helper or driver, or use Other.");
        jobId ??= person?.work_job_id ?? null;
      }

      const qrId = !byQr
        ? null
        : storedQr
          ? (await tx.payQr.create({ data: { ...storedQr, created_by: actor.id }, select: { id: true } })).id
          : await requireSavedQr(tx, payeeId ?? actor.id, !payeeId);

      const route = routeFor(billLater);
      const adminThreshold = await getSetting("payment_admin_threshold");
      const status = entryStage(route, body.amount, adminThreshold);
      const overLimit = status === "ADMIN_REVIEW" && route === "CCM_ONLY";
      const reviewerRole = await reviewerRoleFor(tx, status);

      const row = await tx.paymentRequest.create({
        data: {
          order_id: order.id,
          work_job_id: jobId,
          requested_by: actor.id,
          payee_id: payeeId,
          payee_name: body.payee_name ?? null,
          amount: body.amount,
          upi_method: body.upi_method,
          upi_id: body.upi_id ?? null,
          qr_id: qrId,
          category: body.category ?? null,
          purpose: body.purpose,
          remarks: body.remarks || null,
          bill_details_required: billLater,
          route,
          status,
          idempotency_key: body.idempotency_key,
          events: {
            create: {
              action: "SUBMIT",
              from_status: null,
              to_status: status,
              actor_id: actor.id,
              actor_role: actor.role as Role,
              note: [
                general ? "General expense, no bill needed" : billLater ? "Need to submit details" : "No need to submit details",
                overLimit ? `Over the ${formatRupees(adminThreshold)} Admin review limit` : null,
              ]
                .filter(Boolean)
                .join(". "),
            },
          },
        },
        include: requestInclude,
      });

      if (bill) {
        const file = await tx.paymentAttachment.create({
          data: {
            request_id: row.id,
            order_id: order.id,
            kind: "BILL",
            original_name: bill.name,
            mime: bill.mime,
            size_bytes: bill.data.length,
            sha256: bill.sha256,
            storage: store.name,
            storage_key: storedBill,
            uploaded_by: actor.id,
          },
        });
        await store.put(tx, file.id, bill.data);
        await tx.paymentRequestEvent.create({
          data: { request_id: row.id, action: "ATTACH", from_status: status, to_status: status, actor_id: actor.id, actor_role: actor.role as Role, note: `${ATTACHMENT_KIND_LABELS.BILL}: ${bill.name}` },
        });
      }
      if (payeeId) {
        await tx.notification.create({
          data: {
            user_id: payeeId,
            title: "Payment asked for you",
            body: `${actor.name} asked for ${formatRupees(body.amount)} for you on ${order.order_no}.${billLater ? " Either of you can add the bill." : ""}`,
            kind: "info",
            link: `pr/${row.id}`,
          },
        });
      }

      await notifyReviewers(
        tx, reviewerRole, partiesOf(row), order.order_no,
        "New payment request",
        `${order.order_no}: ${formatRupees(body.amount)} for ${payeeAndAsker(row)}.`,
        "info",
        row.id, "PAYMENT_TO_REVIEW",
        [
          order.order_no,
          formatRupees(body.amount),
          payeeAndAsker(row),
          overLimit
            ? "New request over the Admin review limit"
            : general
              ? `General expense: ${order.client_name}`
              : billLater
                ? "New request, details to be submitted"
                : "New request, bill attached",
        ],
        general,
        status === "ADMIN_REVIEW" && !general ? kindOfPayment({ bill_details_required: billLater }) : undefined,
      );
      return tx.paymentRequest.findUniqueOrThrow({ where: { id: row.id }, include: requestInclude });
    });
    storedBill = null;
    storedQr = null;

    // Warn only: there is no cap, but the requester should know the order is over.
    const money = (await orderMoney(prisma, [created.order_id])).get(created.order_id);
    const warning = money?.over_value
      ? `Requests on ${created.order.order_no} now add up to more than the order value. Reviewers will see this.`
      : null;
    return res.status(201).json({ request: serializeRequest(created, actor, undefined, await overdueDays()), warning });
  } catch (err: any) {
    if (storedBill) await currentStore().discard(storedBill).catch(() => {});
    await discardQr(storedQr);
    // Two submits with the same key racing: hand back the one that won.
    if (err?.code === "P2002" && String(err?.meta?.target ?? "").includes("idempotency_key")) {
      const again = await prisma.paymentRequest.findUnique({
        where: { idempotency_key: String(req.body?.idempotency_key) },
        include: requestInclude,
      });
      if (again && again.requested_by === req.user!.id) {
        return res.status(200).json({ request: serializeRequest(again, req.user!, undefined, await overdueDays()), duplicate: true });
      }
    }
    return sendError(res, err);
  }
};

/* ------------------------------------------------------------ bill block */

/** GET /bill-block — the signed-in requester's own block, for the request form. */
export const myBillBlock = async (req: Request, res: Response) => {
  try {
    return res.json(await billBlockOf(req.user!.id));
  } catch (err) {
    return sendError(res, err);
  }
};

/** GET /bill-block/users — the Admin's list of blocked requesters. */
export const blockedUsers = async (_req: Request, res: Response) => {
  try {
    return res.json({ users: await blockedRequesters() });
  } catch (err) {
    return sendError(res, err);
  }
};

/** POST /bill-block/:userId/allow — the Admin lets one blocked requester raise one more. */
export const allowOneMore = async (req: Request, res: Response) => {
  try {
    const userId = parseId(req.params.userId);
    const block = await billBlockOf(userId);
    if (!block.blocked) throw new HttpError(400, "This person is not blocked.");
    if (block.pass) throw new HttpError(409, "They can already raise one more request.");
    await withAudit(req.user!.id, (tx) => tx.user.update({ where: { id: userId }, data: { payment_bill_pass: true } }));
    await notifyUserNow(userId, "You can raise one more payment request", "The admin allowed one more request. Upload the bills still waiting soon.", "info", null, "/payments").catch(() => {});
    return res.json({ ok: true });
  } catch (err) {
    return sendError(res, err);
  }
};

/* ------------------------------------------------------------------ lists */

/** What each reviewer has to act on. */
const QUEUE: Partial<Record<string, PaymentRequestStatus[]>> = {
  ADMIN: ["ADMIN_REVIEW"],
  OPERATION_MANAGER: ["ADMIN_REVIEW"],
  COST_CONTROL_MANAGER: ["CCM_REVIEW", "PAYMENT_PENDING", "PAID"],
};

/** The Admin's queue takes in Cost Control's while no Cost Control Manager is active. */
const queueFor = (role: string, ccmMissing: boolean): PaymentRequestStatus[] =>
  role === "ADMIN" && ccmMissing ? [...QUEUE.ADMIN!, ...QUEUE.COST_CONTROL_MANAGER!] : (QUEUE[role] ?? []);

const ALL_STATUSES = Object.keys(STATUS_LABELS) as PaymentRequestStatus[];

/**
 * GET / — requesters get their own requests; reviewers get everything, or with
 * `scope=queue` only what waits on them (oldest first).
 */
export const listRequests = async (req: Request, res: Response) => {
  try {
    const actor = req.user!;
    const reviewer = isReviewerRole(actor.role);
    // The Production Manager approves general expenses, and sees no other request.
    const generalOnly = actor.role === "OPERATION_MANAGER";
    const own: Prisma.PaymentRequestWhereInput = reviewer ? {} : generalOnly ? { order: { is_general: true } } : { OR: [{ requested_by: actor.id }, { payee_id: actor.id }] };
    // The financial year picked in the top bar (change list 2026-12-12 B): requests raised in it,
    // and in the current FY also every one still open, which carries forward.
    const fy = req.fy;
    const inYear: Prisma.PaymentRequestWhereInput | null = fy
      ? fy.current
        ? { OR: [{ created_at: { gte: fy.start, lt: fy.end } }, { status: { in: OPEN_PAYMENT_STATUSES } }] }
        : { created_at: { gte: fy.start, lt: fy.end } }
      : null;
    const base: Prisma.PaymentRequestWhereInput = inYear ? { AND: [own, inYear] } : own;
    const and: Prisma.PaymentRequestWhereInput[] = [base];

    const ccmMissing = await noActiveCcm(prisma);
    const queue = (reviewer || generalOnly) && req.query.scope === "queue";
    if (req.query.general === "1") and.push({ order: { is_general: true } });
    if (queue) {
      and.push({ requested_by: { not: actor.id }, OR: [{ payee_id: null }, { payee_id: { not: actor.id } }], status: { in: queueFor(actor.role, ccmMissing) } });
    }

    const statuses = String(req.query.status ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s): s is PaymentRequestStatus => (ALL_STATUSES as string[]).includes(s));
    if (statuses.length) and.push({ status: { in: statuses } });

    const orderId = parseInt(String(req.query.order_id ?? ""), 10);
    if (Number.isInteger(orderId)) and.push({ order_id: orderId });

    // ?paid=month: paid out since the start of this month, India time, the same span as the
    // dashboard's "Paid this month" figure.
    if (req.query.paid === "month") and.push({ paid_at: { gte: istMonthStarts().thisMonth } });

    const q = String(req.query.q ?? "").trim().slice(0, 60);
    if (q) {
      and.push({
        OR: [
          // Numbers issued before requests went by their order's number still find them.
          { request_no: { contains: q, mode: "insensitive" } },
          { purpose: { contains: q, mode: "insensitive" } },
          { order: { order_no: { contains: q, mode: "insensitive" } } },
          { order: { client_name: { contains: q, mode: "insensitive" } } },
          { order: { client_name: { in: await clientsByShortName(q) } } },
          { requester: { name: { contains: q, mode: "insensitive" } } },
          { payee: { name: { contains: q, mode: "insensitive" } } },
          { payee_name: { contains: q, mode: "insensitive" } },
        ],
      });
    }

    const [rows, grouped] = await Promise.all([
      prisma.paymentRequest.findMany({
        where: { AND: and },
        include: requestInclude,
        // The newest on top (owner, 2026-12-24), but what waits for a decision goes oldest first
        // (owner, 2027-01-01).
        orderBy: queue ? { status_changed_at: "asc" } : { created_at: "desc" },
        take: 300,
      }),
      prisma.paymentRequest.groupBy({ by: ["status"], where: base, _count: { _all: true }, _sum: { amount: true } }),
    ]);

    const money = reviewer ? await orderMoney(prisma, rows.map((r) => r.order_id)) : null;
    const threshold = await overdueDays();
    const serialized = rows.map((r) => serializeRequest(r, actor, money?.get(r.order_id), threshold, ccmMissing));
    const overdueOnly = req.query.overdue === "1";
    const counts = Object.fromEntries(ALL_STATUSES.map((s) => [s, 0])) as Record<PaymentRequestStatus, number>;
    const amounts = { ...counts };
    for (const g of grouped) {
      counts[g.status] = g._count._all;
      amounts[g.status] = Number(g._sum.amount ?? 0);
    }

    return res.json({
      requests: overdueOnly ? serialized.filter((r) => r.overdue) : serialized,
      overdue_count: serialized.filter((r) => r.overdue).length,
      threshold,
      counts,
      amounts,
      queue_statuses: queueFor(actor.role, ccmMissing),
      /** The Admin is standing in for Cost Control because no Cost Control Manager is active. */
      acting_for_ccm: actor.role === "ADMIN" && ccmMissing,
    });
  } catch (err) {
    return sendError(res, err);
  }
};

/** GET /:id — one request with its full history. */
export const getRequest = async (req: Request, res: Response) => {
  try {
    const actor = req.user!;
    const id = parseId(req.params.id);
    const r = await prisma.paymentRequest.findUnique({
      where: { id },
      include: {
        ...requestInclude,
        events: { include: { actor: { select: { id: true, name: true } } }, orderBy: { id: "asc" } },
      },
    });
    if (!r || !canSee(r, actor)) throw new HttpError(404, "Payment request not found");

    const files = await prisma.paymentAttachment.findMany({
      where: { request_id: r.id, deleted_at: null },
      include: fileInclude,
      orderBy: { id: "asc" },
    });
    const money = isReviewerRole(actor.role) ? (await orderMoney(prisma, [r.order_id])).get(r.order_id) : undefined;
    const approvedOnce = approvedOnceIn(r.events);
    // The account of the person paid, for those who keep everyone's bank details.
    const keeps = seesBankDetails(actor) && !r.payee_name ? keepsPayDetailsOf(actor) : null;
    const payee = keeps
      ? await prisma.user.findFirst({ where: { AND: [keeps, { id: r.payee_id ?? r.requested_by }] }, select: { bank: { select: { account_name: true, account_number: true, bank_name: true, ifsc: true } } } })
      : null;
    res.setHeader("Cache-Control", "no-store");
    return res.json({
      payee_bank: payee?.bank ?? null,
      request: serializeRequest(r, actor, money, await overdueDays(), await noActiveCcm(prisma)),
      attachments: files.map((f) => serializeFile(f, r, actor, approvedOnce)),
      events: r.events.map((e) => ({
        id: e.id,
        action: e.action,
        from_status: e.from_status,
        to_status: e.to_status,
        actor: e.actor,
        actor_role: e.actor_role,
        note: e.note,
        created_at: e.created_at,
      })),
    });
  } catch (err) {
    return sendError(res, err);
  }
};

/* ------------------------------------------------------------------ workflow */

/** What came with a move, already checked. */
interface StepInput {
  note: string | null;
  resubmit?: ReturnType<typeof paymentResubmitSchema.parse> | null;
  paidBody?: ReturnType<typeof paymentMarkPaidSchema.parse> | null;
  approveBody?: ReturnType<typeof paymentApproveSchema.parse> | null;
  closeBody?: ReturnType<typeof paymentCloseSchema.parse> | null;
  storedQr?: StoredQr | null;
}

/**
 * One move, inside the caller's transaction. The status the request was read in is part of the
 * update's WHERE, so two reviewers acting at once cannot both win.
 */
async function takeStep(tx: Prisma.TransactionClient, actor: Actor, id: number, action: WorkflowAction, { note, resubmit, paidBody, approveBody, closeBody, storedQr }: StepInput) {
  const row = await tx.paymentRequest.findUnique({ where: { id }, include: requestInclude });
  if (!row || !canSee(row, actor)) throw new HttpError(404, "Payment request not found");
  const r = withStepLeft(row);
  // A permitted approver stands in for the Admin at the first check only, never at Cost Control's.
  if (actor.acting_role && r.status !== "ADMIN_REVIEW") throw new HttpError(409, "This request has already been decided at the first check.");

  // Everything the rules need beyond the row, read inside the transaction: bills on file
  // (approving or closing a bill request needs one), whether the Admin approved it, and
  // whether the Admin is standing in for an absent Cost Control.
  const ctx: TransitionContext = {
    billCount: await tx.paymentAttachment.count({ where: { request_id: id, kind: "BILL", deleted_at: null } }),
    adminApproved: adminApprovedIn(r.events),
    noActiveCcm: await noActiveCcm(tx),
    ...expenseCtx(r),
  };
  let qrId: number | null = null;
  if (resubmit?.upi_method === "QR") {
    if (!r.payee_name) qrId = await requireSavedQr(tx, r.payee_id ?? r.requested_by, !r.payee_id);
    else if (storedQr) qrId = (await tx.payQr.create({ data: { ...storedQr, created_by: actor.id }, select: { id: true } })).id;
    else if (r.upi_method === "QR") qrId = r.qr_id;
    if (!qrId) throw new HttpError(400, "Add the QR photo.");
  }
  if (action === "RESUBMIT" && resubmit) {
    ctx.materialChange = isMaterialChange(
      { amount: Number(r.amount), upi_method: r.upi_method, upi_id: r.upi_id, qr_id: r.qr_id },
      { ...resubmit, qr_id: qrId },
    );
    ctx.entryStage = entryStage(r.route, resubmit.amount, await getSetting("payment_admin_threshold"));
  }
  if (resubmit && resubmit.upi_method !== "QR" && !resubmit.upi_id && !r.payee_name) throw new HttpError(400, "Enter the number to pay.");
  const check = checkTransition(r, action, actor, note, ctx);
  if (!check.ok) throw new HttpError(check.status, check.message);
  if (ctx.noActiveCcm && actor.role === "ADMIN" && ["CCM_REVIEW","PAYMENT_PENDING","PAID"].includes(stepOf(r))) {
    if (!note?.trim()) throw new HttpError(400, "Give a reason for acting for Cost Control.");
    await noteFallback(tx, actor, action, r.order.order_no, note, r.id);
  }

  const now = new Date();
  const data: Prisma.PaymentRequestUncheckedUpdateManyInput = { status: check.to, status_changed_at: now };
  const changes: string[] = [];
  let bankName: string | null = null;
  // Cost Control says which account pays before approving (owner, 2026-12-22).
  // A general expense is approved by someone else, so its bank is picked when it is paid.
  if (action === "APPROVE" && check.to === "PAYMENT_PENDING" && !r.order.is_general) {
    if (!approveBody?.bank_id) throw new HttpError(400, "Pick the bank this is paid from.");
    const bank = await activeBank(tx, approveBody.bank_id);
    data.bank_id = bank.id;
    bankName = bank.short_name;
  }
  if (action === "CLOSE" && r.expense_amount != null) {
    const balance = Math.round((Number(r.paid_amount ?? 0) - Number(r.expense_amount)) * 100) / 100;
    const settled = closeBody?.balance_note?.trim() || null;
    if (Math.abs(balance) >= 0.005 && !settled) throw new HttpError(400, `Say how the ${formatRupees(Math.abs(balance))} balance was settled.`);
    data.balance_note = settled;
    if (settled) changes.push(`balance ${formatRupees(balance)}: ${settled}`);
  }
  let paid: { amount: number; reference: string | null; shortBy: number; to: string } | undefined;
  let paidFrom: number | null = null;

  if (action === "RETURN") data.returned_from = r.status === "PAYMENT_PENDING" ? "CCM_REVIEW" : r.status;
  if (action === "RESUBMIT" && resubmit) {
    data.returned_from = null;
    if (check.to !== "PAYMENT_PENDING") data.bank_id = null;
    if (Number(r.amount) !== resubmit.amount) {
      changes.push(`amount ${formatRupees(Number(r.amount))} → ${formatRupees(resubmit.amount)}`);
    }
    if (r.upi_id !== (resubmit.upi_id ?? null) || r.upi_method !== resubmit.upi_method) {
      changes.push(`pay to ${payeeLabel(r)} → ${payeeLabel(resubmit)}`);
    } else if (r.qr_id !== qrId) changes.push("the QR to pay on");
    if (r.purpose !== resubmit.purpose) changes.push("purpose");
    if ((r.category ?? null) !== (resubmit.category ?? null)) changes.push("category");
    if ((r.remarks ?? null) !== (resubmit.remarks || null)) changes.push("remarks");
    Object.assign(data, {
      amount: resubmit.amount,
      upi_method: resubmit.upi_method,
      upi_id: resubmit.upi_id ?? null,
      qr_id: qrId,
      purpose: resubmit.purpose,
      category: resubmit.category ?? null,
      remarks: resubmit.remarks || null,
    });
  }
  if (action === "MARK_PAID" && paidBody) {
    const amount = paidBody.paid_amount ?? Number(r.amount);
    if (amount > Number(r.amount) + 0.005) {
      throw new HttpError(409, `The amount paid cannot be more than the ${formatRupees(Number(r.amount))} asked for.`);
    }
    // Paying less than asked needs a reason, which the requester is told (GAP-B04).
    const shortBy = Number(r.amount) - amount;
    if (shortBy > 0.005 && !note?.trim()) {
      throw new HttpError(400, `Say why ${formatRupees(shortBy)} less than asked is being paid.`);
    }
    // A payee given only by name has no number until the money is sent (owner, 2026-12-23).
    // Asked on a number, but the person has a QR saved: that is the chosen way to pay (owner, 2027-01-02).
    const onSaved = r.upi_method !== "QR" && !!paidBody.qr_id;
    const qr = onSaved ? savedQrOf(r) : qrToPay(r);
    if (onSaved && !qr) throw new HttpError(409, `${payeeName(r)} has no QR saved now. Pay on the number.`);
    // The request keeps the QR it was paid on, so it must be the one the payer had in front of them.
    if (qr && paidBody.qr_id !== qr.id) throw new HttpError(409, `${payeeName(r)}'s QR has changed. Check the new QR before you pay.`);
    if (qr && onSaved) {
      Object.assign(data, { upi_method: "QR", upi_id: null, qr_id: qr.id });
      changes.push(`pay to ${payeeLabel(r)} → ${payeeLabel({ upi_method: "QR" })}`);
    } else if (qr && qr.id !== r.qr_id) {
      data.qr_id = qr.id;
      changes.push("the QR to pay on, replaced after the request was made");
    }
    const payTo = onSaved ? { upi_method: "QR", upi_id: null } : r.upi_id || qr ? r : paidBody;
    if (!qr && !payTo.upi_id) throw new HttpError(400, `Enter the number you paid ${payeeName(r)} on.`);
    if (!r.upi_id && !qr) {
      Object.assign(data, { upi_method: paidBody.upi_method, upi_id: paidBody.upi_id });
      changes.push(`pay to ${payeeLabel(paidBody)}`);
    }
    // The bank picked at approval pays, unless Cost Control picks another now (owner, 2026-12-24).
    const bankId = paidBody.bank_id ?? r.bank_id;
    if (!bankId) throw new HttpError(400, "Pick the bank this is paid from.");
    if (bankId !== r.bank_id) {
      const bank = await activeBank(tx, bankId);
      data.bank_id = bank.id;
      changes.push(`paid from ${bank.short_name}${r.bank ? ` instead of ${r.bank.short_name}` : ""}`);
    }
    paidFrom = bankId;
    const reference = paidBody.payment_reference ?? null;
    paid = { amount, reference, shortBy: shortBy > 0.005 ? shortBy : 0, to: payeeLabel(payTo) };
    Object.assign(data, {
      paid_amount: amount,
      paid_at: now,
      payment_reference: reference,
      paid_by: actor.id,
    });
  }
  if (check.to === "CLOSED") Object.assign(data, { closed_at: now, closed_by: actor.id });

  const { count } = await tx.paymentRequest.updateMany({ where: { id, status: r.status }, data });
  if (count === 0) throw new HttpError(409, "Someone else changed this request just now. Reload and try again.");
  // After the claim above, so a double click takes the money off the bank once.
  if (paid && paidFrom) await moveMoney(tx, { bankId: paidFrom, kind: "PAYMENT", amount: -paid.amount, requestId: id, reference: paid.reference, userId: actor.id });

  const eventNote = [
    bankName ? `Pay from ${bankName}` : null,
    paid ? `Paid ${formatRupees(paid.amount)}${paid.reference ? `, reference ${paid.reference}` : ""}` : null,
    paid?.shortBy ? `${formatRupees(paid.shortBy)} less than asked` : null,
    changes.length ? `${action === "CLOSE" ? "Settled" : "Changed"} ${changes.join(", ")}` : null,
    ctx.materialChange ? "Sent back to the start of review because the amount went up or the payee changed" : null,
    note,
  ]
    .filter(Boolean)
    .join(". ");
  await tx.paymentRequestEvent.create({
    data: {
      request_id: id,
      action,
      from_status: r.status,
      to_status: action === "MARK_PAID" ? "PAID" : check.to,
      actor_id: actor.id,
      actor_role: eventRole(actor),
      note: eventNote || null,
    },
  });
  if (action === "MARK_PAID" && check.to === "CLOSED") {
    await tx.paymentRequestEvent.create({
      data: { request_id: id, action: "CLOSE", from_status: "PAID", to_status: "CLOSED", actor_id: actor.id, actor_role: actor.role as Role, note: "No details to submit" },
    });
  }
  await notifyAfter(tx, action, r, check.to, actor, note, paid);

  return tx.paymentRequest.findUniqueOrThrow({ where: { id }, include: requestInclude });
}

/** POST /:id/<action> — one handler for every move. */
export const transition = (action: WorkflowAction) => async (req: Request, res: Response) => {
  let storedQr: StoredQr | null = null;
  try {
    const actor = req.user!;
    const id = parseId(req.params.id);

    const resubmit = action === "RESUBMIT" ? parseBody(paymentResubmitSchema, req.body) : null;
    const paidBody = action === "MARK_PAID" ? parseBody(paymentMarkPaidSchema, req.body) : null;
    const approveBody = action === "APPROVE" ? parseBody(paymentApproveSchema, req.body) : null;
    const closeBody = action === "CLOSE" ? parseBody(paymentCloseSchema, req.body) : null;
    const note = (resubmit?.note ?? paidBody?.note ?? parseBody(paymentNoteSchema, pickNote(req.body)).note) || null;

    if (resubmit?.upi_method === "QR" && resubmit.qr) {
      // Only the one who asked sends it again, so nobody else's upload reaches storage.
      const mine = await prisma.paymentRequest.findFirst({ where: { id, requested_by: actor.id, payee_name: { not: null } }, select: { id: true } });
      if (mine) storedQr = await readQr(resubmit.qr);
    }

    const updated = await withAudit(actor.id, (tx) => takeStep(tx, actor, id, action, { note, resubmit, paidBody, approveBody, closeBody, storedQr }));
    storedQr = null;

    const money = isReviewerRole(actor.role)
      ? (await orderMoney(prisma, [updated.order_id])).get(updated.order_id)
      : undefined;
    return res.json({ request: serializeRequest(updated, actor, money, await overdueDays(), await noActiveCcm(prisma)) });
  } catch (err) {
    await discardQr(storedQr);
    return sendError(res, err);
  }
};

/**
 * POST /:id/approve-and-pay {bank_id, paid_amount?, payment_reference?, qr_id?, note?}: Cost Control's
 * approval and the payment in one go (owner, 2027-01-02). They stay the two moves they are, each with
 * its own checks, history line and messages, but both happen or neither does.
 */
export const approveAndPay = async (req: Request, res: Response) => {
  try {
    const actor = req.user!;
    const id = parseId(req.params.id);
    const paidBody = parseBody(paymentMarkPaidSchema, req.body);
    const note = paidBody.note || null;
    const updated = await withAudit(
      actor.id,
      async (tx) => {
        const now = await tx.paymentRequest.findUnique({ where: { id }, select: { status: true } });
        if (!now) throw new HttpError(404, "Payment request not found");
        if (now.status === "ADMIN_REVIEW") throw new HttpError(409, "This request waits for the Admin first.");
        if (now.status !== "CCM_REVIEW") throw new HttpError(409, `This request is ${STATUS_LABELS[now.status].toLowerCase()}, so it cannot be approved and paid now.`);
        if (!paidBody.bank_id) throw new HttpError(400, "Pick the bank this is paid from.");
        // Cost Control's note is about the payment. An Admin standing in gives the reason for both.
        await takeStep(tx, actor, id, "APPROVE", { note: actor.role === "ADMIN" ? note : null, approveBody: { bank_id: paidBody.bank_id } });
        return takeStep(tx, actor, id, "MARK_PAID", { note, paidBody });
      },
      { timeout: 15_000 },
    );
    const money = (await orderMoney(prisma, [updated.order_id])).get(updated.order_id);
    return res.json({ request: serializeRequest(updated, actor, money, await overdueDays(), await noActiveCcm(prisma)) });
  } catch (err) {
    return sendError(res, err);
  }
};

async function activeBank(tx: Prisma.TransactionClient, id: number) {
  const bank = await tx.bankAccount.findFirst({ where: { id, status: "ACTIVE" }, select: { id: true, short_name: true } });
  if (!bank) throw new HttpError(409, "That bank is not in use. Pick another.");
  return bank;
}

/** Tells the Operations Head, and the Manager of the branch, that an Admin acted while there is no Cost Control Manager. */
async function noteFallback(tx: Prisma.TransactionClient, actor: Actor, what: string, orderNo: string, note: string, id: number) {
  const heads = await tx.user.findMany({ where: { ...withAnyRole([...OVERSEER_ROLES]), ...peopleOf(await branchOfPayment(tx, id)), is_active: true, deleted_at: null }, select: { id: true } });
  if (heads.length)
    await tx.notification.createMany({
      data: heads.map(({ id: user_id }) => ({ user_id, title: "Cost Control fallback", body: `${actor.name} acted for Cost Control on the payment request of ${orderNo}. Step: ${what.toLowerCase().replace(/_/g, " ")}. Note: ${note}`, kind: "warning", link: `pr/${id}` })),
    });
}

/** Only the note is read from a plain action's body; anything else sent is ignored. */
const pickNote = (body: unknown) => ({ note: (body as { note?: unknown } | null)?.note ?? null });

/* ------------------------------------------------------------------ expenses */

/** An audit tick is on the figures as they were, so a change to them takes it off. */
const NOT_AUDITED = { audited_at: null, audited_by: null };

/**
 * What was really spent (owner, 2026-12-22): once paid, the requester enters it with their bills,
 * Cost Control accepts it or sends it back, and the balance is settled before the request closes.
 */
type ExpenseStep = "EXPENSE_SENT" | "EXPENSE_ACCEPTED" | "EXPENSE_RETURNED";

async function expenseStep(req: Request, res: Response, step: ExpenseStep) {
  try {
    const actor = req.user!;
    const id = parseId(req.params.id);
    const sent = step === "EXPENSE_SENT" ? parseBody(paymentExpenseSchema, req.body) : null;
    const note = sent ? sent.note?.trim() || null : parseBody(paymentNoteSchema, pickNote(req.body)).note?.trim() || null;

    const updated = await withAudit(actor.id, async (tx) => {
      const r = await tx.paymentRequest.findUnique({ where: { id }, include: requestInclude });
      if (!r || !canSee(r, actor)) throw new HttpError(404, "Payment request not found");
      if (r.status !== "PAID") throw new HttpError(409, r.status === "CLOSED" ? "This request is closed." : "Expenses are entered once the money is paid.");
      const mine = partiesOf(r).includes(actor.id);
      if (step === "EXPENSE_SENT" ? !mine : mine || !(actor.role === "COST_CONTROL_MANAGER" || (actor.role === "ADMIN" && (await noActiveCcm(tx))))) {
        throw new HttpError(403, step === "EXPENSE_SENT" ? "Only the person who was paid enters the expenses." : "Only the Cost Control Manager can do that.");
      }
      if (r.expense_accepted_at) throw new HttpError(409, "These expenses are already accepted.");
      if (step !== "EXPENSE_SENT" && !r.expense_sent_at) throw new HttpError(409, "No expenses are waiting to be checked.");
      if (step === "EXPENSE_RETURNED" && !note) throw new HttpError(400, "Say what needs to change.");

      const now = new Date();
      const data: Prisma.PaymentRequestUncheckedUpdateManyInput =
        step === "EXPENSE_SENT"
          ? { expense_amount: sent!.amount, expense_note: note, expense_sent_at: now, ...NOT_AUDITED }
          : step === "EXPENSE_ACCEPTED"
            ? { expense_accepted_at: now, expense_accepted_by: actor.id }
            : { expense_sent_at: null };
      const { count } = await tx.paymentRequest.updateMany({ where: { id, status: "PAID", expense_sent_at: r.expense_sent_at, expense_accepted_at: null }, data });
      if (count === 0) throw new HttpError(409, "Someone else changed this request just now. Reload and try again.");

      const spent = formatRupees(sent ? sent.amount : Number(r.expense_amount));
      await tx.paymentRequestEvent.create({
        data: { request_id: id, action: step, from_status: r.status, to_status: r.status, actor_id: actor.id, actor_role: actor.role as Role, note: [step === "EXPENSE_RETURNED" ? null : `Spent ${spent}`, note].filter(Boolean).join(". ") || null },
      });
      if (step === "EXPENSE_SENT") {
        const role = await reviewerRoleFor(tx, "CCM_REVIEW");
        const users = await tx.user.findMany({ where: { ...withRole(role!), is_active: true, deleted_at: null, id: { notIn: partiesOf(r) } }, select: { id: true } });
        if (users.length) await tx.notification.createMany({ data: users.map((u) => ({ user_id: u.id, title: "Expenses to check", body: `${payeeName(r)} spent ${spent} of ${formatRupees(Number(r.paid_amount ?? 0))} on ${r.order.order_no}. Check the expenses and accept them or send them back.`, kind: "info", link: `pr/${id}` })) });
      } else if (step === "EXPENSE_RETURNED") {
        await tx.notification.createMany({ data: partiesOf(r).map((user_id) => ({ user_id, title: "Expenses sent back", body: `The expenses on ${r.order.order_no} were sent back. Reason: ${note} Correct them and send them again.`, kind: "warning", link: `pr/${id}` })) });
      }
      return tx.paymentRequest.findUniqueOrThrow({ where: { id }, include: requestInclude });
    });
    return res.json({ request: serializeRequest(updated, actor, undefined, await overdueDays(), await noActiveCcm(prisma)) });
  } catch (err) {
    return sendError(res, err);
  }
}

/** POST /:id/expense {amount, note} */
export const sendExpense = (req: Request, res: Response) => expenseStep(req, res, "EXPENSE_SENT");
/** POST /:id/expense/accept */
export const acceptExpense = (req: Request, res: Response) => expenseStep(req, res, "EXPENSE_ACCEPTED");
/** POST /:id/expense/return {note} */
export const returnExpense = (req: Request, res: Response) => expenseStep(req, res, "EXPENSE_RETURNED");

/**
 * PUT /:id/audit {ok}: the Super Admin ticks a paid request as checked, or takes the tick off
 * (owner, 2026-12-30). It shows in the Expenses report with the name and the day.
 */
export const setAudit = async (req: Request, res: Response) => {
  try {
    const actor = req.user!;
    const id = parseId(req.params.id);
    const ok = (req.body as { ok?: unknown } | null)?.ok;
    if (typeof ok !== "boolean") throw new HttpError(400, "Say whether it is audited.");
    const saved = await withAudit(actor.id, async (tx) => {
      const found = await tx.paymentRequest.findUnique({ where: { id }, select: { status: true } });
      if (!found) throw new HttpError(404, "Payment request not found");
      // Only a request not ticked yet takes a name, so a second press never replaces the first auditor.
      await tx.paymentRequest.updateMany({
        where: { id, status: { in: MONEY_OUT }, ...(ok ? { audited_at: null } : {}) },
        data: ok ? { audited_at: new Date(), audited_by: actor.id } : NOT_AUDITED,
      });
      const r = await tx.paymentRequest.findUniqueOrThrow({ where: { id }, select: { audited_at: true, auditor: { select: { id: true, name: true } } } });
      if (ok && !r.audited_at) throw new HttpError(409, "A request is audited once it is paid.");
      return r;
    });
    return res.json({ id, audited_at: saved.audited_at, audited_by: saved.auditor });
  } catch (err) {
    return sendError(res, err);
  }
};

/* ------------------------------------------------------------------ extra and returned money */

/**
 * More money on a request already paid, or money the person sent back (owner, 2026-12-24). Both
 * are recorded by Cost Control on the same request, move the bank's balance, and change what the
 * request cost, which is what every report counts.
 */
const moneyStep = (kind: "EXTRA" | "RETURN") => async (req: Request, res: Response) => {
  const extra = kind === "EXTRA";
  try {
    const actor = req.user!;
    const id = parseId(req.params.id);
    const body = parseBody(extra ? paymentExtraSchema : paymentReturnSchema, req.body);
    const note = body.note?.trim() || null;

    const updated = await withAudit(actor.id, async (tx) => {
      // Locked, so two entries at once cannot return more than was paid.
      await tx.$queryRaw`SELECT id FROM "PaymentRequest" WHERE id = ${id} FOR UPDATE`;
      const r = await tx.paymentRequest.findUnique({ where: { id }, include: requestInclude });
      if (!r || !canSee(r, actor)) throw new HttpError(404, "Payment request not found");
      const ccmMissing = await noActiveCcm(tx);
      if (partiesOf(r).includes(actor.id) || !(actor.role === "COST_CONTROL_MANAGER" || (actor.role === "ADMIN" && ccmMissing))) {
        throw new HttpError(403, "Only the Cost Control Manager can do that.");
      }
      const seen = await tx.bankEntry.findUnique({ where: { idempotency_key: body.idempotency_key }, select: { request_id: true } });
      if (seen) {
        if (seen.request_id !== id) throw new HttpError(409, "Reload and try again.");
        return r;
      }
      if (!MONEY_OUT.includes(r.status)) throw new HttpError(409, "This can be recorded once the request is paid.");
      const cost = Number(r.paid_amount ?? 0);
      if (!extra && body.amount > cost + 0.005) throw new HttpError(409, `No more than the ${formatRupees(cost)} paid can come back.`);
      if (ccmMissing && !note) throw new HttpError(400, "Give a reason for acting for Cost Control.");

      const bank = await activeBank(tx, body.bank_id);
      await moveMoney(tx, {
        bankId: bank.id, kind, amount: extra ? -body.amount : body.amount, requestId: id,
        reference: body.payment_reference ?? null, note, userId: actor.id, key: body.idempotency_key,
      });
      // More money has to be accounted for as well: its spending is entered and checked again.
      const reopen = extra && r.bill_details_required;
      await tx.paymentRequest.update({
        where: { id },
        data: {
          paid_amount: { [extra ? "increment" : "decrement"]: body.amount },
          [extra ? "extra_amount" : "returned_amount"]: { increment: body.amount },
          ...NOT_AUDITED,
          ...(reopen ? { expense_sent_at: null, expense_accepted_at: null, expense_accepted_by: null, balance_note: null } : {}),
          ...(reopen && r.status === "CLOSED" ? { status: "PAID", status_changed_at: new Date(), closed_at: null, closed_by: null } : {}),
        },
      });
      const amount = formatRupees(body.amount);
      const to = reopen ? ("PAID" as const) : r.status;
      await tx.paymentRequestEvent.create({
        data: {
          request_id: id, action: extra ? "EXTRA_PAID" : "MONEY_RETURNED", from_status: r.status, to_status: to, actor_id: actor.id, actor_role: actor.role as Role,
          note: [extra ? `${amount} more paid from ${bank.short_name}` : `${amount} came back into ${bank.short_name}`, body.payment_reference ? `reference ${body.payment_reference}` : null, note].filter(Boolean).join(". "),
        },
      });
      const no = r.order.order_no;
      const total = formatRupees(Math.round((cost + (extra ? body.amount : -body.amount)) * 100) / 100);
      await tx.notification.createMany({
        data: partiesOf(r).map((user_id) => ({
          user_id,
          title: extra ? "More money sent" : "Returned money recorded",
          body: extra ? `${no}: ${amount} more paid to ${payeeLabel(r)}. ${total} in all.${reopen ? " Enter what was spent of it." : ""}` : `${no}: ${amount} came back. ${total} counts as spent on this order.`,
          kind: "success",
          link: `pr/${id}`,
        })),
      });
      if (ccmMissing) await noteFallback(tx, actor, extra ? "EXTRA PAYMENT" : "MONEY RETURNED", no, note!, id);
      // Above the Admin's limit a request starts with the Admin; money added later does not wait,
      // so the Admin is told instead.
      const limit = await getSetting("payment_admin_threshold");
      if (extra && cost + body.amount > limit + 0.005) {
        const admins = await tx.user.findMany({ where: { ...withRole("ADMIN"), is_active: true, deleted_at: null, id: { not: actor.id } }, select: { id: true } });
        if (admins.length)
          await tx.notification.createMany({ data: admins.map((a) => ({ user_id: a.id, title: "More paid on a request", body: `${no}: ${actor.name} paid ${payeeName(r)} ${amount} more, ${total} in all. ${note ?? ""}`.trim(), kind: "info", link: `pr/${id}` })) });
      }
      return tx.paymentRequest.findUniqueOrThrow({ where: { id }, include: requestInclude });
    });
    const money = (await orderMoney(prisma, [updated.order_id])).get(updated.order_id);
    return res.json({ request: serializeRequest(updated, actor, money, await overdueDays(), await noActiveCcm(prisma)) });
  } catch (err) {
    return sendError(res, err);
  }
};

/** POST /:id/extra {amount, bank_id, note, payment_reference?, idempotency_key} */
export const payExtra = moneyStep("EXTRA");
/** POST /:id/returned {amount, bank_id, note?, payment_reference?, idempotency_key} */
export const recordReturn = moneyStep("RETURN");

/* ------------------------------------------------------------------ attachments */

const fileInclude = {
  uploader: { select: { id: true, name: true } },
} satisfies Prisma.PaymentAttachmentInclude;

type FileRow = Prisma.PaymentAttachmentGetPayload<{ include: typeof fileInclude }>;

function serializeFile(
  f: FileRow,
  r: { id: number; status: PaymentRequestStatus; requested_by: number; payee_id: number | null },
  actor: Actor,
  approvedOnce = false,
) {
  return {
    id: f.id,
    kind: f.kind,
    name: f.original_name,
    mime: f.mime,
    size_bytes: f.size_bytes,
    uploader: f.uploader,
    uploaded_at: f.uploaded_at,
    /** Relative to the API base. */
    url: `/payment-requests/${r.id}/attachments/${f.id}`,
    can_remove: !actor.view_only && canRemoveFile(r, f, actor, { approvedOnce }),
    /** Removing someone else's file needs a note, kept in the history. */
    remove_needs_note: f.uploaded_by !== actor.id,
  };
}

const KINDS: PaymentAttachmentKind[] = ["BILL", "PHOTO", "RECEIPT"];

/** Two uploads of the same file racing: the exclusion constraint keeps one. */
const isDuplicateFile = (err: any) => String(err?.message ?? "").includes("PaymentAttachment_no_duplicate");

/**
 * POST /:id/attachments?kind=BILL&name=bill.pdf — the request body is the file itself.
 * Its type is read from its bytes; anything but JPG, PNG, WEBP, HEIC or PDF is refused.
 */
export const uploadAttachment = async (req: Request, res: Response) => {
  try {
    const actor = req.user!;
    const id = parseId(req.params.id);
    const kind = String(req.query.kind ?? "") as PaymentAttachmentKind;
    if (!KINDS.includes(kind)) throw new HttpError(400, "Say whether this is a bill, photo or receipt.");
    const name = cleanFileName(req.query.name);

    const data = Buffer.isBuffer(req.body) ? req.body : null;
    if (!data || data.length === 0) throw new HttpError(400, "Choose a file to attach.");
    if (data.length > MAX_FILE_BYTES) throw new HttpError(413, `Files can be up to ${MAX_FILE_LABEL}.`);
    const mime = detectFileType(data);
    if (!mime) throw new HttpError(415, "Only photos (JPG, PNG, WEBP, HEIC) and PDF files can be attached.");
    const sha256 = createHash("sha256").update(data).digest("hex");

    const checkAllowed = async (db: Pick<Prisma.TransactionClient, "paymentRequest" | "paymentAttachment">) => {
      const r = await db.paymentRequest.findUnique({
        where: { id },
        select: { id: true, order_id: true, status: true, requested_by: true, payee_id: true, order: { select: { is_general: true } } },
      });
      if (!r || !canSee(r, actor)) throw new HttpError(404, "Payment request not found");

      const kinds = attachKindsFor(r, actor);
      if (kinds.length === 0) {
        throw new HttpError(409, `This request is ${STATUS_LABELS[r.status].toLowerCase()}, so files can no longer be added.`);
      }
      if (!kinds.includes(kind)) {
        throw new HttpError(403, `You cannot add a ${ATTACHMENT_KIND_LABELS[kind].toLowerCase()} to this request.`);
      }

      const live = await db.paymentAttachment.findMany({
        where: { request_id: id, deleted_at: null },
        select: { sha256: true },
      });
      if (live.some((f) => f.sha256 === sha256)) throw new HttpError(409, "That file is already attached.");
      if (live.length >= MAX_FILES_PER_REQUEST) {
        throw new HttpError(409, `A request can hold up to ${MAX_FILES_PER_REQUEST} files. Remove one first.`);
      }
      return r;
    };

    // Checked before the upload, so nobody can fill the bucket with files they may not add, and
    // again inside the transaction, which is the check that counts.
    await checkAllowed(prisma);
    const store = currentStore();
    const storageKey = await store.prepare(id, data, mime);

    let created;
    try {
      created = await withAudit(actor.id, async (tx) => {
        const r = await checkAllowed(tx);
        const row = await tx.paymentAttachment.create({
          data: {
            request_id: id,
            order_id: r.order_id,
            kind,
            original_name: name,
            mime,
            size_bytes: data.length,
            sha256,
            storage: store.name,
            storage_key: storageKey,
            uploaded_by: actor.id,
          },
        });
        await store.put(tx, row.id, data);

        await tx.paymentRequestEvent.create({
          data: {
            request_id: id,
            action: "ATTACH",
            from_status: r.status,
            to_status: r.status,
            actor_id: actor.id,
            actor_role: actor.role as Role,
            note: `${ATTACHMENT_KIND_LABELS[kind]}: ${name}`,
          },
        });
        const file = await tx.paymentAttachment.findUniqueOrThrow({ where: { id: row.id }, include: fileInclude });
        const approvedOnce = await approvedOnceOn(tx, id);
        return { file, r, approvedOnce };
      });
    } catch (err) {
      if (storageKey) await store.discard(storageKey).catch(() => {});
      throw err;
    }

    return res.status(201).json({ attachment: serializeFile(created.file, created.r, actor, created.approvedOnce) });
  } catch (err) {
    if (isDuplicateFile(err)) return res.status(409).json({ message: "That file is already attached." });
    return sendError(res, err);
  }
};

/** GET /:id/attachments/:fileId — the file, to anyone who can see the request. `?download=1` saves it. */
export const downloadAttachment = async (req: Request, res: Response) => {
  try {
    const actor = req.user!;
    const id = parseId(req.params.id);
    const fileId = parseId(req.params.fileId);
    const file = await prisma.paymentAttachment.findFirst({
      where: { id: fileId, request_id: id, deleted_at: null },
      include: { request: { select: { requested_by: true, payee_id: true, order: { select: { is_general: true } } } } },
    });
    if (!file || !canSee(file.request, actor)) throw new HttpError(404, "File not found");

    const data = await storeFor(file.storage).get(file);
    if (!data) throw new HttpError(404, "File not found");

    res.setHeader("Content-Type", file.mime);
    res.setHeader("Content-Length", String(data.length));
    res.setHeader("Content-Disposition", contentDisposition(file.original_name, req.query.download === "1"));
    res.setHeader("Cache-Control", "private, max-age=300");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(200).end(data);
  } catch (err) {
    return sendError(res, err);
  }
};

/**
 * DELETE /:id/attachments/:fileId — a soft delete; the file stays in storage and the
 * history. Removing a file someone else added needs a `note` in the body.
 */
export const removeAttachment = async (req: Request, res: Response) => {
  try {
    const actor = req.user!;
    const id = parseId(req.params.id);
    const fileId = parseId(req.params.fileId);
    const note = parseBody(paymentNoteSchema, pickNote(req.body)).note?.trim() || null;

    await withAudit(actor.id, async (tx) => {
      const file = await tx.paymentAttachment.findFirst({
        where: { id: fileId, request_id: id, deleted_at: null },
        include: { request: { select: { id: true, status: true, requested_by: true, payee_id: true, bill_details_required: true, order: { select: { is_general: true } } } } },
      });
      if (!file || !canSee(file.request, actor)) throw new HttpError(404, "File not found");
      const approvedOnce = await approvedOnceOn(tx, id);
      if (!canRemoveFile(file.request, file, actor, { approvedOnce })) {
        throw new HttpError(
          403,
          approvedOnce && file.uploaded_by === actor.id
            ? "This request has been approved, so its files stay. You can still add more."
            : "Only whoever added this file, or a reviewer, can remove it while the request is open.",
        );
      }
      // "No need to submit details" stands on its bill: a new one goes on before the old comes off.
      // While the requester corrects it the bill may come off: it cannot be sent again without one.
      if (file.kind === "BILL" && !file.request.bill_details_required && !["REJECTED", "INFO_REQUESTED"].includes(file.request.status)) {
        const others = await tx.paymentAttachment.count({ where: { request_id: id, kind: "BILL", deleted_at: null, id: { not: fileId } } });
        if (others === 0) throw new HttpError(409, "This request needs its bill. Add the new one first, then remove this.");
      }
      if (file.uploaded_by !== actor.id && !note) {
        throw new HttpError(400, "Say why you are removing a file someone else added.");
      }
      const { count } = await tx.paymentAttachment.updateMany({
        where: { id: fileId, deleted_at: null },
        data: { deleted_at: new Date(), deleted_by: actor.id },
      });
      if (count === 0) throw new HttpError(409, "That file was already removed.");
      await tx.paymentRequestEvent.create({
        data: {
          request_id: id,
          action: "DETACH",
          from_status: file.request.status,
          to_status: file.request.status,
          actor_id: actor.id,
          actor_role: actor.role as Role,
          note: [`${ATTACHMENT_KIND_LABELS[file.kind]}: ${file.original_name}`, note].filter(Boolean).join(". "),
        },
      });
    });
    return res.json({ ok: true });
  } catch (err) {
    return sendError(res, err);
  }
};

/* ------------------------------------------------------------------ dashboard */

/** Start of this month and of last month, in India time. */
function istMonthStarts(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const at = (y: number, m: number) => new Date(Date.UTC(y, m, 1) - 330 * 60_000);
  return { thisMonth: at(ist.getUTCFullYear(), ist.getUTCMonth()), lastMonth: at(ist.getUTCFullYear(), ist.getUTCMonth() - 1) };
}

/** The statuses a request waits in, in the order the dashboard shows them. */
const WAITING: PaymentRequestStatus[] = ["ADMIN_REVIEW", "CCM_REVIEW", "INFO_REQUESTED", "PAYMENT_PENDING", "PAID"];

/**
 * GET /dashboard — for the Admin and Cost Control: where requests are waiting and for how
 * long, every overdue timer (oldest first), what is waiting on the viewer, and money paid out.
 */
export const dashboard = async (req: Request, res: Response) => {
  try {
    const actor = req.user!;
    const threshold = await overdueDays();
    const now = new Date();
    const { thisMonth, lastMonth } = istMonthStarts(now);

    const fy = req.fy;
    const [open, paidThis, paidLast, askedThis, byCategory, rejected] = await Promise.all([
      prisma.paymentRequest.findMany({
        where: { status: { in: WAITING } },
        select: {
          id: true,
          amount: true,
          status: true,
          bill_details_required: true,
          status_changed_at: true,
          created_at: true,
          requester: { select: { id: true, name: true, role: true } },
          payee: { select: { name: true } },
          payee_name: true,
          order: { select: { id: true, order_no: true, client_name: true, created_by: true, creator_name: true } },
          _count: { select: { attachments: { where: { deleted_at: null, kind: "BILL" } } } },
        },
        orderBy: { status_changed_at: "asc" },
      }),
      prisma.paymentRequest.aggregate({ where: { paid_at: { gte: thisMonth } }, _sum: { paid_amount: true }, _count: { _all: true } }),
      prisma.paymentRequest.aggregate({ where: { paid_at: { gte: lastMonth, lt: thisMonth } }, _sum: { paid_amount: true }, _count: { _all: true } }),
      prisma.paymentRequest.aggregate({ where: { created_at: { gte: thisMonth }, status: { not: "CANCELLED" } }, _sum: { amount: true }, _count: { _all: true } }),
      prisma.paymentRequest.groupBy({ by: ["category"], where: { paid_at: { gte: thisMonth } }, _sum: { paid_amount: true }, _count: { _all: true } }),
      prisma.paymentRequest.aggregate({ where: { status: "REJECTED", ...(fy ? { created_at: { gte: fy.start, lt: fy.end } } : {}) }, _sum: { amount: true }, _count: { _all: true } }),
    ]);

    const stages = Object.fromEntries(
      WAITING.map((s) => [s, { count: 0, amount: 0, oldest_days: 0, overdue: 0 }]),
    ) as Record<PaymentRequestStatus, { count: number; amount: number; oldest_days: number; overdue: number }>;
    const byKind: Record<string, number> = {};
    const overdueItems: { timer: { days: number } }[] = [];
    const mine = ownerFor(actor.role);
    const waitingOnYou = { count: 0, overdue: 0, amount: 0 };
    let billsMissing = 0;

    for (const r of open) {
      const timers = paymentTimers(r, r._count.attachments, threshold, now);
      const stage = stages[r.status];
      const amount = Number(r.amount);
      stage.count++;
      stage.amount += amount;
      for (const t of timers) {
        if (t.kind === "BILL") billsMissing++;
        else stage.oldest_days = Math.max(stage.oldest_days, t.days);
        if (!t.overdue) continue;
        if (t.kind !== "BILL") stage.overdue++;
        byKind[t.kind] = (byKind[t.kind] ?? 0) + 1;
        overdueItems.push({ id: r.id, amount, status: r.status, requester: r.requester, payee_name: r.payee?.name ?? r.payee_name, order: r.order, timer: t } as never);
      }
      const onYou = timers.filter((t) => t.owner === mine);
      if (onYou.length) {
        waitingOnYou.count++;
        waitingOnYou.amount += amount;
        if (onYou.some((t) => t.overdue)) waitingOnYou.overdue++;
      }
    }
    overdueItems.sort((a, b) => b.timer.days - a.timer.days);

    return res.json({
      threshold,
      stages,
      waiting_on_you: { owner: mine, ...waitingOnYou },
      overdue: { total: overdueItems.length, by_kind: byKind, items: overdueItems.slice(0, 100) },
      rejected: { amount: Number(rejected._sum.amount ?? 0), count: rejected._count._all },
      bills_missing: billsMissing,
      money: {
        paid_this_month: { amount: Number(paidThis._sum.paid_amount ?? 0), count: paidThis._count._all },
        paid_last_month: { amount: Number(paidLast._sum.paid_amount ?? 0), count: paidLast._count._all },
        asked_this_month: { amount: Number(askedThis._sum.amount ?? 0), count: askedThis._count._all },
        pending_payout: stages.PAYMENT_PENDING.amount,
        by_category: byCategory
          .map((g) => ({ category: g.category, amount: Number(g._sum.paid_amount ?? 0), count: g._count._all }))
          .sort((a, b) => b.amount - a.amount),
      },
    });
  } catch (err) {
    return sendError(res, err);
  }
};
