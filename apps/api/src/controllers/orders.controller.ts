import { csmFilter, isTheirs } from "../utils/csm-cover";
import { liveClientAsk } from "./client-billing.controller";
import { clientsByShortName } from "../utils/client-short-names";
import { billAskBlocker, isNotBilled } from "../utils/bill-followup";
import { CASH_DETAILS_MESSAGE, cashContactOf, isSharedCash, maskedCustomer, seesCashContact } from "../utils/cash-customer";
import { checkCoverage, checkInvoiceUpdate, checkReversal, currentFinance, FinanceConflict, lockFinance } from "../utils/finance-guard";
import { serializeDecimals } from "../utils/serialize";
import { computeTotals, RATE_HOLD_MESSAGE, ratesWaiting } from "../utils/order-totals";
import { canAddLines, isCsmEditable, isHeaderEditable, isBillingStarted, isClosed, OPEN_STATUSES, CLOSED_STATUSES } from "../utils/order-status";
import { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { fyOrderWhere } from "../utils/fy";
import { holdsRole, withRole } from "../utils/roles";
import { generateOrderId, isOrderNumbersUsedUp } from "../utils/order-sequence";
import { buildOrdersExport } from "../utils/order-template";
import { emailFailed, emailReport, reportRecipient } from "../services/email/report-mail";
import { checkMasterNames, missingNamesBody, namesOfOrder, spellOrder } from "../utils/lookups";
import { outwardProblem } from "../utils/outward";
import { recomputeOrderStatus, rollupOrder, storeLabelOf, storeLocationOf } from "../utils/order-derive";
import { z } from "zod";
import { installLines, installOthers, lineInstallBlocker, OTHERS_LINE, reopenForNewLines, uninstall } from "../utils/install";
import {
  CLEAR_RETURN,
  lineMachinesInclude,
  losesRunningWork,
  machinesChange,
  machinesOf,
  markParts,
  partSelect,
  sendLineBack,
  setLineMachines,
  syncItemCompletion,
} from "../utils/line-machines";
import { machinesToFinish, operatorTodo } from "../utils/operator-lines";
import { finishOwnLine, machineIdsOf } from "../services/operator-work";

import { isPrintable, isOpenWarranty, isWarrantyRedo, isWorkable, PRINTABLE, redoUnbilled, REPRINT_KINDS, replacedIds, STORE_LINE, storeLines, WORKABLE } from "../utils/redo";
import { approveRedo, askRedo, REDO_DECIDED, REDO_LABEL, redoKindOf, RedoRefused, rejectRedo } from "../utils/order-redo";
import { asTransport, clearTransportMachine, keepTransport, moveTransportOff, outOfBaseCity, settleTransport, transportMedia, transportName, TRANSPORT_ONCE, transportNeededBody, TransportNeeded, wantsTransport } from "../utils/order-transport";
import { OPEN_WORK, isOpenWork } from "../utils/operator-lines";
import { notifyRole, notifyUser } from "../services/notifications.service";
import { tagsBranch } from "../utils/branches";
import { machinesInBranch } from "../utils/media-machines";
import { notifyNewMachineWork, waitingLines } from "../services/machine-notices";
import { queueWhatsApp, queueWhatsAppAfter, queueWhatsAppRole } from "../services/whatsapp/outbox";
import { approverLink, notifyApprovers } from "../services/approval-alerts";
import { kindOfRemark } from "../utils/approval-kinds";

import {
  sendOrderEditEmail,
  sendItemFlagEmail,
  sendBillingEditEmail,
  sendInvoiceReminderEmail,
  type FieldChange,
} from "../services/email.service";
import { sanitizeZodErrors } from "../utils/sanitize-errors";
import { takesLinePo } from "../utils/line-po";
import { hidesMoney, withoutBills, withoutMoney } from "../utils/money-visibility";
import { fileRateCards } from "../utils/rate-card";
import { lineMoney, perPieceNames, sizeProblem, sizeText } from "../utils/line-money";
import { lowRateCheck, lowRateReasonBody } from "../utils/low-rate";
import { tellLowRates } from "../services/low-rate";
import { reactivateClient, tellAdminsReactivated, tellClientOfOrder } from "../utils/client-orders";
import { tellAdminsNewCashCustomer } from "../services/new-client-alerts";
import { reopenOrder } from "../utils/order-reopen";
import { CancelError, cancelOrder, cancelProblem } from "../utils/order-cancel";
import { assertNotBlocked, OrderBlockedError, spendHoldPass } from "../utils/order-blocks";
import { uniqueClientId, delegated, BorrowConflict, csmMayOpen, csmMayOpenNew, orderCsm, useBorrowedAccess } from "../utils/client-owner";
import { authorisedRoom, billCounts, billingFigures, billPayable, billTotal, installedLeftToBill, installedValue, roomToBill, stampBillingComplete } from "../utils/order-billing";
import { billTags, TAG_FIELDS } from "../utils/bill-tags";


const MAX_ORDERS_PER_PAGE = 200;

/** Line remarks that keep a written reason. */
const REASON_REMARKS = new Set(["Other", "Revised", "ExtraAmount", "LessAmount"]);
/** Line remarks that carry a rupee figure. */
const AMOUNT_REMARKS = new Set(["ExtraAmount", "LessAmount"]);

/** A CSM's essential change on an order that has lines goes to the admin as a Change Request. */
const NEEDS_APPROVAL_MESSAGE =
  "This change needs admin approval. Use Change Request on the order (the edit page sends it for you).";
const WHOLE_ORDER_AMOUNT_MESSAGE =
  "Extra and Less Amount apply to the whole order, not a line. Use Change Request → Extra / Less Amount on the order.";

/** The remark columns a submitted line stores: reason and figure only where they apply. */
const remarkColumns = (item: any) => ({
  remarks: item.remarks ?? null,
  // The reason is kept for every remark, so the admin reads why without calling (2026-12-23).
  remarks_other_text: item.remarks ? String(item.remarks_other_text ?? "").trim() || (REASON_REMARKS.has(item.remarks) ? "" : null) : null,
  adjustment_amount: item.remarks && AMOUNT_REMARKS.has(item.remarks) ? Number(item.adjustment_amount) : null,
});

/** Why a submitted line's remark cannot be saved, or null. `isNew` = not yet saved. */
const lineRemarkProblem = (item: any, lineAmount: number, isNew: boolean): string | null => {
  if (item.remarks === "Revised" && isNew) {
    return "Revised is for correcting a saved line. A new line needs no remark.";
  }
  if (item.remarks === "LessAmount" && Number(item.adjustment_amount) > lineAmount) {
    return `The Less Amount (₹${Number(item.adjustment_amount).toFixed(2)}) cannot be more than the line's ₹${lineAmount.toFixed(2)}.`;
  }
  return null;
};

/** A CSM's remark on a line needs its reason: the admin decides on it without calling them. */
const missingReason = (item: any): string | null =>
  item.remarks && String(item.remarks_other_text ?? "").trim().length < 3
    ? `Write the reason for ${remarkName(item.remarks)} on ${item.media}. The admin reads it to approve.`
    : null;

const inr2 = (n: number) => `₹${Number(n).toFixed(2)}`;
/** "Extra Amount ₹500.00 on 2 lines" — the request summary admins read. */
const describeLineRequests = (items: any[]): string => {
  if (items.length === 1) {
    const i = items[0];
    return `${i.remarks === "ExtraAmount" ? "Extra Amount" : "Less Amount"} of ${inr2(i.adjustment_amount)} on a line`;
  }
  return `Extra / Less Amount on ${items.length} lines`;
};

/** Tell whoever may approve it that a CSM is asking for an amount change, in the app and on WhatsApp. */
const notifyApproversOfAdjustmentRequest = async (
  order: { id: number; order_no: string; client_name: string },
  requester: { id: number; name: string },
  what: string,
  types: string[],
  item?: string,
) => {
  const { approvers, admins } = await notifyApprovers({
    kinds: [...new Set(types.map(kindOfRemark))],
    parties: [requester.id],
    title: `Amount change requested on ${order.order_no}`,
    body: `${requester.name} asked for ${what}.`,
    orderId: order.id,
    adminLink: `review/order/${order.id}`,
    item,
  });
  const params = [order.order_no, order.client_name, `${requester.name} asked for ${what}`];
  const ref = { type: "order" as const, id: order.id };
  try {
    await queueWhatsApp(prisma, "ORDER_UPDATE", approvers, params, { ...ref, link: approverLink(item) });
    await queueWhatsApp(prisma, "ORDER_UPDATE", admins.filter((id) => id !== requester.id), params, ref);
  } catch (err: any) {
    console.error("WhatsApp ORDER_UPDATE could not be queued:", err?.message ?? err);
  }
};

/** An order with a line this operator still has to finish: theirs, or on their machines. */
const operatorPending = (userId: number): Prisma.OrderWhereInput => ({ items: { some: operatorTodo(userId) } });

/**
 * The All list shows every pending order before the first completed one, across its pages (owner,
 * 2026-12-24). Null for any other list.
 */
const pendingOf = (req: Request) => {
  if (req.query.section !== "all" || req.query.status) return null;
  return req.user!.role === "PRODUCTION" ? operatorPending(req.user!.id) : (partPending(req.user!.role) ?? { status: { in: OPEN_STATUSES } });
};

/**
 * Work still to do on this role's own part of an order (owner, 2026-12-25): when it is done the
 * order moves to their Completed page, however far the rest of the order is. Null for the roles
 * whose part ends when the order closes: the CSM, the Accountant and the Admin.
 */
const REDO_TO_MAKE = { redo_state: { not: null }, production_completed: false, installed_at: null, NOT: OTHERS_LINE, AND: [PRINTABLE, OPEN_WORK] } satisfies Prisma.OrderItemWhereInput;
const partPending = (role: string): Prisma.OrderWhereInput | null => {
  // The Production Manager is done once every store is installed.
  if (role === "OPERATION_MANAGER")
    return { status: { in: ["Active", "Pending"] }, OR: [{ stores: { none: {} } }, { stores: { some: { installed_at: null } } }] };
  // The Production Executive is done once every line for production is made.
  if (role === "PRODUCTION_MANAGER") return { OR: [{ status: "Active", items: { some: { NOT: OTHERS_LINE, production_completed: false, AND: [PRINTABLE] } } }, { items: { some: REDO_TO_MAKE } }] };
  if (role === "DESIGNER") return { status: { in: OPEN_STATUSES }, OR: [{ design_path: null }, { design_path: "" }] };
  return null;
};

/** Roles whose order search also reads PO numbers: the others are not shown them. */
const SEARCHES_PO = new Set(["ADMIN", "CSM", "ACCOUNTS"]);

export async function filteredOrders(req: Request, filters: Record<string, unknown>) {
    const { section, order_no, client, store, status, q, creator, from, to, waiting, design, order_id } = filters;
    const user = req.user!;

    const where: any = {};
    if (user.role === "CSM") {
      where.created_by = csmFilter(user.id);
    }

    // "Active" = still in flight (incl. installed / billed-but-unpaid); "completed" =
    // closed either by payment received or by an admin closure.
    if (section === "active") where.status = { in: OPEN_STATUSES };
    if (section === "completed") where.status = { in: CLOSED_STATUSES };

    const part = partPending(user.role);
    if (part && section === "completed") delete where.status;
    if (order_id && Number.isInteger(Number(order_id))) where.id = Number(order_id);
    if (order_no) where.order_no = { contains: String(order_no), mode: "insensitive" };
    if (client) where.client_name = { contains: String(client), mode: "insensitive" };
    if (status) where.status = status;
    if (creator) where.creator_name = String(creator);
    // The Designer's lists: orders with a design location, or still without one.
    if (design === "missing") where.design_path = null;
    if (design === "set") where.design_path = { not: null };
    // ?waiting=1 — allotted and not filled yet: an order an admin opened that its CSM hasn't
    // added a store or an item to. Production roles override `items` below and never see these.
    if (waiting === "1") {
      where.stores = { none: {} };
      where.items = { none: {} };
    }

    // The same order-date window the dashboards count over, so a number on a dashboard and the
    // list it links to agree. A date that doesn't parse is ignored rather than failing the list.
    const date: { gte?: Date; lte?: Date } = {};
    const fromDate = from ? new Date(String(from)) : null;
    if (fromDate && !Number.isNaN(fromDate.getTime())) date.gte = fromDate;
    const toDate = to ? new Date(String(to)) : null;
    if (toDate && !Number.isNaN(toDate.getTime())) {
      toDate.setHours(23, 59, 59, 999);
      date.lte = toDate;
    }
    if (date.gte || date.lte) where.date = date;

    // A store match may sit on any of the order's stores. Collected under AND so that a
    // store filter and a free-text search can both apply instead of overwriting each other.
    const storeMatch = (term: string) => [
      { stores: { some: { store_name: { contains: term, mode: "insensitive" } } } },
    ];
    // A PO may be on the order, one store or one line.
    const poMatch = (term: string) => {
      const po = { po_number: { contains: term, mode: "insensitive" } };
      return [po, { stores: { some: po } }, { items: { some: po } }];
    };
    const andClauses: any[] = [];
    if (store) andClauses.push({ OR: storeMatch(String(store)) });
    if (q) {
      andClauses.push({
        OR: [
          { order_no: { contains: String(q), mode: "insensitive" } },
          { client_name: { contains: String(q), mode: "insensitive" } },
          { client_name: { in: await clientsByShortName(String(q)) } },
          { creator_name: { contains: String(q), mode: "insensitive" } },
          // The person on a cash customer's order; the phone only for those who may see it.
          { cashCustomer: { name: { contains: String(q), mode: "insensitive" } } },
          ...(seesCashContact(user.role) ? [{ cashCustomer: { phone: { contains: String(q) } } }] : []),
          ...storeMatch(String(q)),
          ...(SEARCHES_PO.has(user.role) ? poMatch(String(q)) : []),
        ],
      });
    }
    if (part && section === "active") andClauses.push(part);
    if (part && section === "completed") andClauses.push({ NOT: part });
    // The financial year picked in the top bar (change list 2026-12-12 B).
    // The Accountant must find every order (owner, 2027-01-01), so their search reads every year, as Payment Update does.
    const everyYear = user.role === "ACCOUNTS" && !!(q || order_no || client || store);
    if (req.fy && !everyYear) andClauses.push(fyOrderWhere(req.fy));
    if (andClauses.length > 0) where.AND = andClauses;

    if (user.role === "PRODUCTION") {
      // Production users only see orders with a line they worked on or can complete now. A list with
      // no section gets the active ones; My Orders asks for one, and there an order is pending
      // while any line of theirs is unfinished, whatever the rest of the order is doing.
      where.items = { some: { OR: [{ assignments: { some: { user_id: user.id } } }, operatorTodo(user.id)] } };
      if (!section) where.status = "Active";
      else {
        delete where.status;
        if (section === "active") andClauses.push(operatorPending(user.id));
        // Also an order with some of their lines finished and others to do: Completed lists the finished ones.
        if (section === "completed") andClauses.push({ OR: [{ NOT: operatorPending(user.id) }, { items: { some: { assignments: { some: { user_id: user.id, completed: true } } } } }] });
        if (andClauses.length > 0) where.AND = andClauses;
      }
    }

    if (user.role === "PRODUCTION_MANAGER") {
      // A closed order comes back while warranty work on it is still to be made.
      if (section !== "completed" && !order_id) {
        delete where.status;
        andClauses.push({ OR: [{ status: { in: OPEN_STATUSES } }, { items: { some: REDO_TO_MAKE } }] });
        where.AND = andClauses;
      }
      // An order an admin has started has nothing to assign until its CSM adds items.
      // One with only lines given to others is not for production at all (2026-12-25).
      where.items = { some: { NOT: OTHERS_LINE } };
    }

    return where;
}

export const getOrders = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const { page = "1", limit = "50" } = req.query;
    const where = await filteredOrders(req, req.query);
    const take = Math.min(Math.max(1, Number(limit) || 50), MAX_ORDERS_PER_PAGE);
    const skip = (Math.max(1, Number(page) || 1) - 1) * take;

    // Order tables show only an item count and a total. Whole item rows go to production, and
    // to the Assign Work page, which asks for them.
    const fullItems = user.role === "PRODUCTION" || user.role === "PRODUCTION_MANAGER" || user.role === "DESIGNER" || req.query.items === "full";

    const tagged = await tagsBranch(user);
    const findPage = (pageWhere: any, pageSkip: number, pageTake: number) =>
      prisma.order.findMany({
        where: pageWhere,
        skip: pageSkip,
        take: pageTake,
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        include: {
          // A fixed order: without one Postgres returns an updated row last, so items
          // jumped around the Assign Work page after every assignment.
          items: fullItems
            ? {
                ...(user.role === "PRODUCTION_MANAGER" ? { where: { NOT: OTHERS_LINE, is_transport: false } } : {}),
                include: {
                  assignments: { include: { user: { select: { id: true, name: true } } } },
                  returner: { select: { id: true, name: true } },
                  ...machineInclude,
                },
                orderBy: [{ order_store_id: "asc" }, { s_no: "asc" }, { id: "asc" }],
              }
            : { select: { id: true, amount: true, remarks: true, remarks_confirmed: true, adjustment_amount: true, original_amount: true, redo_of_id: true, redo_kind: true, redo_state: true, is_transport: true, production_completed: true, order_store_id: true, machine_id: true, returned_at: true, installed_at: true, assignments: { select: { id: true } } } },
          stores: { select: { id: true, s_no: true, store_name: true, location: true, installed_at: true, invoice_id: true, no_printing: true }, orderBy: { s_no: "asc" } },
          adjustments: { where: { status: "Approved" }, select: { type: true, amount: true, status: true } },
          // For the bill tags only: the bills themselves are not sent with a list.
          invoices: { select: TAG_FIELDS, orderBy: { id: "asc" } },
          cashCustomer: { select: { name: true } },
          ...(tagged ? { branch: { select: { name: true, code: true } } } : {}),
          _count: { select: { stores: true, notes: true } },
        },
      });
    const pending = pendingOf(req);
    const first = pending ? { AND: [where, pending] } : where;
    const [firstOrders, firstCount, total] = await Promise.all([
      findPage(first, skip, take),
      pending ? prisma.order.count({ where: first }) : 0,
      prisma.order.count({ where }),
    ]);
    // The page runs past the pending ones: fill it up with completed orders.
    const orders =
      pending && firstOrders.length < take && total > firstCount
        ? [...firstOrders, ...(await findPage({ AND: [where, { NOT: pending }] }, Math.max(0, skip - firstCount), take - firstOrders.length))]
        : firstOrders;

    // Role-based field stripping for PRODUCTION — no financials, and only their own items.
    if (user.role === "PRODUCTION") {
      const myMachines = await machineIdsOf(user.id);
      const todoOf = (o: any, i: any) => machinesToFinish(i, { status: o.status, cancelled_at: o.cancelled_at, no_printing: !!o.stores.find((s: any) => s.id === i.order_store_id)?.no_printing }, user.id, myMachines).length > 0;
      const sanitizedOrders = orders.map((o: any) => ({
        id: o.id,
        order_no: o.order_no,
        client_name: o.client_name,
        cash_name: o.cashCustomer?.name ?? null,
        store_name: storeLabelOf(o),
        location: storeLocationOf(o),
        stores: o.stores,
        store_count: o._count.stores,
        notes_count: o._count.notes,
        // The order's CSM, shown beside the number so an operator knows whom to ask.
        created_by: o.created_by,
        creator_name: o.creator_name,
        status: o.status,
        cancelled_at: o.cancelled_at,
        date: o.date,
        design_path: o.design_path,
        items: o.items
          .filter((i: any) => i.assignments.some((a: any) => a.user_id === user.id) || todoOf(o, i))
          .map((i: any) => ({
            my_todo: todoOf(o, i),
            id: i.id,
            order_store_id: i.order_store_id,
            s_no: i.s_no,
            media: i.media,
            width_inches: i.width_inches,
            height_inches: i.height_inches,
            qty: i.qty,
            total_sft: i.total_sft,
            per_piece: i.per_piece,
            assignments: i.assignments,
            machine: i.machine,
            parts: i.parts,
            // This production user's own completion state, for their queue.
            my_assignment_completed: i.assignments.find((a: any) => a.user_id === user.id)?.completed ?? false,
            production_completed: i.production_completed,
            production_completed_at: i.production_completed_at,
            is_flagged: i.is_flagged,
            flag_reason: i.flag_reason,
            ...redoView(i),
          })),
      }));
      return res.status(200).json(serializeDecimals({ data: sanitizedOrders, total, page: Number(page) }));
    }

    
    const ordersWithTotal = orders.map((o: any) => {
      const { total_amount, loss_amount, adjustment_amount } = computeTotals(o.items, o.adjustments);
      const { _count, items, adjustments, invoices, cashCustomer, ...rest } = o;
      return {
        ...rest,
        bill_tags: billTags(o),
        // Who a shared cash order is for: shown in place of "Cash Customer" (owner, 2026-12-29).
        cash_name: cashCustomer?.name ?? null,
        items: fullItems ? items : items.map((i: any) => ({
          id: i.id,
          order_store_id: i.order_store_id,
          assignments: i.assignments,
          production_completed: i.production_completed,
          machine_id: i.machine_id,
          returned_at: i.returned_at,
          installed_at: i.installed_at,
          // Only on the few lines that have them: the stage leaves these lines out.
          ...(i.redo_state ? { redo_of_id: i.redo_of_id, redo_kind: i.redo_kind, redo_state: i.redo_state } : {}),
          ...(i.is_transport ? { is_transport: true } : {}),
        })),
        warranty_open: items.some(isOpenWarranty),
        store_count: _count.stores,
        notes_count: _count.notes,
        total_amount,
        loss_amount,
        adjustment_amount,
      };
    });
    // The Production Manager sees no money (D2).
    const listOut = hidesMoney(user.role) ? ordersWithTotal.map(withoutMoney) : ordersWithTotal;
    return res.status(200).json(serializeDecimals({ data: listOut, total, page: Number(page) }));
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** What a line made again says about itself, and whether it is transportation. */
const redoView = (i: any) => ({
  redo_of_id: i.redo_of_id,
  redo_kind: i.redo_kind,
  redo_state: i.redo_state,
  redo_reason: i.redo_reason,
  redo_at: i.redo_at,
  is_transport: i.is_transport,
});

/** A line's machine, and every machine when it is on several. */
const machineInclude = {
  machine: { select: { id: true, name: true } },
  parts: { select: partSelect, orderBy: { machine_id: "asc" as const } },
};

export const getOrder = async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    // Production never sees a line given to others (owner, 2026-12-25).
    const forProduction = ["PRODUCTION", "PRODUCTION_MANAGER"].includes(req.user!.role) ? { where: { NOT: OTHERS_LINE, is_transport: false } } : {};
    const found = await prisma.order.findUnique({
      where: { id },
      include: {
        // The flat item list stays: the export, dashboards and production queue all read it.
        items: {
          ...forProduction,
          include: { assignments: { include: { user: { select: { id: true, name: true } } } }, ...machineInclude },
          orderBy: [{ order_store_id: "asc" }, { s_no: "asc" }, { id: "asc" }],
        },
        // Each store's lines are shared out from the list above, so every line is read once.
        stores: { include: { installer: { select: { id: true, name: true } } }, orderBy: { s_no: "asc" } },
        // Each bill with the file Accounts attached when the CSM asked for it (2026-12-24).
        invoices: { orderBy: { id: "asc" }, include: { billRequest: { select: { id: true, file_name: true } } } },
        payments: {
          include: { recorder: { select: { id: true, name: true } } },
          orderBy: [{ paid_on: "asc" }, { id: "asc" }],
        },
        adjustments: {
          include: {
            requester: { select: { id: true, name: true } },
            decider: { select: { id: true, name: true } },
          },
          orderBy: { created_at: "asc" },
        },
        closeRequests: {
          include: { requester: { select: { id: true, name: true } }, decider: { select: { id: true, name: true } } },
          orderBy: { created_at: "desc" },
          take: 10,
        },
        closer: { select: { id: true, name: true } },
        canceller: { select: { id: true, name: true } },
        creator: { select: { is_active: true } },
        // When the field team finished each store, for the CSM marking it installed (2026-12-22).
        workJobs: { where: { status: "COMPLETED" }, select: { completed_at: true, stores: { select: { order_store_id: true } } }, orderBy: { completed_at: "asc" } },
        designSetter: { select: { id: true, name: true } },
        billRequests: { select: { id: true, status: true, created_at: true, asked_note: true, return_reason: true, decided_at: true, asker: { select: { name: true } } }, orderBy: { id: "desc" }, take: 1 },
        cashCustomer: { select: { name: true } },
        ...((await tagsBranch(req.user!)) ? { branch: { select: { name: true, code: true } } } : {}),
        _count: { select: { notes: true } },
      },
    });

    if (!found) return res.status(404).json({ message: "Order not found" });
    // Who decided a rate below the allowed one, by name (owner, 2027-01-02).
    const rateDeciders = [...new Set(found.items.flatMap((i) => i.low_rate_decided_by ?? []))];
    if (rateDeciders.length) {
      const names = new Map((await prisma.user.findMany({ where: { id: { in: rateDeciders } }, select: { id: true, name: true } })).map((u) => [u.id, u]));
      found.items = found.items.map((i) => (i.low_rate_decided_by ? { ...i, low_rate_decider: names.get(i.low_rate_decided_by) ?? null } : i));
    }
    const linesOf = new Map<number, typeof found.items>();
    for (const i of found.items) {
      const lines = linesOf.get(i.order_store_id);
      if (lines) lines.push(i);
      else linesOf.set(i.order_store_id, [i]);
    }
    const order = { ...found, stores: found.stores.map((s) => ({ ...s, items: linesOf.get(s.id) ?? [] })) };
    const notes_count = order._count.notes;

    // A CSM may open any order, not just their own: header fields (store, location, PO)
    // are editable by any active CSM, and a stand-in cannot enter a PO on an order they
    // cannot open. Their *list* stays scoped to their own orders — see getOrders.
    // Line-item and installation actions remain creator-only.

    if (req.user!.role === "PRODUCTION") {
      // An operator sees the whole order (2026-12-23) once any line of it is theirs or on one of
      // their machines; `mine` marks the lines they are on, and only those can they act on.
      const me = req.user!.id;
      const machineIds = await machineIdsOf(me);
      const myMachines = new Set(machineIds);
      /** What they can complete here now, machine by machine. */
      const todo = (i: any) => machinesToFinish(i, { status: order.status, cancelled_at: order.cancelled_at, no_printing: !!order.stores.find((s) => s.id === i.order_store_id)?.no_printing }, me, machineIds);
      const isMine = (i: any) => i.assignments.some((a: any) => a.user_id === me);
      const onMyMachine = (i: any) => machinesOf(i).some((m) => myMachines.has(m));
      // Past production, only those who worked on it can look back at it (My Orders).
      if (!order.items.some((i: any) => isMine(i) || ((order.status === "Active" || order.cancelled_at) && onMyMachine(i)) || todo(i).length > 0)) {
        return res.status(403).json({ message: "This order has no line of yours or on your machines any more." });
      }

      const lines = order.items.map((i: any) => ({
        mine: isMine(i),
        on_my_machine: onMyMachine(i),
        my_todo: todo(i).length > 0,
        my_todo_machines: todo(i),
        machine_id: i.machine_id,
        machine: i.machine,
        parts: i.parts,
        started_at: i.started_at,
        returned_at: i.returned_at,
        installed_at: i.installed_at,
        id: i.id,
        order_store_id: i.order_store_id,
        s_no: i.s_no,
        media: i.media,
        width_inches: i.width_inches,
        height_inches: i.height_inches,
        qty: i.qty,
        total_sft: i.total_sft,
        per_piece: i.per_piece,
        assignments: i.assignments,
        my_assignment_completed: i.assignments.find((a: any) => a.user_id === me)?.completed ?? false,
        production_completed: i.production_completed,
        production_completed_at: i.production_completed_at,
        is_flagged: i.is_flagged,
        flag_reason: i.flag_reason,
        ...redoView(i),
      }));

      return res.status(200).json(serializeDecimals({
        id: order.id,
        order_no: order.order_no,
        client_name: order.client_name,
        cash_name: order.cashCustomer?.name ?? null,
        store_name: storeLabelOf(order),
        location: storeLocationOf(order),
        // With their lines, so Detailed View is store by store as it is for the CSM. No money, no PO.
        stores: order.stores.map((s: any) => ({
          id: s.id,
          s_no: s.s_no,
          store_name: s.store_name,
          location: s.location,
          installed_at: s.installed_at,
          no_printing: s.no_printing,
          items: lines.filter((l) => l.order_store_id === s.id),
        })),
        created_by: order.created_by,
        creator_name: order.creator_name,
        notes_count,
        status: order.status,
        cancelled_at: order.cancelled_at,
        cancel_reason: order.cancel_reason,
        canceller: order.canceller,
        date: order.date,
        design_path: order.design_path,
        items: lines,
      }));
    }

    
    const { total_amount, loss_amount, adjustment_amount } = computeTotals(order.items, order.adjustments);
    // Each store carries the billable total of its own items and its own approved order
    // adjustments — that is what an invoice covering this store is reconciled against.
    // A job with no stores picked counts only for a one-store order, as in auto-install.
    const fieldDone = new Map<number, Date | null>();
    for (const j of order.workJobs) {
      const ids = j.stores.length ? j.stores.map((s) => s.order_store_id) : order.stores.length === 1 ? [order.stores[0]!.id] : [];
      for (const storeId of ids) fieldDone.set(storeId, j.completed_at);
    }
    const stores = order.stores.map((s: any) => ({
      ...s,
      field_done_at: fieldDone.get(s.id) ?? null,
      ...computeTotals(s.items, order.adjustments.filter((a: any) => a.order_store_id === s.id)),
    }));
    const { _count, creator, billRequests, workJobs: _jobs, cashCustomer, ...orderOut } = order;
    const approved = order.adjustments.filter((a: any) => a.status === "Approved");
    const billing = {
      ...billingFigures({ items: order.items, adjustments: approved, invoices: order.invoices, payments: order.payments }),
      // Only installed work is billed (2026-12-20): the most the next bill may be.
      installed_value: installedValue({ items: order.items, adjustments: approved, stores: order.stores }),
      installed_left_to_bill: installedLeftToBill({ items: order.items, adjustments: approved, stores: order.stores, invoices: order.invoices }),
    };
    // The Production Manager sees no money (D2).
    const actor = req.user!;
    const assisting = actor.role === "CSM" && !isTheirs(order.created_by, actor.id) &&
      !(await delegated(prisma, order.client_id, actor.id, "backup_finance"));
    // The bill the CSM asks Accounts for (2026-12-24): the open request, or whether one may be made.
    const last = billRequests[0];
    const open = last && last.status !== "CONFIRMED" && last.status !== "CANCELLED" ? last : null;
    const asks = (actor.role === "CSM" && !assisting) || actor.role === "ADMIN";
    const bill_ask = !asks || open ? null : {
      blocker: billAskBlocker({ ...order, adjustments: approved }, await isNotBilled(order.client_name)),
      amount: authorisedRoom({ ...order, adjustments: approved }),
      sent_back: last?.status === "CANCELLED" && last.return_reason ? last.return_reason : null,
      // The client asked for it from their portal (2026-12-25).
      client_asked_at: liveClientAsk(order),
      client_note: liveClientAsk(order) ? order.client_bill_note : null,
    };
    const detail = { ...orderOut, bill_tags: billTags({ ...order, adjustments: approved }), warranty_open: order.items.some(isOpenWarranty), stores, total_amount, loss_amount, adjustment_amount, notes_count, billing, csm_active: !!creator?.is_active, bill_request: open, bill_ask,
      // Why it cannot be cancelled, for the people with the button (owner, 2027-01-01); null when it can.
      cancel_problem: asks ? await cancelProblem(prisma, order.id) : undefined,
      // Who a shared cash order is for: everyone sees the name in place of "Cash Customer".
      cash_name: cashCustomer?.name ?? null,
      // A cash customer's phone, for the office staff who may open the order (owner, 2026-12-28).
      cash_contact: seesCashContact(actor.role) ? await cashContactOf(order) : null };
    return res.status(200).json(serializeDecimals(
      actor.role === "COST_CONTROL_MANAGER" ? withoutBills(detail) : hidesMoney(actor.role) || assisting ? withoutMoney(detail) : detail,
    ));
  } catch (err) {
    return res.status(500).json({ message: "Internal server error" });
  }
};

import { LeadRefused, convertLead, leadOrderProblem } from "../utils/leads";
import { TicketRefused, addTicketEvent, workableRequest } from "../utils/client-tickets";
import { tellLeadConverted } from "../services/lead-alerts";
import { startOrderSchema, createOrderSchema, updateOrderSchema, updateOrderDetailsSchema, updateStoreSchema, linePosSchema, addStoreSchema, storePrintingSchema, invoiceSchema, closeOrderSchema, forceCloseOrderSchema, reopenOrderSchema, cancelOrderSchema, paymentSchema } from "../utils/validators";

/**
 * POST /api/orders/start — Allot Order: an admin opens an order with its number, client and CSM.
 * It belongs to the CSM from then on, and has no stores until they add them ("waiting for CSM"
 * in the lists); the audit log keeps the admin.
 */
export const startOrder = async (req: Request, res: Response) => {
  try {
    const parseResult = startOrderSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    }
    // Only the admin adds clients, in Master Library: the name must be an active one, and the
    // order takes its spelling.
    const clientCheck = await checkMasterNames(prisma, [{ kind: "CLIENT", name: parseResult.data.client_name }]);
    if (clientCheck.missing.length) return res.status(400).json(missingNamesBody(clientCheck.missing));
    parseResult.data.client_name = clientCheck.spell("CLIENT", parseResult.data.client_name);

    const { client_name, csm_user_id, order_no: typedNo } = parseResult.data;
    const person = isSharedCash(client_name) ? parseResult.data.cash_customer : null;
    if (isSharedCash(client_name) && !person) return res.status(400).json({ message: CASH_DETAILS_MESSAGE });
    const user = req.user!;

    const csm = await prisma.user.findUnique({ where: { id: csm_user_id }, select: { id: true, name: true, role: true, extra_roles: true, is_active: true } });
    if (!csm || !holdsRole(csm, "CSM") || !csm.is_active) return res.status(400).json({ message: "Pick an active CSM." });
    // Only the client's CSM or backup CSM may hold its orders (D8), or a CSM it was lent to
    // for one order (2026-12-20).
    const { problem: notTheirs, borrowing } = await csmMayOpenNew(prisma, client_name, csm.id, csm.name);
    if (notTheirs) return res.status(400).json({ message: notTheirs });

    const order_no = typedNo ?? (await generateOrderId());
    let wasArchived = false;
    const order = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      const created = await tx.order.create({ data: { order_no, client_name, client_id: await uniqueClientId(tx, client_name), created_by: csm.id, creator_name: csm.name, status: "Active", ...(person ? { cashCustomer: { create: person } } : {}) } });
      wasArchived = await reactivateClient(tx, client_name, order_no, user);
      if (borrowing) await useBorrowedAccess(tx, borrowing.id, created.id);
      // The audit trigger only sees updates and deletes, and created_by names the CSM.
      await tx.auditLog.create({
        data: {
          table_name: "Order",
          record_id: created.id,
          action: "INSERT",
          changed_by: user.id,
          user_name: user.username,
          new_data: { order_no, client_name, csm_user_id: csm.id },
        },
      });
      return created;
    });

    await notifyUser(csm.id, `Order ${order.order_no} allotted to you`, `Client: ${client_name}. Add its line items.`, "info", order.id).catch(() => {});
    await tellClientOfOrder(order.id);
    if (person) await tellAdminsNewCashCustomer(order.id, user.name);
    if (wasArchived) await tellAdminsReactivated(client_name, order.order_no, user.name);
    return res.status(201).json(serializeDecimals(order));
  } catch (err: any) {
    if (err?.code === "P2002") return res.status(409).json({ message: "That order number is already used. Pick another." });
    if (isOrderNumbersUsedUp(err)) return res.status(409).json({ message: err.message });
    if (err instanceof BorrowConflict) return res.status(409).json({ message: err.message });
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * A new order's lines given to others are installed at once (owner, 2026-12-25). Runs after the
 * rate card has settled the rates, so a cash bill is for the right amount.
 */
export async function settleOthers(orderId: number, user: { id: number; name: string }): Promise<void> {
  const others = await prisma.orderItem.count({ where: { order_id: orderId, ...OTHERS_LINE } });
  if (others === 0) return;
  try {
    const status = await prisma.$transaction(async (tx) => {
      await lockFinance(tx, orderId);
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      return recomputeOrderStatus(tx, orderId);
    }, { timeout: 60_000 });
    if (status === "Installed") {
      const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { id: true, order_no: true, client_name: true } });
      await announceInstalled(order, user);
    }
  } catch (err) {
    // The order is saved already; the lines are installed the next time anything on it changes.
    console.error("settleOthers", err);
  }
}

export const createOrder = async (req: Request, res: Response) => {
  try {
    const parseResult = createOrderSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    }
    const { po_number, stores, remarks, remarks_other_text, order_remark } = parseResult.data;
    const user = req.user!;
    const isAdmin = user.role === "ADMIN";

    if (user.role === "CSM" && remarks) {
      return res.status(403).json({ message: "Only an administrator can set order remarks." });
    }

    const leadId = parseResult.data.lead_id ?? null;
    const leadProblem = leadId ? await leadOrderProblem(leadId, user) : null;
    if (leadProblem) return res.status(leadProblem.status).json({ message: leadProblem.message });

    // An order with a store Out of Base City carries one transportation line (owner, 2026-12-29).
    const noTransport = await settleTransport(prisma, stores, parseResult.data.transport);
    if (noTransport) return res.status(400).json(noTransport);

    const byPiece = await perPieceNames();
    // Every line is new here, so Revised is refused; Less Amount cannot exceed its line.
    for (const st of stores) {
      for (const item of st.items as any[]) {
        if (item.is_transport) continue;
        const noSize = sizeProblem({ media: item.media, width: item.width_inches, height: item.height_inches }, byPiece(item.media));
        if (noSize) return res.status(400).json({ message: noSize });
        const lineAmount = lineMoney({ width: item.width_inches, height: item.height_inches, qty: item.qty, rate: item.rate, per_piece: byPiece(item.media) }).amount;
        const problem = lineRemarkProblem(item, lineAmount, true) ?? (isAdmin ? null : missingReason(item));
        if (problem) return res.status(400).json({ message: problem });
      }
    }

    // Only the admin adds names, in Master Library: the client, each store's location and each
    // line's media must be active ones, and the order takes their spelling.
    const names = await checkMasterNames(prisma, namesOfOrder(parseResult.data));
    if (names.missing.length) return res.status(400).json(missingNamesBody(names.missing));
    const clientName = spellOrder(parseResult.data, names.spell).client_name;
    // Material given out from stock is not for a CSM's order (owner, 2027-01-02).
    const outward = await outwardProblem(user.role, stores.flatMap((s) => s.items.map((i: { media: string }) => i.media)));
    if (outward) return res.status(400).json({ message: outward });
    const person = isSharedCash(clientName) ? parseResult.data.cash_customer : null;
    if (isSharedCash(clientName) && !person) return res.status(400).json({ message: CASH_DETAILS_MESSAGE });
    // A CSM opens orders only for their own clients, those they back up, and open clients (D8),
    // or one order for a client its CSM lent them (2026-12-20).
    let borrowing: { id: number; owner_id: number | null } | null = null;
    if (user.role === "CSM") {
      const check = await csmMayOpenNew(prisma, clientName, user.id);
      if (check.problem) return res.status(403).json({ message: check.problem });
      borrowing = check.borrowing;
    }
    // A client with an order open too long or a bill unpaid too long takes no new order from a
    // CSM, unless the admin allowed one.
    const blockException = await assertNotBlocked(user, clientName);

    const linePo = await takesLinePo(clientName);
    // A CSM's rate below the standard waits for approval; the order is made all the same.
    const lowReason = parseResult.data.low_rate_reason;
    const lowRate = await lowRateCheck(user, clientName, undefined, lowReason);
    const whyLow = lowRateReasonBody(lowRate, stores.flatMap((s) => s.items as { media: string; rate: number }[]), lowReason);
    if (whyLow) return res.status(400).json(whyLow);

    // Items are processed per store; s_no restarts at 1 inside each store.
    const processedByStore = stores.map((store) =>
      store.items.map((item: any, index: number) => {
        const w = Number(item.width_inches);
        const h = Number(item.height_inches);
        const q = Number(item.qty);
        const r = Number(item.rate);

        if (q <= 0 || r <= 0) {
          throw new Error("Qty and rate must be positive numbers.");
        }

        const per_piece = !!item.is_transport || byPiece(item.media);
        const { total_sft, amount } = lineMoney({ width: w, height: h, qty: q, rate: r, per_piece });

        return {
          s_no: index + 1,
          media: item.media,
          po_number: linePo ? item.po_number || null : null,
          width_inches: w,
          height_inches: h,
          qty: q,
          total_sft,
          rate: r,
          amount,
          per_piece,
          ...(item.is_transport ? { is_transport: true, transport_km: q } : lowRate(item.media, r)),
          // Line remarks: employees may PROPOSE (remarks_confirmed=false, billed at the plain amount
          // until an admin approves); an admin setting a remark auto-confirms it.
          ...remarkColumns(item),
          remarks_set_at: item.remarks ? new Date() : null,
          remarks_set_by: item.remarks ? user.id : null,
          remarks_confirmed: item.remarks ? isAdmin : false,
          remarks_confirmed_at: item.remarks && isAdmin ? new Date() : null,
          remarks_confirmed_by: item.remarks && isAdmin ? user.id : null,
        };
      })
    );

    // If a non-admin proposed any remarks, flag the order for admin review.
    const proposed = isAdmin ? [] : processedByStore.flat().filter((i: any) => i.remarks != null);
    const hasProposedLoss = proposed.some((i: any) => !AMOUNT_REMARKS.has(i.remarks));
    const proposedAmountChanges = proposed.filter((i: any) => AMOUNT_REMARKS.has(i.remarks));

    const order_no = await generateOrderId();
    let wasArchived = false;
    let leadConverted = false;
    // An order for a client of a CSM on leave stays that CSM's (owner, 2026-12-30).
    const csm = user.role === "CSM" ? await orderCsm(prisma, clientName, user) : user;

    const order = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      const created = await tx.order.create({
        data: {
          order_no,
          client_name: clientName,
          client_id: await uniqueClientId(tx, clientName),
          po_number,
          created_by: csm.id,
          creator_name: csm.name,
          status: "Active",
          remarks,
          remarks_other_text,
          order_remark: order_remark || null,
          ...(person ? { cashCustomer: { create: person } } : {}),
          stores: {
            create: stores.map((s, index) => ({
              s_no: index + 1,
              store_name: s.store_name,
              location: s.location,
              po_number: s.po_number ?? null,
              no_printing: s.no_printing ?? false,
            })),
          },
        },
        include: { stores: { orderBy: { s_no: "asc" } } },
      });
      wasArchived = await reactivateClient(tx, clientName, order_no, user);
      if (borrowing) await useBorrowedAccess(tx, borrowing.id, created.id);
      if (leadId) leadConverted = await convertLead(tx, leadId, created, user);
      const requestId = parseResult.data.request_id;
      if (requestId) {
        await workableRequest(tx, requestId, user, created.client_id);
        await tx.order.update({ where: { id: created.id }, data: { request_id: requestId } });
        await addTicketEvent(tx, requestId, `Order ${created.order_no} opened`, user.id);
      }
      // s_no ascending matches the order the stores were supplied in, so each store's
      // items line up by index. Items carry both ids; the composite key keeps them from
      // ever disagreeing.
      await tx.orderItem.createMany({
        data: created.stores.flatMap((storeRow, index) =>
          processedByStore[index]!.map((item: any) => ({
            ...item,
            order_id: created.id,
            order_store_id: storeRow.id,
          }))
        ),
      });
      await clearTransportMachine(tx, created.id);
      return tx.order.findUniqueOrThrow({
        where: { id: created.id },
        include: { items: true, stores: { orderBy: { s_no: "asc" } } },
      });
      // An order may hold 250 stores (2026-12-20): give the inserts room.
    }, { timeout: 60_000, maxWait: 10_000 });

    if (blockException) await spendHoldPass(blockException, order.id);
    await tellClientOfOrder(order.id);
    if (leadConverted) await tellLeadConverted(leadId!, order.order_no, user.id);
    if (person) await tellAdminsNewCashCustomer(order.id, user.name);
    if (wasArchived) await tellAdminsReactivated(clientName, order.order_no, user.name);
    if (borrowing?.owner_id) {
      await notifyUser(
        borrowing.owner_id,
        `${user.name} opened ${order.order_no} for ${order.client_name}`,
        `The one order you allowed on your client is now used.`,
        "info",
        order.id,
      ).catch(() => {});
    }

    // The typed rates stand; the rate card learns new ones and files changes for the admin.
    await fileRateCards(order.id, user, undefined, parseResult.data.rate_card_updates).catch((err) => console.error("fileRateCards", err));

    await tellLowRates(order.id, user);

    await settleOthers(order.id, user);
    await notifyNewMachineWork(order.id);

    if (hasProposedLoss) {
      await notifyApprovers({
        kinds: [...new Set(proposed.filter((i: any) => !AMOUNT_REMARKS.has(i.remarks)).map((i: any) => kindOfRemark(i.remarks)))],
        parties: [user.id],
        title: `Loss remark proposed on ${order.order_no}`,
        body: `${user.name} proposed a loss on one or more line items. Review and confirm to write it off.`,
        orderId: order.id,
        adminLink: `review/order/${order.id}`,
      });
    }
    if (proposedAmountChanges.length > 0) {
      await notifyApproversOfAdjustmentRequest(order, user, describeLineRequests(proposedAmountChanges), proposedAmountChanges.map((i: any) => i.remarks));
    }

    const { total_amount, loss_amount } = computeTotals(order.items);

    return res.status(201).json(serializeDecimals({ ...order, total_amount, loss_amount }));

  } catch (err: any) {
    if (err instanceof LeadRefused || err instanceof TicketRefused) return res.status(err.status).json({ message: err.message });
    if (err instanceof OrderBlockedError) return res.status(403).json(err.body);
    if (err instanceof BorrowConflict) return res.status(409).json({ message: err.message });
    // ORD{YY}9999 reached: say so instead of a bare server error.
    if (isOrderNumbersUsedUp(err)) return res.status(409).json({ message: err.message });
    console.error(err);
    if (err.message.includes("Item dimensions")) {
      return res.status(400).json({ message: err.message });
    }
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const updateOrder = async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    const parseResult = updateOrderSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    }
    // Header fields are accepted for backward compatibility but handled elsewhere; see
    // the guard below. This endpoint is line items only.
    const { client_name, store_name, location, po_number, items, remarks, remarks_other_text } = parseResult.data;
    const user = req.user!;
    const isAdmin = user.role === "ADMIN";

    const existingOrder = await prisma.order.findUnique({
      where: { id },
      include: { items: true, stores: { orderBy: { s_no: "asc" } } },
    });

    if (!existingOrder) return res.status(404).json({ message: "Order not found" });

    // A lump-sum order keeps its one amount-only line (D17); the admin changes its value instead.
    if (existingOrder.is_lump_sum) {
      return res.status(400).json({ message: "A lump-sum order has no stores or line items to edit. The admin can set its value." });
    }

    // Line items stay creator-restricted. Header fields do not — see updateOrderDetails.
    if (user.role === "CSM" && !isTheirs(existingOrder.created_by, user.id)) {
      return res.status(403).json({ message: "Forbidden" });
    }

    if (user.role === "CSM" && !canAddLines(existingOrder.status)) {
      return res.status(403).json({ message: "Line items can only be added until the order is closed." });
    }

    if (user.role === "CSM" && remarks !== undefined && remarks !== (existingOrder.remarks ?? null)) {
      return res.status(403).json({ message: "Only an administrator can set order remarks." });
    }

    // A CSM adds new lines straight onto their order. Changing or removing a saved line is
    // refused below: that goes to the admin as a Change Request.

    // Header fields have their own endpoints. Rejected loudly rather than ignored:
    // silently dropping a header edit is how these changes get lost.
    if (client_name !== undefined || store_name !== undefined || location !== undefined || po_number !== undefined) {
      return res.status(400).json({
        message:
          "Client, store, location and PO are no longer edited here. Use PATCH /api/orders/:id/details for the order header, or PATCH /api/orders/:orderId/stores/:storeId for a store.",
      });
    }

    // Every store this order has, so an item can be appended to the right one.
    const storeById = new Map(existingOrder.stores.map((s) => [s.id, s]));
    const defaultStoreId = existingOrder.stores[0]?.id;
    if (items && items.length > 0 && defaultStoreId === undefined) {
      return res.status(409).json({ message: "This order has no store to attach line items to." });
    }
    if (items) {
      for (const it of items as any[]) {
        if (it.store_id !== undefined && !storeById.has(it.store_id)) {
          return res.status(400).json({ message: `Store ${it.store_id} does not belong to this order.` });
        }
      }
    }

    const byPiece = await perPieceNames();
    const savedLines = new Map(existingOrder.items.map((i) => [i.id, i]));
    // Transportation is kilometres x rate, with no size and no line item to pick. One per order.
    if (items) {
      const media = await transportMedia();
      const named = (name: string) => name.trim().toLowerCase() === media.name.trim().toLowerCase();
      const has = existingOrder.items.some((i) => i.is_transport || named(i.media));
      const typed = (items as any[]).filter((it) => !(it.id && savedLines.has(it.id)) && (it.is_transport || named(it.media)));
      if (typed.length + (has ? 1 : 0) > 1) return res.status(400).json({ message: TRANSPORT_ONCE });
      for (const it of typed) {
        asTransport(it, media.name);
        const isFar = await outOfBaseCity(prisma, existingOrder.stores.map((s) => s.location), existingOrder.branch_id);
        it.store_id = existingOrder.stores.find((s) => isFar(s.location))?.id ?? it.store_id;
      }
      for (const it of items as any[]) {
        const saved = it.id ? savedLines.get(it.id) : undefined;
        if (!saved) continue;
        it.is_transport = saved.is_transport;
        if (saved.is_transport) Object.assign(it, { media: saved.media, width_inches: Number(saved.width_inches), height_inches: Number(saved.height_inches), qty: it.transport_km ?? it.qty });
      }
    }
    /** A saved line keeps the unit it was made with, unless its line item changes. */
    const perPieceOf = (it: any): boolean => {
      const saved = it.id ? savedLines.get(it.id) : undefined;
      return saved && saved.media === it.media ? saved.per_piece : !!it.is_transport || byPiece(it.media);
    };

    /** Saved lines an admin marked Reprint or Under Warranty: each makes a new line, approved at once. */
    const redoAsks: { id: number; remark: string; reason: string | null }[] = [];
    const replaced = replacedIds(existingOrder.items);
    if (items && items.length > 0) {
      const oldItemsById = new Map(existingOrder.items.map((i: any) => [i.id, i]));
      const incomingIds = new Set(items.filter((i: any) => i.id).map((i: any) => i.id));

      if (user.role === "CSM") {
        for (const oldItem of existingOrder.items) {
          // Adding a far store has just made the transportation line, which the form does not know yet. It stays.
          if (!incomingIds.has(oldItem.id) && !oldItem.is_transport) {
            return res.status(403).json({ message: NEEDS_APPROVAL_MESSAGE, needs_approval: true });
          }
        }
        for (const newItem of items) {
          if (!newItem.id) continue;
          const oldItem = oldItemsById.get(newItem.id);
          if (!oldItem) continue;
          const changed =
            newItem.media !== oldItem.media ||
            Number(newItem.width_inches) !== Number(oldItem.width_inches) ||
            Number(newItem.height_inches) !== Number(oldItem.height_inches) ||
            Number(newItem.qty) !== Number(oldItem.qty) ||
            Number(newItem.rate) !== Number(oldItem.rate) ||
            (newItem.remarks ?? null) !== (oldItem.remarks ?? null) ||
            (newItem.remarks_other_text ?? null) !== (oldItem.remarks_other_text ?? null) ||
            Number(newItem.adjustment_amount ?? 0) !== Number((oldItem as any).adjustment_amount ?? 0);
          if (changed) {
            return res.status(403).json({ message: NEEDS_APPROVAL_MESSAGE, needs_approval: true });
          }
        }
      }

      // Phase 3: no silent adjustments. An admin changing an existing item's billable
      // figures must attach a loss remark to that line explaining the change.
      if (isAdmin) {
        for (const newItem of items) {
          if (!newItem.id) continue;
          const oldItem: any = oldItemsById.get(newItem.id);
          if (!oldItem) continue;
          const remarkMoved = (newItem.remarks ?? null) !== (oldItem.remarks ?? null);
          const amountChanged =
            Number(newItem.width_inches) !== Number(oldItem.width_inches) ||
            Number(newItem.height_inches) !== Number(oldItem.height_inches) ||
            Number(newItem.qty) !== Number(oldItem.qty) ||
            Number(newItem.rate) !== Number(oldItem.rate);
          // A line made again follows the line it redoes, and is decided on its own (2026-12-29).
          if ((amountChanged || remarkMoved || newItem.media !== oldItem.media) && (redoUnbilled(oldItem) || isWarrantyRedo(oldItem) || replaced.has(oldItem.id))) {
            return res.status(409).json({ message: `Line #${oldItem.s_no} is part of a reprint or warranty work, so it cannot be edited. Approve or reject it, or change the line that is billed.` });
          }
          if (remarkMoved && !existingOrder.is_lump_sum && redoKindOf(newItem.remarks)) {
            redoAsks.push({ id: oldItem.id, remark: newItem.remarks!, reason: newItem.remarks_other_text?.trim() || null });
            Object.assign(newItem, { remarks: oldItem.remarks, remarks_other_text: oldItem.remarks_other_text, adjustment_amount: oldItem.adjustment_amount == null ? null : Number(oldItem.adjustment_amount) });
            if (amountChanged) return res.status(400).json({ message: `Change line #${oldItem.s_no}'s size, qty or rate first, then ask for the ${remarkName(redoAsks.at(-1)!.remark)}.` });
            continue;
          }
          if (amountChanged && !newItem.remarks) {
            return res.status(400).json({
              message: `A remark is required to adjust the amount on item #${oldItem.s_no}. Select Revised and give the reason.`,
            });
          }
        }
      }

      // Revised only on a saved line, and only by an admin; Less Amount never above its line.
      for (const newItem of items as any[]) {
        const isNew = !(newItem.id && oldItemsById.has(newItem.id));
        // Extra / Less Amount change the whole order now, never one line. A line that already
        // carries one keeps it as it is.
        if (AMOUNT_REMARKS.has(newItem.remarks) && (isNew || (oldItemsById.get(newItem.id) as any)?.remarks !== newItem.remarks)) {
          return res.status(400).json({ message: WHOLE_ORDER_AMOUNT_MESSAGE });
        }
        // A line an admin revised earlier comes back as it was saved when a CSM adds lines beside it.
        if (newItem.remarks === "Revised" && !isAdmin && (isNew || (oldItemsById.get(newItem.id) as any)?.remarks !== "Revised")) {
          return res.status(403).json({ message: "Only an administrator can revise a line." });
        }
        const noSize = sizeProblem({ media: newItem.media, width: newItem.width_inches, height: newItem.height_inches }, perPieceOf(newItem));
        if (noSize) return res.status(400).json({ message: noSize });
        const lineAmount = lineMoney({ width: newItem.width_inches, height: newItem.height_inches, qty: newItem.qty, rate: newItem.rate, per_piece: perPieceOf(newItem) }).amount;
        const problem = lineRemarkProblem(newItem, lineAmount, isNew) ?? (isNew && !isAdmin ? missingReason(newItem) : null);
        if (problem) return res.status(400).json({ message: problem });
      }
    }

    // A new line, or a changed media, must name an active Media in Master Library. A saved line
    // keeps its media as it is, even if the admin has archived it since.
    if (items) {
      const savedMedia = new Map(existingOrder.items.map((i) => [i.id, i.media]));
      const fresh = (items as any[]).filter((it) => !(it.id && savedMedia.get(it.id) === it.media));
      const names = await checkMasterNames(prisma, fresh.map((it) => ({ kind: "MEDIA" as const, name: it.media })));
      if (names.missing.length) return res.status(400).json(missingNamesBody(names.missing));
      for (const it of fresh) it.media = names.spell("MEDIA", it.media);
      const outward = await outwardProblem(user.role, fresh.map((it) => it.media));
      if (outward) return res.status(400).json({ message: outward });
    }

    const linePo = await takesLinePo(existingOrder.client_name);
    const lowReason = parseResult.data.low_rate_reason;
    const lowRate = await lowRateCheck(user, existingOrder.client_name, existingOrder.date, lowReason);
    const whyLow = lowRateReasonBody(lowRate, ((items ?? []) as any[]).filter((it) => !existingOrder.items.some((i) => i.id === it.id)), lowReason);
    if (whyLow) return res.status(400).json(whyLow);
    const changes: any[] = [];
    const logChange = (field: string, oldVal: string, newVal: string) => {
      if (oldVal !== newVal) {
        changes.push({ field, oldValue: oldVal, newValue: newVal });
      }
    };

    if (items) {
      const oldItems = existingOrder.items;
      items.forEach((newItem: any) => {
        const oldItem = newItem.id ? oldItems.find((i: any) => i.id === newItem.id) : undefined;
        if (!oldItem) {
          logChange(`Item (new)`, "—", `${newItem.media}`);
          return;
        }
        const fields: [string, string, string, string][] = [
          ["Media", "media", String(oldItem.media), String(newItem.media)],
          ["Width (in)", "width_inches", Number(oldItem.width_inches).toFixed(2), Number(newItem.width_inches).toFixed(2)],
          ["Height (in)", "height_inches", Number(oldItem.height_inches).toFixed(2), Number(newItem.height_inches).toFixed(2)],
          ["Qty", "qty", Number(oldItem.qty).toFixed(2), Number(newItem.qty).toFixed(2)],
          ["Rate", "rate", Number(oldItem.rate).toFixed(2), Number(newItem.rate).toFixed(2)],
        ];
        if (linePo && newItem.po_number !== undefined) fields.push(["PO Number", "po_number", oldItem.po_number || "", newItem.po_number || ""]);
        fields.forEach(([label, , oldVal, newVal]) => {
          if (oldVal !== newVal) {
            logChange(`Item ${oldItem.s_no} – ${label}`, oldVal, newVal);
          }
        });
      });
    }

    const proposedLosses: string[] = [];
    const proposedAmountChanges: any[] = [];
    const waitingBefore = items ? await waitingLines(id) : undefined;
    const updatedOrder = await prisma.$transaction(async (tx) => {
      await lockFinance(tx, id);
      // The order may have been paid or closed since it was read above.
      if (!isAdmin && !canAddLines((await tx.order.findUniqueOrThrow({ where: { id }, select: { status: true } })).status)) {
        throw new FinanceConflict("This order was just closed. Reload and try again.");
      }
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;

      // Order-level remarks are the only header field still settled here; client, store,
      // location and PO have their own endpoints.
      if (remarks !== undefined || remarks_other_text !== undefined) {
        await tx.order.update({
          where: { id },
          data: {
            remarks: remarks !== undefined ? remarks : undefined,
            remarks_other_text: remarks_other_text !== undefined ? remarks_other_text : undefined,
          },
        });
      }

      if (items && items.length > 0) {
        const oldItemsById = new Map(existingOrder.items.map((i: any) => [i.id, i]));
        // s_no is 1-based within each store, so numbering continues per store, not per order.
        const nextSNoByStore = new Map<number, number>();
        for (const s of existingOrder.stores) {
          const own = existingOrder.items.filter((i: any) => i.order_store_id === s.id);
          nextSNoByStore.set(s.id, own.length > 0 ? Math.max(...own.map((i: any) => i.s_no)) + 1 : 1);
        }

        for (const newItem of items) {
          const w = Number(newItem.width_inches);
          const h = Number(newItem.height_inches);
          const q = Number(newItem.qty);
          const r = Number(newItem.rate);
          const per_piece = perPieceOf(newItem);
          const { total_sft, amount } = lineMoney({ width: w, height: h, qty: q, rate: r, per_piece });

          if (newItem.id && oldItemsById.has(newItem.id)) {
            const oldItem = oldItemsById.get(newItem.id)!;
            const remarkChanged =
              (newItem.remarks ?? null) !== (oldItem?.remarks ?? null) ||
              Number(newItem.adjustment_amount ?? 0) !== Number(oldItem?.adjustment_amount ?? 0);
            // Only admins can reach here with a changed remark (employees are blocked by the
            // append-only check above). An admin changing a remark sets AND confirms it.
            const adminRemarkUpdate = isAdmin && remarkChanged
              ? {
                  remarks_set_at: newItem.remarks ? new Date() : null,
                  remarks_set_by: newItem.remarks ? user.id : null,
                  remarks_confirmed: newItem.remarks ? true : false,
                  remarks_confirmed_at: newItem.remarks ? new Date() : null,
                  remarks_confirmed_by: newItem.remarks ? user.id : null,
                }
              : {};
            // An admin who sets another rate on a line has decided its low rate by that.
            const rateDecided = isAdmin && oldItem.low_rate_state === "PENDING" && Number(oldItem.rate) !== r
              ? { low_rate_state: "CHANGED" as const, low_rate_decided_by: user.id, low_rate_decided_at: new Date() }
              : {};
            await tx.orderItem.update({
              where: { id: newItem.id },
              data: {
                per_piece, ...rateDecided,
                media: newItem.media, width_inches: w, height_inches: h,
                // Left out: the line keeps its PO.
                po_number: linePo && newItem.po_number !== undefined ? newItem.po_number || null : undefined,
                qty: q, total_sft, rate: r, amount,
                ...(oldItem.is_transport ? { transport_km: q } : {}),
                ...remarkColumns(newItem),
                // Revised keeps what the line came to before its first correction.
                original_amount: newItem.remarks === "Revised" ? (oldItem.original_amount ?? oldItem.amount) : null,
                ...adminRemarkUpdate,
              },
            });
            // A cost typed for this line was for the old line item.
            if (oldItem.media !== newItem.media) await tx.orderItemCost.deleteMany({ where: { order_item_id: newItem.id } });
          } else {
            const targetStoreId = newItem.store_id ?? defaultStoreId!;
            const sNo = nextSNoByStore.get(targetStoreId) ?? 1;
            nextSNoByStore.set(targetStoreId, sNo + 1);
            await tx.orderItem.create({
              data: {
                order_id: id, order_store_id: targetStoreId, s_no: sNo, media: newItem.media,
                po_number: linePo ? newItem.po_number || null : null,
                width_inches: w, height_inches: h, qty: q, per_piece,
                ...(newItem.is_transport ? { is_transport: true, transport_km: q } : lowRate(newItem.media, r)),
                total_sft, rate: r, amount,
                // Line remarks: employees propose (unconfirmed, billed at the plain amount); admins auto-confirm.
                ...remarkColumns(newItem),
                remarks_set_at: newItem.remarks ? new Date() : null,
                remarks_set_by: newItem.remarks ? user.id : null,
                remarks_confirmed: newItem.remarks ? isAdmin : false,
                remarks_confirmed_at: newItem.remarks && isAdmin ? new Date() : null,
                remarks_confirmed_by: newItem.remarks && isAdmin ? user.id : null,
              },
            });
            if (newItem.remarks && !isAdmin) {
              if (AMOUNT_REMARKS.has(newItem.remarks)) proposedAmountChanges.push(newItem);
              else proposedLosses.push(newItem.remarks);
            }
          }
        }
      }

      if (changes.length > 0 && user.role === "CSM") {
        await tx.orderChangeLog.createMany({
          data: changes.map((c) => ({
            order_id: id,
            changed_by: user.id,
            field_changed: c.field,
            old_value: String(c.oldValue),
            new_value: String(c.newValue),
          })),
        });
      }

      if (items?.some((i) => i.is_transport)) await clearTransportMachine(tx, id);
      for (const ask of redoAsks) {
        const made = await askRedo(tx, ask.id, redoKindOf(ask.remark)!, ask.reason, user.id);
        await approveRedo(tx, made.id, user.id);
      }

      if (items && existingOrder.status !== "Completed") {
        const known = new Set(existingOrder.items.map((i) => i.id));
        const grown = (items as any[]).filter((it) => !(it.id && known.has(it.id)) && !it.is_transport).map((it) => it.store_id ?? defaultStoreId!);
        if (grown.length > 0) await reopenForNewLines(tx, [...new Set<number>(grown)]);
      }
      await stampBillingComplete(tx, id);

      // Line-item changes move the billable total, which can flip an order between
      // BillingCompleted and Pending.
      await recomputeOrderStatus(tx, id);
      return tx.order.findUnique({ where: { id }, include: { items: true, adjustments: { where: { status: "Approved" } } } });
    });

    if (changes.length > 0 && user.role === "CSM") {
      await sendOrderEditEmail(existingOrder.order_no, user.name, changes);
    }

    // New lines: the typed rates stand; the rate card learns new ones and files changes.
    const before = new Set(existingOrder.items.map((i) => i.id));
    const added = (updatedOrder?.items ?? []).filter((i) => !before.has(i.id) && !i.redo_of_id && !i.is_transport).map((i) => i.id);
    if (added.length > 0) await fileRateCards(id, user, added, parseResult.data.rate_card_updates).catch((err) => console.error("fileRateCards", err));

    if (added.length > 0) await tellLowRates(id, user, added);

    // New lines, and lines whose media moved them to another machine.
    if (items) await notifyNewMachineWork(id, waitingBefore);

    if (proposedLosses.length > 0) {
      await notifyApprovers({
        kinds: [...new Set(proposedLosses.map(kindOfRemark))],
        parties: [user.id],
        title: `Loss remark proposed on ${existingOrder.order_no}`,
        body: `${user.name} proposed a loss on a line item. Review and confirm to write it off.`,
        orderId: id,
        adminLink: `review/order/${id}`,
      });
    }
    if (proposedAmountChanges.length > 0) {
      await notifyApproversOfAdjustmentRequest(existingOrder, user, describeLineRequests(proposedAmountChanges), proposedAmountChanges.map((i: any) => i.remarks));
    }

    const { total_amount, loss_amount, adjustment_amount } = computeTotals(updatedOrder?.items, updatedOrder?.adjustments);
    return res.status(200).json(serializeDecimals({ ...updatedOrder, total_amount, loss_amount, adjustment_amount }));
  } catch (err) {
    if (err instanceof RedoRefused) return res.status(err.status).json({ message: err.message });
    if (err instanceof FinanceConflict) return res.status(409).json({ message: err.message });
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// ---------------------------------------------------------------------------------------
// Header edits.
//
// Deliberately separate from updateOrder: line items are append-only and freeze once
// the order closes, but a store name may need correcting and a PO usually only arrives
// *after* the invoice is raised. One gate cannot serve both.
// ---------------------------------------------------------------------------------------

/** Shared by every header edit: persist the change log and notify, exactly as updateOrder does. */
const recordHeaderChanges = async (
  tx: any,
  orderId: number,
  user: { id: number; role: string; name: string },
  changes: { field: string; oldValue: string; newValue: string }[]
) => {
  if (changes.length === 0 || user.role !== "CSM") return;
  await tx.orderChangeLog.createMany({
    data: changes.map((c) => ({
      order_id: orderId,
      changed_by: user.id,
      field_changed: c.field,
      old_value: c.oldValue,
      new_value: c.newValue,
    })),
  });
};

const collectChanges = () => {
  const changes: { field: string; oldValue: string; newValue: string }[] = [];
  return {
    changes,
    log: (field: string, oldVal: string, newVal: string) => {
      if (oldVal !== newVal) changes.push({ field, oldValue: oldVal, newValue: newVal });
    },
  };
};

/** PATCH /api/orders/:id/details — client name, job PO and order remarks. No line items. */
export const updateOrderDetails = async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    const parseResult = updateOrderDetailsSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    }
    const { client_name, po_number, remarks, remarks_other_text, order_remark, cash_customer } = parseResult.data;
    const user = req.user!;
    const isAdmin = user.role === "ADMIN";

    const order = await prisma.order.findUnique({ where: { id }, include: { cashCustomer: true } });
    if (!order) return res.status(404).json({ message: "Order not found" });

    if (!isAdmin && !isTheirs(order.created_by, user.id) && (cash_customer !== undefined || (client_name !== undefined && client_name !== order.client_name) || (order_remark !== undefined && order_remark !== order.order_remark) || remarks !== undefined || remarks_other_text !== undefined))
      return res.status(403).json({message:"Only store, location and PO assistance is permitted."});
    // No creator check: any active CSM may correct a header field. If the CSM who raised
    // the order is on leave, the PO still has to get in.
    if (!isAdmin && !isHeaderEditable(order.status)) {
      return res.status(403).json({ message: "This order is settled. Ask an administrator to change it." });
    }

    if (!isAdmin && client_name !== undefined && client_name !== order.client_name && (await prisma.orderItem.count({ where: { order_id: id } })) > 0) {
      return res.status(403).json({ message: NEEDS_APPROVAL_MESSAGE, needs_approval: true });
    }
    if (!isAdmin && client_name !== undefined && client_name !== order.client_name && isBillingStarted(order.status)) {
      return res.status(403).json({
        message: "The invoice has already been raised against this client. Ask an administrator to change it.",
      });
    }

    if (!isAdmin && remarks !== undefined && remarks !== (order.remarks ?? null)) {
      return res.status(403).json({ message: "Only an administrator can set order remarks." });
    }

    // A changed client must be one in Master Library, saved in its spelling. An archived one
    // becomes active again.
    let clientName = client_name;
    if (client_name !== undefined && client_name !== order.client_name) {
      const names = await checkMasterNames(prisma, [{ kind: "CLIENT", name: client_name }]);
      if (names.missing.length) return res.status(400).json(missingNamesBody(names.missing));
      clientName = names.spell("CLIENT", client_name);
      // Moving an order to another client: only to one this CSM may open orders for (D8).
      if (user.role === "CSM") {
        const notTheirs = await csmMayOpen(prisma, clientName, user.id);
        if (notTheirs) return res.status(403).json({ message: notTheirs });
      }
    }

    // Who a cash customer's order is for. It goes when the order moves to a client of its own.
    const shared = isSharedCash(clientName ?? order.client_name);
    if (shared && !isSharedCash(order.client_name) && !cash_customer) return res.status(400).json({ message: CASH_DETAILS_MESSAGE });

    const { changes, log } = collectChanges();
    if (clientName !== undefined) log("Client Name", order.client_name, clientName);
    if (shared && cash_customer) {
      const was = order.cashCustomer;
      if (was && was.name === cash_customer.name && was.area === cash_customer.area && was.phone !== cash_customer.phone && was.phone.slice(-4) === cash_customer.phone.slice(-4))
        log("Cash Customer Phone", "Old number", "New number");
      log("Cash Customer", maskedCustomer(was), maskedCustomer(cash_customer));
    }
    // undefined leaves the PO alone; an explicit null clears it.
    if (po_number !== undefined) log("PO Number", order.po_number || "", po_number || "");
    if (order_remark !== undefined) log("Order Remark", order.order_remark || "", order_remark || "");

    const movedTo = clientName !== undefined && clientName !== order.client_name ? clientName : null;
    let wasArchived = false;
    const updated = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      const o = await tx.order.update({
        where: { id },
        data: {
          client_name: clientName,
          client_id: clientName !== undefined && clientName !== order.client_name ? await uniqueClientId(tx, clientName) : undefined,
          po_number: po_number !== undefined ? po_number : undefined,
          remarks: remarks !== undefined ? remarks : undefined,
          remarks_other_text: remarks_other_text !== undefined ? remarks_other_text : undefined,
          order_remark: order_remark !== undefined ? order_remark || null : undefined,
        },
      });
      if (shared && cash_customer) await tx.orderCashCustomer.upsert({ where: { order_id: id }, create: { order_id: id, ...cash_customer }, update: cash_customer });
      else if (!shared && order.cashCustomer) await tx.orderCashCustomer.delete({ where: { order_id: id } });
      if (movedTo) wasArchived = await reactivateClient(tx, movedTo, order.order_no, user);
      await recordHeaderChanges(tx, id, user, changes);
      return o;
    });

    if (movedTo) await tellClientOfOrder(id);
    if (shared && cash_customer && order.cashCustomer?.phone !== cash_customer.phone) await tellAdminsNewCashCustomer(id, user.name);
    if (movedTo && wasArchived) await tellAdminsReactivated(movedTo, order.order_no, user.name);
    if (changes.length > 0 && user.role === "CSM") {
      await sendOrderEditEmail(order.order_no, user.name, changes as FieldChange[]);
    }

    const seesMoney = isAdmin || user.id === order.created_by || (await delegated(prisma, updated.client_id, user.id, "backup_finance"));
    return res.status(200).json(serializeDecimals(seesMoney ? updated : withoutMoney(updated)));
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * Whether an existing store is the same store as the given name and location. A chain
 * repeats a name across places, so only the pair identifies a store within an order.
 */
const sameStore = (s: { store_name: string; location: string }, name: string, location: string) =>
  s.store_name.trim().toLowerCase() === name.trim().toLowerCase() &&
  s.location.trim().toLowerCase() === location.trim().toLowerCase();

/** PATCH /api/orders/:orderId/stores/:storeId — one store's name, location and PO. */
export const updateStore = async (req: Request, res: Response) => {
  try {
    const orderId = parseInt(req.params.orderId as string, 10);
    const storeId = parseInt(req.params.storeId as string, 10);
    const parseResult = updateStoreSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    }
    const { store_name, po_number } = parseResult.data;
    let { location } = parseResult.data;
    const user = req.user!;
    const isAdmin = user.role === "ADMIN";

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { stores: { orderBy: { s_no: "asc" } } },
    });
    if (!order) return res.status(404).json({ message: "Order not found" });

    const store = order.stores.find((s) => s.id === storeId);
    if (!store) return res.status(404).json({ message: "Store not found on this order" });

    if (!isAdmin && !isHeaderEditable(order.status)) {
      return res.status(403).json({ message: "This order is settled. Ask an administrator to change it." });
    }

    // Once a store is on an invoice, its identity is what accounts billed against.
    const identityChange =
      (store_name !== undefined && store_name !== store.store_name) ||
      (location !== undefined && location !== store.location);
    if (!isAdmin && identityChange && store.invoice_id !== null) {
      return res.status(403).json({
        message: "This store has already been invoiced. Ask an administrator to change its name or location.",
      });
    }
    // A store's name or location is an essential change once the order has lines.
    if (!isAdmin && identityChange && (await prisma.orderItem.count({ where: { order_id: orderId } })) > 0) {
      return res.status(403).json({ message: NEEDS_APPROVAL_MESSAGE, needs_approval: true });
    }

    // A changed location must be an active one in Master Library, saved in its spelling; the
    // location already on the store may stay even if archived since.
    if (location !== undefined && location !== store.location) {
      const names = await checkMasterNames(prisma, [{ kind: "LOCATION", name: location }]);
      if (names.missing.length) return res.status(400).json(missingNamesBody(names.missing));
      location = names.spell("LOCATION", location);
    }

    // A store is identified by name and location together, so the clash test has to see
    // both — renaming to a sibling's name is fine as long as they are in different places.
    if (store_name !== undefined || location !== undefined) {
      const nextName = store_name !== undefined ? store_name : store.store_name;
      const nextLocation = location !== undefined ? location : store.location;
      const clash = order.stores.some(
        (s) => s.id !== storeId && sameStore(s, nextName, nextLocation)
      );
      if (clash) return res.status(409).json({ message: "Another store in this order is already at that name and location." });
    }

    const { changes, log } = collectChanges();
    const label = `S${String(store.s_no).padStart(2, "0")}`;
    if (store_name !== undefined) log(`${label} Store Name`, store.store_name, store_name);
    if (location !== undefined) log(`${label} Location`, store.location, location);
    if (po_number !== undefined) log(`${label} PO Number`, store.po_number || "", po_number || "");

    const updated = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      const s = await tx.orderStore.update({
        where: { id: storeId },
        data: {
          store_name: store_name !== undefined ? store_name : undefined,
          location: location !== undefined ? location : undefined,
          po_number: po_number !== undefined ? po_number : undefined,
        },
      });
      await recordHeaderChanges(tx, orderId, user, changes);
      // A store moved Out of Base City asks for transportation (owner, 2026-12-29).
      if (location !== undefined && location !== store.location && order.status !== "Completed") {
        await keepTransport(tx, orderId, parseResult.data.transport);
        await recomputeOrderStatus(tx, orderId);
      }
      return s;
    });

    if (changes.length > 0 && user.role === "CSM") {
      await sendOrderEditEmail(order.order_no, user.name, changes as FieldChange[]);
    }

    return res.status(200).json(serializeDecimals(updated));
  } catch (err) {
    if (err instanceof TransportNeeded) return res.status(400).json(transportNeededBody());
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * PATCH /api/orders/:orderId/items/po {items: [{id, po_number}]} — the POs of saved lines, for a
 * client that takes them. Like a store's PO: any CSM may enter it, until the order is settled.
 */
export const updateLinePos = async (req: Request, res: Response) => {
  try {
    const orderId = parseInt(req.params.orderId as string, 10);
    const parseResult = linePosSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    }
    const user = req.user!;
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        order_no: true, client_name: true, status: true,
        items: { select: { id: true, s_no: true, po_number: true, orderStore: { select: { s_no: true } } } },
      },
    });
    if (!order) return res.status(404).json({ message: "Order not found" });
    if (user.role !== "ADMIN" && !isHeaderEditable(order.status)) {
      return res.status(403).json({ message: "This order is settled. Ask an administrator to change it." });
    }
    const lines = new Map(order.items.map((i) => [i.id, i]));
    const asked = new Map(parseResult.data.items.map((i) => [i.id, i.po_number || null]));
    if ([...asked.keys()].some((id) => !lines.has(id))) {
      return res.status(404).json({ message: "A line was not found on this order. Reload and try again." });
    }
    // One saved before the client was unticked can still be cleared.
    if ([...asked.values()].some((po) => po) && !(await takesLinePo(order.client_name))) {
      return res.status(400).json({ message: "This client does not use a PO on each line item. An admin can turn it on in the Master Library." });
    }

    const { changes, log } = collectChanges();
    const changed = [...asked].filter(([id, po]) => (lines.get(id)!.po_number || null) !== po);
    for (const [id, po] of changed) {
      const line = lines.get(id)!;
      log(`S${String(line.orderStore.s_no).padStart(2, "0")} Line ${line.s_no} PO Number`, line.po_number || "", po || "");
    }
    if (changed.length > 0) {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
        for (const [id, po_number] of changed) await tx.orderItem.update({ where: { id }, data: { po_number } });
        await recordHeaderChanges(tx, orderId, user, changes);
      }, { timeout: 60_000, maxWait: 10_000 });
      if (user.role === "CSM") await sendOrderEditEmail(order.order_no, user.name, changes as FieldChange[]);
    }
    return res.status(200).json({ updated: changed.length });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** Why a line on a direct-install store cannot go to an operator. */
const directInstallMessage = (storeName: string) =>
  `${storeName} is marked direct install, so its lines are not printed. Take the tick off on the order first.`;

/**
 * PUT /api/orders/:orderId/stores/:storeId/printing — mark a store direct install (its lines
 * are fitted with no printing) or take the mark off (owner, 2026-12-13). The order's CSM, the
 * Production Manager or an admin may. A marked store can take a field team before production
 * and its lines stay out of the printing queue, so lines already with operators must be taken
 * back first.
 */
export const setStorePrinting = async (req: Request, res: Response) => {
  try {
    const orderId = parseInt(req.params.orderId as string, 10);
    const storeId = parseInt(req.params.storeId as string, 10);
    const parseResult = storePrintingSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    }
    const { no_printing } = parseResult.data;
    const user = req.user!;

    const order = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true, status: true, created_by: true } });
    if (!order) return res.status(404).json({ message: "Order not found" });
    if (user.role === "CSM" && !isTheirs(order.created_by, user.id)) {
      return res.status(403).json({ message: "Only the order's CSM can change this." });
    }
    if (order.status !== "Active") return res.status(400).json({ message: "Only an active order can change this." });

    const store = await prisma.orderStore.findFirst({
      where: { id: storeId, order_id: orderId },
      select: {
        id: true,
        s_no: true,
        no_printing: true,
        installed_at: true,
        items: { select: { assignments: { select: { id: true }, take: 1 } } },
      },
    });
    if (!store) return res.status(404).json({ message: "Store not found on this order" });
    if (store.installed_at) return res.status(400).json({ message: "This store is already installed." });
    if (no_printing && store.items.some((i) => i.assignments.length > 0)) {
      return res.status(409).json({
        message: "Some lines on this store are already with operators. Take them back on the Assign Work page first.",
      });
    }

    const { changes, log } = collectChanges();
    const word = (v: boolean) => (v ? "Not needed" : "Needed");
    log(`S${String(store.s_no).padStart(2, "0")} Printing`, word(store.no_printing), word(no_printing));

    const waitingBefore = await waitingLines(orderId);
    const updated = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      const s = await tx.orderStore.update({ where: { id: storeId }, data: { no_printing } });
      await recordHeaderChanges(tx, orderId, user, changes);
      return s;
    });
    // A store that needs printing after all puts its lines in the machine queues.
    await notifyNewMachineWork(orderId, waitingBefore);
    return res.status(200).json(serializeDecimals(updated));
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** POST /api/orders/:id/stores — add another store to an existing order. */
export const addStore = async (req: Request, res: Response) => {
  try {
    const orderId = parseInt(req.params.id as string, 10);
    const parseResult = addStoreSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    }
    const { store_name, po_number } = parseResult.data;
    let { location } = parseResult.data;
    const user = req.user!;
    const isAdmin = user.role === "ADMIN";

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { stores: true },
    });
    if (!order) return res.status(404).json({ message: "Order not found" });

    // A new store means new line items, so this follows the line-item rule, not the header one.
    if (!isAdmin && !canAddLines(order.status)) {
      return res.status(403).json({ message: "Stores can only be added until the order is closed." });
    }
    // A new store with its new lines needs no approval, but only the order's CSM adds one.
    if (user.role === "CSM" && !isTheirs(order.created_by, user.id)) {
      return res.status(403).json({ message: "Only the order's CSM can add stores to it." });
    }
    if (order.stores.length >= 250) {
      return res.status(409).json({ message: "An order can hold at most 250 stores." });
    }
    // Only the admin adds locations, in Master Library; the store takes its spelling.
    const names = await checkMasterNames(prisma, [{ kind: "LOCATION", name: location }]);
    if (names.missing.length) return res.status(400).json(missingNamesBody(names.missing));
    location = names.spell("LOCATION", location);
    if (order.stores.some((s) => sameStore(s, store_name, location))) {
      return res.status(409).json({ message: "This order already has that store at that location." });
    }

    const created = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      const maxSNo = order.stores.reduce((m, s) => Math.max(m, s.s_no), 0);
      const s = await tx.orderStore.create({
        data: { order_id: orderId, s_no: maxSNo + 1, store_name, location, po_number: po_number ?? null, no_printing: parseResult.data.no_printing ?? false },
      });
      await recordHeaderChanges(tx, orderId, user, [
        { field: `S${String(s.s_no).padStart(2, "0")} Store (added)`, oldValue: "—", newValue: `${store_name}, ${location}` },
      ]);
      if (order.status !== "Completed") await keepTransport(tx, orderId, parseResult.data.transport);
      // A new, uninstalled store reopens an order that had finished installing.
      await recomputeOrderStatus(tx, orderId);
      return s;
    });

    return res.status(201).json(serializeDecimals(created));
  } catch (err) {
    if (err instanceof TransportNeeded) return res.status(400).json(transportNeededBody());
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** DELETE /api/orders/:orderId/stores/:storeId — only while empty and unbilled. */
export const deleteStore = async (req: Request, res: Response) => {
  try {
    const orderId = parseInt(req.params.orderId as string, 10);
    const storeId = parseInt(req.params.storeId as string, 10);
    const user = req.user!;
    const isAdmin = user.role === "ADMIN";

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { stores: { include: { _count: { select: { items: { where: { is_transport: false } } } } }, orderBy: { s_no: "asc" } } },
    });
    if (!order) return res.status(404).json({ message: "Order not found" });

    const store = order.stores.find((s) => s.id === storeId);
    if (!store) return res.status(404).json({ message: "Store not found on this order" });

    if (!isAdmin && !isCsmEditable(order.status)) {
      return res.status(403).json({ message: "Stores can only be removed before billing starts." });
    }
    if (store.invoice_id !== null) {
      return res.status(409).json({ message: "This store has been invoiced and cannot be removed." });
    }
    if (store._count.items > 0) {
      return res.status(409).json({ message: "Remove this store's line items before removing the store." });
    }
    if (order.stores.length === 1) {
      return res.status(409).json({ message: "An order must keep at least one store." });
    }

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      await moveTransportOff(tx, orderId, storeId);
      await tx.orderStore.delete({ where: { id: storeId } });
      await recordHeaderChanges(tx, orderId, user, [
        {
          field: `S${String(store.s_no).padStart(2, "0")} Store (removed)`,
          oldValue: `${store.store_name}, ${store.location}`,
          newValue: "—",
        },
      ]);
      // Removing the last uninstalled store can complete the order's installation.
      await recomputeOrderStatus(tx, orderId);
    });

    return res.status(200).json({ message: "Store removed" });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * DELETE /api/orders/:id/transport — the transportation line of an order whose stores are all in the
 * Base City (owner, 2026-12-29). The order's CSM may until billing starts, or an admin.
 */
export const removeTransport = async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    const user = req.user!;
    const order = await prisma.order.findUnique({
      where: { id },
      select: { status: true, created_by: true, branch_id: true, stores: { select: { location: true, invoice_id: true, items: { where: { is_transport: true }, select: { id: true, s_no: true, qty: true, amount: true } } } }, _count: { select: { invoices: true } } },
    });
    if (!order) return res.status(404).json({ message: "Order not found" });
    if (user.role !== "ADMIN" && !isTheirs(order.created_by, user.id)) return res.status(403).json({ message: "Only the order's CSM can remove its transportation." });
    if (order.status === "Completed") return res.status(400).json({ message: "This order is closed." });
    if (user.role !== "ADMIN" && !isCsmEditable(order.status)) return res.status(403).json({ message: "Transportation can only be removed before billing starts." });
    const line = order.stores.flatMap((s) => s.items)[0];
    if (!line) return res.status(404).json({ message: "This order has no transportation line." });
    if (order._count.invoices > 0) return res.status(409).json({ message: "This order has a bill, so its transportation stays." });
    if (await wantsTransport(prisma, order.stores.map((s) => s.location), order.branch_id)) {
      return res.status(409).json({ message: "A store of this order is Out of Base City, so transportation is needed." });
    }
    await prisma.$transaction(async (tx) => {
      await lockFinance(tx, id);
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      await tx.orderItem.delete({ where: { id: line.id } });
      await tx.orderChangeLog.create({ data: { order_id: id, changed_by: user.id, field_changed: "Transportation removed", old_value: `${Number(line.qty)} km, ${inr2(Number(line.amount))}`, new_value: "—" } });
      await recomputeOrderStatus(tx, id);
    });
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * Why an order may not be deleted, or null when it is untouched. Only an order nobody has
 * billed, installed, staffed or claimed money against can go; anything further along is
 * closed instead, so billed revenue is never erased (GAP-F01). Checked here, inside the
 * transaction, rather than inferred from foreign-key errors.
 */
async function deleteBlocker(tx: any, id: number): Promise<string | null> {
  const order = await tx.order.findUnique({
    where: { id },
    select: {
      _count: { select: { invoices: true, workJobs: true, paymentRequests: true, purchases: true, stockMoves: true, pettyEntries: true, paymentClaims: { where: { status: { in: ["PENDING", "APPROVED"] } } } } },
      stores: { where: { installed_at: { not: null } }, select: { id: true }, take: 1 },
    },
  });
  if (!order) return "Order not found";
  if (order._count.invoices) return "This order has invoices. Close it instead of deleting it.";
  if (order.stores.length) return "This order has installed stores. Close it instead of deleting it.";
  // Jobs keep their order whatever their status, cancelled ones included.
  if (order._count.workJobs) return "This order has field jobs, which keep their order even when cancelled. Close it instead.";
  // They hold the photo of money a client paid, and would go with the order.
  if (order._count.paymentClaims) return "This order has client payments sent by the CSM. Close it instead of deleting it.";
  if (order._count.paymentRequests) return "This order has payment requests. Close it instead of deleting it.";
  if (order._count.purchases || order._count.stockMoves || order._count.pettyEntries) return "Money was spent or material was given out for this order. Close it instead of deleting it.";
  return null;
}

export const deleteOrder = async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid order id" });
    const blocked = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${req.user!.id.toString()}, true)`;
      // Lock the row so nothing is billed or staffed between the check and the delete.
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${id} FOR UPDATE`;
      const reason = await deleteBlocker(tx, id);
      if (reason) return reason;
      await tx.order.delete({ where: { id } });
      return null;
    });
    if (blocked === "Order not found") return res.status(404).json({ message: blocked });
    if (blocked) return res.status(409).json({ message: blocked });
    return res.status(200).json(serializeDecimals({ message: "Order deleted" }));
  } catch (err: any) {
    // Corrections to an order are kept in its change log, and that history holds the order
    // (OrderChangeLog has no cascade).
    if (String(err?.message ?? "").includes("OrderChangeLog_order_id_fkey")) {
      return res.status(409).json({ message: "This order has a history of corrections. Close it instead of deleting it." });
    }
    console.error("deleteOrder failed:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// ---------------------------------------------------------------------------------------
// Invoicing.
//
// An invoice covers a named set of stores, and its expected value is the billable total of
// *those* stores — not of the whole order. That is what makes several invoices against one
// order reconcilable rather than merely possible.
// ---------------------------------------------------------------------------------------

/**
 * Is this store ready to bill? Only an installed store bills (owner, 2026-12-20): every line on
 * it installed, anything printed finished first. A store with nothing to print is no exception.
 */
const storeBillingBlocker = (store: any): string | null => {
  // Installed work is finished, whatever its production record says (owner, 2026-12-25).
  if (store.installed_at != null) return null;
  const pending = store.items.filter((i: any) => i.assignments.length > 0 && !i.production_completed && !i.installed_at);
  if (pending.length > 0) {
    return `Cannot bill ${store.store_name} — ${pending.length} assigned item(s) are still pending production completion.`;
  }
  return `Cannot bill ${store.store_name} — it is not marked installed yet.`;
};

const invoiceCreatedNotices = async (
  order: any,
  invoice: { invoice_no: string; bill_amount: number; tax_amount: number },
  value: number,
  leftToBill: number,
  isMatch: boolean,
  user: { name: string }
) => {
  const withTax = invoice.tax_amount ? ` + ₹${invoice.tax_amount} tax = ₹${billTotal(invoice)}` : "";
  if (!order.created_by) return;
  await notifyUser(
    order.created_by,
    `Invoice ${invoice.invoice_no} raised on ${order.order_no}`,
    isMatch
      ? `Bills now cover the order's ₹${value} in full — awaiting payment${withTax ? `. This bill: ₹${invoice.bill_amount}${withTax}` : ""}`
      : `Billed ₹${invoice.bill_amount}${withTax}; ₹${leftToBill} of the order's ₹${value} is still to bill`,
    isMatch ? "success" : "warning",
    order.id
  );
  await queueWhatsAppAfter(
    "ORDER_UPDATE",
    [order.created_by],
    [order.order_no, order.client_name, `invoice ${invoice.invoice_no} raised for ₹${billTotal(invoice)}`],
    { type: "order", id: order.id },
  );
};

/**
 * POST /api/orders/:id/invoices — raise a bill on the order. It may name the stores it covers
 * or none; all bills together may not pass the order's billable value (D13, 2026-12-11).
 */
export const createInvoice = async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    const parseResult = invoiceSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    }
    const invoice = await raiseBill(id, parseResult.data, req.user!, async (tx, invoiceId) => {
      // A bill the accountant enters answers the request that was out for it.
      await tx.billRequest.updateMany({
        where: { order_id: id, status: { in: ["REQUESTED", "RETURNED", "SUBMITTED"] } },
        data: { status: "CONFIRMED", decided_by: req.user!.id, decided_at: new Date(), invoice_id: invoiceId },
      });
    });
    return res.status(201).json(serializeDecimals(invoice));
  } catch (err: any) {
    const refused = billRefusal(err);
    if (refused) return res.status(refused.status).json({ message: refused.message });
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** A bill that cannot be raised, with the status to answer. */
class BillRefused extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** What to answer for an error out of `raiseBill`, or null when it is not one of its refusals. */
export function billRefusal(err: any): { status: number; message: string } | null {
  if (err instanceof BillRefused) return { status: err.status, message: err.message };
  if (err instanceof FinanceConflict || err instanceof InvoiceConflict) return { status: 409, message: err.message };
  if (err?.code === "P2002") return { status: 409, message: "That invoice number already exists on this order." };
  return null;
}

/**
 * Checks a bill against the order and raises it. `within` runs in the same transaction once the
 * bill exists. Throws a refusal for `billRefusal` to read.
 */
export async function raiseBill(
  id: number,
  bill: { invoice_no: string; bill_amount: number; tax_amount: number; billing_date: Date; store_ids: number[]; promo_name?: string | null },
  user: { id: number; name: string },
  within?: (tx: Prisma.TransactionClient, invoiceId: number) => Promise<void>,
) {
  const { invoice_no, bill_amount, tax_amount, billing_date, store_ids } = bill;
  const no = (status: number, body: { message: string }) => new BillRefused(status, body.message);

  const order = await prisma.order.findUnique({
    where: { id },
    include: {
      stores: { include: { items: { include: { assignments: true } } }, orderBy: { s_no: "asc" } },
      adjustments: { where: { status: "Approved" } },
      items: true,
      invoices: true,
    },
  });
  if (!order) throw no(404, { message: "Order not found" });

  if (order.status === "Completed" || order.status === "PaymentReceived") {
    throw no(400, { message: "Order is already closed" });
  }

  const byId = new Map(order.stores.map((s) => [s.id, s]));
  const wanted = [...new Set(store_ids)];
  const covered: NonNullable<ReturnType<typeof byId.get>>[] = [];
  for (const sid of wanted) {
    const store = byId.get(sid);
    if (!store) throw no(400, { message: `Store ${sid} does not belong to this order.` });
    if (store.invoice_id !== null) {
      throw no(409, { message: `${store.store_name} is already on another invoice.` });
    }
    const blocker = storeBillingBlocker(store);
    if (blocker) throw no(400, { message: blocker });
    covered.push(store);
  }

  if (order.invoices.some((i) => i.invoice_no === invoice_no)) {
    throw no(409, { message: `Invoice ${invoice_no} already exists on this order.` });
  }

  if (ratesWaiting(order.stores.flatMap((s) => s.items))) throw no(409, { message: RATE_HOLD_MESSAGE });

  // All bills together may not pass the order's billable value.
  const figures = billingFigures(order);
  const room = roomToBill(order);
  if (Number(bill_amount) > room + 0.005) {
    throw no(400, {
      message:
        room <= 0
          ? `The order's ₹${figures.value.toFixed(2)} is already billed in full.`
          : `Bill amount cannot exceed the ₹${room.toFixed(2)} left to bill on this order (₹${figures.billed.toFixed(2)} of ₹${figures.value.toFixed(2)} billed).`,
    });
  }
  // Within the order value, only installed work is billed work is billed (owner, 2026-12-20). A bill naming no store is a partial
  // bill by amount: it may take up to the installed value not yet on a bill.
  const installedRoom = installedValue(order) + Number(order.advance_limit) - figures.billed;
  if (Number(bill_amount) > installedRoom + 0.005) {
    throw no(400, {
      message:
        installedRoom <= 0
          ? "Nothing installed is left to bill. Mark more work installed or ask Admin for an advance limit."
          : `Only ₹${installedRoom.toFixed(2)} of installed work is left to bill on this order. Mark more installed first, or bill up to that amount.`,
    });
  }
  const leftAfter = Math.max(0, Math.round((room - Number(bill_amount)) * 100) / 100);
  const isMatch = leftAfter < 0.005;

  const invoice = await prisma.$transaction(async (tx) => {
    await lockFinance(tx, id);
    const live = await currentFinance(tx, id);
    if (live.status === "Completed" || live.status === "PaymentReceived" || (live.cash_review_at && !live.cash_reviewed_by))
      throw new FinanceConflict("This order is closed or awaiting cash reconciliation.");
    // A line added since the check above may have brought a low rate with it.
    if (await tx.orderItem.count({ where: { order_id: id, low_rate_state: "PENDING" } })) {
      if (ratesWaiting(await tx.orderItem.findMany({ where: { order_id: id } }))) throw new FinanceConflict(RATE_HOLD_MESSAGE);
    }
    if (covered.some(c => !live.stores.find(s => s.id === c.id)?.installed_at))
      throw new FinanceConflict("Installation changed. Reload before billing.");
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
    const inv = await tx.invoice.create({ data: { order_id: id, invoice_no, bill_amount, tax_amount, billing_date, promo_name: bill.promo_name || null, made_by: user.id, made_by_name: user.name } });
    // The stores were checked before the transaction; claim them only if they are still
    // free, so two invoices raised at once cannot cover the same store (GAP-F02).
    const { count } = await tx.orderStore.updateMany({
      where: { id: { in: covered.map((s) => s.id) }, order_id: id, invoice_id: null },
      data: { invoice_id: inv.id },
    });
    if (count !== covered.length) throw new InvoiceConflict("One of these stores was just put on another invoice. Reload and try again.");
    // Two bills raised at once must not pass the order's value together.
    const now = await tx.invoice.aggregate({ where: { order_id: id }, _sum: { bill_amount: true, rebill_amount: true } });
    // Work credited to be billed again is free for a new bill.
    if (Number(now._sum.bill_amount ?? 0) - Number(now._sum.rebill_amount ?? 0) > figures.value + 0.005) {
      throw new InvoiceConflict("Another bill was just raised on this order. Reload and try again.");
    }
    checkCoverage(await currentFinance(tx, id), user.id);
    await within?.(tx, inv.id);
    await stampBillingComplete(tx, id);
    await recomputeOrderStatus(tx, id);
    return tx.invoice.findUniqueOrThrow({ where: { id: inv.id } });
  });

  await invoiceCreatedNotices(order, { invoice_no, bill_amount, tax_amount }, figures.value, leftAfter, isMatch, user);

  return { ...invoice, order_value: figures.value, left_to_bill: leftAfter };
}

/** A billing write lost a race with another one; the caller answers 409. */
class InvoiceConflict extends Error {}


/**
 * The order creator confirms the produced order has been installed. This is the
 * hand-off from production to billing: only after installation can Accounts invoice.
 * Applies to orders that went through production (have assigned items).
 */
/**
 * POST /api/orders/out-of-base-city { locations } — which of these are Out of Base City, so the
 * order form can ask for the transportation as the stores are typed (owner, 2026-12-29).
 */
export const farLocations = async (req: Request, res: Response) => {
  try {
    const typed: unknown = req.body?.locations;
    const locations = Array.isArray(typed) ? typed.filter((l): l is string => typeof l === "string" && l.length <= 100).slice(0, 250) : [];
    const isFar = await outOfBaseCity(prisma, locations, req.user!.branch_id);
    return res.json({ locations: locations.filter(isFar), transport: await transportName() });
  } catch (err) {
    console.error("farLocations", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** The Production Manager and admins mark any order installed; a CSM only their own. */
const installsAny = (user: { role: string; extra_roles?: readonly string[] | null }) =>
  holdsRole(user, "ADMIN") || holdsRole(user, "OPERATION_MANAGER");

/** Those who may install a line while it is still being made: the order's CSM and an admin (owner, 2026-12-25). */
const installsUnmade = (user: { id: number; role: string; extra_roles?: readonly string[] | null }, order: { created_by: number | null }) =>
  holdsRole(user, "ADMIN") || isTheirs(order.created_by, user.id);

/** Accounts hears about an order once, when the last of its stores goes in — not per store. */
export const announceInstalled = async (order: { id: number; order_no: string; client_name: string }, user: { name: string }) => {
  await notifyRole(
    "ACCOUNTS",
    `Order ${order.order_no} installed — ready to bill`,
    `${user.name} confirmed installation. Produced and installed; ready for invoicing.`,
    "success",
    order.id
  );
};

/**
 * PUT /api/orders/:orderId/stores/:storeId/install
 *
 * Installation happens store by store, on different days. The order only reaches
 * `Installed` once every store is in, which is when accounts is told.
 */
export const markStoreInstalled = async (req: Request, res: Response) => {
  try {
    const orderId = parseInt(req.params.orderId as string, 10);
    const storeId = parseInt(req.params.storeId as string, 10);
    const user = req.user!;

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        stores: { include: { items: { include: { assignments: true } } }, orderBy: { s_no: "asc" } },
      },
    });
    if (!order) return res.status(404).json({ message: "Order not found" });

    const store = order.stores.find((s) => s.id === storeId);
    if (!store) return res.status(404).json({ message: "Store not found on this order" });

    // The order's CSM, the Production Manager or an admin (owner, 2026-12-20).
    if (!installsAny(user) && !isTheirs(order.created_by, user.id)) {
      return res.status(403).json({ message: "Only the order's CSM or the Production Manager can mark it installed." });
    }

    if (order.status !== "Active") {
      return res.status(400).json({ message: "Only active orders can be marked installed." });
    }
    if (store.installed_at !== null) {
      return res.status(400).json({ message: "This store is already marked installed." });
    }

    // The production guard is scoped to this store's own items: store 1 can be installed
    // while store 2 is still on the press. Every store is installed before it bills, even one
    // with nothing printed (owner, 2026-12-20).
    const stillInProduction = storeLines(store.items).filter((i: any) => !i.installed_at && lineInstallBlocker(i, store.no_printing || installsUnmade(user, order)));
    if (stillInProduction.length > 0) {
      return res.status(400).json({
        message: `Cannot confirm installation — ${stillInProduction.length} item(s) are still in production.`,
      });
    }

    const { status } = await prisma.$transaction(async (tx) => {
      await lockFinance(tx, orderId);
      // Read under the lock: the order may have been cancelled, or the store installed, meanwhile.
      const now = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true, stores: { where: { id: storeId }, select: { installed_at: true } } } });
      if (now.status !== "Active") throw new FinanceConflict("Only active orders can be marked installed.");
      if (now.stores[0]?.installed_at !== null) throw new FinanceConflict("This store is already marked installed.");
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      await installLines(tx, storeId, null, user.id);
      return { status: await recomputeOrderStatus(tx, orderId) };
    });

    if (status === "Installed") await announceInstalled(order, user);

    const fresh = await prisma.order.findUnique({
      where: { id: orderId },
      include: { stores: { orderBy: { s_no: "asc" } } },
    });
    return res.status(200).json(serializeDecimals(fresh));
  } catch (err) {
    if (err instanceof FinanceConflict) return res.status(409).json({ message: err.message });
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};


/**
 * PUT /api/orders/:orderId/stores/install {store_ids}: several stores installed in one go
 * (owner, 2026-12-22). The same rules as one store; a store that is not ready is left as it is
 * and named in the answer.
 */
export const markStoresInstalled = async (req: Request, res: Response) => {
  try {
    const orderId = parseInt(req.params.orderId as string, 10);
    const user = req.user!;
    const body = z.object({ store_ids: z.array(z.number().int().positive()).min(1).max(250) }).safeParse(req.body);
    if (!body.success) return res.status(400).json({ message: "Tick at least one store." });
    const ids = [...new Set(body.data.store_ids)];

    const order = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true, order_no: true, client_name: true, created_by: true } });
    if (!order) return res.status(404).json({ message: "Order not found" });
    if (!installsAny(user) && !isTheirs(order.created_by, user.id)) {
      return res.status(403).json({ message: "Only the order's CSM or the Production Manager can mark it installed." });
    }

    const skipped: { store_id: number; store_name: string; reason: string }[] = [];
    let installed = 0;
    const status = await prisma.$transaction(
      async (tx) => {
        await lockFinance(tx, orderId);
        // Read under the lock, so a store installed meanwhile is not installed again.
        const now = await tx.order.findUniqueOrThrow({
          where: { id: orderId },
          select: { status: true, stores: { where: { id: { in: ids } }, include: { items: { include: { assignments: { select: { id: true } } } } }, orderBy: { s_no: "asc" } } },
        });
        if (now.status !== "Active") throw new FinanceConflict("Only active orders can be marked installed.");
        if (now.stores.length !== ids.length) throw new FinanceConflict("One of these stores is not on this order any more. Open the order again.");
        await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
        for (const s of now.stores) {
          const waiting = storeLines(s.items).filter((i) => !i.installed_at && lineInstallBlocker(i, s.no_printing || installsUnmade(user, order))).length;
          const reason = s.installed_at ? "It is already installed." : waiting ? `${waiting} ${waiting === 1 ? "line is" : "lines are"} still being printed.` : null;
          if (reason) skipped.push({ store_id: s.id, store_name: s.store_name, reason });
          else if (await installLines(tx, s.id, null, user.id)) installed++;
        }
        return recomputeOrderStatus(tx, orderId);
      },
      { timeout: 30_000 },
    );
    if (installed && status === "Installed") await announceInstalled(order, user);
    return res.status(200).json({ installed, skipped, status });
  } catch (err) {
    if (err instanceof FinanceConflict) return res.status(409).json({ message: err.message });
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * POST /api/orders/:orderId/stores/:storeId/undo-auto-install — the CSM (or an admin) takes
 * back an automatic installation (D18) while the order has no bill yet. The store will not be
 * auto-installed again unless a field job completes after this.
 */
export const undoAutoInstall = async (req: Request, res: Response) => {
  try {
    const orderId = parseInt(req.params.orderId as string, 10);
    const storeId = parseInt(req.params.storeId as string, 10);
    const user = req.user!;
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, created_by: true, stores: { where: { id: storeId }, select: { id: true, installed_auto: true, installed_at: true, invoice_id: true } }, _count: { select: { invoices: true } } },
    });
    if (!order) return res.status(404).json({ message: "Order not found" });
    const store = order.stores[0];
    if (!store) return res.status(404).json({ message: "Store not found on this order" });
    if (user.role === "CSM" && !isTheirs(order.created_by, user.id)) {
      return res.status(403).json({ message: "Only the order's creator can undo an installation." });
    }
    if (!store.installed_auto || !store.installed_at) {
      return res.status(400).json({ message: "Only an automatic installation can be undone." });
    }
    if (store.invoice_id != null) {
      return res.status(400).json({ message: "This store has a bill already, so the installation stays." });
    }
    const status = await prisma.$transaction(async (tx) => {
      await checkReversal(tx, orderId, storeId, true);
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      await uninstall(tx, storeId, null, null);
      return recomputeOrderStatus(tx, orderId);
    });
    return res.status(200).json({ status });
  } catch (err) {
    if (err instanceof FinanceConflict) return res.status(409).json({ message: err.message });
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * PUT /api/orders/:orderId/items/:itemId/install — one line is installed (owner, 2026-12-20).
 * The order's CSM, the Production Manager or an admin. When it is the store's last open line,
 * the store is installed too and, with the order's last store, Accounts is told.
 */
export const markLineInstalled = async (req: Request, res: Response) => {
  try {
    const orderId = parseInt(req.params.orderId as string, 10);
    const itemId = parseInt(req.params.itemId as string, 10);
    const user = req.user!;
    const item = await prisma.orderItem.findFirst({
      where: { id: itemId, order_id: orderId },
      include: {
        assignments: { select: { id: true } },
        orderStore: { select: { id: true, store_name: true, no_printing: true, invoice_id: true } },
        order: { select: { id: true, order_no: true, client_name: true, status: true, cancelled_at: true, created_by: true } },
      },
    });
    if (!item) return res.status(404).json({ message: "Line not found on this order" });
    if (!installsAny(user) && !isTheirs(item.order.created_by, user.id)) {
      return res.status(403).json({ message: "Only the order's CSM or the Production Manager can mark it installed." });
    }
    if (item.is_transport) return res.status(400).json({ message: "Transportation is not installed." });
    if (!isPrintable(item)) return res.status(400).json({ message: item.redo_state === "PENDING" ? "This line waits for the admin's approval." : "This line was rejected, so it is not installed." });
    if (await prisma.orderItem.count({ where: { redo_of_id: item.id, redo_state: "APPROVED", redo_kind: { in: REPRINT_KINDS } } })) {
      return res.status(400).json({ message: "This line was reprinted. Mark the new line installed instead." });
    }
    // Work made again may be fitted after the order has moved on, even when it is closed.
    if (!isWorkable(item.order, item)) return res.status(400).json({ message: "Only active orders can be marked installed." });
    const blocker = lineInstallBlocker(item, item.orderStore.no_printing || installsUnmade(user, item.order));
    if (blocker) return res.status(400).json({ message: blocker });

    const { storeDone, status } = await prisma.$transaction(async (tx) => {
      await lockFinance(tx, orderId);
      const now = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true, cancelled_at: true } });
      if (!isWorkable(now, item)) throw new FinanceConflict("Only active orders can be marked installed.");
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      const storeDone = await installLines(tx, item.orderStore.id, [item.id], user.id);
      // Warranty work and fitting a replacement on a closed order move nothing on the order itself.
      return { storeDone, status: isWarrantyRedo(item) || isClosed(item.order.status) ? item.order.status : await recomputeOrderStatus(tx, orderId) };
    });
    if (status === "Installed" && item.order.status === "Active") await announceInstalled(item.order, user);
    return res.status(200).json({ store_installed: storeDone, status });
  } catch (err) {
    if (err instanceof FinanceConflict) return res.status(409).json({ message: err.message });
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * POST /api/orders/:orderId/stores/:storeId/reject-install {reason, item_id?} — the CSM sends an
 * installation back with a reason, until the store is on a bill (owner, 2026-12-20). One line, or
 * the whole store. The Production Manager and whoever marked it are told.
 */
export const rejectInstall = async (req: Request, res: Response) => {
  try {
    const orderId = parseInt(req.params.orderId as string, 10);
    const storeId = parseInt(req.params.storeId as string, 10);
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : "";
    const itemId = Number.isInteger(req.body?.item_id) ? (req.body.item_id as number) : null;
    if (!reason) return res.status(400).json({ message: "Say why the installation is sent back." });
    const user = req.user!;
    const store = await prisma.orderStore.findFirst({
      where: { id: storeId, order_id: orderId },
      select: {
        id: true,
        store_name: true,
        installed_by: true,
        invoice_id: true,
        order: { select: { id: true, order_no: true, created_by: true, status: true } },
        items: { select: { id: true, s_no: true, media: true, installed_at: true, installed_by: true, redo_of_id: true, redo_kind: true, redo_state: true, is_transport: true } },
      },
    });
    if (!store) return res.status(404).json({ message: "Store not found on this order" });
    if (!holdsRole(user, "ADMIN") && !isTheirs(store.order.created_by, user.id)) {
      return res.status(403).json({ message: "Only the order's CSM can send an installation back." });
    }
    const line = itemId ? store.items.find((i) => i.id === itemId) : null;
    if (itemId && !line) return res.status(404).json({ message: "Line not found on this store" });
    // Warranty work, or a reprint not approved, is on no bill and holds no store: only the line goes back.
    const beside = !!line && (isWarrantyRedo(line) || redoUnbilled(line));
    if (!beside && store.invoice_id != null) return res.status(400).json({ message: "This store is on a bill already, so the installation stays." });
    if (!beside && store.order.status === "Completed") return res.status(400).json({ message: "This order is closed." });
    const targets = line ? [line] : storeLines(store.items);
    if (!targets.some((i) => i.installed_at)) return res.status(400).json({ message: "Nothing here is marked installed." });

    await prisma.$transaction(async (tx) => {
      if (beside) await lockFinance(tx, orderId);
      else await checkReversal(tx, orderId, storeId, false, line?.id ?? null);
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      await uninstall(tx, storeId, line?.id ?? null, reason);
      if (!beside) await recomputeOrderStatus(tx, orderId);
    });

    const what = line ? `Line ${line.s_no} (${line.media}) of ${store.store_name}` : store.store_name;
    const title = `Installation sent back: ${store.order.order_no}`;
    const body = `${user.name}: ${what} is not installed. ${reason}`;
    await notifyRole("OPERATION_MANAGER", title, body, "warning", orderId).catch(() => {});
    const markers = new Set([store.installed_by, ...targets.map((i) => i.installed_by)].filter((id): id is number => !!id && id !== user.id));
    for (const id of markers) await notifyUser(id, title, body, "warning", orderId).catch(() => {});
    return res.status(200).json({ ok: true });
  } catch (err) {
    if (err instanceof FinanceConflict) return res.status(409).json({ message: err.message });
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * Second accountant checkpoint: record payment against a billed order.
 * Full payment closes the order as PaymentReceived; a short payment leaves it
 * Pending so the shortfall stays visible.
 */
/**
 * PUT /api/orders/:orderId/invoices/:invoiceId/payment
 *
 * A payment against one bill. It goes on the order's payments too (OrderPayment), so the order's
 * money adds up whichever way it was recorded.
 */
export const recordInvoicePayment = async (req: Request, res: Response) => {
  try {
    const orderId = parseInt(req.params.orderId as string, 10);
    const invoiceId = parseInt(req.params.invoiceId as string, 10);
    const parseResult = paymentSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    }
    const { amount_received, payment_date } = parseResult.data;
    const user = req.user!;

    const order = await prisma.order.findUnique({ where: { id: orderId }, include: { invoices: true } });
    if (!order) return res.status(404).json({ message: "Order not found" });

    const invoice = order.invoices.find((i) => i.id === invoiceId);
    if (!invoice) return res.status(404).json({ message: "Invoice not found on this order" });

    if (order.status === "Completed") {
      return res.status(400).json({ message: "Order is already closed" });
    }
    if (invoice.amount_received != null) {
      return res.status(400).json({ message: `Payment has already been recorded against invoice ${invoice.invoice_no}.` });
    }

    const billed = billPayable(invoice);
    if (Number(amount_received) > billed) {
      return res.status(400).json({ message: "Amount received cannot exceed the billed amount." });
    }
    const isFull = Number(amount_received).toFixed(2) === billed.toFixed(2);

    const updated = await prisma.$transaction(async (tx) => {
      await checkInvoiceUpdate(tx, orderId, invoiceId, invoice.updated_at);
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      // Recorded only if nobody recorded it since it was read; corrections go through
      // "edit payment" (GAP-F02).
      const { count } = await tx.invoice.updateMany({
        where: { id: invoiceId, amount_received: null },
        data: { amount_received, payment_received_at: payment_date, payment_received_by: user.id },
      });
      if (count === 0) throw new InvoiceConflict(`Payment was just recorded against invoice ${invoice.invoice_no}. Reload to see it.`);
      if (Number(amount_received) > 0) {
        await tx.orderPayment.create({
          data: { order_id: orderId, amount: amount_received, paid_on: payment_date, note: `Bill ${invoice.invoice_no}`, recorded_by: user.id },
        });
      }
      await recomputeOrderStatus(tx, orderId);
      return tx.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    });

    if (order.created_by) {
      await notifyUser(
        order.created_by,
        `Payment ${isFull ? "received" : "partially received"} on invoice ${invoice.invoice_no} (${order.order_no})`,
        isFull
          ? `Full payment of ${amount_received} received against invoice ${invoice.invoice_no}.`
          : `Part payment of ${amount_received} received against ${billed} on invoice ${invoice.invoice_no}.`,
        isFull ? "success" : "warning",
        order.id
      );
      await queueWhatsAppAfter(
        "ORDER_UPDATE",
        [order.created_by],
        [
          order.order_no,
          order.client_name,
          isFull
            ? `full payment of ${amount_received} received on invoice ${invoice.invoice_no}`
            : `part payment of ${amount_received} of ${billed} received on invoice ${invoice.invoice_no}`,
        ],
        { type: "order", id: order.id },
      );

    }

    return res.status(200).json(serializeDecimals(updated));
  } catch (err) {
    if (err instanceof FinanceConflict) return res.status(409).json({ message: err.message });
    if (err instanceof InvoiceConflict) return res.status(409).json({ message: err.message });
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};



/** What a hand close needs to work out the write-off. */
const CLOSE_INCLUDE = { items: true, adjustments: { where: { status: "Approved" as const } }, invoices: true, payments: true };

/** Who closed the order by hand, when, and the value written off: billable but not received. */
export function closeStamp(order: Parameters<typeof billingFigures>[0], userId: number) {
  return { closed_at: new Date(), closed_by: userId, write_off_amount: billingFigures(order).short };
}

export const closeOrder = async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    const parseResult = closeOrderSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    }
    const { remarks, remarks_other_text } = parseResult.data;

    const order = await prisma.order.findUnique({ where: { id }, include: CLOSE_INCLUDE });
    if (!order) return res.status(404).json({ message: "Order not found" });

    if (order.status !== "Pending") {
      return res.status(400).json({ message: "Only pending orders can be closed." });
    }

    // The status is re-checked in the write, so two admins closing at once close it once (GAP-E01).
    const updated = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${req.user!.id.toString()}, true)`;
      const { count } = await tx.order.updateMany({
        where: { id, status: "Pending" },
        data: {
          status: "Completed",
          remarks,
          remarks_other_text: remarks_other_text || null,
          ...closeStamp(order, req.user!.id),
        },
      });
      return count ? tx.order.findUnique({ where: { id } }) : null;
    });
    if (!updated) return res.status(409).json({ message: "This order has just changed. Refresh and try again." });

    return res.status(200).json(serializeDecimals(updated));
  } catch (err) {
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const exportOrders = async (req: Request, res: Response) => {
  try {
    const where = await filteredOrders(req,req.query);
    const { buffer } = await buildOrdersExport(where, hidesMoney(req.user!.role), req.fy?.start_year, req.query, await tagsBranch(req.user!));

    res.setHeader("Content-Disposition", `attachment; filename=orders_${new Date().toISOString().split("T")[0]}.xlsx`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    return res.send(buffer);
  } catch (err) {
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const forceCloseOrder = async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    const parseResult = forceCloseOrderSchema.safeParse(req.body);
    
    if (!parseResult.success) {
      return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    }
    
    const { remarks, remarks_other_text, confirm_order_no } = parseResult.data;

    // It writes money off for good, so it is the Super Admin's alone (owner, 2026-12-29).
    if (!req.user!.is_super_admin) return res.status(403).json({ message: "Only the Super Admin can force close an order." });

    const order = await prisma.order.findUnique({ where: { id }, include: CLOSE_INCLUDE });

    if (!order) return res.status(404).json({ message: "Order not found" });
    if (confirm_order_no.toLowerCase() !== order.order_no.trim().toLowerCase()) {
      return res.status(400).json({ message: `Type the order number ${order.order_no} to confirm.` });
    }
    // A closed or fully paid order keeps its outcome: force-closing it again would overwrite
    // the original closing remark, or turn a paid order into an admin closure.
    if (isClosed(order.status)) {
      return res.status(400).json({ message: "This order is already closed." });
    }

    // The status is re-checked in the write, so two admins closing at once close it once (GAP-E01).
    const updated = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${req.user!.id.toString()}, true)`;
      const { count } = await tx.order.updateMany({
        where: { id, status: { in: OPEN_STATUSES } },
        data: {
          status: "Completed",
          remarks,
          remarks_other_text,
          // The value not received is written off (D14 a).
          ...closeStamp(order, req.user!.id),
        },
      });
      return count ? tx.order.findUnique({ where: { id } }) : null;
    });
    if (!updated) return res.status(409).json({ message: "This order has just changed. Refresh and try again." });

    return res.status(200).json(serializeDecimals(updated));
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** POST /api/orders/:id/cancel: at once, by any Admin (owner, 2027-01-01). A CSM asks for it with a Change Request. */
export const cancelOrderNow = async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    const parsed = cancelOrderSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    if (!(await prisma.order.count({ where: { id } }))) return res.status(404).json({ message: "Order not found" });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${req.user!.id.toString()}, true)`;
      await cancelOrder(tx, id, req.user!.id, parsed.data.reason);
    }, { timeout: 15_000 });
    return res.status(200).json({ status: "Completed" });
  } catch (err) {
    if (err instanceof CancelError) return res.status(409).json({ message: err.message });
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** POST /api/orders/:id/reopen: admin only. A CSM asks for it with a Change Request instead. */
export const reopenClosedOrder = async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    const parsed = reopenOrderSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const user = req.user!;
    const order = await prisma.order.findUnique({ where: { id }, select: { id: true, order_no: true, created_by: true } });
    if (!order) return res.status(404).json({ message: "Order not found" });
    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      return reopenOrder(tx, id, user.id, parsed.data.reason);
    });
    if ("problem" in result) return res.status(409).json({ message: result.problem });
    if (order.created_by && order.created_by !== user.id) {
      await notifyUser(order.created_by, `${order.order_no} is open again`, `${user.name} reopened it: ${parsed.data.reason}`.slice(0, 300), "info", id).catch(() => {});
    }
    return res.status(200).json({ status: result.status });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

import { flagItemSchema, itemLossRemarkSchema, itemAdjustmentRequestSchema, orderAdjustmentSchema, decideAdjustmentSchema, itemsMachineSchema, completeItemSchema, completeProductionSchema, returnItemSchema, invoiceReminderSchema, editBillingSchema, editPaymentSchema, followUpSchema } from "../utils/validators";

/** PATCH /api/orders/:orderId/invoices/:invoiceId/billing */
export const editInvoiceBilling = async (req: Request, res: Response) => {
  try {
    const orderId = parseInt(req.params.orderId as string, 10);
    const invoiceId = parseInt(req.params.invoiceId as string, 10);
    const parseResult = editBillingSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    }
    const { invoice_no, bill_amount, tax_amount, billing_date, store_ids, promo_name } = parseResult.data;
    const user = req.user!;

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        invoices: true,
        stores: { include: { items: { include: { assignments: true } } }, orderBy: { s_no: "asc" } },
        adjustments: { where: { status: "Approved" } },
      },
    });
    if (!order) return res.status(404).json({ message: "Order not found" });

    const invoice = order.invoices.find((i) => i.id === invoiceId);
    if (!invoice) {
      return res.status(400).json({ message: "No billing record to edit — submit an invoice first." });
    }

    // Re-scoping which stores an invoice covers changes what it is measured against, so
    // it is only allowed while nothing has been paid against it.
    let covered = order.stores.filter((s) => s.invoice_id === invoiceId);
    if (store_ids !== undefined) {
      if (invoice.amount_received != null) {
        return res.status(409).json({ message: "This invoice has been paid; its store coverage can no longer be changed." });
      }
      const byId = new Map(order.stores.map((s) => [s.id, s]));
      const next: typeof covered = [];
      for (const sid of [...new Set(store_ids)]) {
        const store = byId.get(sid);
        if (!store) return res.status(400).json({ message: `Store ${sid} does not belong to this order.` });
        if (store.invoice_id !== null && store.invoice_id !== invoiceId) {
          return res.status(409).json({ message: `${store.store_name} is already on another invoice.` });
        }
        const blocker = storeBillingBlocker(store);
        if (blocker) return res.status(400).json({ message: blocker });
        next.push(store);
      }
      covered = next;
    }

    // All bills together may not pass the order's billable value (D13).
    const room = roomToBill({ items: order.stores.flatMap((s) => s.items), adjustments: order.adjustments, invoices: order.invoices }, invoiceId);
    const effectiveAmount = bill_amount !== undefined ? Number(bill_amount) : Number(invoice.bill_amount ?? 0);
    const amountChanged = Math.abs(effectiveAmount - Number(invoice.bill_amount)) > 0.004 || (tax_amount !== undefined && Math.abs(tax_amount - Number(invoice.tax_amount)) > 0.004);
    if (amountChanged && (await prisma.creditNote.count({ where: { invoice_id: invoiceId, status: { in: ["REQUESTED", "APPROVED", "ISSUED"] } } })))
      return res.status(409).json({ message: "This bill has a credit note, so its amount can no longer be changed." });
    const effectiveTotal = billTotal({ bill_amount: effectiveAmount, tax_amount: tax_amount ?? invoice.tax_amount });
    if (effectiveTotal < Number(invoice.amount_received ?? 0) - 0.005)
      return res.status(400).json({ message: "Account for excess collections with an approved correction, credit or refund before reducing this bill." });
    const installed = installedValue({ stores: order.stores, items: order.stores.flatMap(s => s.items), adjustments: order.adjustments });
    const others = order.invoices.reduce((sum, i) => sum + (i.id === invoiceId ? 0 : billCounts(i)), 0);
    // A correction that does not raise the bill takes nothing more from the installed work.
    const raised = effectiveAmount > Number(invoice.bill_amount ?? 0);
    if (raised && others + effectiveAmount > installed + Number(order.advance_limit) + 0.005)
      return res.status(400).json({ message: "This edit exceeds installed work plus the approved advance." });
    if (amountChanged && effectiveAmount > room + 0.005) {
      return res.status(400).json({ message: `Bill amount cannot exceed the ₹${room.toFixed(2)} left to bill on this order besides its other bills.` });
    }

    const changes: FieldChange[] = [];
    if (invoice_no !== undefined && invoice_no !== invoice.invoice_no) {
      changes.push({ field: "Invoice No", oldValue: invoice.invoice_no || "—", newValue: invoice_no });
    }
    if (bill_amount !== undefined && Number(bill_amount).toFixed(2) !== Number(invoice.bill_amount ?? 0).toFixed(2)) {
      changes.push({ field: "Bill Amount", oldValue: `₹${Number(invoice.bill_amount ?? 0).toFixed(2)}`, newValue: `₹${Number(bill_amount).toFixed(2)}` });
    }
    if (tax_amount !== undefined && tax_amount.toFixed(2) !== Number(invoice.tax_amount).toFixed(2)) {
      changes.push({ field: "Tax Amount", oldValue: `₹${Number(invoice.tax_amount).toFixed(2)}`, newValue: `₹${tax_amount.toFixed(2)}` });
    }
    if (billing_date !== undefined) {
      const oldDate = invoice.billing_date ? invoice.billing_date.toLocaleDateString("en-IN") : "—";
      const newDate = billing_date.toLocaleDateString("en-IN");
      if (oldDate !== newDate) {
        changes.push({ field: "Billing Date", oldValue: oldDate, newValue: newDate });
      }
    }
    if (store_ids !== undefined) {
      const oldNames = order.stores.filter((s) => s.invoice_id === invoiceId).map((s) => s.store_name).join(", ") || "—";
      const newNames = covered.map((s) => s.store_name).join(", ") || "—";
      if (oldNames !== newNames) {
        changes.push({ field: `Invoice ${invoice.invoice_no} Stores`, oldValue: oldNames, newValue: newNames });
      }
    }
    if (promo_name !== undefined && (promo_name || "") !== (invoice.promo_name ?? "")) {
      changes.push({ field: "Promo Name", oldValue: invoice.promo_name || "—", newValue: promo_name || "—" });
    }

    if (changes.length === 0) {
      return res.status(400).json({ message: "No changes detected." });
    }

    const updated = await prisma.$transaction(async (tx) => {
      await checkInvoiceUpdate(tx, orderId, invoiceId, invoice.updated_at);
      const live = await currentFinance(tx, orderId);
      if (store_ids !== undefined && covered.some(c => !live.stores.some(s =>
        s.id === c.id && s.installed_at && (s.invoice_id == null || s.invoice_id === invoiceId))))
        throw new FinanceConflict("One of the selected stores changed. Reload before editing.");
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;

      await tx.orderChangeLog.createMany({
        data: changes.map((c) => ({
          order_id: orderId,
          changed_by: user.id,
          field_changed: c.field,
          old_value: c.oldValue,
          new_value: c.newValue,
        })),
      });

      if (store_ids !== undefined) {
        const keep = covered.map((s) => s.id);
        await tx.orderStore.updateMany({
          where: { order_id: orderId, invoice_id: invoiceId, id: { notIn: keep } },
          data: { invoice_id: null },
        });
        await tx.orderStore.updateMany({ where: { id: { in: keep } }, data: { invoice_id: invoiceId } });
      }

      const inv = await tx.invoice.update({
        where: { id: invoiceId },
        data: {
          ...(invoice_no !== undefined ? { invoice_no } : {}),
          ...(bill_amount !== undefined ? { bill_amount } : {}),
          ...(tax_amount !== undefined ? { tax_amount } : {}),
          ...(billing_date !== undefined ? { billing_date } : {}),
          ...(promo_name !== undefined ? { promo_name: promo_name || null } : {}),
        },
      });
      // Whether the bills add up to the order can change with the amount.
      if (raised) checkCoverage(await currentFinance(tx, orderId), user.id);
      await stampBillingComplete(tx, orderId);
      await recomputeOrderStatus(tx, orderId);
      return tx.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    });

    sendBillingEditEmail(order.order_no, user.name, user.role, changes);

    return res.status(200).json(serializeDecimals(updated));
  } catch (err) {
    if (err instanceof FinanceConflict) return res.status(409).json({ message: err.message });
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** PATCH /api/orders/:orderId/invoices/:invoiceId/payment-edit */
export const editInvoicePayment = async (req: Request, res: Response) => {
  try {
    const orderId = parseInt(req.params.orderId as string, 10);
    const invoiceId = parseInt(req.params.invoiceId as string, 10);
    const parseResult = editPaymentSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    }
    const { amount_received, payment_date } = parseResult.data;
    const user = req.user!;

    const order = await prisma.order.findUnique({ where: { id: orderId }, include: { invoices: true } });
    if (!order) return res.status(404).json({ message: "Order not found" });

    const invoice = order.invoices.find((i) => i.id === invoiceId);
    if (!invoice || !invoice.payment_received_at) {
      return res.status(400).json({ message: "No payment record to edit — record a payment first." });
    }

    const reducing = amount_received !== undefined && Number(amount_received) < Number(invoice.amount_received);
    const reason = typeof req.body?.correction_reason === "string" ? req.body.correction_reason.trim() : "";
    if (reducing && user.role !== "ADMIN")
      return res.status(403).json({ message: "Ask an Admin to record the approved correction, refund or credit first." });
    if (reducing && (!reason || reason.length > 500))
      return res.status(400).json({ message: "Give a correction, refund or credit reference (up to 500 characters)." });
    if (amount_received !== undefined && Number(amount_received) > billPayable(invoice)) {
      return res.status(400).json({ message: "Amount received cannot exceed the billed amount." });
    }

    const changes: FieldChange[] = [];
    if (reducing) changes.push({ field: "Collection adjustment " + invoice.invoice_no, oldValue: "", newValue: reason });
    if (amount_received !== undefined && Number(amount_received).toFixed(2) !== Number(invoice.amount_received ?? 0).toFixed(2)) {
      changes.push({ field: "Amount Received", oldValue: `₹${Number(invoice.amount_received ?? 0).toFixed(2)}`, newValue: `₹${Number(amount_received).toFixed(2)}` });
    }
    if (payment_date !== undefined) {
      const oldDate = invoice.payment_received_at ? invoice.payment_received_at.toLocaleDateString("en-IN") : "—";
      const newDate = payment_date.toLocaleDateString("en-IN");
      if (oldDate !== newDate) {
        changes.push({ field: "Payment Date", oldValue: oldDate, newValue: newDate });
      }
    }

    if (changes.length === 0) {
      return res.status(400).json({ message: "No changes detected." });
    }

    const updated = await prisma.$transaction(async (tx) => {
      await checkInvoiceUpdate(tx, orderId, invoiceId, invoice.updated_at);
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;

      await tx.orderChangeLog.createMany({
        data: changes.map((c) => ({
          order_id: orderId,
          changed_by: user.id,
          field_changed: c.field,
          old_value: c.oldValue,
          new_value: c.newValue,
        })),
      });

      const inv = await tx.invoice.update({
        where: { id: invoiceId },
        data: {
          ...(amount_received !== undefined ? { amount_received } : {}),
          ...(payment_date !== undefined ? { payment_received_at: payment_date } : {}),
        },
      });
      // The payment row stays as it was recorded; the correction is a row of its own.
      const change = amount_received === undefined ? 0 : Math.round((Number(amount_received) - Number(invoice.amount_received ?? 0)) * 100) / 100;
      if (change !== 0) {
        await tx.orderPayment.create({
          data: {
            order_id: orderId,
            amount: change,
            paid_on: payment_date ?? new Date(),
            note: `Correction on bill ${invoice.invoice_no}${reason ? `: ${reason}` : ""}`,
            recorded_by: user.id,
          },
        });
      }
      await recomputeOrderStatus(tx, orderId);
      return inv;
    });

    sendBillingEditEmail(order.order_no, user.name, user.role, changes);

    return res.status(200).json(serializeDecimals(updated));
  } catch (err) {
    if (err instanceof FinanceConflict) return res.status(409).json({ message: err.message });
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};



export const getFollowUps = async (req: Request, res: Response) => {
  try {
    const orderId = parseInt(req.params.id as string, 10);
    if (req.user!.role === "CSM") {
      const o=await prisma.order.findUnique({where:{id:orderId},select:{created_by:true,client_id:true}});
      if(!o || (!isTheirs(o.created_by, req.user!.id) && !await delegated(prisma,o.client_id,req.user!.id,"backup_finance"))) return res.json([]);
    }
    const followUps = await prisma.paymentFollowUp.findMany({
      where: { order_id: orderId },
      include: { author: { select: { id: true, name: true, role: true } } },
      orderBy: { created_at: "desc" },
    });
    return res.status(200).json(followUps);
  } catch (err) {
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const createFollowUp = async (req: Request, res: Response) => {
  try {
    const orderId = parseInt(req.params.id as string, 10);
    const parseResult = followUpSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    }
    const { note } = parseResult.data;
    const user = req.user!;

    const order = await prisma.order.findUnique({ where: { id: orderId }, include: { invoices: true } });
    if (!order) return res.status(404).json({ message: "Order not found" });

    if (user.role==="CSM" && !isTheirs(order.created_by, user.id) && !await delegated(prisma,order.client_id,user.id,"backup_finance"))
      return res.status(403).json({message:"Only the order owner, the client's CSM or an authorised financial backup may follow up."});
    if (!rollupOrder(order).billing_completed_at) {
      return res.status(400).json({ message: "Follow-ups can only be added after billing is completed." });
    }

    const followUp = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      return tx.paymentFollowUp.create({
        data: { order_id: orderId, note, created_by: user.id },
        include: { author: { select: { id: true, name: true, role: true } } },
      });
    });

    return res.status(201).json(followUp);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * Once no item given to production (on a machine, or taken by an operator) is left to make, the employee who raised it is asked to
 * confirm installation (in-app and WhatsApp). Billing opens after that confirmation.
 */
async function tellCreatorIfProductionDone(
  order: { id: number; order_no: string; client_name: string; created_by: number | null },
) {
  // Work made again on an order past this point is told line by line, not as the order's.
  if ((await prisma.order.findUnique({ where: { id: order.id }, select: { status: true } }))?.status !== "Active") return;
  const remaining = await prisma.orderItem.count({
    where: {
      order_id: order.id,
      production_completed: false,
      ...STORE_LINE,
      OR: [
        { assignments: { some: {} } },
        { machine_id: { not: null }, returned_at: null, installed_at: null, orderStore: { no_printing: false } },
      ],
    },
  });
  if (remaining > 0 || !order.created_by) return;
  await notifyUser(
    order.created_by,
    `Order ${order.order_no} is production complete`,
    `All items are produced. Confirm installation to send it for billing.`,
    "success",
    order.id
  );
  await queueWhatsAppAfter(
    "ORDER_UPDATE",
    [order.created_by],
    [order.order_no, order.client_name, "all items are produced, please confirm installation to send it for billing"],
    { type: "order", id: order.id },
  );
}

const itemLabelOf = (i: any) =>
  `#${i.s_no} — ${i.media} (${sizeText(i.width_inches, i.height_inches)}, qty ${Number(i.qty)})`;

/**
 * Gives line items of one order to a machine, or to several at once (owner, 2026-12-22 and 23: work
 * goes to machines, never to a named operator). Every operator on the machine then sees the lines,
 * and the first to start one takes it. Finished lines are skipped. A line an operator has already
 * started on a machine being taken away stays as it is unless `release` is sent, which the page
 * does only when that one line is moved on purpose.
 */
export const setItemsMachine = async (req: Request, res: Response) => {
  try {
    const parsed = itemsMachineSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const { release } = parsed.data;
    const machineIds = [...new Set(parsed.data.machine_ids ?? [parsed.data.machine_id!])];
    const itemIds = [...new Set(parsed.data.item_ids)];
    const orderId = parseInt(req.params.orderId as string, 10);
    const user = req.user!;

    const order = await prisma.order.findUnique({ where: { id: orderId } });
    if (!order) return res.status(404).json({ message: "Order not found" });
    if (!(await machinesInBranch(prisma, machineIds, order.branch_id))) return res.status(400).json({ message: "Pick an active machine of the order's branch." });

    const items = await prisma.orderItem.findMany({
      where: { id: { in: itemIds }, order_id: orderId },
      include: { ...lineMachinesInclude, orderStore: { select: { no_printing: true, store_name: true } } },
    });
    if (items.length !== itemIds.length) return res.status(404).json({ message: "Line item not found on this order" });
    // Warranty work and reprints go on after the order is closed.
    if (items.some((i) => !isOpenWork(order, i))) return res.status(400).json({ message: "Work on a closed order cannot be moved." });
    if (items.some((i) => i.is_transport)) return res.status(400).json({ message: "Transportation goes on no machine." });
    const barred = items.find((i) => !isPrintable(i));
    if (barred) return res.status(400).json({ message: barred.redo_state === "PENDING" ? "This line waits for the admin's approval." : "A rejected line is not printed." });
    // A direct-install store has nothing to print (2026-12-13).
    const direct = items.find((i) => i.orderStore.no_printing);
    if (direct) return res.status(400).json({ message: directInstallMessage(direct.orderStore.store_name) });

    const open = items.filter((i) => !i.production_completed);
    const held = release ? [] : open.filter((i) => losesRunningWork(i, machineIds));
    const free = open.filter((i) => !held.includes(i));
    // A line sent back to the Production Executive returns to the queue even on the same machine.
    const changes = free.filter((i) => machinesChange(i, machineIds) || (release && i.assignments.some((a) => !a.completed)));

    if (changes.length > 0) {
      const waitingBefore = await waitingLines(orderId);
      const status = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
        for (const item of changes) await setLineMachines(tx, item, machineIds);
        // Lines given to others are installed at once (2026-12-25). A closed order is not worked out again.
        if (isClosed(order.status)) {
          await installOthers(tx, orderId);
          return order.status;
        }
        return recomputeOrderStatus(tx, orderId);
      }, { timeout: 60_000 });
      if (status === "Installed" && order.status === "Active") await announceInstalled(order, user);
      await notifyNewMachineWork(orderId, waitingBefore);
    }
    return res.status(200).json({ updated: changes.length, held: held.length, finished: items.length - open.length });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * A production user marks *their own* assignment on a line item complete (or reopens it).
 * The item only becomes production-complete once every assigned team has done so.
 * A flagged item is blocked until an admin resolves the flag.
 */
export const completeOrderItem = async (req: Request, res: Response) => {
  try {
    const parseResult = completeItemSchema.safeParse(req.body);
    if (!parseResult.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    const { production_completed, confirmation_reason, machine_id } = parseResult.data;
    const personal = req.user!.role === "PRODUCTION";
    if (!personal && !confirmation_reason) return res.status(400).json({ message: "Give a reason for confirming on behalf of the assigned workers." });
    const orderId = parseInt(req.params.orderId as string, 10);
    const itemId = parseInt(req.params.itemId as string, 10);
    const user = req.user!;

    const order = await prisma.order.findUnique({ where: { id: orderId } });
    if (!order) return res.status(404).json({ message: "Order not found" });

    const item = await prisma.orderItem.findUnique({ where: { id: itemId }, include: { assignments: true } });
    if (!item || item.order_id !== orderId) return res.status(404).json({ message: "Line item not found" });
    // An operator completes a line straight from their list, with no start before it (2026-12-29).
    if (personal && production_completed) {
      const done = await finishOwnLine(user, itemId, await machineIdsOf(user.id), machine_id);
      if (!done.ok) return res.status(done.status).json({ message: done.message });
      if (done.produced) await announceProduced(order, item);
      const assignments = await prisma.orderItemAssignment.findMany({ where: { order_item_id: itemId, user_id: user.id }, include: { user: { select: { id: true, name: true } } } });
      return res.status(200).json({ id: itemId, production_completed: done.nowComplete, assignments });
    }
    if (production_completed && !isPrintable(item)) {
      return res.status(400).json({ message: item.is_transport ? "Transportation is not printed." : item.redo_state === "PENDING" ? "This line waits for the admin's approval." : "A rejected line is not printed." });
    }
    if (item.assignments.length === 0) {
      return res.status(400).json({ message: "This item has not been assigned yet." });
    }
    if (production_completed && item.is_flagged) {
      return res.status(400).json({ message: "This item is flagged as mistaken — an admin must resolve the flag before it can be completed." });
    }

    // Production users may only report on their own assignment.
    // Operators/admins acting on the item update every outstanding assignment.
    const targets = user.role === "PRODUCTION"
      ? item.assignments.filter((a) => a.user_id === user.id)
      : item.assignments;

    if (targets.length === 0) {
      return res.status(403).json({ message: "You can only update items assigned to you." });
    }

    const wasComplete = item.production_completed;
    const nowComplete = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      await tx.orderItemAssignment.updateMany({
        where: { id: { in: targets.map((t) => t.id) }, completed: !production_completed },
        data: {
          completed: production_completed, completed_at: production_completed ? new Date() : null,
          confirmed_by: user.id, confirmation_reason: personal ? null : confirmation_reason,
        },
      });
      // On a line with several machines an operator finishes their own machine's part only.
      await markParts(tx, itemId, personal ? [user.id] : null, production_completed);
      return syncItemCompletion(tx, itemId);
    });

    // Tell the employee who raised the order as soon as a line item is fully produced.
    if (nowComplete && !wasComplete && order.created_by) {
      await notifyUser(
        order.created_by,
        `Item produced on ${order.order_no}`,
        `Production finished item ${itemLabelOf(item)}.`,
        "success",
        order.id
      );
    }

    // When every assigned item on the order is done, prompt the employee to confirm
    // installation. Billing only opens up after that confirmation.
    if (nowComplete) await tellCreatorIfProductionDone(order);

    const fresh = await prisma.orderItem.findUnique({
      where: { id: itemId },
      include: { assignments: { include: { user: { select: { id: true, name: true } } } } },
    });
    return res.status(200).json({id:itemId, production_completed:nowComplete,
      assignments:fresh?.assignments.filter(a=>!personal || a.user_id===user.id)});
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** Tells the CSM a line is made, and asks them to confirm installation once the whole order is. */
async function announceProduced(order: { id: number; order_no: string; client_name: string; created_by: number | null }, item: any) {
  if (order.created_by) {
    await notifyUser(order.created_by, `Item produced on ${order.order_no}`, `Production finished item ${itemLabelOf(item)}.`, "success", order.id);
  }
  await tellCreatorIfProductionDone(order);
}

/** The lines to complete; `machine_id` says which machine's part on a line that is on several. */
const completeLinesSchema = z.union([
  z.object({ lines: z.array(z.object({ id: z.number().int().positive(), machine_id: z.number().int().positive().nullish() })).min(1).max(200) }),
  z.object({ item_ids: z.array(z.number().int().positive()).min(1).max(200) }).transform((v) => ({ lines: [...new Set(v.item_ids)].map((id) => ({ id, machine_id: null })) })),
]);

/**
 * POST /api/production/lines/complete-many {lines: [{id, machine_id?}]} — an operator marks many
 * lines on their machines complete at once, after ticking them off on a printed sheet (owner,
 * 2026-12-25). Lines on hold, not on their machines, or already finished are left out and counted.
 * The CSM hears once per order.
 */
export const completeMyLines = async (req: Request, res: Response) => {
  try {
    const parsed = completeLinesSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Select up to 200 lines at a time." });
    const { lines } = parsed.data;
    const user = req.user!;
    const machines = await machineIdsOf(user.id);
    const items = new Map(
      (await prisma.orderItem.findMany({
        where: { id: { in: lines.map((l) => l.id) } },
        select: { id: true, order: { select: { id: true, order_no: true, client_name: true, created_by: true } } },
      })).map((i) => [i.id, i]),
    );
    const produced = new Map<number, number>();
    let completed = 0;
    for (const line of lines) {
      const done = await finishOwnLine(user, line.id, machines, line.machine_id ?? undefined);
      if (!done.ok || done.repeated) continue;
      completed++;
      const orderId = items.get(line.id)?.order.id;
      if (done.produced && orderId) produced.set(orderId, (produced.get(orderId) ?? 0) + 1);
    }
    for (const order of new Map([...items.values()].map((i) => [i.order.id, i.order])).values()) {
      const n = produced.get(order.id);
      if (!n) continue;
      if (order.created_by) {
        await notifyUser(order.created_by, `${n} ${n === 1 ? "item" : "items"} produced on ${order.order_no}`, `${user.name} finished ${n === 1 ? "it" : "them"}.`, "success", order.id);
      }
      await tellCreatorIfProductionDone(order);
    }
    return res.json({ completed, skipped: lines.length - completed });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * The Production Manager marks work produced in bulk: whole orders, or chosen items on them.
 * Assigned workers retain credit. Unassigned work needs an explicit worker.
 * Flagged items wait for the admin and are skipped, as are orders that
 * are past production.
 */
export const completeProduction = async (req: Request, res: Response) => {
  try {
    const parsed = completeProductionSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const user = req.user!;
    const worker = parsed.data.unassigned_worker_id;
    const operator = worker ? await prisma.user.findFirst({ where: {id:worker, is_active:true, deleted_at:null, ...withRole("PRODUCTION")} }) : null;
    if (worker && !operator)
      return res.status(400).json({message:"Choose an active operator for unassigned items."});
    if (operator && (await prisma.order.count({ where: { id: { in: parsed.data.orders.map((o) => o.order_id) }, branch_id: { not: operator.branch_id } } })))
      return res.status(400).json({ message: "Choose an operator of the orders' own branch." });
    const confirmation = {confirmed_by:user.id, confirmation_reason:parsed.data.confirmation_reason};
    const named = parsed.data.orders.flatMap((o) => o.item_ids ?? []);
    const barred = named.length ? await prisma.orderItem.findFirst({ where: { id: { in: named }, production_completed: false, NOT: PRINTABLE }, select: { s_no: true, media: true, is_transport: true, redo_state: true } }) : null;
    if (barred) return res.status(400).json({ message: `Line ${barred.s_no} (${barred.media}) is not to be printed: ${barred.is_transport ? "it is transportation" : barred.redo_state === "PENDING" ? "it waits for the admin's approval" : "it was rejected"}.` });
    const result = { orders: 0, items: 0, skipped_flagged: 0, skipped_orders: 0, skipped_unassigned: 0 };

    for (const entry of parsed.data.orders) {
      const order = await prisma.order.findUnique({ where: { id: entry.order_id } });
      // Production happens while an order is Active; anything later is already past it, except work
      // made again (utils/redo.ts, WORKABLE).
      const items = order
        ? await prisma.orderItem.findMany({
            where: {
              order_id: order.id,
              production_completed: false,
              ...(entry.item_ids ? { id: { in: entry.item_ids } } : {}),
              AND: [WORKABLE],
            },
            include: { assignments: true },
          })
        : [];
      if (!order || (order.status !== "Active" && items.length === 0)) {
        result.skipped_orders++;
        continue;
      }
      const todo = items.filter((i) => !i.is_flagged && (i.assignments.length || worker));
      result.skipped_unassigned += items.filter(i=>!i.is_flagged && !i.assignments.length && !worker).length;
      result.skipped_flagged += items.filter((i) => i.is_flagged).length;
      if (todo.length === 0) continue;

      const now = new Date();
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
        for (const item of todo) {
          if (item.assignments.length === 0) {
            await tx.orderItemAssignment.create({
              data: { order_item_id: item.id, user_id: worker!, assigned_by: user.id, completed: true, completed_at: now, ...confirmation },
            });
          } else {
            await tx.orderItemAssignment.updateMany({
              where: { order_item_id: item.id, completed: false },
              data: { completed: true, completed_at: now, ...confirmation },
            });
          }
          await markParts(tx, item.id, null, true, now);
          await tx.orderItem.update({ where: { id: item.id }, data: CLEAR_RETURN });
          await syncItemCompletion(tx, item.id);
        }
      });
      result.orders++;
      result.items += todo.length;

      if (order.created_by) {
        await notifyUser(
          order.created_by,
          `${todo.length === 1 ? "Item" : `${todo.length} items`} produced on ${order.order_no}`,
          `${user.name} marked ${todo.length === 1 ? `item ${itemLabelOf(todo[0])}` : `${todo.length} items`} as produced.`,
          "success",
          order.id
        ).catch(() => {});
      }
      await tellCreatorIfProductionDone(order).catch((e) => console.error("production-done notice failed", e));
    }

    return res.status(200).json(result);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * A production team member sends back an item they were given by mistake. They come off the
 * item, the item keeps a note of who sent it back and why, and every Production Manager is told.
 */
export const returnOrderItem = async (req: Request, res: Response) => {
  try {
    const parsed = returnItemSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const reason = parsed.data.reason.trim();
    const orderId = parseInt(req.params.orderId as string, 10);
    const itemId = parseInt(req.params.itemId as string, 10);
    const user = req.user!;

    const item = await prisma.orderItem.findUnique({
      where: { id: itemId },
      include: { assignments: true, parts: true, order: { select: { id: true, order_no: true } } },
    });
    if (!item || item.order_id !== orderId) return res.status(404).json({ message: "Line item not found" });
    const mine = item.assignments.find((a) => a.user_id === user.id);
    if (!mine) return res.status(403).json({ message: "This item is not assigned to you." });
    if (mine.completed || item.production_completed) {
      return res.status(400).json({ message: "You have already finished this item, so it can't be sent back." });
    }

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      await sendLineBack(tx, item, user.id, reason, item.parts.find((p) => p.started_by === user.id && !p.completed_at));
    });

    await notifyRole(
      "PRODUCTION_MANAGER",
      `Item sent back on ${item.order.order_no}`,
      `${user.name} can't do item ${itemLabelOf(item)}: ${reason}. Assign it to the right team.`,
      "warning",
      item.order.id,
    ).catch((e) => console.error("return notice failed", e));

    return res.status(200).json({ success: true });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** How soon Accounts may remind a CSM again about the same order. */
const INVOICE_REMINDER_GAP_MS = 60 * 60 * 1000;

/**
 * Accounts asks the CSM who raised each order to send its invoice details: an in-app
 * notification per order (it opens the order) and one email per CSM listing their orders.
 * An order reminded within the last hour is skipped, so a double click sends nothing twice.
 */
export const remindInvoiceDetails = async (req: Request, res: Response) => {
  try {
    const parsed = invoiceReminderSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const user = req.user!;
    const ids = Array.from(new Set(parsed.data.order_ids));
    const now = new Date();

    const orders = await prisma.order.findMany({
      where: { id: { in: ids }, status: { in: OPEN_STATUSES } },
      select: { id: true, order_no: true, client_name: true, created_by: true, invoice_reminded_at: true },
    });
    const isRecent = (o: (typeof orders)[number]) =>
      !!o.invoice_reminded_at && now.getTime() - o.invoice_reminded_at.getTime() < INVOICE_REMINDER_GAP_MS;
    const recent = orders.filter(isRecent);
    const noCsm = orders.filter((o) => !o.created_by);
    const send = orders.filter((o) => o.created_by && !isRecent(o));
    let emailed = 0;

    if (send.length > 0) {
      await prisma.order.updateMany({ where: { id: { in: send.map((o) => o.id) } }, data: { invoice_reminded_at: now } });
      await prisma.notification.createMany({
        data: send.map((o) => ({
          user_id: o.created_by!,
          title: `Invoice details needed for ${o.order_no}`,
          body: `${user.name} (Accounts) is waiting for the invoice details of ${o.order_no} (${o.client_name}). Please send them.`,
          kind: "warning",
          order_id: o.id,
          link: `order/${o.id}`,
        })),
      });

      const byCsm = new Map<number, typeof send>();
      for (const o of send) byCsm.set(o.created_by!, [...(byCsm.get(o.created_by!) ?? []), o]);
      const csms = await prisma.user.findMany({
        where: { id: { in: [...byCsm.keys()] }, is_active: true },
        select: { id: true, name: true, email: true },
      });
      for (const csm of csms) {
        if (!csm.email) continue;
        emailed++;
        // Not awaited: a slow mail server must not hold up the accountant's screen.
        sendInvoiceReminderEmail(csm.email, csm.name, byCsm.get(csm.id)!, user.name);
      }
    }

    return res.status(200).json({
      reminded: send.length,
      skipped_recent: recent.length,
      skipped_no_csm: noCsm.length,
      not_found: ids.length - orders.length,
      csms: new Set(send.map((o) => o.created_by)).size,
      /** CSMs with an email address on file, who were also emailed. */
      emailed,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const flagOrderItem = async (req: Request, res: Response) => {
  try {
    const parseResult = flagItemSchema.safeParse(req.body);
    if (!parseResult.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    const { is_flagged, flag_reason } = parseResult.data;
    const orderId = parseInt(req.params.orderId as string, 10);
    const itemId = parseInt(req.params.itemId as string, 10);
    const user = req.user!;

    const order = await prisma.order.findUnique({ where: { id: orderId } });
    if (!order) return res.status(404).json({ message: "Order not found" });
    if (user.role === "CSM" && !isTheirs(order.created_by, user.id)) {
      return res.status(403).json({ message: "Forbidden" });
    }

    // Capture who raised the flag before we clear it (needed to notify them on an admin reject).
    const priorItem = await prisma.orderItem.findUnique({ where: { id: itemId } });

    // In a transaction so the audit trigger can attribute the change: set_config is
    // transaction-scoped, so a bare update records the row with no user against it.
    const item = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      return tx.orderItem.update({
        where: { id: itemId },
        data: is_flagged
          ? { is_flagged: true, flag_reason, flagged_at: new Date(), flagged_by: user.id }
          : { is_flagged: false, flag_reason: null, flagged_at: null, flagged_by: null },
      });
    });

    const itemLabel = `#${item.s_no} — ${item.media} (${sizeText(item.width_inches, item.height_inches)}, qty ${Number(item.qty)})`;

    if (is_flagged) {
      // Raising a flag notifies the admin — this is the employee's append-only correction channel.
      await sendItemFlagEmail(order.order_no, user.name, itemLabel, flag_reason || "");
      await notifyRole(
        "ADMIN",
        `Line item flagged on ${order.order_no}`,
        `${user.name} flagged item ${itemLabel}: ${flag_reason || "(no note)"}`,
        "warning",
        order.id
      );
    } else if (user.role === "ADMIN" && priorItem?.flagged_by && priorItem.flagged_by !== user.id) {
      // Admin rejected a flag someone else raised — let the employee know it was reviewed and dismissed.
      await notifyUser(
        priorItem.flagged_by,
        `Flag rejected on ${order.order_no}`,
        `${user.name} reviewed and rejected your flag on item ${itemLabel}.`,
        "warning",
        order.id
      );
    }

    return res.status(200).json(serializeDecimals(item));
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const REMARK_LABELS: Record<string, string> = {
  Reprint: "Reprint", Sample: "Sample", UnderWarranty: "Under Warranty", FreeOfCost: "Free of Cost", Recce: "Recce order",
  Other: "Other", Revised: "Revised", ExtraAmount: "Extra Amount", LessAmount: "Less Amount",
};
const remarkName = (r: string | null | undefined) => (r ? REMARK_LABELS[r] ?? r : "Normal");

/** Statuses an adjustment can knock back to Pending once the invoice no longer matches. */
const INVOICED_STATUSES = new Set(["BillingCompleted", "PaymentReceived"]);

/** When an amount change unsettles an invoiced order, Accounts must fix the invoice. */
const notifyAccountsIfUnsettled = async (
  order: { id: number; order_no: string; client_name: string },
  before: string,
  after: string,
) => {
  if (!INVOICED_STATUSES.has(before) || after !== "Pending") return;
  await notifyRole("ACCOUNTS", `Invoice no longer matches on ${order.order_no}`, "An admin changed the billable amount. Check the invoice and correct it.", "warning", order.id);
  await queueWhatsAppRole(prisma, "ORDER_UPDATE", "ACCOUNTS", [order.order_no, order.client_name, "the billable amount changed, so the invoice needs correcting"], { type: "order", id: order.id })
    .catch((err) => console.error("WhatsApp ORDER_UPDATE could not be queued:", err?.message ?? err));
};

/** Tell the CSM who asked what the admin decided — in the app and on WhatsApp. */
const notifyRequesterOfDecision = async (
  order: { id: number; order_no: string; client_name: string },
  requesterId: number | null | undefined,
  outcome: string,
  rejected: boolean,
  note?: string | null,
) => {
  if (!requesterId) return;
  const body = note ? `${outcome}. Note: ${note}` : outcome;
  await notifyUser(requesterId, `Request ${rejected ? "rejected" : "approved"}: ${order.order_no}`, body, rejected ? "warning" : "success", order.id);
  await queueWhatsAppAfter("ORDER_UPDATE", [requesterId], [order.order_no, order.client_name, body], { type: "order", id: order.id });
};

/** Decides a line waiting as a reprint or warranty job: the admin's half of askForRedo. */
async function decideRedo(req: Request, res: Response, itemId: number, orderId: number, approve: boolean, note: string | null) {
  const user = req.user!;
  const line = await prisma.orderItem.findUnique({
    where: { id: itemId },
    include: { redoOf: { select: { s_no: true } }, order: { select: { id: true, order_no: true, client_name: true, status: true, date: true } } },
  });
  if (!line || line.order_id !== orderId) return res.status(404).json({ message: "Item not found" });
  const label = REDO_LABEL[line.redo_kind!]!;
  const waitingBefore = await waitingLines(orderId);
  const checkRate = approve && line.redo_kind !== "WARRANTY" && line.redo_by
    ? await lowRateCheck({ id: line.redo_by, role: "CSM" }, line.order.client_name, line.order.date, line.redo_reason)
    : undefined;
  const { item, after, kept, reconciliation } = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
    if (approve) {
      const done = await approveRedo(tx, itemId, user.id, note, checkRate);
      return { item: done.item, after: done.status, kept: false, reconciliation: done.reconciliation };
    }
    const done = await rejectRedo(tx, itemId, user.id, note);
    return { item: null, after: line.order.status as string, kept: done.kept, reconciliation: undefined };
  });
  const wasActive = line.order.status === "Active";
  if (approve) {
    if (reconciliation) {
      const { before, after: total, reopened } = reconciliation;
      const change = `${total > before ? "+" : "-"}₹${Math.abs(total - before).toFixed(2)}`;
      await notifyRole("ACCOUNTS", `Reprint on ${line.order.order_no} · ${change}`,
        `${reopened ? "Order reopened. " : ""}Line #${line.s_no} replaces #${line.redoOf?.s_no}. Order total changed from ₹${before.toFixed(2)} to ₹${total.toFixed(2)} (${change}). Reconcile invoices and payments.`,
        "warning", orderId);
    }
    if (item?.low_rate_state === "PENDING" && item.low_rate_by) {
      const asker = await prisma.user.findUnique({ where: { id: item.low_rate_by }, select: { id: true, name: true } });
      if (asker) await tellLowRates(orderId, asker, [itemId]);
    }
    await notifyNewMachineWork(orderId, waitingBefore);
    if (line.redo_kind !== "URGENT_REPRINT" && !line.production_completed) await tellProductionOfRedo(line.order, line, label);
    if (after === "Installed" && wasActive) await announceInstalled(line.order, user);
  }
  if (line.redo_by && line.redo_by !== user.id) {
    const asked = `Your ${label} request on item #${line.redoOf?.s_no ?? line.s_no}`;
    await notifyRequesterOfDecision(
      line.order,
      line.redo_by,
      approve ? `${asked} was approved. The new line is #${line.s_no}` : `${asked} was rejected. Line #${line.s_no} ${kept ? "stays as wasted, because its printing had begun" : "was removed"}`,
      !approve,
      note,
    );
  }
  if (!reconciliation) await notifyAccountsIfUnsettled(line.order, line.order.status, after);
  return res.status(200).json(serializeDecimals(item ?? { id: itemId, removed: !kept, redo_state: "REJECTED" }));
}

/** The Production Executive hears of a line that must be printed again. */
const tellProductionOfRedo = (order: { id: number; order_no: string }, line: any, label: string) =>
  notifyRole("PRODUCTION_MANAGER", `${label} on ${order.order_no}`, `Print ${itemLabelOf(line)} again: ${line.redo_reason || "no reason given"}.`.slice(0, 300), line.redo_kind === "URGENT_REPRINT" ? "warning" : "info", order.id).catch(() => {});

const ALREADY_DECIDED = "Someone else has already decided this request. Reload to see the answer.";
/** A request was decided by someone else between reading and saving. */
class AlreadyDecided extends Error {}

/**
 * PUT /api/orders/:orderId/items/:itemId/remark — admin only.
 * Setting a remark confirms it: a loss leaves the bill, Extra / Less change it. Clearing a
 * CSM's proposal rejects it, and the line is billed at its plain amount again.
 */
export const setItemLossRemark = async (req: Request, res: Response) => {
  try {
    const parseResult = itemLossRemarkSchema.safeParse(req.body);
    if (!parseResult.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parseResult.error) });
    const { remarks, decision_note } = parseResult.data;
    const itemId = parseInt(req.params.itemId as string, 10);
    const orderId = parseInt(req.params.orderId as string, 10);
    const user = req.user!;

    const existing = await prisma.orderItem.findUnique({
      where: { id: itemId },
      include: {
        redos: { where: { redo_state: "APPROVED", redo_kind: { in: ["REPRINT", "URGENT_REPRINT"] } }, select: { id: true } },
        order: { select: { id: true, order_no: true, client_name: true, status: true, is_lump_sum: true } },
      },
    });
    if (!existing || existing.order_id !== orderId) return res.status(404).json({ message: "Item not found" });
    const onlyWaiting = req.body?.only_waiting === true;
    // A line made again is its own request: any remark approves it, none rejects it (2026-12-29).
    if (existing.redo_state === "PENDING") return await decideRedo(req, res, itemId, orderId, remarks != null, decision_note?.trim() || null);
    if (onlyWaiting && existing.redo_state && (existing.remarks == null || existing.remarks_confirmed)) return res.status(409).json({ message: REDO_DECIDED });
    if (existing.is_transport && remarks && !AMOUNT_REMARKS.has(remarks) && remarks !== "Revised") return res.status(400).json({ message: "Transportation takes no remark." });
    const redoKind = existing.order.is_lump_sum ? null : redoKindOf(remarks, parseResult.data.urgent);
    const wasWaiting = existing.remarks != null && !existing.remarks_confirmed;
    if (redoKind && existing.remarks !== remarks) {
      if (wasWaiting) return res.status(409).json({ message: `A ${remarkName(existing.remarks)} request is waiting on this line. Approve or reject it first.` });
      // An admin choosing it approves in the same step.
      const waitingBefore = await waitingLines(orderId);
      const { item, after } = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
        const made = await askRedo(tx, itemId, redoKind, parseResult.data.remarks_other_text?.trim() || null, user.id);
        const done = await approveRedo(tx, made.id, user.id, decision_note);
        return { item: done.item, after: done.status };
      });
      await notifyNewMachineWork(orderId, waitingBefore);
      await tellProductionOfRedo(existing.order, item, REDO_LABEL[redoKind]!);
      await notifyAccountsIfUnsettled(existing.order, existing.order.status, after);
      return res.status(200).json(serializeDecimals(item));
    }
    if (isWarrantyRedo(existing)) return res.status(409).json({ message: "This is warranty work, so it stays free." });
    if (redoUnbilled(existing)) return res.status(409).json({ message: "This line was rejected, so it is on no bill." });
    if (existing.redos.length && remarks !== "Reprint") return res.status(409).json({ message: "Another line was printed in place of this one, so it stays off the bill." });
    if (existing.order.status === "Completed") return res.status(400).json({ message: "This order is closed." });

    // Someone else may have decided it since this screen was opened (owner, 2026-12-27).
    if (onlyWaiting && (existing.remarks == null || existing.remarks_confirmed)) return res.status(409).json({ message: ALREADY_DECIDED });

    // Revised comes from editing the line's size, qty or rate, not from this dialog.
    if (remarks === "Revised" && existing.remarks !== "Revised") {
      return res.status(400).json({ message: "To revise a line, edit its size, qty or rate on the order and choose Revised." });
    }
    // Extra / Less are whole-order now; an older line request can still be decided as it is.
    if (remarks && AMOUNT_REMARKS.has(remarks) && existing.remarks !== remarks) {
      return res.status(400).json({ message: WHOLE_ORDER_AMOUNT_MESSAGE });
    }
    const problem = lineRemarkProblem(parseResult.data, Number(existing.amount), false);
    if (problem) return res.status(400).json({ message: problem });

    const wasProposal = existing.remarks != null && !existing.remarks_confirmed;
    const proposer = wasProposal ? existing.remarks_set_by : null;
    const keepsProposal = wasProposal && remarks === existing.remarks;
    const before = existing.order.status;
    const cols = remarkColumns(parseResult.data);
    // Approving as asked keeps the CSM's reason, unless the admin wrote another.
    if (keepsProposal && !cols.remarks_other_text) cols.remarks_other_text = existing.remarks_other_text;

    const { item, after } = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      if (onlyWaiting) {
        const [now] = await tx.$queryRaw<{ remarks: string | null; remarks_confirmed: boolean }[]>`SELECT remarks::text, remarks_confirmed FROM "OrderItem" WHERE id = ${itemId} FOR UPDATE`;
        if (!now || now.remarks !== existing.remarks || now.remarks_confirmed) throw new AlreadyDecided();
      }
      const updated = await tx.orderItem.update({
        where: { id: itemId },
        data: {
          ...cols,
          original_amount: remarks === "Revised" ? existing.original_amount : null,
          // Approving a proposal keeps who proposed it and when.
          remarks_set_at: remarks ? (keepsProposal ? existing.remarks_set_at : new Date()) : null,
          remarks_set_by: remarks ? (keepsProposal ? existing.remarks_set_by : user.id) : null,
          remarks_confirmed: remarks ? true : false,
          remarks_confirmed_at: remarks ? new Date() : null,
          remarks_confirmed_by: remarks ? user.id : null,
        },
      });
      // Confirming or rejecting changes the billable total the invoices are reconciled against.
      const after = await recomputeOrderStatus(tx, updated.order_id);
      return { item: updated, after };
    });

    if (proposer && proposer !== user.id) {
      const asked = remarkName(existing.remarks);
      const figure = remarks && AMOUNT_REMARKS.has(remarks) ? ` at ${inr2(Number(cols.adjustment_amount))}` : "";
      const outcome = !remarks
        ? `Your ${asked} request on item #${existing.s_no} was rejected`
        : keepsProposal
          ? `Your ${asked} request on item #${existing.s_no} was approved${figure}`
          : `Your ${asked} request on item #${existing.s_no} was changed to ${remarkName(remarks)}${figure}`;
      await notifyRequesterOfDecision(existing.order, proposer, outcome, !remarks, decision_note);
    }
    await notifyAccountsIfUnsettled(existing.order, before, after);

    return res.status(200).json(serializeDecimals(item));
  } catch (err) {
    if (err instanceof AlreadyDecided) return res.status(409).json({ message: ALREADY_DECIDED });
    if (err instanceof RedoRefused) return res.status(err.status).json({ message: err.message });
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * POST /api/orders/:orderId/items/:itemId/adjustment-request — the order's CSM asks for an
 * Extra / Less Amount on a saved line. Billed at the plain amount until an admin decides.
 */
export const requestItemAdjustment = async (req: Request, res: Response) => {
  try {
    const parsed = itemAdjustmentRequestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const { type, reason } = parsed.data;
    const itemId = parseInt(req.params.itemId as string, 10);
    const orderId = parseInt(req.params.orderId as string, 10);
    const user = req.user!;
    if (AMOUNT_REMARKS.has(type)) return res.status(400).json({ message: WHOLE_ORDER_AMOUNT_MESSAGE });

    const item = await prisma.orderItem.findUnique({
      where: { id: itemId },
      include: { redos: { where: { redo_state: "PENDING" }, select: { s_no: true } }, order: { select: { id: true, order_no: true, client_name: true, status: true, created_by: true, is_lump_sum: true } } },
    });
    if (!item || item.order_id !== orderId) return res.status(404).json({ message: "Item not found" });
    if (!isTheirs(item.order.created_by, user.id)) {
      return res.status(403).json({ message: "Only the order's CSM can request a change to this line." });
    }
    // Reprint and warranty work are a new line, made at once and waiting for approval (2026-12-29).
    if (type === "Reprint" && item.order.is_lump_sum) return res.status(400).json({ message: "Lump-sum orders have no lines to reprint." });
    const redoKind = item.order.is_lump_sum ? null : redoKindOf(type, parsed.data.urgent);
    if (redoKind) {
      const instead = parsed.data.reprint_item?.media;
      const outward = instead && instead.trim().toLowerCase() !== item.media.trim().toLowerCase() ? await outwardProblem(user.role, [instead]) : null;
      if (outward) return res.status(400).json({ message: outward });
      const waitingBefore = await waitingLines(orderId);
      const made = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
        return askRedo(tx, itemId, redoKind, reason, user.id, parsed.data.reprint_item);
      });
      const label = REDO_LABEL[redoKind]!;
      await notifyApprovers({
        kinds: [kindOfRemark(type)],
        parties: [user.id],
        title: `${label} requested on ${item.order.order_no}`,
        body: `${user.name} asked for ${label} on item #${item.s_no} (${item.media}) as #${made.s_no} (${made.media}, qty ${made.qty}): ${reason}`.slice(0, 300),
        orderId: item.order.id,
        adminLink: `review/line_remark/${made.id}`,
        item: `line_remark/${made.id}`,
      });
      // An urgent one is printed before its approval.
      if (redoKind === "URGENT_REPRINT") {
        await notifyNewMachineWork(orderId, waitingBefore);
        await tellProductionOfRedo(item.order, made, label);
      }
      return res.status(200).json(serializeDecimals(made));
    }
    if (item.is_transport) return res.status(400).json({ message: "Transportation takes no remark." });
    if (item.redos.length) return res.status(409).json({ message: `Line ${item.redos[0]!.s_no}, made again from this one, waits for approval. Wait for that answer first.` });
    if (item.redo_state && (redoUnbilled(item) || isWarrantyRedo(item))) return res.status(409).json({ message: "This line is on no bill, so it needs no remark." });
    if (item.order.status === "Completed") return res.status(400).json({ message: "This order is closed." });
    if (item.remarks) {
      return res.status(409).json({
        message: item.remarks_confirmed
          ? `This line already has ${remarkName(item.remarks)}. Ask an admin to change it.`
          : `A ${remarkName(item.remarks)} request is already waiting on this line.`,
      });
    }
    const problem = lineRemarkProblem({ remarks: type, remarks_other_text: reason }, Number(item.amount), false);
    if (problem) return res.status(400).json({ message: problem });

    const updated = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      return tx.orderItem.update({
        where: { id: itemId },
        data: {
          remarks: type,
          remarks_other_text: reason,
          adjustment_amount: null,
          original_amount: null,
          remarks_set_at: new Date(),
          remarks_set_by: user.id,
          remarks_confirmed: false,
          remarks_confirmed_at: null,
          remarks_confirmed_by: null,
        },
      });
    });

    await notifyApprovers({
      kinds: [kindOfRemark(type)],
      parties: [user.id],
      title: `${remarkName(type)} requested on ${item.order.order_no}`,
      body: `${user.name} asked for ${remarkName(type)} on item #${item.s_no} (${item.media}): ${reason}`.slice(0, 300),
      orderId: item.order.id,
      adminLink: `review/line_remark/${item.id}`,
      item: `line_remark/${item.id}`,
    });
    return res.status(200).json(serializeDecimals(updated));
  } catch (err) {
    if (err instanceof RedoRefused) return res.status(err.status).json({ message: err.message });
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** The approved billable value of one store, for capping a Less Amount. */
const storeBillable = async (orderId: number, storeId: number, excludeAdjustmentId?: number) => {
  const [items, adjustments] = await Promise.all([
    prisma.orderItem.findMany({ where: { order_id: orderId, order_store_id: storeId } }),
    prisma.orderAdjustment.findMany({
      where: {
        order_id: orderId,
        order_store_id: storeId,
        status: "Approved",
        ...(excludeAdjustmentId ? { id: { not: excludeAdjustmentId } } : {}),
      },
    }),
  ]);
  return computeTotals(items, adjustments).total_amount;
};

/**
 * POST /api/orders/:id/adjustments — a whole-order Extra / Less Amount on one store.
 * From the order's CSM it is a request; from an admin it is approved at once.
 */
export const createOrderAdjustment = async (req: Request, res: Response) => {
  try {
    const parsed = orderAdjustmentSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const { order_store_id, type, amount, reason } = parsed.data;
    const orderId = parseInt(req.params.id as string, 10);
    const user = req.user!;
    const isAdmin = user.role === "ADMIN";

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { stores: { select: { id: true, s_no: true, store_name: true } } },
    });
    if (!order) return res.status(404).json({ message: "Order not found" });
    if (!isAdmin && !isTheirs(order.created_by, user.id)) {
      return res.status(403).json({ message: "Only the order's CSM can ask for an amount change." });
    }
    if (order.status === "Completed") return res.status(400).json({ message: "This order is closed." });
    const store = order.stores.find((st) => st.id === order_store_id);
    if (!store) return res.status(400).json({ message: "That store is not on this order." });

    if (type === "LessAmount") {
      const cap = await storeBillable(orderId, order_store_id);
      if (amount > cap) {
        return res.status(400).json({ message: `The Less Amount cannot be more than ${store.store_name}'s ${inr2(cap)}.` });
      }
    }

    const before = order.status;
    const { adjustment, after } = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      const adjustment = await tx.orderAdjustment.create({
        data: {
          order_id: orderId,
          order_store_id,
          type,
          amount,
          requested_amount: isAdmin ? null : amount,
          reason,
          status: isAdmin ? "Approved" : "Requested",
          requested_by: user.id,
          decided_by: isAdmin ? user.id : null,
          decided_at: isAdmin ? new Date() : null,
        },
      });
      const after = isAdmin ? await recomputeOrderStatus(tx, orderId) : order.status;
      return { adjustment, after };
    });

    if (isAdmin) await notifyAccountsIfUnsettled(order, before, after);
    else await notifyApproversOfAdjustmentRequest(order, user, `${remarkName(type)} of ${inr2(amount)} on the whole order (${store.store_name})`, [type], `adjustment/${adjustment.id}`);

    return res.status(201).json(serializeDecimals(adjustment));
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * PATCH /api/orders/:orderId/adjustments/:adjustmentId — admin approves (optionally at a
 * different figure) or rejects. Rejecting an approved one takes it back off the bill.
 */
export const decideOrderAdjustment = async (req: Request, res: Response) => {
  try {
    const parsed = decideAdjustmentSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const { action, amount, note } = parsed.data;
    const orderId = parseInt(req.params.orderId as string, 10);
    const adjustmentId = parseInt(req.params.adjustmentId as string, 10);
    const user = req.user!;

    const adj = await prisma.orderAdjustment.findUnique({
      where: { id: adjustmentId },
      include: {
        order: { select: { id: true, order_no: true, client_name: true, status: true } },
        orderStore: { select: { store_name: true } },
      },
    });
    if (!adj || adj.order_id !== orderId) return res.status(404).json({ message: "Adjustment not found" });
    if (adj.order.status === "Completed") return res.status(400).json({ message: "This order is closed." });
    if (adj.status === "Rejected") return res.status(409).json({ message: "This request was already rejected." });
    const onlyWaiting = req.body?.only_waiting === true;
    if (onlyWaiting && adj.status !== "Requested") return res.status(409).json({ message: ALREADY_DECIDED });

    const figure = action === "approve" ? (amount ?? Number(adj.amount)) : Number(adj.amount);
    if (action === "approve" && adj.type === "LessAmount") {
      const cap = await storeBillable(orderId, adj.order_store_id, adj.id);
      if (figure > cap) {
        return res.status(400).json({ message: `The Less Amount cannot be more than ${adj.orderStore.store_name}'s ${inr2(cap)}.` });
      }
    }

    const before = adj.order.status;
    const { updated, after } = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      if (onlyWaiting) {
        const [now] = await tx.$queryRaw<{ status: string }[]>`SELECT status::text FROM "OrderAdjustment" WHERE id = ${adjustmentId} FOR UPDATE`;
        if (now?.status !== "Requested") throw new AlreadyDecided();
      }
      const updated = await tx.orderAdjustment.update({
        where: { id: adjustmentId },
        data: {
          status: action === "approve" ? "Approved" : "Rejected",
          amount: figure,
          decided_by: user.id,
          decided_at: new Date(),
          decision_note: note?.trim() || null,
        },
      });
      const after = await recomputeOrderStatus(tx, orderId);
      return { updated, after };
    });

    if (adj.status === "Requested" && adj.requested_by && adj.requested_by !== user.id) {
      const what = `${remarkName(adj.type)} request (${adj.orderStore.store_name})`;
      const outcome = action === "approve" ? `Your ${what} was approved at ${inr2(figure)}` : `Your ${what} was rejected`;
      await notifyRequesterOfDecision(adj.order, adj.requested_by, outcome, action === "reject", note);
    }
    await notifyAccountsIfUnsettled(adj.order, before, after);

    return res.status(200).json(serializeDecimals(updated));
  } catch (err) {
    if (err instanceof AlreadyDecided) return res.status(409).json({ message: ALREADY_DECIDED });
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/* ─── Email Export ──────────────────────────────────────────────── */

/**
 * Generate the same XLSX as exportOrders but email it as an attachment instead of
 * downloading. Saves the recipient address for autocomplete.
 */
export const emailExport = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const to = reportRecipient(req, res);
    if (!to) return;
    const where = await filteredOrders(req, req.body);
    const { buffer, orderCount, itemCount } = await buildOrdersExport(where, hidesMoney(user.role), req.fy?.start_year, req.body, await tagsBranch(user));
    await emailReport(req, to, { data: buffer, filename: `orders_${new Date().toISOString().split("T")[0]}.xlsx` }, "Orders", `with ${orderCount} order${orderCount === 1 ? "" : "s"} and ${itemCount} line item${itemCount === 1 ? "" : "s"}`);
    return res.status(200).json({
      message: `Export emailed to ${to} successfully.`,
      orders_count: orderCount,
      items_count: itemCount,
    });
  } catch (err) {
    return emailFailed(res, err);
  }
};

/** Autocomplete recently-used email recipients for the current user. */
export const getRecentRecipients = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const q = String(req.query.q || "").toLowerCase();
    const recipients = await prisma.emailRecipient.findMany({
      where: {
        used_by: user.id,
        ...(q ? { email: { contains: q, mode: "insensitive" as const } } : {}),
      },
      orderBy: { used_at: "desc" },
      take: 10,
    });
    return res.status(200).json(recipients.map((r) => r.email));
  } catch (err) {
    return res.status(500).json({ message: "Internal server error" });
  }
};
