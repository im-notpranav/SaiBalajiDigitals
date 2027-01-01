import type { Prisma } from "@prisma/client";
import { sentence } from "../services/notifications.service";
import { queueWhatsApp } from "../services/whatsapp/outbox";
import { peopleOf } from "./branch-scope";
import { lockFinance } from "./finance-guard";
import { billPayable, CREDIT_FIELDS, EPSILON } from "./order-billing";
import { orderMoney } from "./order-payments";
import { rejectRedo } from "./order-redo";
import { endReturns } from "./order-returns";
import { isClosed } from "./order-status";
import { operatorTodo } from "./operator-lines";
import type { prisma } from "./prisma";
import { withAnyRole } from "./roles";
import { passRouteHold } from "./route-hold";
import { jobPlace } from "./work-allocation";

/**
 * Cancelling an order (owner, 2027-01-01): allowed until there is a bill or any money from the client,
 * even after printing started. The order then stands with the closed ones (`Completed`), marked by
 * `cancelled_at`, and its value counts nowhere: every sum of closed orders asks for NOT_CANCELLED.
 */

type Db = Prisma.TransactionClient | typeof prisma;

/** The order may not be cancelled; `message` says why in plain words. Controllers answer 409 with it. */
export class CancelError extends Error {}

const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** Why an order may not be cancelled, in plain words, or null when it may. */
export async function cancelProblem(db: Db, orderId: number): Promise<string | null> {
  const o = await db.order.findUnique({
    where: { id: orderId },
    select: {
      status: true, cancelled_at: true, is_general: true, merged_into_id: true, merged_into_no: true,
      invoices: { select: { invoice_no: true, is_cash: true, bill_amount: true, tax_amount: true, ...CREDIT_FIELDS, amount_received: true }, orderBy: { id: "asc" } },
      payments: { select: { amount: true } },
      paymentClaims: { where: { status: "PENDING" }, select: { amount: true } },
    },
  });
  if (!o) return "Order not found.";
  if (o.is_general) return "This is a number for office expenses. It cannot be cancelled.";
  if (o.cancelled_at) return "This order is already cancelled.";
  // Its work and its bill are on the other order now.
  if (o.merged_into_id) return `This order was combined into ${o.merged_into_no}. Cancel that order instead.`;
  if (o.status === "Completed") return "This order is already closed.";

  const paid = orderMoney(o.payments, o.invoices).paid;
  const refund = `${inr(paid)} is received from the client on this order. It must be refunded first.`;
  // A bill with credit notes for all of it asks the client for nothing, so it does not count.
  const bills = o.invoices.filter((i) => billPayable(i) >= EPSILON);
  if (bills.length) {
    const nos = bills.map((i) => i.invoice_no).join(", ");
    if (bills.some((i) => i.is_cash)) return `The payment entry ${nos} is already made for this order, so it cannot be cancelled. The Admin can close it instead.`;
    const note = `This order has ${bills.length === 1 ? "a bill" : "bills"} (${nos}), so it cannot be cancelled. A credit note for the full amount must come first.`;
    return paid >= EPSILON ? `${note} ${refund}` : note;
  }
  if (paid >= EPSILON) return refund;
  if (o.paymentClaims.length) return "A payment from the client is waiting for Accounts to check. They must decide on it first.";
  return null;
}

/**
 * Cancel an order, in the caller's transaction, which has set `app.current_user_id`. Throws CancelError
 * with cancelProblem's words. Its other waiting requests are settled here; one already claimed by its
 * approver (`decided_at` set) is theirs to finish, and its CSM hears of the decision from there.
 */
export async function cancelOrder(tx: Prisma.TransactionClient, orderId: number, userId: number, reason: string): Promise<void> {
  // Bills and payments take the same lock, so none can land while the order is being cancelled.
  await lockFinance(tx, orderId);
  const problem = await cancelProblem(tx, orderId);
  if (problem) throw new CancelError(problem);

  const now = new Date();
  const note = "The order was cancelled.";
  const settled = { decided_by: userId, decided_at: now, decision_note: note };
  const [order, by, asked, openPayments, redos] = await Promise.all([
    tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { order_no: true, status: true, created_by: true, branch_id: true } }),
    tx.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true } }),
    tx.changeRequest.findFirst({ where: { order_id: orderId, kind: "CANCEL_ORDER", status: "PENDING", decided_at: { not: null } }, select: { requested_by: true } }),
    tx.paymentRequest.count({ where: { order_id: orderId, status: { notIn: ["CLOSED", "REJECTED", "CANCELLED"] } } }),
    tx.orderItem.findMany({ where: { order_id: orderId, redo_state: "PENDING" }, select: { id: true } }),
  ]);
  // Read before the status changes: a closed order has nothing left to make.
  const makers = await openMakers(tx, orderId);
  const officeWork = makers.length > 0 || (await tx.orderStore.count({ where: { order_id: orderId, installed_at: null } })) > 0;

  for (const r of redos) await rejectRedo(tx, r.id, userId, note);
  await tx.orderAdjustment.updateMany({ where: { order_id: orderId, status: "Requested" }, data: { ...settled, status: "Rejected" } });
  await tx.closeRequest.updateMany({ where: { order_id: orderId, status: "Requested" }, data: { ...settled, status: "Rejected" } });
  const rates = await tx.changeRequest.count({ where: { order_id: orderId, kind: "RATE_CHANGE", status: "PENDING", decided_at: null } });
  if (rates) await tx.orderItem.updateMany({ where: { order_id: orderId, rate_requested: { not: null } }, data: { rate_requested: null } });
  const waiting = { order_id: orderId, status: "PENDING" as const, decided_at: null };
  await tx.changeRequest.updateMany({ where: { ...waiting, kind: "CANCEL_ORDER" }, data: { ...settled, status: "APPROVED" } });
  await tx.changeRequest.updateMany({ where: waiting, data: { ...settled, status: "CANCELLED" } });
  await tx.billRequest.updateMany({
    where: { order_id: orderId, status: { in: ["REQUESTED", "SUBMITTED", "RETURNED"] } },
    data: { status: "CANCELLED", decided_by: userId, decided_at: now, return_reason: note },
  });
  await endReturns(tx, orderId);
  const crew = await cancelFieldJobs(tx, orderId, `Order cancelled: ${reason}`.slice(0, 500), now);

  await tx.order.update({
    where: { id: orderId },
    data: {
      status: "Completed",
      // Its own reason, not one of the free-work remarks: the loss reports read those.
      remarks: null,
      remarks_other_text: `Cancelled: ${reason}`.slice(0, 500),
      closed_at: now,
      closed_by: userId,
      closed_auto: false,
      // Nothing was billed or is owed, so nothing is written off.
      write_off_amount: 0,
      cancelled_at: now,
      cancelled_by: userId,
      cancel_reason: reason,
    },
  });
  // What staff spent or asked for on the order is a cost already met, so those requests go on.
  const costs = openPayments ? ` ${openPayments} payment request${openPayments === 1 ? "" : "s"} from staff on it ${openPayments === 1 ? "goes" : "go"} on as before.` : "";
  await tx.orderChangeLog.create({
    data: { order_id: orderId, changed_by: userId, field_changed: "Cancelled", old_value: isClosed(order.status) ? "Closed" : "Open", new_value: `${sentence(reason)}${costs}` },
  });

  const office = officeWork
    ? await tx.user.findMany({ where: { ...withAnyRole(["PRODUCTION_MANAGER", "OPERATION_MANAGER"]), ...peopleOf(order.branch_id), is_active: true }, select: { id: true } })
    : [];
  const tell = new Set([...makers, ...office.map((u) => u.id), ...(order.created_by && order.created_by !== asked?.requested_by ? [order.created_by] : [])]);
  for (const id of crew) tell.delete(id);
  tell.delete(userId);
  await tx.notification.createMany({
    data: [...tell].map((user_id) => ({
      user_id, title: `${order.order_no} is cancelled`, body: `${by.name} cancelled it: ${sentence(reason.slice(0, 300))} No more work is to be done on it.`, kind: "warning", order_id: orderId, link: `order/${orderId}`,
    })),
  });
}

/** The operators with a line of this order still to make: given to them, begun by them, or on their machine. */
async function openMakers(tx: Prisma.TransactionClient, orderId: number): Promise<number[]> {
  const people = await tx.user.findMany({
    where: {
      is_active: true,
      OR: [
        { assignments: { some: { completed: false, orderItem: { order_id: orderId } } } },
        { machineParts: { some: { completed_at: null, orderItem: { order_id: orderId } } } },
        { machines: { some: { machine: { OR: [{ lines: { some: { order_id: orderId, production_completed: false } } }, { parts: { some: { completed_at: null, orderItem: { order_id: orderId } } } }] } } } },
      ],
    },
    select: { id: true },
  });
  // The list an operator sees decides, so nobody hears of work they did not have.
  const open = await Promise.all(people.map((u) => tx.orderItem.count({ where: { AND: [{ order_id: orderId }, operatorTodo(u.id)] } })));
  return people.filter((_, i) => open[i]).map((u) => u.id);
}

/** Cancels the field jobs not completed yet, frees their teams and tells them. Returns who was told. */
async function cancelFieldJobs(tx: Prisma.TransactionClient, orderId: number, reason: string, now: Date): Promise<number[]> {
  const jobs = await tx.workJob.findMany({
    where: { order_id: orderId, status: { in: ["ASSIGNED", "STARTED", "HOLD"] } },
    include: { members: { select: { user_id: true } }, area: { select: { name: true } }, order: { select: { order_no: true } } },
  });
  const told = new Set<number>();
  for (const job of jobs) {
    await tx.workJobMember.updateMany({ where: { job_id: job.id }, data: { blocks_calendar: false } });
    await tx.workJob.update({
      where: { id: job.id },
      data: { status: "CANCELLED", cancelled_at: now, cancel_reason: reason, field_flag: null, field_flag_reason: null, field_flag_at: null, field_flag_by: null },
    });
    if (job.route_plan_id && !job.allow_double_booking) await passRouteHold(tx, job.route_plan_id, job.id);
    const team = job.members.map((m) => m.user_id);
    team.forEach((id) => told.add(id));
    const day = job.start_date.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
    const no = job.order!.order_no;
    const place = jobPlace(job);
    await tx.notification.createMany({
      data: team.map((user_id) => ({
        user_id, title: `Job on ${no} cancelled`, body: [no, job.work_details, place, day, reason].filter(Boolean).join(" · "), kind: "warning", link: `job/${job.id}/${orderId}`,
      })),
    });
    await queueWhatsApp(
      tx, "JOB_CANCELLED", team,
      [no, job.work_details ?? "details to follow", place ?? "location to be confirmed", day, reason],
      { type: "work_job", id: job.id, orderId },
    );
  }
  return [...told];
}
