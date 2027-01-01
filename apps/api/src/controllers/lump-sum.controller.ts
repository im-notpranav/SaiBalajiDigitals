import { csmFilter } from "../utils/csm-cover";
import { sharedCashProblem } from "../utils/cash-customer";
import { assertNotBlocked, OrderBlockedError } from "../utils/order-blocks";
import { uniqueClientId } from "../utils/client-owner";
import { reactivateClient, tellClientOfOrder } from "../utils/client-orders";
import { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { holdsRole } from "../utils/roles";
import { generateOrderId, isOrderNumbersUsedUp } from "../utils/order-sequence";
import { checkMasterNames, missingNamesBody } from "../utils/lookups";
import { csmMayOpen } from "../utils/client-owner";
import { recomputeOrderStatus } from "../utils/order-derive";
import { serializeDecimals } from "../utils/serialize";
import { notifyRole, notifyUser } from "../services/notifications.service";
import { notifyApprovers } from "../services/approval-alerts";
import { deciderSays } from "../utils/approval-kinds";
import { markReturned, recordReturn, resolveReturn, returnFailed, sendsBack, tellSentBack } from "../services/approval-returns";

/**
 * Lump-sum orders (role review D17, 2026-12-11): work already done or agreed as one figure.
 * A CSM asks; the order gets its number only when the admin approves. Approval makes the
 * order with one store and one line (amount only, no size or rate), installed at once, so it
 * skips production and installation and goes straight to Accounts for billing. An admin's
 * own request is approved as it is made.
 */

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
const fail = (res: Response, err: any, what: string) => {
  if (returnFailed(res, err)) return;
  if (err instanceof OrderBlockedError) return res.status(409).json(err.body);
  if (err instanceof HttpError) return res.status(err.status).json({ message: err.message });
  if (err?.code === "P2002") return res.status(409).json({ message: "That order number is already used. Try again." });
  if (isOrderNumbersUsedUp(err)) return res.status(409).json({ message: err.message });
  console.error(what, err);
  return res.status(500).json({ message: "Internal server error" });
};
const setActor = (tx: any, userId: number) => tx.$executeRaw`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;
const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** The one line a lump-sum order carries. */
export const LUMP_SUM_MEDIA = "Lump sum";

const askSchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
  client_name: z.string().trim().min(1, "Pick the client.").max(200),
  /** The CSM the order is for; a CSM asking for themself may leave it out. */
  csm_user_id: z.coerce.number().int().positive().optional(),
  store_name: z.string().trim().min(1, "Name the store or site.").max(200),
  location: z.string().trim().min(1, "Give the location.").max(200),
  description: z.string().trim().min(3, "Say what the work is.").max(500),
  amount: z.coerce.number().positive("Enter the amount.").max(100_000_000),
  po_number: z.string().trim().max(100).optional().nullable(),
});
const decideSchema = z.object({ note: z.string().trim().max(500).optional().nullable() });

const include = {
  csm: { select: { id: true, name: true } },
  requester: { select: { id: true, name: true } },
  decider: { select: { id: true, name: true } },
  order: { select: { id: true, order_no: true, status: true } },
} as const;

/** Makes the order for an approved request, inside the caller's transaction. */
async function makeOrder(tx: any, r: { id: number; client_name: string; csm_user_id: number; store_name: string; location: string; description: string; amount: any; po_number: string | null }, adminId: number) {
  const csm = await tx.user.findUniqueOrThrow({ where: { id: r.csm_user_id }, select: { id: true, name: true } });
  // Direct Admin orders and approved CSM requests both need an independent hold release.
  const pass = await assertNotBlocked({ id: csm.id, role: "CSM" }, r.client_name);
  const order_no = await generateOrderId();
  const amount = Number(r.amount);
  const now = new Date();
  const order = await tx.order.create({
    data: {
      order_no,
      client_name: r.client_name,
      client_id: await uniqueClientId(tx, r.client_name),
      po_number: r.po_number || null,
      created_by: csm.id,
      creator_name: csm.name,
      status: "Active",
      is_lump_sum: true,
      order_remark: `Lump sum: ${r.description}`.slice(0, 1000),
      stores: { create: [{ s_no: 1, store_name: r.store_name, location: r.location, installed_at: now, installed_by: adminId }] },
    },
    include: { stores: true },
  });
  await reactivateClient(tx, r.client_name, order_no, { id: adminId });
  if (pass?.kind === "exception") {
    const spent = await tx.orderBlockException.updateMany({
      where: { id: pass.id, used_at: null }, data: { used_at: now, used_order_id: order.id },
    });
    if (!spent.count) throw new HttpError(409, "That hold exception has already been used.");
  } else if (pass?.kind === "release" && pass.ordersLeft != null) {
    const spent = await tx.client.updateMany({
      where: { id: pass.clientId, hold_release_orders: { gt: 0 } },
      data: { hold_release_orders: { decrement: 1 } },
    });
    if (!spent.count) throw new HttpError(409, "The hold release is used up.");
  }
  await tx.orderItem.create({
    data: {
      order_id: order.id,
      order_store_id: order.stores[0].id,
      s_no: 1,
      media: LUMP_SUM_MEDIA,
      width_inches: 0,
      height_inches: 0,
      qty: 1,
      total_sft: 0,
      rate: amount,
      amount,
      remarks_other_text: r.description.slice(0, 500),
      // Agreed as installed: the store is, so its one line is too (2026-12-20).
      installed_at: now,
      installed_by: adminId,
    },
  });
  await tx.auditLog.create({
    data: {
      table_name: "Order",
      record_id: order.id,
      action: "INSERT",
      changed_by: adminId,
      new_data: { order_no, client_name: r.client_name, lump_sum: true, amount, lump_sum_request_id: r.id },
    },
  });
  await recomputeOrderStatus(tx, order.id);
  return order as { id: number; order_no: string };
}

/** Tells the CSM and Accounts once the order exists. */
async function announce(order: { id: number; order_no: string }, r: { csm_user_id: number; client_name: string; amount: any; requested_by: number | null }) {
  const told = new Set([r.csm_user_id, r.requested_by].filter((x): x is number => !!x));
  for (const uid of told)
    await notifyUser(uid, `Lump-sum order ${order.order_no} approved`, `${r.client_name}, ${inr(Number(r.amount))}. It goes straight to billing.`, "success", order.id).catch(() => {});
  await tellClientOfOrder(order.id);
  await notifyRole("ACCOUNTS", `Ready to bill: ${order.order_no}`, `Lump-sum order for ${r.client_name}, ${inr(Number(r.amount))}.`, "info", order.id).catch(() => {});
}

/** POST /api/lump-sum — a CSM asks; an admin's request makes the order at once. */
export const askLumpSum = async (req: Request, res: Response) => {
  try {
    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
    const d = parsed.data;
    const user = req.user!;
    const isAdmin = user.role === "ADMIN";

    if (isAdmin && !d.reason) return res.status(400).json({ message: "Give a reason for direct approval." });
    const names = await checkMasterNames(prisma, [{ kind: "CLIENT", name: d.client_name }]);
    if (names.missing.length) return res.status(400).json(missingNamesBody(names.missing));
    const client_name = names.spell("CLIENT", d.client_name);
    const shared = sharedCashProblem(client_name);
    if (shared) return res.status(400).json({ message: shared });

    const csmId = isAdmin ? d.csm_user_id : user.id;
    if (!csmId) return res.status(400).json({ message: "Pick the CSM this order is for." });
    const csm = await prisma.user.findUnique({ where: { id: csmId }, select: { id: true, name: true, role: true, extra_roles: true, is_active: true } });
    if (!csm || !holdsRole(csm, "CSM") || !csm.is_active) return res.status(400).json({ message: "Pick an active CSM." });
    const notTheirs = await csmMayOpen(prisma, client_name, csm.id, csm.name);
    if (notTheirs) return res.status(400).json({ message: notTheirs });

    const result = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      const row = await tx.lumpSumRequest.create({
        data: {
          client_name,
          csm_user_id: csm.id,
          store_name: d.store_name,
          location: d.location,
          description: d.description,
          amount: d.amount,
          po_number: d.po_number || null,
          requested_by: user.id,
          ...(isAdmin ? { status: "Approved", decision_note: d.reason, decided_by: user.id, decided_at: new Date() } : {}),
        },
      });
      await resolveReturn(tx, req, "lump_sum", row.id);
      if (!isAdmin) return { row, order: null };
      const order = await makeOrder(tx, row, user.id);
      const linked = await tx.lumpSumRequest.update({ where: { id: row.id }, data: { order_id: order.id } });
      return { row: linked, order };
    });

    if (result.order) await announce(result.order, result.row);
    else
      await notifyApprovers({
        kinds: ["LUMP_SUM"],
        parties: [user.id, csm.id],
        title: `Lump-sum order asked: ${client_name}`,
        body: `${user.name} asks for a lump-sum order of ${inr(d.amount)}: ${d.description}`,
        adminLink: `lump-sum/${result.row.id}`,
        item: `lump_sum/${result.row.id}`,
      }).catch(() => {});
    const out = await prisma.lumpSumRequest.findUniqueOrThrow({ where: { id: result.row.id }, include });
    return res.status(201).json(serializeDecimals({ request: out }));
  } catch (err) {
    return fail(res, err, "askLumpSum");
  }
};

/** GET /api/lump-sum?status= — the admin sees all; a CSM sees their own. */
export const listLumpSums = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const status = String(req.query.status || "");
    const where: any = {};
    if (["Requested", "Approved", "Rejected"].includes(status)) where.status = status;
    if (user.role !== "ADMIN") where.OR = [{ csm_user_id: csmFilter(user.id) }, { requested_by: user.id }];
    const requests = await prisma.lumpSumRequest.findMany({ where, include, orderBy: { created_at: "desc" }, take: 200 });
    return res.json(serializeDecimals({ requests: await markReturned("lump_sum", requests) }));
  } catch (err) {
    return fail(res, err, "listLumpSums");
  }
};

/** POST /api/lump-sum/:id/approve — makes the order and gives it its number. */
export const approveLumpSum = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = decideSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ message: "Invalid input" });
    const user = req.user!;
    const result = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      const { count } = await tx.lumpSumRequest.updateMany({
        where: { id, status: "Requested" },
        data: { status: "Approved", decided_by: user.id, decided_at: new Date(), decision_note: parsed.data.note || null },
      });
      if (count === 0) throw new HttpError(409, "This request is gone or already decided.");
      const row = await tx.lumpSumRequest.findUniqueOrThrow({ where: { id } });
      const order = await makeOrder(tx, row, user.id);
      const linked = await tx.lumpSumRequest.update({ where: { id }, data: { order_id: order.id }, include });
      return { linked, order };
    });
    await announce(result.order, result.linked);
    return res.json(serializeDecimals({ request: result.linked }));
  } catch (err) {
    return fail(res, err, "approveLumpSum");
  }
};

/** POST /api/lump-sum/:id/reject {note, send_back?} — needs a note for the CSM. */
export const rejectLumpSum = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = decideSchema.safeParse(req.body ?? {});
    const note = parsed.success ? parsed.data.note?.trim() : "";
    if (!note) return res.status(400).json({ message: "Say why, for the CSM." });
    const user = req.user!;
    const { row, back } = await prisma.$transaction(async (tx) => {
      const { count } = await tx.lumpSumRequest.updateMany({
        where: { id, status: "Requested" },
        data: { status: "Rejected", decided_by: user.id, decided_at: new Date(), decision_note: note },
      });
      if (count === 0) throw new HttpError(409, "This request is gone or already decided.");
      const row = await tx.lumpSumRequest.findUniqueOrThrow({ where: { id }, include });
      const back = sendsBack(req) ? await recordReturn(tx, { source: "lump_sum", ref_id: id, note, returned_by: user.id, user_id: row.requested_by }) : null;
      return { row, back };
    });
    if (back) await tellSentBack(back, user, `lump-sum order for ${row.client_name}`);
    const told = new Set(back ? [] : [row.csm_user_id, row.requested_by].filter((x): x is number => !!x));
    for (const uid of told)
      await notifyUser(uid, `Lump-sum order refused: ${row.client_name}`, `${deciderSays(user)} said: ${note}`, "warning", null, `lump-sum/${row.id}`).catch(() => {});
    return res.json(serializeDecimals({ request: row }));
  } catch (err) {
    return fail(res, err, "rejectLumpSum");
  }
};
