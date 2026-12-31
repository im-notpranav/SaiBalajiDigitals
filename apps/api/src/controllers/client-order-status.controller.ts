import type { Request, Response } from "express";
import { CLIENT_STATES, figuresOf, olderOpen, statusRows, type ClientState } from "../services/client-order-status";
import { RangeError400, istDay, parseRange } from "../utils/report-range";
import { clientOf } from "./client-billing.controller";

/** The client's dashboard figures and their Order Status list (owner, 2026-12-31). */

const PAGE = 50;

const failed = (res: Response, where: string, err: unknown) => {
  if (err instanceof RangeError400) return res.status(400).json({ message: err.message });
  console.error(`[client-order-status] ${where}:`, err);
  return res.status(500).json({ message: "Something went wrong. Please try again." });
};

/** GET /api/client-portal/orders/figures?from&to */
export async function myOrderFigures(req: Request, res: Response) {
  try {
    const range = parseRange(req.query);
    const client = await clientOf(req);
    return res.json({ from: range.from, to: range.to, ...figuresOf(client ? await statusRows(client.id, range) : []) });
  } catch (err) {
    return failed(res, "figures", err);
  }
}

/** GET /api/client-portal/orders/status?from&to&state&q&page */
export async function myOrderStatus(req: Request, res: Response) {
  try {
    const range = parseRange(req.query);
    const page = Number(req.query.page ?? 1);
    if (!Number.isInteger(page) || page < 1) return res.status(400).json({ message: "Invalid page." });
    const state = req.query.state ? (String(req.query.state) as ClientState) : null;
    if (state && !CLIENT_STATES.includes(state)) return res.status(400).json({ message: "Pick a state from the list." });
    const q = String(req.query.q ?? "").trim().toLowerCase().slice(0, 100);
    const client = await clientOf(req);
    const [all, older] = client ? await Promise.all([statusRows(client.id, range), olderOpen(client.id, range)]) : [[], { orders: 0, from: null }];
    const found = q ? all.filter((r) => [r.order_no, r.po_number ?? "", ...r.stores.flatMap((s) => [s.store_name, s.location])].some((v) => v.toLowerCase().includes(q))) : all;
    const rows = state ? found.filter((r) => r.state === state) : found;
    return res.json({
      linked: !!client,
      figures: figuresOf(found),
      older_open: { orders: older.orders, from: older.from && istDay(older.from) },
      total: rows.length,
      page,
      pages: Math.max(1, Math.ceil(rows.length / PAGE)),
      orders: rows.slice((page - 1) * PAGE, page * PAGE),
    });
  } catch (err) {
    return failed(res, "status", err);
  }
}
