import type { Request, Response } from "express";
import { prisma } from "../utils/prisma";
import { LOG_KINDS, isLogKind, requestLog } from "../services/request-log";
import { pageOf, statusOf } from "./my-requests.controller";

const day = (raw: unknown) => (typeof raw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(Date.parse(raw)) ? raw : undefined);

/**
 * GET /api/approvals-history?page=&q=&kind=&status=&person=&from=&to=: who approved or rejected what,
 * over every kind, the latest decision first. For the Admin, and the Operations Head who reads as one.
 */
export const approvalsHistory = async (req: Request, res: Response) => {
  try {
    const { kind, person, q } = req.query;
    const who = Number(person);
    const out = await requestLog({
      view: "history",
      kinds: isLogKind(kind) ? [kind] : undefined,
      status: statusOf(req.query.status),
      person: Number.isSafeInteger(who) && who > 0 && who < 2 ** 31 ? who : undefined,
      from: day(req.query.from),
      to: day(req.query.to),
      q: typeof q === "string" ? q.slice(0, 80) : undefined,
      page: pageOf(req.query.page),
      money: true,
    });
    return res.json(out);
  } catch (err) {
    console.error("approvalsHistory", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** GET /api/approvals-history/filters: the kinds and the people to pick from, those who left included. */
export const historyFilters = async (_req: Request, res: Response) => {
  try {
    const people = await prisma.user.findMany({ where: { role: { not: "CLIENT" } }, select: { id: true, name: true, role: true, is_active: true }, orderBy: [{ is_active: "desc" }, { name: "asc" }] });
    return res.json({ kinds: LOG_KINDS, people });
  } catch (err) {
    console.error("historyFilters", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
