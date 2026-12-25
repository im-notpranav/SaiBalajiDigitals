import { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { GENERAL_NAME, ensureGeneralOrders, generalOrderWhere } from "../utils/general-expenses";
import { LIVE_PAYMENT_STATUSES } from "../utils/payment-workflow";

/** GET /admin/general-expenses — this year's 20 numbers, each with its name and what was asked and paid. */
export const listGeneralExpenses = async (_req: Request, res: Response) => {
  try {
    const yy = await ensureGeneralOrders();
    const orders = await prisma.order.findMany({
      where: generalOrderWhere(yy),
      select: { id: true, order_no: true, client_name: true },
      orderBy: { order_no: "asc" },
    });
    const sums = await prisma.paymentRequest.groupBy({
      by: ["order_id"],
      where: { order_id: { in: orders.map((o) => o.id) }, status: { in: LIVE_PAYMENT_STATUSES } },
      _sum: { amount: true, paid_amount: true },
      _count: { _all: true },
    });
    return res.json({
      expenses: orders.map((o) => {
        const s = sums.find((x) => x.order_id === o.id);
        return {
          id: o.id,
          order_no: o.order_no,
          name: o.client_name === GENERAL_NAME ? "" : o.client_name,
          requests: s?._count._all ?? 0,
          asked: Number(s?._sum.amount ?? 0),
          paid: Number(s?._sum.paid_amount ?? 0),
        };
      }),
    });
  } catch (err) {
    console.error("listGeneralExpenses failed:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const nameSchema = z.object({ name: z.string().trim().max(100) });

/** PUT /admin/general-expenses/:id {name} — blank goes back to "General Expenses". */
export const nameGeneralExpense = async (req: Request, res: Response) => {
  try {
    const parsed = nameSchema.safeParse(req.body);
    const id = Number(req.params.id);
    if (!parsed.success || !Number.isInteger(id)) return res.status(400).json({ message: "Enter a name of up to 100 letters." });
    const name = parsed.data.name.replace(/\s+/g, " ") || GENERAL_NAME;
    const count = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${req.user!.id.toString()}, true)`;
      return (await tx.order.updateMany({ where: { id, is_general: true }, data: { client_name: name } })).count;
    });
    if (!count) return res.status(404).json({ message: "That is not a general expense number." });
    return res.json({ ok: true });
  } catch (err) {
    console.error("nameGeneralExpense failed:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
