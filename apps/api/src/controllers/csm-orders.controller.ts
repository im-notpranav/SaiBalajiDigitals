import { Request, Response } from "express";
import { prisma } from "../utils/prisma";
import { withFy } from "../utils/fy";
import { billingFigures } from "../utils/order-billing";
import { isClosed, NOT_CANCELLED } from "../utils/order-status";
import { stageOf } from "./day-sheets.controller";

/**
 * GET /api/dashboard/csm-orders: every order of the financial year with its CSM, stage and money
 * (owner, 2026-12-26). The Operations Head reads it as the Admin does.
 */
export const csmOrders = async (req: Request, res: Response) => {
  try {
    const orders = await prisma.order.findMany({
      where: withFy({ merged_into_id: null, ...NOT_CANCELLED }, req.fy),
      include: {
        items: { include: { assignments: { select: { id: true } } } },
        stores: { select: { id: true, location: true, no_printing: true, installed_at: true } },
        adjustments: { where: { status: "Approved" } },
        invoices: true,
        payments: { select: { amount: true } },
      },
      orderBy: [{ date: "desc" }, { id: "desc" }],
    });
    return res.json({
      orders: orders.map((o) => {
        const f = billingFigures(o);
        const closed = isClosed(o.status);
        return {
          id: o.id,
          order_no: o.order_no,
          client_name: o.client_name,
          csm_id: o.created_by,
          csm: o.creator_name,
          date: o.date,
          locations: [...new Set(o.stores.map((s) => s.location))].join(", "),
          stage: closed ? "completed" : stageOf(o),
          amount: f.value,
          billed: f.billed,
          tax: f.tax,
          received: f.received,
          // What a closed order was short by was written off, so nothing is due on it.
          due: closed ? 0 : f.short,
        };
      }),
    });
  } catch (err) {
    console.error("csmOrders", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
