import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import type { AuthUser } from "../middlewares/auth.middleware";
import { currentBranch, peopleOf } from "../utils/branch-scope";
import { prisma } from "../utils/prisma";
import { invokeHandler } from "../utils/invoke-handler";
import { serializeDecimals } from "../utils/serialize";
import { waitingCards } from "../utils/rate-card-approval";
import {
  APPROVAL_KINDS,
  approvalLabel,
  approverSeesMoney,
  isApprovalKind,
  kindOfChange,
  kindOfName,
  kindOfPayment,
  kindOfRemark,
  kindsOf,
  permissionRow,
  type ApprovalKind,
} from "../utils/approval-kinds";
import { adjustmentInclude, adjustmentRow, approveChangeRequest, changeRow, fail, HttpError, lineRemarkInclude, lineRemarkRow, rejectChangeRequest, requestInclude, withAskers } from "./change-requests.controller";
import { WAITING_REMARK } from "../utils/redo";
import { remarkOfRedo } from "../utils/order-redo";
import { decideOrderAdjustment, setItemLossRemark } from "./orders.controller";
import { approveNameRequest, listEntries, rejectNameRequest } from "./master-library.controller";
import { approveCard, rejectCard } from "./rate-cards.controller";
import { decideLowRates } from "./low-rate.controller";
import { waitingLowRates } from "../services/low-rate";
import { downloadAttachment, transition } from "./payment-requests.controller";
import { approveException, rejectException } from "./order-blocks.controller";
import { decideClientAccess } from "./client-access.controller";
import { approveCloseRequest, rejectCloseRequest } from "./billing.controller";
import { approveLumpSum, rejectLumpSum } from "./lump-sum.controller";
import { approveCreditNote, rejectCreditNote } from "./credit-notes.controller";
import { inr } from "./accounts.controller";
import { sendNoteFile } from "./credit-note-files.controller";
import { approveDay, approveLeave, rejectDay, rejectLeave, uniformsTaken } from "./csm-requests.controller";
import { CSM_LEAVE_WAITING } from "../utils/csm-requests";
import { leaveDates } from "../services/csm-leave";
import { sendsBack } from "../services/approval-returns";
import { sendBackAdjustment, sendBackCloseShort, sendBackLineRemark } from "./send-back.controller";

/**
 * Requests decided by someone other than an Admin (owner, 2026-12-27): the Operations Head, and
 * anyone given a kind in Master Library > Permission. This is the only way in for them. Every
 * decision is checked here against the person's permissions, then made by the very handler an
 * Admin's decision uses, so the same rules, messages and history apply.
 */

const SOURCES = ["change", "adjustment", "line_remark", "name", "rate_card", "payment", "order_block", "client_access", "close_short", "lump_sum", "low_rate", "credit_note", "csm_day", "csm_leave"] as const;
type Source = (typeof SOURCES)[number];

const person = { select: { id: true, name: true } } as const;
const orderSel = { select: { id: true, order_no: true, client_name: true } } as const;

/** The approver as the Admin's handlers expect them, for one decision they were just allowed. */
const standIn = (u: AuthUser): AuthUser => ({ ...u, role: "ADMIN", is_super_admin: false, view_only: undefined, acting_role: u.role });

/* ------------------------------------------------------------------ the queue */

interface Row {
  source: Source;
  id: number;
  kind: ApprovalKind;
  label: string;
  title: string;
  order: { id: number; order_no: string; client_name: string } | null;
  client: string | null;
  requester: { id: number; name: string } | null;
  created_at: Date | string;
  summary: string;
  reason: string;
  amount: number | null;
  /** Asked by, or for, this person, so someone else must decide it. */
  mine: boolean;
  /** What the kind's own screen needs: a name request, a rate card, or a payment. */
  data: unknown;
}

/** Everything waiting of these kinds, oldest first. */
async function waitingRows(user: AuthUser, kinds: ApprovalKind[]): Promise<Row[]> {
  const has = (...k: ApprovalKind[]) => k.some((x) => kinds.includes(x));
  const money = approverSeesMoney(user.role);
  const row = (r: Omit<Row, "label" | "mine"> & { parties?: (number | null | undefined)[] }): Row => {
    const { parties, ...rest } = r;
    return { ...rest, label: approvalLabel(r.kind), mine: [r.requester?.id, ...(parties ?? [])].includes(user.id) };
  };
  const none = Promise.resolve([] as never[]);
  // These two hang on no order, so a branch's are told by who asked.
  const branch = currentBranch();
  const askedHere = branch === null ? {} : { requester: peopleOf(branch) };
  const keepHere = async <T extends { requested_by: number | null }>(xs: T[]) => {
    if (branch === null || !xs.length) return xs;
    const here = new Set((await prisma.user.findMany({ where: { id: { in: xs.flatMap((x) => x.requested_by ?? []) } }, select: { id: true } })).map((u) => u.id));
    return xs.filter((x) => x.requested_by && here.has(x.requested_by));
  };

  const [changes, adjustments, lines, names, cards, payments, holds, borrows, closes, lumps, lowRates, credits, csmDays, csmLeaves] = await Promise.all([
    has("ORDER_CHANGE", "COMBINE_ORDERS", "REOPEN_ORDER", "CANCEL_ORDER", "OTHER_REQUEST")
      ? prisma.changeRequest.findMany({ where: { status: "PENDING" }, include: requestInclude, take: 500 })
      : none,
    has("LESS_AMOUNT", "EXTRA_AMOUNT") ? prisma.orderAdjustment.findMany({ where: { status: "Requested" }, include: adjustmentInclude, take: 500 }) : none,
    has("REPRINT", "SAMPLE", "UNDER_WARRANTY", "FREE_OF_COST", "RECCE_ORDER", "OTHER_REQUEST", "LESS_AMOUNT", "EXTRA_AMOUNT", "ORDER_CHANGE")
      ? prisma.orderItem.findMany({ where: WAITING_REMARK, include: lineRemarkInclude, take: 500 }).then(withAskers)
      : none,
    has("AREA_NAME", "LINE_ITEM", "NEW_CLIENT")
      ? prisma.masterNameRequest.findMany({ where: { status: "PENDING", waits_for_id: null, ...askedHere }, include: { requester: person, decider: person }, take: 300 })
      : none,
    has("RATE_CARD") ? waitingCards({}) : none,
    has("PAYMENT_NO_DETAILS", "PAYMENT_OVER_LIMIT")
      ? prisma.paymentRequest.findMany({
          where: { status: "ADMIN_REVIEW", order: { is_general: false } },
          include: { order: orderSel, requester: person, payee: person, attachments: { where: { deleted_at: null }, select: { id: true, kind: true, original_name: true, mime: true } } },
          take: 300,
        })
      : none,
    has("CLIENT_HOLD") ? prisma.orderBlockException.findMany({ where: { status: "PENDING" }, take: 300 }).then(keepHere) : none,
    has("CLIENT_ACCESS")
      ? prisma.clientAccessRequest.findMany({ where: { status: "PENDING" }, include: { client: { select: { name: true } }, requester: person, owner: person }, take: 300 })
      : none,
    has("CLOSE_SHORT") ? prisma.closeRequest.findMany({ where: { status: "Requested" }, include: { order: orderSel, requester: person }, take: 300 }) : none,
    has("LUMP_SUM") ? prisma.lumpSumRequest.findMany({ where: { status: "Requested" }, include: { requester: person, csm: person }, take: 300 }) : none,
    has("RATE_CARD") ? waitingLowRates() : none,
    has("CREDIT_NOTE")
      ? prisma.creditNote.findMany({ where: { status: "REQUESTED" }, include: { invoice: { select: { invoice_no: true, order: orderSel } }, asker: person, lines: { select: { media: true, amount: true }, orderBy: { id: "asc" } }, files: { select: { id: true, file_name: true, mime: true }, orderBy: { id: "asc" } } }, take: 300 })
      : none,
    has("CSM_VISIT", "NO_UNIFORM") ? prisma.csmDayRequest.findMany({ where: { status: "PENDING" }, include: { user: person }, take: 300 }) : none,
    has("CSM_LEAVE") ? prisma.csmLeave.findMany({ where: CSM_LEAVE_WAITING, include: { user: person, cover: person }, take: 300 }) : none,
  ]);
  const uniforms = await uniformsTaken(csmDays);
  const holders = holds.length
    ? new Map((await prisma.user.findMany({ where: { id: { in: holds.flatMap((h) => (h.requested_by ? [h.requested_by] : [])) } }, select: { id: true, name: true } })).map((u) => [u.id, u]))
    : new Map<number, { id: number; name: string }>();

  const fromQueue = (r: ReturnType<typeof changeRow>, source: Source, kind: ApprovalKind) =>
    row({
      source,
      id: r.id,
      kind,
      title: r.order.order_no,
      order: { id: r.order.id, order_no: r.order.order_no, client_name: r.order.client_name },
      client: r.order.client_name,
      requester: r.requester,
      created_at: r.created_at,
      summary: r.summary,
      reason: r.reason,
      amount: money ? r.amount : null,
      data: null,
    });

  const rows: Row[] = [
    ...changes.map((c) => fromQueue(changeRow(c), "change", kindOfChange(c.kind))),
    ...adjustments.map((a) => fromQueue(adjustmentRow(a) as unknown as ReturnType<typeof changeRow>, "adjustment", kindOfRemark(a.type))),
    ...lines.map((i) => fromQueue(lineRemarkRow(i, money) as unknown as ReturnType<typeof changeRow>, "line_remark", kindOfRemark(i.redo_state === "PENDING" ? remarkOfRedo(i.redo_kind!) : i.remarks!))),
    ...names.map((n) =>
      row({ source: "name", id: n.id, kind: kindOfName(n.kind), title: n.name, order: null, client: null, requester: n.requester, created_at: n.created_at, summary: "", reason: n.note ?? "", amount: null, data: n }),
    ),
    ...cards.map((c) =>
      row({
        source: "rate_card",
        id: c.client.id,
        kind: "RATE_CARD",
        title: c.client.name,
        order: null,
        client: c.client.name,
        requester: c.by[0] ?? null,
        parties: c.by.map((b) => b.id),
        created_at: c.since,
        summary: `${c.rates.length} rate${c.rates.length === 1 ? "" : "s"} waiting`,
        reason: "",
        amount: null,
        data: c,
      }),
    ),
    ...payments.map((p) =>
      row({
        source: "payment",
        id: p.id,
        kind: kindOfPayment(p),
        title: p.order.order_no,
        order: p.order,
        client: p.order.client_name,
        requester: p.requester,
        parties: [p.payee_id],
        created_at: p.status_changed_at,
        summary: `Pay ${p.payee?.name ?? p.payee_name ?? p.requester?.name ?? "the requester"}${p.upi_id ? ` on ${p.upi_id}` : p.upi_method === "QR" ? " on their QR" : ""}`,
        reason: [p.purpose, p.remarks].filter(Boolean).join(". "),
        amount: Number(p.amount),
        data: { category: p.category, files: p.attachments.map((f) => ({ id: f.id, kind: f.kind, name: f.original_name, mime: f.mime, url: `/approvals/payment/${p.id}/files/${f.id}` })) },
      }),
    ),
    ...holds.map((h) =>
      row({ source: "order_block", id: h.id, kind: "CLIENT_HOLD", title: h.client_name, order: null, client: h.client_name, requester: (h.requested_by && holders.get(h.requested_by)) || null, created_at: h.created_at, summary: "One new order while the client is on hold", reason: h.reason, amount: null, data: null }),
    ),
    ...borrows.map((b) =>
      row({ source: "client_access", id: b.id, kind: "CLIENT_ACCESS", title: b.client.name, order: null, client: b.client.name, requester: b.requester, created_at: b.created_at, summary: `One order on ${b.owner?.name ?? "another CSM"}'s client`, reason: b.reason ?? "", amount: null, data: null }),
    ),
    ...closes.map((c) =>
      row({ source: "close_short", id: c.id, kind: "CLOSE_SHORT", title: c.order.order_no, order: c.order, client: c.order.client_name, requester: c.requester, created_at: c.created_at, summary: "Close the order with this much not received. It is written off.", reason: c.reason, amount: Number(c.short_amount), data: null }),
    ),
    ...lumps.map((l) =>
      row({ source: "lump_sum", id: l.id, kind: "LUMP_SUM", title: l.client_name, order: null, client: l.client_name, requester: l.requester, parties: [l.csm_user_id], created_at: l.created_at, summary: `${l.store_name}, ${l.location}. For ${l.csm.name}.`, reason: l.description, amount: Number(l.amount), data: null }),
    ),
    ...credits.map((c) =>
      row({ source: "credit_note", id: c.id, kind: "CREDIT_NOTE", title: c.invoice.order.order_no, order: c.invoice.order, client: c.invoice.order.client_name, requester: c.asker, created_at: c.created_at, summary: `Bill ${c.invoice.invoice_no}. ${c.kind === "REBILL" ? "The work is billed again." : "The bill is lowered for good."} Before tax.${c.lines.length ? ` For ${c.lines.map((l) => `${l.media} ${inr(Number(l.amount))}`).join(", ")}.` : " A lump sum."}${c.note_no && c.issued_on ? ` Approving it issues credit note ${c.note_no}, dated ${leaveDates({ from_date: c.issued_on, to_date: c.issued_on })}.` : ""}`, reason: c.reason, amount: Number(c.amount), data: { files: c.files.map((f) => ({ id: f.id, name: f.file_name, mime: f.mime, url: `/approvals/credit_note/${c.id}/files/${f.id}` })) } }),
    ),
    ...csmDays.map((r) => {
      const day = leaveDates({ from_date: r.day, to_date: r.day });
      const taken = uniforms.get(r.id) ?? 0;
      return row({ source: "csm_day", id: r.id, kind: r.kind === "VISIT" ? "CSM_VISIT" : "NO_UNIFORM", title: r.user.name, order: null, client: r.client_name, requester: r.user, created_at: r.created_at, summary: r.kind === "VISIT" ? `${day}, ${r.client_name}, ${r.area}` : `${day}. ${taken} allowed already that month.`, reason: r.reason, amount: null, data: null });
    }),
    ...csmLeaves.map((l) =>
      row({ source: "csm_leave", id: l.id, kind: "CSM_LEAVE", title: l.user.name, order: null, client: null, requester: l.user, parties: [l.cover_id], created_at: l.created_at, summary: `${l.urgent ? "Urgent. " : ""}${leaveDates(l)}. ${l.status === "WITH_ADMIN" ? `${l.cover?.name} covers the work.` : l.status === "COVER_REFUSED" ? `${l.cover?.name} cannot cover it: pick another CSM.` : `${l.cover?.name} has not answered yet.`}`, reason: l.reason, amount: null, data: { user_id: l.user_id, cover_id: l.cover_id, from: l.from_date.toISOString().slice(0, 10), to: l.to_date.toISOString().slice(0, 10), needs_cover: l.status !== "WITH_ADMIN" } }),
    ),
    ...lowRates.map((o) =>
      row({
        source: "low_rate",
        id: o.order.id,
        kind: "RATE_CARD",
        title: o.order.order_no,
        order: o.order,
        client: o.order.client_name,
        requester: o.by[0] ?? null,
        parties: o.by.map((b) => b.id),
        created_at: o.since,
        summary: `${o.lines.length} line${o.lines.length === 1 ? "" : "s"} below the allowed rate. The order is made; its bill waits.`,
        reason: o.reason ?? "",
        amount: null,
        data: o,
      }),
    ),
  ];
  return rows.filter((r) => kinds.includes(r.kind)).sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
}

/** GET /api/approvals/mine: the kinds this person may approve, with how many wait. */
export const myApprovals = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const kinds = await kindsOf(user);
    const rows = kinds.length ? await waitingRows(user, kinds) : [];
    const open = rows.filter((r) => !r.mine);
    return res.json({ kinds: kinds.map((key) => ({ key, label: approvalLabel(key), count: open.filter((r) => r.kind === key).length })), total: open.length });
  } catch (err) {
    return fail(res, err, "myApprovals");
  }
};

/** GET /api/approvals/queue: every request waiting that this person may approve. */
export const approvalQueue = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const kinds = await kindsOf(user);
    const rows = kinds.length ? await waitingRows(user, kinds) : [];
    return res.json(serializeDecimals({ kinds: kinds.map((key) => ({ key, label: approvalLabel(key) })), sees_money: approverSeesMoney(user.role), requests: rows }));
  } catch (err) {
    return fail(res, err, "approvalQueue");
  }
};

/** GET /api/approvals/names/:kind: the names already stored, to spot a repeat before adding one. */
export const storedNames = async (req: Request, res: Response) => {
  try {
    const kind = String(req.params.kind);
    const needed: ApprovalKind = kind === "clients" ? "NEW_CLIENT" : kind === "media" ? "LINE_ITEM" : "AREA_NAME";
    if (!(await kindsOf(req.user!)).includes(needed)) throw new HttpError(403, "You do not have permission to approve this.");
    const r = await invokeHandler(listEntries, standIn(req.user!), { params: { kind } });
    if (r.status >= 400) return res.status(r.status).json(r.body);
    // The Operations Head sees every client, so may compare a request with one (2026-12-28).
    const full = kind === "clients" && req.user!.role === "OPERATIONS_HEAD";
    // Only what tells one name from another: no contacts, rates or settings.
    const entries = (r.body.entries as Record<string, unknown>[]).map((e) => ({
      id: e.id, name: e.name, is_active: e.is_active, code: e.code ?? null, short_name: e.short_name ?? null, district: e.district ?? null, state: e.state ?? null, usage: 0, uses: {},
      ...(full ? { address: e.address, state: e.state, gstin: e.gstin, contact_person: e.contact_person, contact_number: e.contact_number, email: e.email, csm_name: e.csm_name } : {}),
    }));
    return res.json({ entries });
  } catch (err) {
    return fail(res, err, "storedNames");
  }
};

/* ------------------------------------------------------------------ deciding */

interface Waiting {
  kind: ApprovalKind;
  waiting: boolean;
  /** Who asked, and anyone it is for: none of them may decide it. */
  parties: (number | null | undefined)[];
  orderId?: number;
  /** A line remark as the CSM asked for it. */
  remark?: { type: string; reason: string | null; amount: number | null };
}

/** Whether a request that hangs on no order is this branch's to decide: true for head office. */
const askedInBranch = async (userId: number | null | undefined) => currentBranch() === null || (userId != null && (await prisma.user.count({ where: { id: userId } })) > 0);

/** The request as it stands now, or null when there is none. The kind comes from the row, never from the caller. */
async function load(source: Source, id: number): Promise<Waiting | null> {
  switch (source) {
    case "change": {
      const r = await prisma.changeRequest.findUnique({ where: { id } });
      return r && { kind: kindOfChange(r.kind), waiting: r.status === "PENDING", parties: [r.requested_by] };
    }
    case "adjustment": {
      const r = await prisma.orderAdjustment.findUnique({ where: { id } });
      return r && { kind: kindOfRemark(r.type), waiting: r.status === "Requested", parties: [r.requested_by], orderId: r.order_id };
    }
    case "line_remark": {
      const r = await prisma.orderItem.findUnique({ where: { id }, select: { order_id: true, remarks: true, remarks_confirmed: true, remarks_set_by: true, remarks_other_text: true, adjustment_amount: true, redo_kind: true, redo_state: true, redo_by: true, redo_reason: true } });
      if (r?.redo_state && (r.redo_state !== "APPROVED" || !r.remarks || r.remarks_confirmed)) {
        const type = remarkOfRedo(r.redo_kind!);
        return { kind: kindOfRemark(type), waiting: r.redo_state === "PENDING", parties: [r.redo_by], orderId: r.order_id, remark: { type, reason: r.redo_reason, amount: null } };
      }
      return r?.remarks ? { kind: kindOfRemark(r.remarks), waiting: !r.remarks_confirmed, parties: [r.remarks_set_by], orderId: r.order_id, remark: { type: r.remarks, reason: r.remarks_other_text, amount: r.adjustment_amount == null ? null : Number(r.adjustment_amount) } } : null;
    }
    case "name": {
      const r = await prisma.masterNameRequest.findUnique({ where: { id } });
      if (!(await askedInBranch(r?.requested_by))) return null;
      return r && { kind: kindOfName(r.kind), waiting: r.status === "PENDING", parties: [r.requested_by] };
    }
    case "rate_card": {
      const rates = await prisma.rateCard.findMany({ where: { client_id: id, status: "PENDING" }, select: { created_by: true } });
      return { kind: "RATE_CARD", waiting: rates.length > 0, parties: rates.map((r) => r.created_by) };
    }
    case "payment": {
      const r = await prisma.paymentRequest.findUnique({ where: { id }, include: { order: { select: { is_general: true } } } });
      // General expenses keep their own approvers.
      return r && !r.order.is_general ? { kind: kindOfPayment(r), waiting: r.status === "ADMIN_REVIEW", parties: [r.requested_by, r.payee_id] } : null;
    }
    case "order_block": {
      const r = await prisma.orderBlockException.findUnique({ where: { id } });
      if (!(await askedInBranch(r?.requested_by))) return null;
      return r && { kind: "CLIENT_HOLD", waiting: r.status === "PENDING", parties: [r.requested_by] };
    }
    case "client_access": {
      const r = await prisma.clientAccessRequest.findUnique({ where: { id } });
      return r && { kind: "CLIENT_ACCESS", waiting: r.status === "PENDING", parties: [r.requester_id] };
    }
    case "close_short": {
      const r = await prisma.closeRequest.findUnique({ where: { id } });
      return r && { kind: "CLOSE_SHORT", waiting: r.status === "Requested", parties: [r.requested_by] };
    }
    case "lump_sum": {
      const r = await prisma.lumpSumRequest.findUnique({ where: { id } });
      return r && { kind: "LUMP_SUM", waiting: r.status === "Requested", parties: [r.requested_by, r.csm_user_id] };
    }
    case "credit_note": {
      const r = await prisma.creditNote.findUnique({ where: { id } });
      return r && { kind: "CREDIT_NOTE", waiting: r.status === "REQUESTED", parties: [r.asked_by] };
    }
    case "csm_day": {
      const r = await prisma.csmDayRequest.findUnique({ where: { id } });
      return r && { kind: r.kind === "VISIT" ? "CSM_VISIT" : "NO_UNIFORM", waiting: r.status === "PENDING", parties: [r.user_id] };
    }
    case "csm_leave": {
      const r = await prisma.csmLeave.findUnique({ where: { id } });
      return r && { kind: "CSM_LEAVE", waiting: r.status === "WITH_ADMIN" || (r.urgent && (r.status === "WITH_COVER" || r.status === "COVER_REFUSED")), parties: [r.user_id, r.cover_id] };
    }
    case "low_rate": {
      const lines = await prisma.orderItem.findMany({ where: { order_id: id, low_rate_state: { not: null } }, select: { low_rate_state: true, low_rate_by: true } });
      const open = lines.filter((l) => l.low_rate_state === "PENDING");
      return lines.length ? { kind: "RATE_CARD", waiting: open.length > 0, parties: open.map((l) => l.low_rate_by) } : null;
    }
  }
}

type Handler = (req: Request, res: Response) => unknown;
type Call = { handler: Handler; params: Record<string, string>; body: Record<string, unknown> };

/** The Admin's own handler for this decision, and what it is sent. */
function callFor(source: Source, id: number, approve: boolean, r: Waiting, sent: Record<string, unknown>, note: string | null, money: boolean): Call {
  const params = { id: String(id) };
  const plain = (yes: Handler, no: Handler): Call => ({ handler: approve ? yes : no, params, body: { note } });
  switch (source) {
    case "change":
      return plain(approveChangeRequest, rejectChangeRequest);
    case "adjustment":
      return {
        handler: decideOrderAdjustment,
        params: { orderId: String(r.orderId), adjustmentId: String(id) },
        body: { action: approve ? "approve" : "reject", ...(approve && sent.amount != null ? { amount: sent.amount } : {}), note, only_waiting: true },
      };
    case "line_remark":
      return {
        handler: setItemLossRemark,
        params: { orderId: String(r.orderId), itemId: String(id) },
        body: { ...(approve ? { remarks: r.remark!.type, remarks_other_text: r.remark!.reason, adjustment_amount: r.remark!.amount } : { remarks: null }), decision_note: note, only_waiting: true },
      };
    case "name": {
      if (!approve) return { handler: rejectNameRequest, params, body: { reason: note } };
      // The minimum rate is the Super Admin's alone, who approves names in Master Library.
      const { standard_rate: _minimum, production_rate: _cost, rate_varies, payment_no_limit, per_piece, note: _note, ...rest } = sent;
      // Someone who sees no rates sets none, nor lifts the payment limit.
      return { handler: approveNameRequest, params, body: money ? { ...rest, rate_varies, payment_no_limit, per_piece } : rest };
    }
    case "rate_card":
      return { handler: approve ? approveCard : rejectCard, params: { clientId: String(id) }, body: approve ? { leave_out: sent.leave_out, rates: sent.rates, note } : { note } };
    case "payment":
      return plain(transition("APPROVE"), transition("REJECT"));
    case "order_block":
      return plain(approveException, rejectException);
    case "client_access":
      return { handler: decideClientAccess(approve), params, body: note ? { note } : {} };
    case "close_short":
      return plain(approveCloseRequest, rejectCloseRequest);
    case "lump_sum":
      return plain(approveLumpSum, rejectLumpSum);
    case "credit_note":
      return plain(approveCreditNote, rejectCreditNote);
    case "csm_day":
      return plain(approveDay, rejectDay);
    case "csm_leave":
      return { handler: approve ? approveLeave : rejectLeave, params, body: approve ? { note, cover_id: sent.cover_id } : { note } };
    case "low_rate":
      return { handler: decideLowRates(approve), params, body: approve ? { rates: sent.rates, note } : { note } };
  }
}

/**
 * Send Back (owner, 2027-01-01): the reject of most kinds, told to send the request back. Three have
 * one of their own, and a payment goes back as its own workflow has it.
 */
function sendBackCall(source: Source, id: number, r: Waiting, note: string | null, money: boolean): Call {
  const params = { id: String(id) };
  if (source === "adjustment") return { handler: sendBackAdjustment, params, body: { note } };
  if (source === "line_remark") return { handler: sendBackLineRemark, params, body: { note } };
  if (source === "close_short") return { handler: sendBackCloseShort, params, body: { note } };
  if (source === "payment") return { handler: transition("RETURN"), params, body: { note } };
  const call = callFor(source, id, false, r, {}, note, money);
  return { ...call, body: { ...call.body, send_back: true } };
}

const noteSchema = z.string().trim().max(500).optional().nullable();

/** POST /api/approvals/:source/:id/approve | /reject. A reject with {send_back: true} asks for a correction instead. */
export const decide = (approve: boolean) => async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const back = !approve && sendsBack(req);
    const id = Number(req.params.id);
    const source = req.params.source as Source;
    if (!SOURCES.includes(source) || !Number.isInteger(id)) throw new HttpError(404, "Request not found");
    const sent: Record<string, unknown> = req.body && typeof req.body === "object" ? req.body : {};
    const parsed = noteSchema.safeParse(sent.note);
    if (!parsed.success) throw new HttpError(400, "A note can be up to 500 letters.");
    const note = parsed.data || null;

    const [r, kinds] = await Promise.all([load(source, id), kindsOf(user)]);
    // Someone without the kind learns nothing about the request, not even that it exists.
    if (!r || !kinds.includes(r.kind)) throw new HttpError(kinds.length ? 404 : 403, kinds.length ? "This request is not there, or it is not yours to approve." : "You do not have permission to approve requests.");
    if (r.parties.includes(user.id)) throw new HttpError(403, "You asked for this, or it is for you. Someone else must decide it.");
    if (!r.waiting) throw new HttpError(409, "Someone else has already decided this request.");
    if (!approve && (note?.length ?? 0) < 3) throw new HttpError(400, back ? "Write what they must correct." : "Say why you are rejecting it.");

    const money = approverSeesMoney(user.role);
    const call = back ? sendBackCall(source, id, r, note, money) : callFor(source, id, approve, r, sent, note, money);
    const out = await invokeHandler(call.handler, standIn(user), { params: call.params, body: call.body });
    if (out.status >= 400) return res.status(out.status).json(out.body);
    // The handlers answer an Admin with whole records. An approver gets only the outcome.
    return res.json({
      ok: true,
      ...(source === "name" && approve ? { existed: !!out.body?.existed, name: out.body?.entry?.name } : {}),
      ...(source === "rate_card" && approve ? { approved: out.body?.approved, left_out: out.body?.left_out } : {}),
    });
  } catch (err) {
    return fail(res, err, "decideApproval");
  }
};

/** GET /api/approvals/payment/:id/files/:fileId: the bill of a payment this person may approve. */
export const paymentFile = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = req.user!;
    const id = Number(req.params.id);
    const r = Number.isInteger(id) ? await load("payment", id) : null;
    if (!r || !r.waiting || r.parties.includes(user.id) || !(await kindsOf(user)).includes(r.kind)) throw new HttpError(404, "File not found");
    req.user = standIn(user);
    return await downloadAttachment(req, res);
  } catch (err) {
    if (res.headersSent) return next(err);
    return fail(res, err, "paymentFile");
  }
};

/** GET /api/approvals/credit_note/:id/files/:fileId: a file on a credit note this person may approve. */
export const creditNoteFile = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = req.user!;
    const id = Number(req.params.id);
    const r = Number.isInteger(id) ? await load("credit_note", id) : null;
    if (!r || !r.waiting || r.parties.includes(user.id) || !(await kindsOf(user)).includes(r.kind)) throw new HttpError(404, "File not found");
    return await sendNoteFile(req, res, id);
  } catch (err) {
    if (res.headersSent) return next(err);
    return fail(res, err, "creditNoteFile");
  }
};

/* ------------------------------------------------------------------ the Permission menu */

/** GET /api/approvals/permissions: every person who may be given a kind, and what they hold. */
export const listPermissions = async (_req: Request, res: Response) => {
  try {
    const people = await prisma.user.findMany({
      where: { is_active: true, deleted_at: null, role: { notIn: ["ADMIN", "CLIENT"] } },
      select: { id: true, name: true, role: true, extra_roles: true, branch_id: true, approvalPermissions: { select: { kind: true, allowed: true } } },
      orderBy: { name: "asc" },
    });
    return res.json({
      kinds: APPROVAL_KINDS.map((k) => ({ key: k.key, label: k.label, hint: k.hint, head: "head" in k, money: "money" in k })),
      people: people.map(({ approvalPermissions, extra_roles, branch_id, ...p }) => ({
        ...p,
        roles: [p.role, ...extra_roles.filter((r) => r !== p.role)],
        kinds: permissionRow({ role: p.role, extra_roles, branch_id }, new Map(approvalPermissions.map((r) => [r.kind, r.allowed]))),
      })),
    });
  } catch (err) {
    return fail(res, err, "listPermissions");
  }
};

const permissionSchema = z.object({ user_id: z.number().int().positive(), kinds: z.array(z.string()).min(1).max(50), allowed: z.boolean() });

/** PUT /api/approvals/permissions {user_id, kinds, allowed}: the super admin gives or takes kinds. */
export const setPermissions = async (req: Request, res: Response) => {
  try {
    const parsed = permissionSchema.safeParse(req.body);
    if (!parsed.success || !parsed.data.kinds.every(isApprovalKind)) throw new HttpError(400, "Pick a person and an approval.");
    const { user_id, allowed } = parsed.data;
    const kinds = [...new Set(parsed.data.kinds)] as ApprovalKind[];
    const admin = req.user!;
    const kindsNow = await prisma.$transaction(async (tx) => {
      const p = await tx.user.findFirst({ where: { id: user_id, is_active: true, deleted_at: null }, select: { name: true, role: true, extra_roles: true, branch_id: true } });
      if (!p || p.role === "CLIENT") throw new HttpError(404, "That person was not found.");
      if (p.role === "ADMIN") throw new HttpError(400, "Admins can already decide every request.");
      const before = new Map((await tx.approvalPermission.findMany({ where: { user_id } })).map((r) => [r.kind, r.allowed]));
      const row = permissionRow(p, before);
      for (const kind of kinds) {
        if (allowed && row[kind].blocked) throw new HttpError(400, `${p.name} cannot approve ${approvalLabel(kind)}. ${row[kind].blocked}`);
        // Back to the default needs no row of its own.
        if (allowed === row[kind].by_default) await tx.approvalPermission.deleteMany({ where: { user_id, kind } });
        else
          await tx.approvalPermission.upsert({
            where: { user_id_kind: { user_id, kind } },
            create: { user_id, kind, allowed, updated_by: admin.id },
            update: { allowed, updated_by: admin.id },
          });
      }
      const after = permissionRow(p, new Map((await tx.approvalPermission.findMany({ where: { user_id } })).map((r) => [r.kind, r.allowed])));
      await tx.auditLog.create({
        data: {
          table_name: "ApprovalPermission",
          record_id: user_id,
          action: "UPDATE",
          changed_by: admin.id,
          user_name: admin.name,
          old_data: { person: p.name, ...Object.fromEntries(kinds.map((k) => [k, row[k].allowed])) },
          new_data: { person: p.name, ...Object.fromEntries(kinds.map((k) => [k, after[k].allowed])) },
        },
      });
      return after;
    });
    return res.json({ user_id, kinds: kindsNow });
  } catch (err) {
    return fail(res, err, "setPermissions");
  }
};
