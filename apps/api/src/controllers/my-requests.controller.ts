import type { Request, Response } from "express";
import { approverSeesMoney } from "../utils/approval-kinds";
import { LOG_KINDS, LOG_STATUSES, isLogKind, requestLog, type LogStatus } from "../services/request-log";

export const pageOf = (raw: unknown) => Math.min(10_000, Math.max(1, Math.trunc(Number(raw)) || 1));
export const statusOf = (raw: unknown) => LOG_STATUSES.find((s): s is LogStatus => s === raw);

/** GET /api/my-requests?page=&status=&kind=: what this person asked for, of every kind, the newest first. */
export const myRequests = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const kind = req.query.kind;
    const out = await requestLog({
      view: { mine: user.id },
      kinds: isLogKind(kind) ? [kind] : undefined,
      status: statusOf(req.query.status),
      page: pageOf(req.query.page),
      money: approverSeesMoney(user.role),
    });
    return res.json({ ...out, kinds: LOG_KINDS });
  } catch (err) {
    console.error("myRequests", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
