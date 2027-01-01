import type { Request, Response } from "express";
import type { ApprovalReturn } from "@prisma/client";
import { z } from "zod";
import type { AuthUser } from "../middlewares/auth.middleware";
import { resolveReturn, ReturnError, returnFailed, type ReturnSource } from "../services/approval-returns";
import { tellLowRates } from "../services/low-rate";
import { notifyRole, sentence } from "../services/notifications.service";
import { askedFor, listSentBack, sentBackRates } from "../services/sent-back-list";
import { lockFinance } from "../utils/finance-guard";
import { invokeHandler } from "../utils/invoke-handler";
import { lineMoney } from "../utils/line-money";
import { allowedRates, lowRateCheck } from "../utils/low-rate";
import { isTheirs } from "../utils/csm-cover";
import { recomputeOrderStatus } from "../utils/order-derive";
import { returnOrder } from "../utils/order-returns";
import { prisma } from "../utils/prisma";
import { atLeast } from "../utils/rate-card-compare";
import { requestCloseShort } from "./billing.controller";
import { tellTurnedDown, turnDownCustomers } from "./master-library.controller";
import { createOrderAdjustment, requestItemAdjustment } from "./orders.controller";
import { askRatesAgain } from "./rate-cards.controller";

/**
 * What was sent back to the signed-in person (owner, 2027-01-01): their list, correcting one and
 * sending it again, and dropping it. Every query is by their own id.
 *
 * Most kinds are sent again by their own ask, with `return_id` in its body (resolveReturn). The ones
 * here have no ask of their own that can carry it, or none at all.
 */

const failed = (res: Response, err: unknown, where: string) => {
  if (returnFailed(res, err)) return;
  console.error(where, err);
  return res.status(500).json({ message: "Internal server error" });
};
const idOf = (raw: unknown) => {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id < 1) throw new ReturnError(404, "Request not found.");
  return id;
};
const DONE = "This was already sent again or dropped. Reload to see where it stands.";

/** GET /api/my-requests/returns */
export const myReturns = async (req: Request, res: Response) => {
  try {
    return res.json({ returns: await listSentBack(req.user!.id) });
  } catch (err) {
    return failed(res, err, "myReturns");
  }
};

/** POST /api/my-requests/returns/:id/drop: no longer needed. */
export const dropReturn = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const mine = await prisma.approvalReturn.findFirst({ where: { id, user_id: user.id } });
    if (!mine) throw new ReturnError(404, "Request not found.");
    const orderId = await returnOrder(prisma, mine);
    const customers = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      const { count } = await tx.approvalReturn.updateMany({ where: { id, user_id: user.id, resolved_at: null }, data: { resolved_at: new Date() } });
      if (!count) throw new ReturnError(409, DONE);
      // With nothing more to come, a free order may close now.
      if (orderId) await recomputeOrderStatus(tx, orderId);
      return mine.source === "name" ? turnDownCustomers(tx, mine.ref_id, user.id) : [];
    });
    await tellTurnedDown(customers, user.id);
    return res.json({ ok: true });
  } catch (err) {
    return failed(res, err, "dropReturn");
  }
};

/* ------------------------------------------------------------------ sending again */

interface Again {
  handler: (req: Request, res: Response) => unknown;
  params: Record<string, string>;
  body: Record<string, unknown>;
  /** The new request in the handler's answer. */
  newId: (body: any) => number;
}

/** Who may ask for these at all, as on their own routes. A person with two roles may have switched since. */
const ASKERS: Record<string, string[]> = { adjustment: ["CSM", "ADMIN"], line_remark: ["CSM"], close_short: ["ACCOUNTS", "ADMIN"], low_rate: ["CSM"], rate_card: ["CSM", "ADMIN"] };

/** The ask an order's or a bill's request is made with. The order and the line come from what was sent back, never from the caller. */
async function againOf(r: ApprovalReturn, user: AuthUser, body: Record<string, unknown>): Promise<Again> {
  const ask = (await askedFor(r))?.ask;
  if (!ask) throw new ReturnError(409, "It cannot be sent again: what it was about has changed since.");
  const id = String(ask.order_id);
  if (r.source === "adjustment") return { handler: createOrderAdjustment, params: { id }, body, newId: (b) => b.id };
  if (r.source === "close_short") return { handler: requestCloseShort, params: { id }, body, newId: (b) => b.request.id };
  return { handler: requestItemAdjustment, params: { orderId: id, itemId: String(ask.item_id) }, body, newId: (b) => b.id };
}

/**
 * These asks save for themselves, so the send back is held locked while one runs: nobody else can send
 * it again or drop it meanwhile, and a refused ask leaves it open.
 */
const sendThroughAsk = async (r: ApprovalReturn, user: AuthUser, body: Record<string, unknown>, res: Response) => {
  const again = await againOf(r, user, body);
  const out = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
    await tx.$queryRaw`SELECT id FROM "ApprovalReturn" WHERE id = ${r.id} FOR UPDATE`;
    if (!(await tx.approvalReturn.count({ where: { id: r.id, resolved_at: null } }))) throw new ReturnError(409, DONE);
    const made = await invokeHandler(again.handler, user, { params: again.params, body: again.body });
    if (made.status < 400) {
      await resolveReturn(tx, { body: { return_id: r.id }, user }, r.source as ReturnSource, again.newId(made.body));
      // An Admin's own amount is approved as it is made, before this send back had ended.
      if (r.source === "adjustment") await recomputeOrderStatus(tx, Number(again.params.id));
    }
    return made;
  }, { timeout: 60_000, maxWait: 10_000 });
  return res.status(out.status).json(out.body);
};

const lowRateBody = z.object({
  reason: z.string({ required_error: "Write the reason." }).trim().min(3, "Write the reason, so the admin can decide.").max(500),
  rates: z.array(z.object({ id: z.number().int().positive(), rate: z.coerce.number().positive("A rate must be more than zero.").max(99_999_999).transform((n) => Math.round(n * 100) / 100) })).min(1, "Give a rate.").max(2000),
});

/** Rates below the allowed one: the lines took the allowed rate meanwhile, and take the corrected one now. A rate still below it waits again. */
async function lowRatesAgain(r: ApprovalReturn, user: AuthUser, body: unknown, res: Response) {
  const parsed = lowRateBody.safeParse(body);
  if (!parsed.success) throw new ReturnError(400, parsed.error.issues[0]?.message ?? "Check the rates.");
  const { reason } = parsed.data;
  const rates = new Map(parsed.data.rates.map((x) => [x.id, x.rate]));
  const first = (await sentBackRates(r))[0];
  if (!first) throw new ReturnError(409, "These lines are billed or have changed since, so their rate can no longer be asked for.");
  if (!isTheirs(first.order.created_by, user.id)) throw new ReturnError(403, "Only the order's CSM can ask for a rate on it.");
  const allowed = await allowedRates(first.order.client_name, first.order.date);
  const check = await lowRateCheck({ id: user.id, role: "CSM" }, first.order.client_name, first.order.date, reason);
  const held = await prisma.$transaction(async (tx) => {
    await lockFinance(tx, first.order_id);
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
    const lines = await sentBackRates(r, tx);
    const picked = lines.filter((l) => rates.has(l.id));
    if (picked.length !== rates.size) throw new ReturnError(409, "Some of these lines are billed or have changed since. Reload the page.");
    const waiting: number[] = [];
    for (const l of picked) {
      const rate = rates.get(l.id)!;
      const low = check(l.media, rate);
      if (low.low_rate_state) waiting.push(l.id);
      if (!low.low_rate_state && Math.abs(rate - Number(l.rate)) < 0.005) continue;
      // A higher rate is a price change, which has its own approval. This one only settles at the allowed rate.
      const most = allowed(l.media)?.allowed;
      if (most == null || !atLeast(most, rate)) throw new ReturnError(400, `The rate of ${l.media} is above the allowed rate. To raise a rate, edit the line on the order and send it for approval.`);
      await tx.orderItem.update({
        where: { id: l.id },
        data: { ...low, ...(low.low_rate_state ? { low_rate_decided_by: null, low_rate_decided_at: null } : {}), rate, amount: lineMoney({ width: Number(l.width_inches), height: Number(l.height_inches), qty: Number(l.qty), rate, per_piece: l.per_piece }).amount },
      });
      await tx.orderChangeLog.create({ data: { order_id: l.order_id, changed_by: user.id, field_changed: `Item ${l.s_no} – Rate`, old_value: Number(l.rate).toFixed(2), new_value: `${rate.toFixed(2)} (asked again)` } });
    }
    await resolveReturn(tx, { body: { return_id: r.id }, user }, "low_rate", r.ref_id);
    await recomputeOrderStatus(tx, first.order_id);
    return waiting;
  }, { timeout: 60_000 });
  if (held.length) await tellLowRates(first.order_id, user, held);
  return res.status(201).json({ waiting: held.length });
}

const overtimeBody = z.object({ remarks: z.string({ required_error: "Write the remarks." }).trim().min(3, "Write the remarks, so the Production Manager can decide.").max(500) });

/** Overtime is worked out from the login and logout, so the same entry waits again, with new remarks. */
async function overtimeAgain(r: ApprovalReturn, user: AuthUser, body: unknown, res: Response) {
  const parsed = overtimeBody.safeParse(body);
  if (!parsed.success) throw new ReturnError(400, parsed.error.issues[0]?.message ?? "Write the remarks.");
  const entry = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
    const { count } = await tx.overtimeEntry.updateMany({
      where: { id: r.ref_id, user_id: user.id, status: "REJECTED" },
      data: { status: "PENDING", remarks: parsed.data.remarks, decided_by: null, decided_at: null, reject_reason: null },
    });
    if (!count) throw new ReturnError(409, "This overtime has changed since. Reload the page.");
    await resolveReturn(tx, { body: { return_id: r.id }, user }, "overtime", r.ref_id);
    return tx.overtimeEntry.findUniqueOrThrow({ where: { id: r.ref_id } });
  }).catch((err) => {
    // The hours were entered again some other way meanwhile: the database keeps one person's apart.
    if (/23P01|overlap/i.test(String(err?.message))) throw new ReturnError(409, "These hours overlap another overtime entry of yours. Drop this one.");
    throw err;
  });
  await notifyRole("OPERATION_MANAGER", "Overtime sent again", `${user.name} sent the overtime of ${entry.start_time} to ${entry.end_time} again. ${sentence(parsed.data.remarks)}`, "info", null, `overtime/${entry.id}`).catch(() => {});
  return res.status(201).json({ id: entry.id });
}

/** POST /api/my-requests/returns/:id/again: the body its ask takes. */
export const sendAgain = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const r = await prisma.approvalReturn.findFirst({ where: { id: idOf(req.params.id), user_id: user.id } });
    if (!r) throw new ReturnError(404, "Request not found.");
    if (r.resolved_at) throw new ReturnError(409, DONE);
    if (ASKERS[r.source] && !ASKERS[r.source]!.includes(user.role)) throw new ReturnError(403, "Switch to the role you asked in, then send it again.");
    if (r.source === "low_rate") return await lowRatesAgain(r, user, req.body, res);
    if (r.source === "overtime") return await overtimeAgain(r, user, req.body, res);
    if (r.source === "rate_card") return await askRatesAgain(r, req, res);
    if (["adjustment", "line_remark", "close_short"].includes(r.source)) return await sendThroughAsk(r, user, req.body ?? {}, res);
    throw new ReturnError(400, "Open its own form to send it again.");
  } catch (err) {
    return failed(res, err, "sendAgain");
  }
};
