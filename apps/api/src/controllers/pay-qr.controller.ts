import type { Request, Response } from "express";
import { prisma } from "../utils/prisma";
import { discardQr, qrBytes, qrProblem, qrSelect, qrView, savedQrs, storeQr, type StoredQr } from "../utils/pay-qr";
import { fieldPeople, keepsPayDetailsOf, partiesOf } from "../utils/payment-payees";
import { isReviewerRole } from "../utils/payment-workflow";
import { isFieldRole, rolesOf } from "../utils/roles";
import { notifyUser } from "../services/notifications.service";

/**
 * The saved payment QR of an employee. Field staff replace their own (owner, 2026-12-30); the Admin
 * and Cost Control anyone's, and a CSM that of field staff (owner, 2026-12-31).
 */

const fail = (res: Response, err: unknown) => {
  console.error(err);
  return res.status(500).json({ message: "Internal server error" });
};

/** Whether this person may open and replace someone else's QR. */
async function keptBy(actor: { id: number; role: string }, userId: number) {
  const who = keepsPayDetailsOf(actor);
  return !!who && !!(await prisma.user.findFirst({ where: { AND: [who, { id: userId }] }, select: { id: true } }));
}
const NOT_THEIRS = "You can't change this person's payment QR.";

/** GET /me and /user/:userId */
export const getQr = async (req: Request, res: Response) => {
  try {
    const userId = req.params.userId ? Number(req.params.userId) : req.user!.id;
    if (!Number.isInteger(userId)) return res.status(400).json({ message: "Invalid id" });
    if (req.params.userId && !(await keptBy(req.user!, userId))) return res.status(404).json({ message: NOT_THEIRS });
    return res.json({ qr: qrView((await savedQrs(prisma, [userId])).get(userId)) });
  } catch (err) {
    return fail(res, err);
  }
};

/** POST /me and /user/:userId: the body is the picture itself. */
export const saveQr = async (req: Request, res: Response) => {
  let stored: StoredQr | null = null;
  try {
    const actor = req.user!;
    const userId = req.params.userId ? Number(req.params.userId) : actor.id;
    if (!Number.isInteger(userId)) return res.status(400).json({ message: "Invalid id" });
    if (req.params.userId ? !(await keptBy(actor, userId)) : !(await fieldPeople(prisma, userId)).length) return res.status(404).json({ message: NOT_THEIRS });
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ message: "Choose the QR photo." });
    const problem = qrProblem(req.body);
    if (problem) return res.status(problem.status).json({ message: problem.message });

    stored = await storeQr(req.body);
    const row = await prisma.payQr.create({ data: { ...stored, user_id: userId, created_by: actor.id }, select: qrSelect });
    stored = null;
    // Money goes to this QR, so its owner hears of a change they did not make.
    if (userId !== actor.id)
      await notifyUser(userId, "Your payment QR was updated", `${actor.name} saved a new QR for your payments. Tell the Admin if it is not yours.`, "info").catch((err) => console.error("[pay-qr] notify:", err));
    return res.status(201).json({ qr: qrView(row) });
  } catch (err) {
    await discardQr(stored);
    return fail(res, err);
  }
};

/**
 * GET /:id/image. Seen by its owner, the Admin and Cost Control, a CSM (field staff's only), and whoever can open a request that is paid on it.
 */
export const qrImage = async (req: Request, res: Response) => {
  try {
    const actor = req.user!;
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid id" });
    const qr = await prisma.payQr.findUnique({
      where: { id },
      select: { user_id: true, mime: true, user: { select: { role: true, extra_roles: true } }, requests: { select: { requested_by: true, payee_id: true, order: { select: { is_general: true } } } } },
    });
    const allowed =
      !!qr &&
      (isReviewerRole(actor.role) ||
        qr.user_id === actor.id ||
        (actor.role === "CSM" && !!qr.user && rolesOf(qr.user).some(isFieldRole)) ||
        qr.requests.some((r) => partiesOf(r).includes(actor.id) || (actor.role === "OPERATION_MANAGER" && r.order.is_general)));
    const data = allowed ? await qrBytes(id) : null;
    if (!data) return res.status(404).json({ message: "QR not found" });
    res.setHeader("Content-Type", qr!.mime);
    res.setHeader("Content-Length", String(data.length));
    res.setHeader("Content-Disposition", "inline");
    // A QR never changes under its id.
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(200).end(data);
  } catch (err) {
    return fail(res, err);
  }
};
