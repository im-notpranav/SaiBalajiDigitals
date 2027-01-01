import type { Request, Response } from "express";
import type { ApprovalReturn, Prisma } from "@prisma/client";
import { correctionNote, recordReturn, ReturnError, returnFailed, sentBackBody, tellSentBack } from "../services/approval-returns";
import { queueWhatsAppAfter } from "../services/whatsapp/outbox";
import { lockFinance } from "../utils/finance-guard";
import { recomputeOrderStatus } from "../utils/order-derive";
import { REDO_DECIDED, REDO_LABEL, RedoRefused, rejectRedo } from "../utils/order-redo";
import { prisma } from "../utils/prisma";

/**
 * Send Back (owner, 2027-01-01) for the three requests whose reject lives with the orders and the
 * bills: a whole-order amount, a line's remark, and closing an order short. Each closes its request as
 * the reject does, for an Admin or an approver acting for one.
 */

type Tx = Prisma.TransactionClient;
type Order = { id: number; order_no: string; client_name: string; status: string };
const GONE = "Someone else has already decided this request. Reload to see the answer.";
const orderPick = { select: { id: true, order_no: true, client_name: true, status: true } } as const;

const handler = (where: string, run: (tx: Tx, id: number, userId: number, note: string) => Promise<{ back: ApprovalReturn; what: string; order: Order }>) => async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) throw new ReturnError(404, "Request not found.");
    const user = req.user!;
    const note = correctionNote(req.body?.note);
    const { back, what, order } = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      return run(tx, id, user.id, note);
    });
    await tellSentBack(back, user, `${what} on ${order.order_no}`, order.id);
    // The answers to these have always gone on WhatsApp too.
    await queueWhatsAppAfter("ORDER_UPDATE", [back.user_id], [order.order_no, order.client_name, `Your request for ${what} was sent back. ${sentBackBody(user, note)}`], { type: "order", id: order.id });
    return res.json({ ok: true, status: "RETURNED", return_id: back.id });
  } catch (err) {
    if (returnFailed(res, err)) return;
    if (err instanceof RedoRefused) return res.status(err.status).json({ message: err.message });
    console.error(where, err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const AMOUNT_LABEL: Record<string, string> = { ExtraAmount: "Extra Amount", LessAmount: "Less Amount" };
export const REMARK_LABEL: Record<string, string> = { ...AMOUNT_LABEL, UnderWarranty: "Under Warranty", FreeOfCost: "Free of Cost", Recce: "Recce order" };

/** POST /api/change-requests/adjustment/:id/send-back {note} */
export const sendBackAdjustment = handler("sendBackAdjustment", async (tx, id, userId, note) => {
  await tx.$queryRaw`SELECT id FROM "OrderAdjustment" WHERE id = ${id} FOR UPDATE`;
  const a = await tx.orderAdjustment.findUnique({ where: { id }, include: { order: orderPick } });
  if (!a) throw new ReturnError(404, "Request not found.");
  if (a.status !== "Requested") throw new ReturnError(409, GONE);
  if (a.order.status === "Completed") throw new ReturnError(409, "This order is closed.");
  await tx.orderAdjustment.update({ where: { id }, data: { status: "Rejected", decided_by: userId, decided_at: new Date(), decision_note: note } });
  const back = await recordReturn(tx, { source: "adjustment", ref_id: id, note, returned_by: userId, user_id: a.requested_by });
  // An amount only asked for is on no bill, so the order's status stays as it is.
  return { back, what: AMOUNT_LABEL[a.type] ?? a.type, order: a.order };
});

/** POST /api/change-requests/line_remark/:id/send-back {note}: the line's own id, or the waiting reprint's. */
export const sendBackLineRemark = handler("sendBackLineRemark", async (tx, id, userId, note) => {
  const head = await tx.orderItem.findUnique({ where: { id }, select: { order_id: true } });
  if (!head) throw new ReturnError(409, REDO_DECIDED);
  // The order first, as every other change to its lines and bills locks it.
  await lockFinance(tx, head.order_id);
  await tx.$queryRaw`SELECT id FROM "OrderItem" WHERE id = ${id} FOR UPDATE`;
  const line = await tx.orderItem.findUnique({ where: { id }, include: { order: orderPick } });
  if (!line) throw new ReturnError(409, REDO_DECIDED);
  if (line.redo_state === "PENDING") {
    const { kept } = await rejectRedo(tx, id, userId, note);
    // A refused one that was begun stays as wasted work. Asked again it would be printed a second time.
    if (kept) throw new ReturnError(409, "Its printing has begun, so it cannot be sent back. Approve or reject it.");
    const back = await recordReturn(tx, { source: "line_remark", ref_id: id, note, returned_by: userId, user_id: line.redo_by });
    return { back, what: REDO_LABEL[line.redo_kind!]!, order: line.order };
  }
  if (!line.remarks || line.remarks_confirmed) throw new ReturnError(409, GONE);
  if (line.order.status === "Completed") throw new ReturnError(409, "This order is closed.");
  await tx.orderItem.update({
    where: { id },
    data: {
      remarks: null, remarks_other_text: null, adjustment_amount: null, original_amount: null,
      remarks_set_at: null, remarks_set_by: null, remarks_confirmed: false, remarks_confirmed_at: null, remarks_confirmed_by: null,
    },
  });
  const back = await recordReturn(tx, { source: "line_remark", ref_id: id, note, returned_by: userId, user_id: line.remarks_set_by });
  await recomputeOrderStatus(tx, line.order_id);
  return { back, what: REMARK_LABEL[line.remarks] ?? line.remarks, order: line.order };
});

/** POST /api/change-requests/close_short/:id/send-back {note} */
export const sendBackCloseShort = handler("sendBackCloseShort", async (tx, id, userId, note) => {
  const r = await tx.closeRequest.findUnique({ where: { id }, include: { order: orderPick } });
  if (!r) throw new ReturnError(404, "Request not found.");
  if (r.requested_by === userId) throw new ReturnError(403, "Another administrator must decide this request.");
  const { count } = await tx.closeRequest.updateMany({ where: { id, status: "Requested" }, data: { status: "Rejected", decided_by: userId, decided_at: new Date(), decision_note: note } });
  if (!count) throw new ReturnError(409, GONE);
  const back = await recordReturn(tx, { source: "close_short", ref_id: id, note, returned_by: userId, user_id: r.requested_by });
  return { back, what: "Close short", order: r.order };
});
