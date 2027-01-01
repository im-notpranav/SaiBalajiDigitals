import type { Request, Response } from "express";
import type { ApprovalReturn, Prisma } from "@prisma/client";
import { deciderSays } from "../utils/approval-kinds";
import { prisma } from "../utils/prisma";
import { notifyUser, sentence } from "./notifications.service";

/**
 * Send Back (owner, 2027-01-01): the approver says what must be corrected, and whoever asked corrects
 * it and sends it again. In its own table the request is closed as a refusal closes it, so nothing is
 * left waiting or held by it. The row here says it was sent back, and stays open until the corrected
 * request takes its place or the asker drops it. Payment requests have their own way back.
 */

type Tx = Prisma.TransactionClient;
type Decider = { id: number; name: string; role: string; acting_role?: string };

/** The tables a request lives in, as the approvals name them. */
export const RETURN_SOURCES = [
  "change", "adjustment", "line_remark", "low_rate", "rate_card", "name", "client_access", "order_block", "close_short",
  "lump_sum", "credit_note", "payment_claim", "csm_day", "csm_leave", "leave", "overtime", "custom_job", "chat_group", "bank", "attendance",
] as const;
export type ReturnSource = (typeof RETURN_SOURCES)[number];

export class ReturnError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
/** Answers a ReturnError; false leaves any other error to the handler. */
export const returnFailed = (res: Response, err: unknown) => err instanceof ReturnError && res.status(err.status).json({ message: err.message });

/** A reject handler's body may ask for a send back instead: {send_back: true} beside its usual note. */
export const sendsBack = (req: Pick<Request, "body">) => req.body?.send_back === true;

/** What to correct, in the approver's words. */
export function correctionNote(text: unknown): string {
  const note = typeof text === "string" ? text.trim().slice(0, 1000) : "";
  if (note.length < 3) throw new ReturnError(400, "Write what they must correct.");
  return note;
}

/**
 * Saves the send back, in the transaction that closes the request. A claim corrected in place, or a
 * line asked about a second time, can be sent back again: its row opens again.
 */
export async function recordReturn(tx: Tx, r: { source: ReturnSource; ref_id: number; note: string; returned_by: number; user_id: number | null }): Promise<ApprovalReturn> {
  const note = correctionNote(r.note);
  const asker = r.user_id ? await tx.user.findUnique({ where: { id: r.user_id }, select: { id: true, is_active: true } }) : null;
  if (!asker?.is_active) throw new ReturnError(409, "Whoever asked no longer works here, so nobody can correct it. Approve or reject it.");
  const data = { note, returned_by: r.returned_by, user_id: asker.id, returned_at: new Date(), resolved_at: null, new_ref_id: null };
  return tx.approvalReturn.upsert({ where: { source_ref_id: { source: r.source, ref_id: r.ref_id } }, create: { source: r.source, ref_id: r.ref_id, ...data }, update: data });
}

/**
 * Marks the rejected rows that were sent back to be corrected, for the lists of each kind. One
 * corrected in place, or dropped and changed later, and then rejected for good is rejected: the send
 * back must be the row's last decision, as in the log of requests.
 */
export async function markReturned<T extends { id: number; status: string; decided_at?: Date | string | null }>(source: ReturnSource, rows: T[]): Promise<(T & { sent_back?: boolean })[]> {
  const closed = new Map(rows.filter((r) => r.status.toUpperCase() === "REJECTED").map((r) => [r.id, r.decided_at]));
  if (!closed.size) return rows;
  const backs = await prisma.approvalReturn.findMany({ where: { source, ref_id: { in: [...closed.keys()] } }, select: { ref_id: true, returned_at: true, resolved_at: true, new_ref_id: true } });
  const last = (b: (typeof backs)[number]) => {
    const at = closed.get(b.ref_id);
    return !at || Math.abs(new Date(at).getTime() - b.returned_at.getTime()) < 60_000;
  };
  const known = new Set(backs.filter((b) => last(b) && (!b.resolved_at || b.new_ref_id !== b.ref_id)).map((b) => b.ref_id));
  return rows.map((r) => (known.has(r.id) && r.status.toUpperCase() === "REJECTED" ? { ...r, sent_back: true } : r));
}

/** Where the asker opens it: their own requests, with this one ready to correct. */
export const returnLink = (id: number) => `sent-back/${id}`;
export const sentBackBody = (by: Decider, note: string) => `${by.role === "ADMIN" ? deciderSays(by) : by.name} said: ${sentence(note)} Correct it and send it again.`;

/** Tells the asker. `what` names the request, as in "Order change on 26-0012". */
export async function tellSentBack(back: ApprovalReturn, by: Decider, what: string, orderId?: number | null): Promise<void> {
  if (back.user_id === by.id) return;
  await notifyUser(back.user_id, `Sent back: ${what}`, sentBackBody(by, back.note), "warning", orderId ?? null, returnLink(back.id)).catch((err) => console.error("tellSentBack", err));
}

/**
 * The corrected request takes the place of the one sent back: called where a request is made, in its
 * transaction. Without a return_id in the body it is an ordinary new request. Sent twice, the second
 * finds it answered already and is refused with everything it saved.
 */
export async function resolveReturn(tx: Tx, req: Pick<Request, "body" | "user">, source: ReturnSource, newId: number): Promise<void> {
  const raw = req.body?.return_id;
  if (raw == null) return;
  const id = Number(raw);
  const { count } = Number.isSafeInteger(id) && id > 0
    ? await tx.approvalReturn.updateMany({ where: { id, source, user_id: req.user!.id, resolved_at: null }, data: { resolved_at: new Date(), new_ref_id: newId } })
    : { count: 0 };
  if (!count) throw new ReturnError(409, "This was already sent again or dropped. Reload to see where it stands.");
}
