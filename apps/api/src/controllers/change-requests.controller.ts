import { isTheirs } from "../utils/csm-cover";
import { isSharedCash, SHARED_CASH_NAME } from "../utils/cash-customer";
import { delegated } from "../utils/client-owner";
import { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { notifyUser, sentence } from "../services/notifications.service";
import { notifyApprovers } from "../services/approval-alerts";
import { recordReturn, resolveReturn, returnFailed, sendsBack, tellSentBack } from "../services/approval-returns";
import { kindOfChange } from "../utils/approval-kinds";
import { sanitizeZodErrors } from "../utils/sanitize-errors";
import { checkMasterNames, missingNamesBody } from "../utils/lookups";
import { outwardProblem } from "../utils/outward";
import { recomputeOrderStatus } from "../utils/order-derive";
import { CancelError, cancelOrder, cancelProblem } from "../utils/order-cancel";
import { loadForReopen, reopenOrder, reopenProblem } from "../utils/order-reopen";
import { serializeDecimals } from "../utils/serialize";
import { lineMoney, perPieceNames, sizeProblem } from "../utils/line-money";
import { lockFinance } from "../utils/finance-guard";
import { hidesMoney } from "../utils/money-visibility";
import { invokeHandler } from "../utils/invoke-handler";
import { approveRateChange, rejectRateChange as rejectRateCardChange } from "../utils/rate-card";
import { isWarrantyRedo, redoUnbilled, replacedIds, WAITING_REMARK } from "../utils/redo";
import { REDO_LABEL, remarkOfRedo } from "../utils/order-redo";
import { itemBillable } from "../utils/order-totals";
import { mergeTransport, transportMedia, transportNeededBody, wantsTransport } from "../utils/order-transport";
import { transportAskSchema } from "../utils/validators";
import { addStore, updateOrder, updateOrderDetails, updateStore } from "./orders.controller";

/* ------------------------------------------------------------------ input shapes */

const money = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const num = (v: unknown) => Number(v);
type ByPiece = (name: string) => boolean;
const amountOf = (l: { width_inches: number; height_inches: number; qty: number; rate: number }, per_piece: boolean) =>
  lineMoney({ width: l.width_inches, height: l.height_inches, qty: l.qty, rate: l.rate, per_piece }).amount;

const lineShape = z.object({
  id: z.number().int().positive().optional(),
  store_id: z.number().int().positive().optional(),
  media: z.string().trim().min(1).max(200),
  // 0 only for a line item charged by the piece (checkLineEdit).
  width_inches: z.coerce.number().nonnegative().default(0),
  height_inches: z.coerce.number().nonnegative().default(0),
  qty: z.coerce.number().positive(),
  rate: z.coerce.number().positive(),
});

/** An essential edit, as the CSM's edit form produced it. Only what changes is sent. */
export const lineEditPayloadSchema = z.object({
  client_name: z.string().trim().min(1).max(100).optional(),
  stores: z
    .array(
      z.object({
        id: z.number().int().positive(),
        store_name: z.string().trim().min(1).max(100).optional(),
        location: z.string().trim().min(1).max(100).optional(),
      }),
    )
    .max(50)
    .optional(),
  new_stores: z
    .array(
      z.object({
        store_name: z.string().trim().min(1).max(100),
        location: z.string().trim().min(1).max(100),
        po_number: z.string().max(50).optional().nullable(),
        items: z.array(lineShape.omit({ id: true, store_id: true })).min(1).max(500),
      }),
    )
    .max(50)
    .optional(),
  items: z.array(lineShape).max(500).optional(),
  remove_item_ids: z.array(z.number().int().positive()).max(500).optional(),
  /** Kilometres and rate, when a store added or moved is Out of Base City and the order has no transportation. */
  transport: transportAskSchema.optional(),
});
export type LineEditPayload = z.infer<typeof lineEditPayloadSchema>;

const createSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("LINE_EDIT"), reason: z.string().trim().min(3, "Give a reason.").max(1000), payload: lineEditPayloadSchema }),
  z.object({ kind: z.literal("COMBINE_ORDERS"), reason: z.string().trim().min(3, "Give a reason.").max(1000), other_order_id: z.number().int().positive() }),
  z.object({ kind: z.literal("REOPEN"), reason: z.string().trim().min(3, "Say why it must be reopened.").max(1000) }),
  z.object({ kind: z.literal("CANCEL_ORDER"), reason: z.string().trim().min(3, "Say why it must be cancelled.").max(500) }),
  z.object({ kind: z.literal("OTHER"), reason: z.string().trim().min(3, "Say what you need.").max(1000) }),
]);

const decideSchema = z.object({ note: z.string().trim().max(500).optional().nullable() });
const rejectSchema = z.object({ note: z.string().trim().min(3, "Say why you are rejecting it.").max(500) });

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}
export const fail = (res: Response, err: unknown, where: string) => {
  if (returnFailed(res, err)) return;
  if (err instanceof HttpError) return res.status(err.status).json({ message: err.message, ...(err.extra ?? {}) });
  console.error(`${where} error:`, err);
  return res.status(500).json({ message: "Something went wrong. Please try again." });
};

export const KIND_LABEL: Record<string, string> = {
  LINE_EDIT: "Order change",
  COMBINE_ORDERS: "Combine orders",
  RATE_CHANGE: "Rate change",
  REOPEN: "Reopen order",
  CANCEL_ORDER: "Cancel order",
  OTHER: "Other request",
};

/* ------------------------------------------------------------------ helpers */

const orderForRequest = (id: number, db: Pick<typeof prisma, "order"> = prisma) =>
  db.order.findUnique({
    where: { id },
    include: {
      stores: { orderBy: { s_no: "asc" } },
      items: { include: { assignments: { select: { id: true, completed: true } } }, orderBy: [{ order_store_id: "asc" }, { s_no: "asc" }] },
      invoices: { select: { id: true } },
    },
  });
type OrderForRequest = NonNullable<Awaited<ReturnType<typeof orderForRequest>>>;

const storeTag = (order: OrderForRequest, id: number) => {
  const s = order.stores.find((x) => x.id === id);
  return s ? `S${String(s.s_no).padStart(2, "0")} ${s.store_name}` : `store #${id}`;
};

/** The line items a change would put on the order: of its new lines, and of lines changed to another. */
const newMedia = (order: OrderForRequest, p: LineEditPayload): string[] => [
  ...(p.items ?? []).filter((i) => !i.id || order.items.find((x) => x.id === i.id)?.media !== i.media).map((i) => i.media),
  ...(p.new_stores ?? []).flatMap((s) => s.items.map((i) => i.media)),
];

/** Plain-language lines describing an essential edit against the order as it is now. */
export function describeLineEdit(order: OrderForRequest, p: LineEditPayload, byPiece: ByPiece): string[] {
  const out: string[] = [];
  if (p.client_name && p.client_name !== order.client_name) out.push(`Client: ${order.client_name} → ${p.client_name}`);
  for (const s of p.stores ?? []) {
    const cur = order.stores.find((x) => x.id === s.id);
    if (!cur) continue;
    if (s.store_name && s.store_name !== cur.store_name) out.push(`${storeTag(order, cur.id)}: name → ${s.store_name}`);
    if (s.location && s.location !== cur.location) out.push(`${storeTag(order, cur.id)}: location ${cur.location} → ${s.location}`);
  }
  for (const it of p.items ?? []) {
    if (it.id) {
      const cur = order.items.find((x) => x.id === it.id);
      if (!cur) continue;
      const bits: string[] = [];
      if (it.media !== cur.media) bits.push(`item ${cur.media} → ${it.media}`);
      if (num(it.width_inches) !== num(cur.width_inches) || num(it.height_inches) !== num(cur.height_inches)) {
        bits.push(`size ${num(cur.width_inches)}×${num(cur.height_inches)} → ${it.width_inches}×${it.height_inches}`);
      }
      if (num(it.qty) !== num(cur.qty)) bits.push(`qty ${num(cur.qty)} → ${it.qty}`);
      if (num(it.rate) !== num(cur.rate)) bits.push(`rate ${money(num(cur.rate))} → ${money(it.rate)}`);
      const newAmt = amountOf(it, it.media === cur.media ? cur.per_piece : byPiece(it.media));
      if (bits.length) out.push(`${storeTag(order, cur.order_store_id)} line ${cur.s_no} (${cur.media}): ${bits.join(", ")} · ${money(num(cur.amount))} → ${money(newAmt)}`);
    } else {
      const storeId = it.store_id ?? order.stores[0]?.id;
      out.push(
        `New line on ${storeId ? storeTag(order, storeId) : "the order"}: ${it.media} ${it.width_inches ? `${it.width_inches}×${it.height_inches} × ` : "qty "}${it.qty} @ ${money(it.rate)} = ${money(amountOf(it, byPiece(it.media)))}`,
      );
    }
  }
  for (const id of p.remove_item_ids ?? []) {
    const cur = order.items.find((x) => x.id === id);
    if (cur) out.push(`Remove ${storeTag(order, cur.order_store_id)} line ${cur.s_no} (${cur.media}, ${money(num(cur.amount))})`);
  }
  for (const s of p.new_stores ?? []) {
    const total = s.items.reduce((sum, i) => sum + amountOf(i, byPiece(i.media)), 0);
    out.push(`New store: ${s.store_name} (${s.location}) with ${s.items.length} line${s.items.length === 1 ? "" : "s"}, ${money(total)}`);
  }
  if (p.transport && !order.items.some((i) => i.is_transport)) out.push(`Transportation: ${p.transport.km} km @ ${money(p.transport.rate)} = ${money(p.transport.km * p.transport.rate)}`);
  return out;
}

/** Checks a line edit can still be applied, and that every name is in the Master Library. */
async function checkLineEdit(order: OrderForRequest, p: LineEditPayload) {
  if (p.client_name && p.client_name !== order.client_name && isSharedCash(p.client_name))
    throw new HttpError(400, `An order is moved to "${SHARED_CASH_NAME}" by the admin on Edit Order, where the customer's details are typed.`);
  const itemIds = new Set(order.items.map((i) => i.id));
  const storeIds = new Set(order.stores.map((s) => s.id));
  for (const it of p.items ?? []) {
    if (it.id && !itemIds.has(it.id)) throw new HttpError(400, `Line ${it.id} is not on this order.`);
    if (it.store_id && !storeIds.has(it.store_id)) throw new HttpError(400, `Store ${it.store_id} is not on this order.`);
  }
  // A line made again follows its own request, so an edit leaves it, and the line it replaced, alone.
  const replaced = replacedIds(order.items);
  const waiting = new Set(order.items.filter((i) => i.redo_state === "PENDING").map((i) => i.redo_of_id));
  const fixed = (i: OrderForRequest["items"][number]) => redoUnbilled(i) || isWarrantyRedo(i) || replaced.has(i.id);
  for (const it of p.items ?? []) {
    const cur = it.id ? order.items.find((i) => i.id === it.id) : undefined;
    if (cur && fixed(cur)) throw new HttpError(409, `Line ${cur.s_no} (${cur.media}) is part of a reprint or warranty work, so it cannot be edited.`);
  }
  for (const s of p.stores ?? []) if (!storeIds.has(s.id)) throw new HttpError(400, `Store ${s.id} is not on this order.`);
  for (const id of p.remove_item_ids ?? []) {
    const cur = order.items.find((i) => i.id === id);
    if (!cur) throw new HttpError(400, `Line ${id} is not on this order.`);
    if (fixed(cur) || cur.redo_state || waiting.has(cur.id)) throw new HttpError(409, `Line ${cur.s_no} (${cur.media}) is part of a reprint or warranty work, so it cannot be removed.`);
    if (cur.production_completed) throw new HttpError(409, `Line ${cur.s_no} (${cur.media}) is already produced and cannot be removed.`);
    const store = order.stores.find((s) => s.id === cur.order_store_id);
    if (store?.invoice_id) throw new HttpError(409, `Line ${cur.s_no} (${cur.media}) is already invoiced and cannot be removed.`);
  }
  // Transportation: wanted once a store is added or moved, and kept while a store is Out of Base City.
  const line = order.items.find((i) => i.is_transport);
  const dropsIt = !!line && !!p.remove_item_ids?.includes(line.id);
  const moved = (p.stores ?? []).some((s) => s.location && s.location !== order.stores.find((x) => x.id === s.id)?.location) || !!p.new_stores?.length;
  if (!order.is_lump_sum && !order.is_general && (dropsIt || (moved && !line && !p.transport))) {
    const locations = [...order.stores.map((x) => p.stores?.find((s) => s.id === x.id)?.location ?? x.location), ...(p.new_stores ?? []).map((s) => s.location)];
    if (await wantsTransport(prisma, locations, order.branch_id)) {
      if (dropsIt) throw new HttpError(409, "A store is Out of Base City, so the transportation line stays.");
      const { message, ...rest } = transportNeededBody();
      const named = (await transportMedia()).name.trim().toLowerCase();
      if (!order.items.some((i) => i.media.trim().toLowerCase() === named)) throw new HttpError(400, message, rest);
    }
  }
  const byPiece = await perPieceNames();
  for (const it of [...(p.items ?? []), ...(p.new_stores ?? []).flatMap((s) => s.items)]) {
    const cur = "id" in it && it.id ? order.items.find((x) => x.id === it.id) : undefined;
    const noSize = sizeProblem({ media: it.media, width: it.width_inches, height: it.height_inches }, cur?.media === it.media ? cur.per_piece : byPiece(it.media));
    if (noSize) throw new HttpError(400, noSize);
  }
  const names = [
    ...(p.client_name && p.client_name !== order.client_name ? [{ kind: "CLIENT" as const, name: p.client_name }] : []),
    ...(p.stores ?? []).filter((s) => s.location).map((s) => ({ kind: "LOCATION" as const, name: s.location! })),
    ...(p.new_stores ?? []).map((s) => ({ kind: "LOCATION" as const, name: s.location })),
    ...newMedia(order, p).map((name) => ({ kind: "MEDIA" as const, name })),
  ];
  const checked = await checkMasterNames(prisma, names);
  if (checked.missing.length) throw new HttpError(400, "Some names are not in the Master Library.", missingNamesBody(checked.missing));
}

export const requestInclude = {
  requester: { select: { id: true, name: true } },
  decider: { select: { id: true, name: true } },
  order: { select: { id: true, order_no: true, client_name: true, created_by: true, creator_name: true, status: true } },
} as const;

/* ------------------------------------------------------------------ CSM side */

/** POST /api/orders/:id/change-requests — the CSM asks for an essential change, a combine, or anything else. */
export const createChangeRequest = async (req: Request, res: Response) => {
  try {
    const orderId = Number(req.params.id);
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid request.", errors: sanitizeZodErrors(parsed.error) });
    }
    const input = parsed.data;
    const user = req.user!;
    const order = await orderForRequest(orderId);
    if (!order) throw new HttpError(404, "Order not found");
    if (input.kind !== "REOPEN" && input.kind !== "CANCEL_ORDER" && order.status === "Completed") throw new HttpError(409, "This order is closed. Ask for it to be reopened first.");
    if (user.role === "CSM" && !isTheirs(order.created_by, user.id)) throw new HttpError(403, "Only the order's CSM can request changes on it.");

    let summary: string;
    let payload: LineEditPayload | null = null;
    let otherOrderId: number | null = null;

    if (input.kind === "LINE_EDIT") {
      await checkLineEdit(order, input.payload);
      // Asked here and not when it is decided: the Admin may put an outward line item on (owner, 2027-01-02).
      const outward = await outwardProblem(user.role, newMedia(order, input.payload));
      if (outward) throw new HttpError(400, outward);
      const lines = describeLineEdit(order, input.payload, await perPieceNames());
      if (lines.length === 0) throw new HttpError(400, "Nothing would change.");
      summary = lines.join("\n");
      payload = input.payload;
    } else if (input.kind === "COMBINE_ORDERS") {
      const other = await orderForRequest(input.other_order_id);
      if (!other || other.id === order.id) throw new HttpError(400, "Pick another order to combine.");
      checkCombinable(order, other);
      summary = `Combine ${other.order_no} into ${order.order_no}: its ${other.stores.length} store${other.stores.length === 1 ? "" : "s"} and ${other.items.length} line${other.items.length === 1 ? "" : "s"} move here; ${other.order_no} closes as merged.`;
      otherOrderId = other.id;
    } else if (input.kind === "REOPEN") {
      const problem = reopenProblem((await loadForReopen(prisma, order.id))!);
      if (problem) throw new HttpError(409, problem);
      if (await prisma.changeRequest.count({ where: { order_id: order.id, kind: "REOPEN", status: "PENDING" } })) {
        throw new HttpError(409, "The admin has already been asked to reopen this order.");
      }
      summary = `Reopen ${order.order_no}. It was closed with: ${order.remarks_other_text || order.remarks || "no remark"}`;
    } else if (input.kind === "CANCEL_ORDER") {
      // The Admin cancels an order from its own page, so asking is the CSM's (owner, 2027-01-01).
      if (user.role !== "CSM") throw new HttpError(403, "Only the order's CSM asks for this. The Admin cancels the order on its page.");
      const problem = await cancelProblem(prisma, order.id);
      if (problem) throw new HttpError(409, problem);
      summary = `Cancel ${order.order_no}: its ${order.items.length} line${order.items.length === 1 ? "" : "s"} will not be made, installed or billed.`;
    } else {
      summary = input.reason;
    }

    const created = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      if (input.kind === "CANCEL_ORDER") {
        // The lock makes two at the same moment take turns.
        await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${order.id} FOR UPDATE`;
        if (await tx.changeRequest.count({ where: { order_id: order.id, kind: "CANCEL_ORDER", status: "PENDING" } }))
          throw new HttpError(409, "The admin has already been asked to cancel this order.");
      }
      const made = await tx.changeRequest.create({
        data: {
          order_id: order.id,
          kind: input.kind,
          reason: input.reason,
          summary,
          payload: payload ?? undefined,
          other_order_id: otherOrderId,
          requested_by: user.id,
        },
        include: requestInclude,
      });
      await resolveReturn(tx, req, "change", made.id);
      return made;
    });
    await notifyApprovers({
      kinds: [kindOfChange(input.kind)],
      parties: [user.id],
      title: `${KIND_LABEL[input.kind]} requested: ${order.order_no}`,
      body: `${user.name} sent a request on ${order.order_no}. Reason: ${sentence(input.reason.slice(0, 140))} Approve or reject it in Approvals.`,
      orderId: order.id,
      adminLink: `review/change/${created.id}`,
      item: `change/${created.id}`,
    }).catch(() => {});
    return res.status(201).json({ request: serializeDecimals(created) });
  } catch (err) {
    return fail(res, err, "createChangeRequest");
  }
};

function checkCombinable(target: OrderForRequest, other: OrderForRequest) {
  if (isSharedCash(target.client_name)) throw new HttpError(409, "Cash customers' orders are for different people, so they cannot be combined.");
  if (other.client_name !== target.client_name) {
    throw new HttpError(409, `${other.order_no} is for ${other.client_name}, not ${target.client_name}. Only orders of the same client can be combined.`);
  }
  if (other.status === "Completed" || target.status === "Completed") throw new HttpError(409, "Closed orders cannot be combined.");
  if (other.merged_into_id) throw new HttpError(409, `${other.order_no} was already merged into ${other.merged_into_no}.`);
  if (other.invoices.length || target.invoices.length) throw new HttpError(409, "An order with an invoice cannot be combined.");
  if (target.stores.length + other.stores.length > 250) throw new HttpError(409, "Together the orders would have more than 250 stores.");
}

/** GET /api/orders/:id/change-requests — every request on the order, newest first. */
export const listOrderChangeRequests = async (req: Request, res: Response) => {
  try {
    const orderId = Number(req.params.id);
    // Requests carry proposed rates and amounts: none for the Production Manager (D2).
    if (hidesMoney(req.user?.role)) return res.json({ requests: [] });
    if(req.user!.role==="CSM") {
      const o=await prisma.order.findUnique({where:{id:orderId},select:{created_by:true,client_id:true}});
      if(!o || (o.created_by!==req.user!.id && !await delegated(prisma,o.client_id,req.user!.id,"backup_finance"))) return res.json({requests:[]});
    }
    const requests = await prisma.changeRequest.findMany({ where: { order_id: orderId }, include: requestInclude, orderBy: { created_at: "desc" } });
    const marked = await markSentBack(requests.map((r) => ({ ...r, source: "change", status: r.status as string })));
    return res.json({ requests: serializeDecimals(marked.map(({ source: _, ...r }) => r)) });
  } catch (err) {
    return fail(res, err, "listOrderChangeRequests");
  }
};

/** GET /api/orders/:id/combine-options — open, uninvoiced orders of the same client. */
export const combineOptions = async (req: Request, res: Response) => {
  try {
    const orderId = Number(req.params.id);
    const order = await prisma.order.findUnique({ where: { id: orderId }, select: { client_name: true } });
    if (!order) throw new HttpError(404, "Order not found");
    if (isSharedCash(order.client_name)) return res.json({ orders: [] });
    const orders = await prisma.order.findMany({
      where: { id: { not: orderId }, client_name: order.client_name, status: { not: "Completed" }, merged_into_id: null, invoices: { none: {} } },
      select: { id: true, order_no: true, date: true, creator_name: true, _count: { select: { stores: true, items: true } } },
      orderBy: { id: "desc" },
      take: 100,
    });
    return res.json({ orders });
  } catch (err) {
    return fail(res, err, "combineOptions");
  }
};

/** POST /api/change-requests/:id/cancel — the requester withdraws a pending request. */
export const cancelChangeRequest = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const cr = await prisma.changeRequest.findUnique({ where: { id } });
    if (!cr) throw new HttpError(404, "Request not found");
    if (cr.requested_by !== req.user!.id && req.user!.role !== "ADMIN") throw new HttpError(403, "Only whoever asked can withdraw it.");
    if (cr.status !== "PENDING") throw new HttpError(409, "This request is already decided.");
    const { count } = await prisma.changeRequest.updateMany({ where: { id, status: "PENDING", decided_at: null }, data: { status: "CANCELLED", decided_at: new Date() } });
    if (!count) throw new HttpError(409, "This request is already being decided.");
    const updated = await prisma.changeRequest.findUniqueOrThrow({ where: { id }, include: requestInclude });
    if (cr.kind === "RATE_CHANGE") await rejectRateChange(cr.payload as any);
    await settleOrder(cr.order_id, req.user!.id);
    return res.json({ request: serializeDecimals(updated) });
  } catch (err) {
    return fail(res, err, "cancelChangeRequest");
  }
};

/* ------------------------------------------------------------------ admin queue */

function remarkLabel(r: string) {
  return ({ UnderWarranty: "Under Warranty", FreeOfCost: "Free of Cost", Recce: "Recce order", ExtraAmount: "Extra Amount", LessAmount: "Less Amount" } as Record<string, string>)[r] ?? r;
}

const sNo = (n: number) => `S${String(n).padStart(2, "0")}`;

const queueOrderSel = { select: { id: true, order_no: true, client_name: true, created_by: true, creator_name: true } };
export const adjustmentInclude = {
  order: queueOrderSel,
  orderStore: { select: { s_no: true, store_name: true } },
  requester: { select: { id: true, name: true } },
  decider: { select: { id: true, name: true } },
} as const;
export const lineRemarkInclude = {
  order: queueOrderSel,
  remarksSetter: { select: { id: true, name: true } },
  redoOf: { select: { s_no: true, media: true, amount: true, remarks: true, remarks_confirmed: true, adjustment_amount: true } },
  orderStore: { select: { s_no: true, store_name: true } },
} as const;

/** One queue row, whatever its source. The compare page reads payload and the line it concerns. */
export const changeRow = (c: any) => ({
  source: "change" as "change" | "adjustment" | "line_remark",
  id: c.id as number,
  kind: c.kind as string,
  label: KIND_LABEL[c.kind] ?? c.kind,
  status: c.status as string,
  order: c.order,
  reason: c.reason as string,
  summary: c.summary as string,
  amount: null as number | null,
  store_id: null as number | null,
  item_id: null as number | null,
  payload: (c.payload ?? null) as unknown,
  other_order_id: (c.other_order_id ?? null) as number | null,
  requester: c.requester,
  decider: c.decider,
  decision_note: c.decision_note as string | null,
  created_at: c.created_at as Date,
  decided_at: c.decided_at as Date | null,
});

export const adjustmentRow = (a: any) => ({
  ...changeRow({ ...a, kind: a.type, status: a.status === "Requested" ? "PENDING" : String(a.status).toUpperCase(), payload: null }),
  source: "adjustment" as const,
  label: a.type === "ExtraAmount" ? "Extra Amount" : "Less Amount",
  summary: `${a.type === "ExtraAmount" ? "+" : "−"}${money(num(a.amount))} on the order, billed with ${sNo(a.orderStore.s_no)} ${a.orderStore.store_name}`,
  amount: num(a.amount),
  store_id: a.order_store_id as number,
});

/** A line made again, as its request reads: which line it redoes, and what happens to the bill. */
interface RedoInfo {
  original_charge?: number;
  kind: string;
  state: string;
  of_id: number | null;
  s_no: number;
  begun: boolean;
}
/** The remark on such a line is its own only once decided, or when another was proposed on it since. */
const isRedoRow = (i: any) => !!i.redo_state && (i.redo_state !== "APPROVED" || !i.remarks || i.remarks_confirmed);
const redoRow = (i: any, figures: boolean) => ({
  ...changeRow({ id: i.id, kind: remarkOfRedo(i.redo_kind), status: i.redo_state, order: i.order, reason: i.redo_reason ?? "", requester: i.redoAsker ?? null, decision_note: i.redo_note }),
  source: "line_remark" as const,
  label: REDO_LABEL[i.redo_kind]!,
  redo: {
    kind: i.redo_kind, state: i.redo_state, of_id: i.redo_of_id, s_no: i.s_no, begun: !!i.started_at || i.production_completed,
    ...(figures && i.redoOf && i.redo_state === "PENDING" && { original_charge: itemBillable(i.redoOf) }),
  } as RedoInfo | null,
  summary: `${sNo(i.orderStore.s_no)} line ${i.redoOf?.s_no ?? "?"} (${i.redoOf?.media ?? "original"}${figures && i.redoOf ? `, ${money(i.redo_state === "PENDING" ? itemBillable(i.redoOf) : num(i.redoOf.amount))}` : ""}). ` +
    `${REDO_LABEL[i.redo_kind]} as line ${i.s_no} (${i.media}, qty ${num(i.qty)}${i.redo_kind === "WARRANTY" ? ", free" : figures ? `, ${money(num(i.amount))}` : ""}).`,
  amount: null as number | null,
  store_id: i.order_store_id as number,
  item_id: i.id as number,
  created_at: i.redo_at ?? new Date(0),
  decided_at: (i.redo_decided_at ?? null) as Date | null,
});
/** Adds who asked for each line made again; the line keeps only their id. */
export async function withAskers<T extends { redo_by: number | null }>(lines: T[]) {
  const ids = [...new Set(lines.flatMap((l) => (l.redo_by ? [l.redo_by] : [])))];
  const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  return lines.map((l) => ({ ...l, redoAsker: users.find((u) => u.id === l.redo_by) ?? null }));
}

/** `figures` false leaves the line's amount out, for an approver who sees no money. */
export const lineRemarkRow = (i: any, figures = true) => (isRedoRow(i) ? redoRow(i, figures) : {
  ...changeRow({ id: i.id, kind: i.remarks, status: i.remarks_confirmed ? "APPROVED" : "PENDING", order: i.order, reason: i.remarks_other_text ?? "", requester: i.remarksSetter }),
  source: "line_remark" as const,
  label: remarkLabel(i.remarks),
  redo: null as RedoInfo | null,
  summary: `${sNo(i.orderStore.s_no)} line ${i.s_no} (${i.media}${figures ? `, ${money(num(i.amount))}` : ""}): ${remarkLabel(i.remarks)}${figures && i.adjustment_amount ? ` ${money(num(i.adjustment_amount))}` : ""}`,
  amount: i.adjustment_amount != null ? num(i.adjustment_amount) : null,
  store_id: i.order_store_id as number,
  item_id: i.id as number,
  decision_note: null,
  created_at: i.remarks_set_at ?? new Date(0),
  decided_at: null,
});

/**
 * GET /api/change-requests?status=pending|decided — one queue for everything a CSM asked:
 * change requests, whole-order Extra / Less Amounts, and line remarks (Reprint, Sample,
 * Under Warranty, Free of Cost, Other) waiting for confirmation. Waiting ones come oldest first, the
 * decided ones newest first.
 */
export const changeRequestQueue = async (req: Request, res: Response) => {
  try {
    const decided = String(req.query.status ?? "pending") === "decided";
    const [changes, adjustments, lines] = await Promise.all([
      prisma.changeRequest.findMany({
        where: decided ? { status: { in: ["APPROVED", "REJECTED", "CANCELLED"] } } : { status: "PENDING" },
        include: requestInclude,
        orderBy: { created_at: decided ? "desc" : "asc" },
        take: decided ? 100 : 500,
      }),
      prisma.orderAdjustment.findMany({
        where: decided ? { status: { in: ["Approved", "Rejected"] }, requested_by: { not: null } } : { status: "Requested" },
        include: adjustmentInclude,
        orderBy: { created_at: decided ? "desc" : "asc" },
        take: decided ? 100 : 500,
      }),
      decided
        ? Promise.resolve([] as any[])
        : prisma.orderItem.findMany({
            where: WAITING_REMARK,
            include: lineRemarkInclude,
            orderBy: { id: "asc" },
            take: 500,
          }).then(withAskers),
    ]);

    const rows = [...changes.map(changeRow), ...adjustments.map(adjustmentRow), ...(lines as any[]).map((i) => lineRemarkRow(i))].sort(
      (a, b) => (new Date(a.created_at).getTime() - new Date(b.created_at).getTime()) * (decided ? -1 : 1),
    );

    return res.json({ requests: serializeDecimals(await markSentBack(rows)) });
  } catch (err) {
    return fail(res, err, "changeRequestQueue");
  }
};

/** A request sent back stands as rejected in its own table; here it says what happened. */
async function markSentBack<T extends { source: string; id: number; status: string }>(rows: T[]): Promise<T[]> {
  const closed = rows.filter((r) => r.status === "REJECTED");
  if (!closed.length) return rows;
  const backs = await prisma.approvalReturn.findMany({ where: { OR: ["change", "adjustment"].map((source) => ({ source, ref_id: { in: closed.filter((r) => r.source === source).map((r) => r.id) } })) }, select: { source: true, ref_id: true } });
  const known = new Set(backs.map((b) => `${b.source}-${b.ref_id}`));
  return rows.map((r) => (r.status === "REJECTED" && known.has(`${r.source}-${r.id}`) ? { ...r, status: "RETURNED" } : r));
}

/** GET /api/change-requests/view/:source/:id — one row of the queue, for the compare page. */
export const changeRequestView = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid id");
    const source = String(req.params.source);
    let row: { source: string; id: number; status: string } | null = null;
    if (source === "change") {
      const c = await prisma.changeRequest.findUnique({ where: { id }, include: requestInclude });
      row = c ? changeRow(c) : null;
    } else if (source === "adjustment") {
      const a = await prisma.orderAdjustment.findUnique({ where: { id }, include: adjustmentInclude });
      row = a ? adjustmentRow(a) : null;
    } else if (source === "line_remark") {
      const i = await prisma.orderItem.findUnique({ where: { id }, include: lineRemarkInclude });
      row = i && (i.remarks || i.redo_state) ? lineRemarkRow((await withAskers([i]))[0]) : null;
    } else throw new HttpError(400, "Unknown request type");
    if (!row) throw new HttpError(404, "This request is no longer there. It may have been decided or withdrawn.");
    return res.json({ request: serializeDecimals((await markSentBack([row]))[0]) });
  } catch (err) {
    return fail(res, err, "changeRequestView");
  }
};

/* ------------------------------------------------------------------ decisions */

/** POST /api/change-requests/:id/approve — apply the change as the deciding admin. */
export const approveChangeRequest = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = decideSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const admin = req.user!;
    const cr = await prisma.changeRequest.findUnique({ where: { id } });
    if (!cr) throw new HttpError(404, "Request not found");
    if (cr.status !== "PENDING") throw new HttpError(409, "This request is already decided.");
    const order = await orderForRequest(cr.order_id);
    if (!order) throw new HttpError(404, "Order not found");

    // Claim it first, so a double click cannot apply the same change twice.
    const claimed = await prisma.changeRequest.updateMany({ where: { id, status: "PENDING", decided_at: null }, data: { decided_by: admin.id, decided_at: new Date() } });
    if (claimed.count === 0) throw new HttpError(409, "This request is already being decided.");
    try {
      if (cr.kind === "LINE_EDIT") {
        const payload = lineEditPayloadSchema.parse(cr.payload);
        // A request from before the store's location was Out of Base City: the admin types it on approving.
        const trip = transportAskSchema.safeParse(req.body?.transport);
        if (trip.success && !payload.transport) payload.transport = trip.data;
        await checkLineEdit(order, payload);
        await applyLineEdit(order, payload, admin, cr.reason);
      } else if (cr.kind === "COMBINE_ORDERS") {
        const other = cr.other_order_id ? await orderForRequest(cr.other_order_id) : null;
        if (!other) throw new HttpError(409, "The other order no longer exists.");
        checkCombinable(order, other);
        await combineOrders(order.id, other.id, admin, cr.reason);
      } else if (cr.kind === "RATE_CHANGE") {
        await applyRateChange(cr.payload as any, admin);
      } else if (cr.kind === "REOPEN") {
        const result = await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_user_id', ${admin.id.toString()}, true)`;
          return reopenOrder(tx, order.id, admin.id, `CSM request: ${cr.reason}`);
        });
        if ("problem" in result) throw new HttpError(409, result.problem);
      } else if (cr.kind === "CANCEL_ORDER") {
        await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_user_id', ${admin.id.toString()}, true)`;
          await cancelOrder(tx, order.id, admin.id, cr.reason);
        }, { timeout: 30_000 }).catch((err) => {
          throw err instanceof CancelError ? new HttpError(409, err.message) : err;
        });
      }
      // OTHER carries no automatic edit: approving records the decision.
    } catch (applyErr) {
      await prisma.changeRequest.update({ where: { id }, data: { decided_by: null, decided_at: null } });
      throw applyErr;
    }

    const updated = await prisma.changeRequest.update({
      where: { id },
      data: { status: "APPROVED", decided_by: admin.id, decided_at: new Date(), decision_note: parsed.data.note || null },
      include: requestInclude,
    });
    await settleOrder(cr.order_id, admin.id);
    if (cr.requested_by) {
      await notifyUser(cr.requested_by, `${KIND_LABEL[cr.kind]} approved: ${order.order_no}`, `Your request on ${order.order_no} was approved: ${sentence(cr.summary.split("\n")[0]!)}${parsed.data.note ? ` Note: ${sentence(parsed.data.note)}` : ""}`, "success", order.id).catch(() => {});
    }
    return res.json({ request: serializeDecimals(updated) });
  } catch (err) {
    return fail(res, err, "approveChangeRequest");
  }
};

/** POST /api/change-requests/:id/reject {note, send_back?} — nothing changes; the CSM is told why, or what to correct. */
export const rejectChangeRequest = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = rejectSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
    const cr = await prisma.changeRequest.findUnique({ where: { id }, include: { order: { select: { order_no: true } } } });
    if (!cr) throw new HttpError(404, "Request not found");
    if (cr.status !== "PENDING") throw new HttpError(409, "This request is already decided.");
    const { updated, back } = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${req.user!.id.toString()}, true)`;
      const { count } = await tx.changeRequest.updateMany({
        // Claimed by an approval (`decided_at`), its change may be half made: that answer stands.
        where: { id, status: "PENDING", decided_at: null },
        data: { status: "REJECTED", decided_by: req.user!.id, decided_at: new Date(), decision_note: parsed.data.note },
      });
      if (!count) throw new HttpError(409, "This request is already decided.");
      const back = sendsBack(req) ? await recordReturn(tx, { source: "change", ref_id: id, note: parsed.data.note, returned_by: req.user!.id, user_id: cr.requested_by }) : null;
      return { updated: await tx.changeRequest.findUniqueOrThrow({ where: { id }, include: requestInclude }), back };
    });
    if (cr.kind === "RATE_CHANGE") await rejectRateChange(cr.payload as any);
    if (back) await tellSentBack(back, req.user!, `${KIND_LABEL[cr.kind]} on ${cr.order.order_no}`, cr.order_id);
    else await settleOrder(cr.order_id, req.user!.id);
    if (!back && cr.requested_by) {
      await notifyUser(cr.requested_by, `${KIND_LABEL[cr.kind]} rejected: ${cr.order.order_no}`, `Your request on ${cr.order.order_no} was rejected. Reason: ${sentence(parsed.data.note)}`, "warning", cr.order_id).catch(() => {});
    }
    return res.json({ request: serializeDecimals(updated) });
  } catch (err) {
    return fail(res, err, "rejectChangeRequest");
  }
};

/* ------------------------------------------------------------------ appliers */

type Actor = NonNullable<Request["user"]>;

/**
 * An open request holds a free order open, so once it is answered the order's status is worked
 * out again. The answer itself is already saved: a failure here is logged, not returned.
 */
const settleOrder = (orderId: number, userId: number) =>
  prisma
    .$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;
      await recomputeOrderStatus(tx, orderId);
    })
    .catch((err) => console.error(`Order ${orderId} could not be settled after its request:`, err));

/** Applies an approved essential edit through the admin's own edit handlers. */
async function applyLineEdit(order: OrderForRequest, p: LineEditPayload, admin: Actor, reason: string) {
  const step = async (label: string, run: Promise<{ status: number; body: any }>) => {
    const r = await run;
    if (r.status >= 400) {
      throw new HttpError(r.status, `${label}: ${r.body?.message ?? "could not be applied"}`, r.body?.missing ? { missing: r.body.missing } : undefined);
    }
    return r.body;
  };
  const params = { id: String(order.id) };

  if (p.client_name && p.client_name !== order.client_name) {
    await step("Client", invokeHandler(updateOrderDetails, admin, { params, body: { client_name: p.client_name } }));
  }
  for (const s of p.stores ?? []) {
    const body: Record<string, unknown> = p.transport ? { transport: p.transport } : {};
    if (s.store_name) body.store_name = s.store_name;
    if (s.location) body.location = s.location;
    if (s.store_name || s.location) {
      await step("Store", invokeHandler(updateStore, admin, { params: { orderId: String(order.id), storeId: String(s.id) }, body }));
    }
  }

  // Removing lines: not produced and not invoiced (checked before).
  if (p.remove_item_ids?.length) {
    const gone = order.items.filter((i) => p.remove_item_ids!.includes(i.id));
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${admin.id.toString()}, true)`;
      await tx.orderItem.deleteMany({ where: { id: { in: gone.map((i) => i.id) }, order_id: order.id } });
      await tx.orderChangeLog.createMany({
        data: gone.map((i) => ({
          order_id: order.id,
          changed_by: admin.id,
          field_changed: `Item ${i.s_no} removed`,
          old_value: `${i.media} ${num(i.amount)}`,
          new_value: `— (${reason.slice(0, 200)})`,
        })),
      });
      await recomputeOrderStatus(tx, order.id);
    });
  }

  // Lines: a changed saved line carries "Revised" with the CSM's reason, unless it already has a remark.
  const items: any[] = [];
  for (const it of p.items ?? []) {
    if (it.id) {
      const cur = order.items.find((x) => x.id === it.id)!;
      const keep = !!cur.remarks && cur.remarks !== "Revised";
      items.push({
        id: it.id,
        media: it.media,
        width_inches: it.width_inches,
        height_inches: it.height_inches,
        qty: it.qty,
        rate: it.rate,
        remarks: keep ? cur.remarks : "Revised",
        remarks_other_text: keep ? cur.remarks_other_text : `CSM request: ${reason}`.slice(0, 500),
        adjustment_amount: keep && cur.adjustment_amount != null ? num(cur.adjustment_amount) : null,
      });
    } else {
      items.push({ store_id: it.store_id, media: it.media, width_inches: it.width_inches, height_inches: it.height_inches, qty: it.qty, rate: it.rate });
    }
  }
  for (const s of p.new_stores ?? []) {
    const created = await step(
      "New store",
      invokeHandler(addStore, admin, { params, body: { store_name: s.store_name, location: s.location, po_number: s.po_number ?? null, transport: p.transport } }),
    );
    for (const it of s.items) items.push({ ...it, store_id: created.id });
  }
  if (items.length) await step("Lines", invokeHandler(updateOrder, admin, { params, body: { items } }));
}

/**
 * Folds `other` into `target`: its stores (with their lines and adjustments), field jobs,
 * payment requests, follow-ups and notes move; `other` closes as merged, its number kept.
 */
async function combineOrders(targetId: number, otherId: number, admin: Actor, reason: string) {
  await prisma.$transaction(async (tx) => {
    // Bills, payments and cancelling take the same locks. Read again under them: either order may have
    // been closed, cancelled or billed since it was first looked at.
    for (const id of [targetId, otherId].sort((a, b) => a - b)) await lockFinance(tx, id);
    const target = await orderForRequest(targetId, tx);
    const other = await orderForRequest(otherId, tx);
    if (!target || !other) throw new HttpError(409, "The other order no longer exists.");
    checkCombinable(target, other);
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${admin.id.toString()}, true)`;
    await mergeTransport(tx, target.id, other.id);
    let next = target.stores.reduce((m, s) => Math.max(m, s.s_no), 0);
    for (const s of other.stores) {
      next += 1;
      await tx.orderStore.update({ where: { id: s.id }, data: { order_id: target.id, s_no: next } });
    }
    await tx.workJob.updateMany({ where: { order_id: other.id }, data: { order_id: target.id } });
    await tx.paymentRequest.updateMany({ where: { order_id: other.id }, data: { order_id: target.id } });
    // What was bought, given out and paid from petty cash for it (owner, 2027-01-02).
    await tx.purchaseBill.updateMany({ where: { order_id: other.id }, data: { order_id: target.id } });
    await tx.stockMove.updateMany({ where: { order_id: other.id }, data: { order_id: target.id } });
    await tx.pettyEntry.updateMany({ where: { order_id: other.id }, data: { order_id: target.id } });
    await tx.pettyMove.updateMany({ where: { order_id: other.id }, data: { order_id: target.id } });
    await tx.orderNote.updateMany({ where: { order_id: other.id }, data: { order_id: target.id } });
    await tx.paymentFollowUp.updateMany({ where: { order_id: other.id }, data: { order_id: target.id } });
    // Money received before any bill goes with the work. An open bill request is asked for again.
    await tx.orderPayment.updateMany({ where: { order_id: other.id }, data: { order_id: target.id } });
    await tx.clientPaymentClaim.updateMany({ where: { order_id: other.id }, data: { order_id: target.id } });
    await tx.billRequest.updateMany({
      where: { order_id: other.id, status: { in: ["REQUESTED", "SUBMITTED", "RETURNED"] } },
      data: { status: "CANCELLED", decided_at: new Date(), return_reason: `Order merged into ${target.order_no}` },
    });
    await tx.changeRequest.updateMany({
      where: { order_id: other.id, status: "PENDING" },
      data: { status: "CANCELLED", decided_at: new Date(), decision_note: `Order merged into ${target.order_no}` },
    });
    await tx.order.update({
      where: { id: other.id },
      data: {
        status: "Completed",
        remarks: "Other",
        remarks_other_text: `Merged into ${target.order_no}. ${reason}`.slice(0, 500),
        merged_into_id: target.id,
        merged_into_no: target.order_no,
      },
    });
    await tx.orderChangeLog.createMany({
      data: [
        { order_id: target.id, changed_by: admin.id, field_changed: "Combined", old_value: "—", new_value: `${other.order_no} merged in (${other.stores.length} stores)` },
        { order_id: other.id, changed_by: admin.id, field_changed: "Merged", old_value: other.order_no, new_value: `into ${target.order_no}` },
      ],
    });
    await recomputeOrderStatus(tx, target.id);
  });
}

/* Rate changes: the rate card module moves the lines between the card rate and the asked rate. */
const applyRateChange = (payload: any, admin: Actor) => approveRateChange(payload, admin);
const rejectRateChange = (payload: any) => rejectRateCardChange(payload);
