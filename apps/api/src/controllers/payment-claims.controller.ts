import { isTheirs } from "../utils/csm-cover";
import { randomUUID } from "node:crypto";
import { Request, Response } from "express";
import type { PaymentClaimStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import type { AuthUser } from "../middlewares/auth.middleware";
import { receiptAddresses, sendReceipt } from "../services/email/client-money";
import { delegated } from "../utils/client-owner";
import { shortNames } from "../utils/client-short-names";
import { lockFinance } from "../utils/finance-guard";
import { objectStore } from "../utils/object-store";
import { billingFigures, billPayable, CREDIT_FIELDS } from "../utils/order-billing";
import { cleanFileName, contentDisposition, detectFileType } from "../utils/payment-files";
import { markReturned, recordReturn, returnFailed, sendsBack, tellSentBack } from "../services/approval-returns";
import { notifyRole, notifyUser } from "../services/notifications.service";
import { fail, HttpError, idOf, inr, money, paidOn, PAYMENT_METHODS, paymentProblem, read, round2, setActor, takePayment } from "./accounts.controller";

/**
 * Money a CSM says the client paid (owner, 2026-12-29): an advance, a part payment or the payment of
 * one bill, with a photo and remarks. It changes no figure until Accounts or an Admin approves it;
 * that records the payment through `takePayment`, as if Accounts had typed it. The CSM edits only
 * their own claim, never a recorded payment.
 */

const PHOTO_MAX = 5 * 1024 * 1024;
const PHOTO_TYPES = "Add a photo (JPG, PNG, WEBP or HEIC) of the payment.";
const KIND_NAME = { ADVANCE: "Advance", PARTIAL: "Part payment", BILL: "Bill payment" } as const;

/** What the order's figures are worked out from. */
const moneySelect = {
  id: true, order_no: true, client_name: true, client_id: true, creator_name: true, created_by: true, status: true,
  items: true,
  adjustments: { where: { status: "Approved" as const } },
  invoices: { select: { id: true, invoice_no: true, bill_amount: true, tax_amount: true, ...CREDIT_FIELDS, amount_received: true }, orderBy: [{ billing_date: "asc" as const }, { id: "asc" as const }] },
  payments: { select: { amount: true } },
} satisfies Prisma.OrderSelect;

/** A claim as listed: never the photo's bytes. */
const claimSelect = {
  id: true, order_id: true, invoice_id: true, kind: true, amount: true, paid_on: true, method: true, reference: true, remarks: true,
  photo_name: true, status: true, submitted_by: true, decided_at: true, decision_note: true, created_at: true, updated_at: true,
  invoice: { select: { id: true, invoice_no: true } },
  submitter: { select: { id: true, name: true } },
  decider: { select: { id: true, name: true } },
} satisfies Prisma.ClientPaymentClaimSelect;
type ClaimRow = Prisma.ClientPaymentClaimGetPayload<{ select: typeof claimSelect }>;

const claimOut = (c: ClaimRow, user: AuthUser) => ({
  ...c,
  amount: Number(c.amount),
  can_edit: user.role === "CSM" && c.submitted_by === user.id && (c.status === "PENDING" || c.status === "REJECTED"),
  can_decide: (user.role === "ACCOUNTS" || user.role === "ADMIN") && !user.view_only && c.submitted_by !== user.id && c.status === "PENDING",
});

/** The order's CSM, or the client's CSM or financial backup: the same people who may ask for its bill. */
const answersFor = async (order: { created_by: number | null; client_id: number | null }, userId: number) =>
  isTheirs(order.created_by, userId) || (await delegated(prisma, order.client_id, userId, "backup_finance"));

const claimBody = z
  .object({
    kind: z.enum(["ADVANCE", "PARTIAL", "BILL"], { errorMap: () => ({ message: "Pick advance, part payment or bill." }) }),
    invoice_id: z.number().int().positive().nullish(),
    amount: money,
    paid_on: paidOn,
    method: z.enum(PAYMENT_METHODS).nullish(),
    reference: z.string().trim().max(100).nullish(),
    remarks: z.string({ required_error: "Write remarks for Accounts." }).trim().min(3, "Write remarks for Accounts.").max(500),
    photo: z.object({ name: z.string().max(300), data: z.string().min(1) }).nullish(),
  })
  .refine((c) => c.kind !== "BILL" || !!c.invoice_id, "Pick the bill this pays.");
const newClaimBody = z.object({ order_id: z.number().int().positive() });
type ClaimBody = z.infer<typeof claimBody>;

const fields = (c: ClaimBody) => ({
  kind: c.kind, invoice_id: c.kind === "BILL" ? c.invoice_id! : null, amount: c.amount, paid_on: c.paid_on,
  method: c.method ?? null, reference: c.reference || null, remarks: c.remarks,
});

/** The photo checked and stored, as columns of the claim. `key` is undone when the save fails. */
async function storePhoto(orderId: number, photo: { name: string; data: string }) {
  const data = Buffer.from(photo.data, "base64");
  if (data.length > PHOTO_MAX) throw new HttpError(413, "The photo can be up to 5 MB.");
  const mime = detectFileType(data);
  if (!mime?.startsWith("image/")) throw new HttpError(415, PHOTO_TYPES);
  const key = objectStore ? `payment-claims/${orderId}/${randomUUID()}` : null;
  if (key) await objectStore!.put(key, data, mime);
  return {
    photo_name: cleanFileName(photo.name).replace(/\p{Cs}/gu, "") || "photo", photo_mime: mime, photo_size: data.length,
    photo_storage: key ? "r2" : "db", photo_key: key, photo_data: key ? null : data,
  };
}
const dropPhoto = async (key: string | null | undefined) => {
  if (key && objectStore) await objectStore.remove(key).catch(() => {});
};

async function tellAccounts(claimId: number, user: AuthUser, order: { id: number; order_no: string; client_name: string }, c: ClaimBody, again: boolean) {
  const short = await shortNames();
  await notifyRole(
    "ACCOUNTS",
    `Client payment to check${again ? " again" : ""}: ${order.order_no}`,
    `${user.name} says ${short(order.client_name)} paid ${inr(c.amount)} (${KIND_NAME[c.kind]}). Check the photo and approve or reject it. Remarks: ${c.remarks}`,
    "info", order.id, `payment-claims/${claimId}`,
  );
}

/** POST /api/billing/claims {order_id, kind, invoice_id?, amount, paid_on, method?, reference?, remarks, photo} */
export const createClaim = async (req: Request, res: Response) => {
  let stored: string | null = null;
  try {
    const user = req.user!;
    const { order_id } = read(newClaimBody, req.body);
    const c = read(claimBody, req.body);
    const order = await prisma.order.findUnique({ where: { id: order_id }, select: moneySelect });
    if (!order) throw new HttpError(404, "Order not found");
    if (!(await answersFor(order, user.id))) throw new HttpError(403, "Only the order's CSM can enter its payments.");
    if (!c.photo) throw new HttpError(400, PHOTO_TYPES);
    const early = paymentProblem(order, fields(c));
    if (early) throw new HttpError(400, early);
    const photo = await storePhoto(order_id, c.photo);
    stored = photo.photo_key;
    const claim = await prisma.$transaction(async (tx) => {
      await lockFinance(tx, order_id);
      const now = await tx.order.findUniqueOrThrow({ where: { id: order_id }, select: moneySelect });
      const problem = paymentProblem(now, fields(c));
      if (problem) throw new HttpError(400, problem);
      // The button pressed twice, or the reply lost and sent again.
      if (await tx.clientPaymentClaim.findFirst({ where: { order_id, status: "PENDING", submitted_by: user.id, ...fields(c) }, select: { id: true } }))
        throw new HttpError(409, "This payment is already with Accounts.");
      await setActor(tx, user.id);
      return tx.clientPaymentClaim.create({ data: { order_id, ...fields(c), ...photo, submitted_by: user.id }, select: claimSelect });
    });
    await tellAccounts(claim.id, user, order, c, false).catch(() => {});
    return res.status(201).json(claimOut(claim, user));
  } catch (err) {
    await dropPhoto(stored);
    return fail(res, err, "createClaim");
  }
};

/** PUT /api/billing/claims/:id: the CSM edits their own waiting claim, or corrects a rejected one and sends it again. */
export const editClaim = async (req: Request, res: Response) => {
  let stored: string | null = null;
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const c = read(claimBody, req.body);
    const old = await prisma.clientPaymentClaim.findUnique({ where: { id }, select: { order_id: true, submitted_by: true, status: true, photo_key: true, order: { select: moneySelect } } });
    if (!old || !(await answersFor(old.order, user.id))) throw new HttpError(404, "Payment not found.");
    if (old.submitted_by !== user.id) throw new HttpError(403, "Only the person who entered this payment can change it.");
    if (old.status !== "PENDING" && old.status !== "REJECTED") throw new HttpError(409, "This payment is already decided or cancelled.");
    const photo = c.photo ? await storePhoto(old.order_id, c.photo) : null;
    stored = photo?.photo_key ?? null;
    const claim = await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      const { count } = await tx.clientPaymentClaim.updateMany({
        where: { id, status: old.status, submitted_by: user.id },
        data: { ...fields(c), ...photo, status: "PENDING", decided_by: null, decided_at: null, decision_note: null },
      });
      if (!count) throw new HttpError(409, "Accounts has just decided this payment. Refresh to see it.");
      // Corrected in place, from wherever it was opened: the payment sent back is this one.
      await tx.approvalReturn.updateMany({ where: { source: "payment_claim", ref_id: id, user_id: user.id, resolved_at: null }, data: { resolved_at: new Date(), new_ref_id: id } });
      const { order_id } = await tx.clientPaymentClaim.findUniqueOrThrow({ where: { id }, select: { order_id: true } });
      await lockFinance(tx, order_id);
      const problem = paymentProblem(await tx.order.findUniqueOrThrow({ where: { id: order_id }, select: moneySelect }), fields(c));
      if (problem) throw new HttpError(400, problem);
      return tx.clientPaymentClaim.findUniqueOrThrow({ where: { id }, select: claimSelect });
    });
    stored = null;
    if (photo) await dropPhoto(old.photo_key);
    if (old.status === "REJECTED") await tellAccounts(id, user, old.order, c, true).catch(() => {});
    return res.json(claimOut(claim, user));
  } catch (err) {
    await dropPhoto(stored);
    return fail(res, err, "editClaim");
  }
};

/** POST /api/billing/claims/:id/cancel: the CSM takes a waiting claim back. */
export const cancelClaim = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    await prisma.$transaction(async (tx) => {
      await setActor(tx, user.id);
      const { count } = await tx.clientPaymentClaim.updateMany({ where: { id, status: "PENDING", submitted_by: user.id }, data: { status: "CANCELLED" } });
      if (count) return;
      const c = await tx.clientPaymentClaim.findUnique({ where: { id }, select: { submitted_by: true } });
      if (c?.submitted_by !== user.id) throw new HttpError(404, "Payment not found.");
      throw new HttpError(409, "This payment is already decided or cancelled.");
    });
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "cancelClaim");
  }
};

/** What the decider had on screen: a claim the CSM changed since then is not decided unseen. */
const seen = z.coerce.date({ errorMap: () => ({ message: "Refresh and check the payment again." }) });
const approveBody = z.object({ seen_at: seen, note: z.string().trim().max(500).nullish(), receipt: z.boolean().default(false) });
const rejectBody = z.object({ seen_at: seen, reason: z.string({ required_error: "Say why it is rejected." }).trim().min(3, "Say why it is rejected.").max(500) });

/** Moves a waiting claim to its decision, once. Call first in the transaction: its row lock stops a second decision. */
async function decide(tx: Prisma.TransactionClient, id: number, seenAt: Date, user: AuthUser, status: PaymentClaimStatus, note: string | null) {
  await setActor(tx, user.id);
  const { count } = await tx.clientPaymentClaim.updateMany({
    where: { id, status: "PENDING", updated_at: seenAt, OR: [{ submitted_by: null }, { submitted_by: { not: user.id } }] },
    data: { status, decided_by: user.id, decided_at: new Date(), decision_note: note },
  });
  const claim = await tx.clientPaymentClaim.findUnique({ where: { id }, select: { ...claimSelect, order: { select: { id: true, order_no: true, client_name: true, created_by: true } } } });
  if (!claim) throw new HttpError(404, "Payment not found.");
  if (count) return claim;
  if (claim.status !== "PENDING") throw new HttpError(409, `This payment is already ${claim.status.toLowerCase()}.`);
  if (claim.submitted_by === user.id) throw new HttpError(403, "You entered this payment, so someone else must decide it.");
  throw new HttpError(409, "The CSM has just changed this payment. Check it again.");
}

const tellCsm = async (c: Awaited<ReturnType<typeof decide>>, user: AuthUser, title: string, body: string, tone: string) => {
  for (const id of new Set([c.submitted_by, c.order.created_by]))
    if (id && id !== user.id) await notifyUser(id, title, body, tone, c.order.id, `order/${c.order.id}`).catch(() => {});
};

/** POST /api/billing/claims/:id/approve {seen_at, note?}: records the payment. */
export const approveClaim = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const { seen_at, note, receipt } = read(approveBody, req.body);
    const { claim, payment, short } = await prisma.$transaction(async (tx) => {
      const claim = await decide(tx, id, seen_at, user, "APPROVED", note || null);
      if (claim.kind === "BILL" && !claim.invoice_id) throw new HttpError(400, "The bill this pays was removed. Reject it, so the CSM can correct it.");
      const { payment, short } = await takePayment(tx, claim.order_id, {
        amount: Number(claim.amount), paid_on: claim.paid_on, method: claim.method, reference: claim.reference, invoice_id: claim.invoice_id,
        note: `${claim.invoice ? `Bill ${claim.invoice.invoice_no}. ` : ""}${claim.remarks} (entered by ${claim.submitter?.name ?? "the CSM"})`,
      }, user.id);
      await tx.clientPaymentClaim.update({ where: { id }, data: { order_payment_id: payment.id } });
      return { claim, payment, short };
    });
    await tellCsm(claim, user, `Client payment approved: ${claim.order.order_no}`, `${user.name} approved ${inr(Number(claim.amount))}. ${short < 0.005 ? "Nothing is left to receive." : `${inr(short)} is left to receive.`}`, "success");
    const receipt_sent = receipt ? await sendReceipt(payment.id, user.id) : null;
    return res.json({ ok: true, status: "APPROVED", short, receipt_sent });
  } catch (err) {
    return fail(res, err, "approveClaim");
  }
};

/** POST /api/billing/claims/:id/reject {seen_at, reason, send_back?} */
export const rejectClaim = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const { seen_at, reason } = read(rejectBody, req.body);
    const { claim, back } = await prisma.$transaction(async (tx) => {
      const claim = await decide(tx, idOf(req.params.id), seen_at, user, "REJECTED", reason);
      const back = sendsBack(req) ? await recordReturn(tx, { source: "payment_claim", ref_id: claim.id, note: reason, returned_by: user.id, user_id: claim.submitted_by }) : null;
      return { claim, back };
    });
    if (back) await tellSentBack(back, user, `client payment on ${claim.order.order_no}`, claim.order.id);
    else await tellCsm(claim, user, `Client payment rejected: ${claim.order.order_no}`, `${user.name} rejected ${inr(Number(claim.amount))}: ${reason}. Correct it on the order and send it again.`, "warning");
    return res.json({ ok: true, status: "REJECTED" });
  } catch (err) {
    if (returnFailed(res, err)) return;
    return fail(res, err, "rejectClaim");
  }
};

/** GET /api/billing/claims?view=waiting|done: every CSM's, for Accounts and the Admin. */
export const listClaims = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const done = req.query.view === "done";
    const [rows, waiting] = await Promise.all([
      prisma.clientPaymentClaim.findMany({
        where: { status: done ? { in: ["APPROVED", "REJECTED"] } : "PENDING" },
        select: { ...claimSelect, order: { select: moneySelect } },
        orderBy: done ? { decided_at: "desc" } : { created_at: "asc" },
        take: 300,
      }),
      prisma.clientPaymentClaim.count({ where: { status: "PENDING" } }),
    ]);
    const receiptTo = done ? new Map<number, string>() : await receiptAddresses(rows.map((r) => r.order));
    return res.json({
      claims: await markReturned("payment_claim", rows.map(({ order, ...c }) => {
        const f = billingFigures(order);
        return { ...claimOut(c, user), order: { id: order.id, order_no: order.order_no, client_name: order.client_name, csm_name: order.creator_name, value: f.value, tax: f.tax, received: f.received, short: f.short, receipt_to: receiptTo.get(order.id) ?? null } };
      })),
      waiting,
    });
  } catch (err) {
    return fail(res, err, "listClaims");
  }
};

/** GET /api/billing/orders/:id/claims: the order's claims, and what a new one may be for. */
export const listOrderClaims = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const order = await prisma.order.findUnique({ where: { id }, select: moneySelect });
    if (!order) throw new HttpError(404, "Order not found");
    if (user.role === "CSM" && !(await answersFor(order, user.id))) throw new HttpError(403, "Only the order's CSM can see its payments.");
    const claims = await prisma.clientPaymentClaim.findMany({ where: { order_id: id }, select: claimSelect, orderBy: { id: "desc" }, take: 100 });
    const f = billingFigures(order);
    const open = order.status !== "Completed";
    return res.json({
      claims: await markReturned("payment_claim", claims.map((c) => claimOut(c, user))),
      can_add: user.role === "CSM" && open && f.short >= 0.005,
      received: f.received,
      short: f.short,
      receipt_to: user.role === "CSM" ? null : ((await receiptAddresses([order])).get(order.id) ?? null),
      bills: order.invoices.map((i) => ({ id: i.id, invoice_no: i.invoice_no, due: round2(Math.max(0, billPayable(i) - Number(i.amount_received ?? 0))) })),
    });
  } catch (err) {
    return fail(res, err, "listOrderClaims");
  }
};

/** GET /api/billing/claims/:id/photo: Accounts, the Admin, and the CSM who answers for the order. */
export const getClaimPhoto = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const id = idOf(req.params.id);
    const owner = await prisma.clientPaymentClaim.findUnique({ where: { id }, select: { order: { select: { created_by: true, client_id: true } } } });
    if (!owner || (user.role === "CSM" && !(await answersFor(owner.order, user.id)))) throw new HttpError(404, "File not found");
    const c = await prisma.clientPaymentClaim.findUnique({ where: { id }, select: { photo_name: true, photo_mime: true, photo_key: true, photo_data: true } });
    const data = c?.photo_data ? Buffer.from(c.photo_data) : c?.photo_key ? await objectStore?.get(c.photo_key) : null;
    if (!c || !data) throw new HttpError(404, "File not found");
    res.setHeader("Content-Type", c.photo_mime);
    res.setHeader("Content-Length", String(data.length));
    res.setHeader("Content-Disposition", contentDisposition(c.photo_name, req.query.download === "1"));
    // A corrected claim may carry a new photo at the same address.
    res.setHeader("Cache-Control", "private, no-cache");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(200).end(data);
  } catch (err) {
    return fail(res, err, "getClaimPhoto");
  }
};
