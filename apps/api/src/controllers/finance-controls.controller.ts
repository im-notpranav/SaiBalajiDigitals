import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { lockFinance, currentFinance, checkCoverage, FinanceConflict } from "../utils/finance-guard";
import { billingFigures } from "../utils/order-billing";
import { withRole } from "../utils/roles";

const change = z.object({ reason: z.string().trim().min(1).max(500) });
const advance = change.extend({ limit: z.number().finite().nonnegative().multipleOf(0.01) });

export const financeDecision = (kind: "advance" | "cash") => async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const parsed = (kind === "advance" ? advance : change).safeParse(req.body);
  if (!Number.isSafeInteger(id) || id < 1 || !parsed.success) return res.status(400).json({ message: "Enter a reason and a valid amount when approving an advance." });
  const actor = req.user!;
  try {
    await prisma.$transaction(async tx => {
      await lockFinance(tx, id);
      const order = await currentFinance(tx, id);
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(actor.id)}, true)`;
      const before = Number(order.advance_limit);
      const next = kind === "advance" ? advance.parse(parsed.data).limit : 0;
      if (kind === "advance") {
        if (["Completed", "PaymentReceived"].includes(order.status) || next > billingFigures(order).value)
          throw new FinanceConflict("Use an open order and a limit no greater than the order value.");
        if (before === next) throw new FinanceConflict("The limit has not changed.");
        const updated = await tx.order.update({ where: { id }, data: { advance_limit: next, advance_approved_by: actor.id } });
        checkCoverage({ ...order, ...updated });
        const users = await tx.user.findMany({ where: { ...withRole("ACCOUNTS"), is_active: true }, select: { id: true } });
        await tx.notification.createMany({ data: users.map(u => ({
          user_id: u.id, order_id: id, kind: "info", title: `Advance limit changed: ${order.order_no}`,
          body: `${actor.name} set the advance billing limit of ${order.order_no} to ₹${next.toLocaleString("en-IN")}.`,
        })) });
      } else {
        if (!order.cash_review_at || order.cash_reviewed_by) throw new FinanceConflict("No cash reconciliation is pending.");
        await tx.order.update({ where: { id }, data: { cash_reviewed_by: actor.id } });
      }
      await tx.orderChangeLog.create({ data: {
        order_id: id, changed_by: actor.id,
        field_changed: kind === "advance" ? "Advance billing limit" : "Cash reconciliation",
        old_value: kind === "advance" ? String(before) : "Awaiting Accounts",
        new_value: (kind === "advance" ? String(next) : "Reviewed") + " — " + parsed.data.reason,
      } });
    });
    return res.json({ ok: true });
  } catch (err: any) {
    if (err instanceof FinanceConflict) return res.status(400).json({ message: err.message });
    if (err.code === "P2025") return res.status(404).json({ message: "Order not found." });
    console.error("financeDecision", err);
    return res.status(500).json({ message: "Could not save the decision." });
  }
};
