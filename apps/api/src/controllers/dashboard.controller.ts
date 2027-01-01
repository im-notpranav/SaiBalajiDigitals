import { csmFilter } from "../utils/csm-cover";
import { countedLines, PRINTABLE, WAITING_REMARK } from "../utils/redo";
import { computeTotals } from "../utils/order-totals";
import { Request, Response } from "express";
import { prisma } from "../utils/prisma";
import { CLOSED_STATUSES, NOT_CANCELLED, REVENUE_STATUSES, OPEN_STATUSES } from "../utils/order-status";
import { averageCycleDays, awaitsDirectInstall, businessDaysBetween, closureFigures, lastProducedAt } from "../utils/order-stage";
import { givenLines } from "../utils/given-lines";
import { rollupOrder, storeLabelOf } from "../utils/order-derive";
import { billingFigures, billPayable, CREDIT_FIELDS, authorisedRoom, systemBills } from "../utils/order-billing";
import { creditDaysOf } from "../utils/cash-bill";
import { notBilledNames, unbilledCashOrders } from "../utils/cash-customer";
import { collectedBetween, overdueBills, overdueInFy, todaysCollections } from "./billing.controller";
import { accountsExtras } from "./accounts.controller";
import { fyOrderWhere, withFy } from "../utils/fy";
import { todayIST } from "../utils/work-allocation";
import { CSM_LEAVE_WAITING } from "../utils/csm-requests";

/** What the cycle-time figures need to know about a closed order. */
const CLOSED_ORDER_DATES = {
  status: true,
  created_at: true,
  updated_at: true,
  invoices: { select: { invoice_no: true, bill_amount: true, credit_amount: true, amount_received: true, payment_received_at: true } },
} as const;

/**
 * How an order's stores read on a dashboard row: the store itself when there is one, a
 * count when the order covers several. Derived from the stores, not from the order's own
 * legacy store_name column.
 */
/** What an order has been billed, across every invoice raised against it, less its credit notes. */
const billedTotal = (order: { invoices?: { bill_amount: any; credit_amount: any }[] }): number =>
  (order.invoices ?? []).reduce((s, i) => s + (Number(i.bill_amount) || 0) - (Number(i.credit_amount) || 0), 0);

export const getDashboard = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const baseWhere: any = { ...NOT_CANCELLED };
    if (user.role === "PRODUCTION") {
      baseWhere.items = { some: { assignments: { some: { user_id: user.id } } } };
    }
    if (user.role === "CSM") {
      baseWhere.created_by = csmFilter(user.id);
    }
    // The financial year picked in the top bar (change list 2026-12-12 B).
    if (req.fy) baseWhere.AND = [fyOrderWhere(req.fy)];

    const total_orders = await prisma.order.count({ where: baseWhere });
    const active_orders = await prisma.order.count({ where: { ...baseWhere, status: "Active" } });
    const pending_orders = await prisma.order.count({ where: { ...baseWhere, status: "Pending" } });
    const completed_orders = await prisma.order.count({ where: { ...baseWhere, status: { in: CLOSED_STATUSES } } });

    if (user.role === "OPERATION_MANAGER" || user.role === "PRODUCTION" || user.role === "CSM" || user.role === "PRODUCTION_MANAGER") {
      return res.status(200).json({
        total_orders,
        active_orders,
        pending_orders,
        completed_orders,
      });
    }

    // Revenue is the sum of the invoices raised against closed orders. It cannot be a
    // column aggregate any more: an order carries many invoices.
    const closedInvoices = await prisma.invoice.findMany({
      where: { order: { ...baseWhere, status: { in: CLOSED_STATUSES } } },
      select: { bill_amount: true, credit_amount: true, order: { select: { client_name: true } } },
    });
    const total_revenue = closedInvoices.reduce((sum, i) => sum + Number(i.bill_amount) - Number(i.credit_amount), 0);

    const byClient = new Map<string, number>();
    for (const i of closedInvoices) {
      const key = i.order.client_name;
      byClient.set(key, (byClient.get(key) ?? 0) + Number(i.bill_amount) - Number(i.credit_amount));
    }
    const revenue_by_client = [...byClient.entries()]
      .map(([name, revenue]) => ({ name, revenue }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 5);

    const sixMonthsAgo = new Date();
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);
    
    const recentOrders = await prisma.order.findMany({
      where: { ...baseWhere, status: { in: REVENUE_STATUSES }, date: { gte: sixMonthsAgo } },
      select: { date: true, id: true, invoices: { select: { bill_amount: true, credit_amount: true } } },
    });
    
    const trendMap = new Map<string, { revenue: number; orders: number }>();
    for (let i = 5; i >= 0; i--) {
      const d = new Date();
      d.setMonth(d.getMonth() - i);
      const monthStr = d.toLocaleString('default', { month: 'short' });
      trendMap.set(monthStr, { revenue: 0, orders: 0 });
    }
    
    recentOrders.forEach(o => {
      const monthStr = o.date.toLocaleString('default', { month: 'short' });
      if (trendMap.has(monthStr)) {
        const current = trendMap.get(monthStr)!;
        trendMap.set(monthStr, {
          revenue: current.revenue + billedTotal(o),
          orders: current.orders + 1,
        });
      }
    });
    
    const revenue_trend = Array.from(trendMap.entries()).map(([month, data]) => ({ month, revenue: data.revenue, orders: data.orders }));

    const closedOrders = await prisma.order.findMany({
      where: { ...baseWhere, status: { in: CLOSED_STATUSES } },
      select: CLOSED_ORDER_DATES,
    });

    return res.status(200).json({
      total_orders,
      active_orders,
      pending_orders,
      completed_orders,
      total_revenue,
      revenue_by_client,
      revenue_trend,
      ...closureFigures(total_orders, closedOrders),
    });
  } catch (err) {
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const getAdminDashboard = async (req: Request, res: Response) => {
  try {
    // Every figure counts the financial year picked in the top bar (change list 2026-12-12 B).
    const scoped = (where: Parameters<typeof withFy>[0]) => withFy({ ...where, ...NOT_CANCELLED }, req.fy);
    // 1. Pending Amount (₹)
    // The billable value of Pending orders: confirmed losses out, Extra / Less / Revised and
    // approved order adjustments in — the same sum the invoices are checked against.
    const pendingOrders = await prisma.order.findMany({
      where: scoped({ status: "Pending" }),
      select: { items: true, adjustments: { where: { status: "Approved" } } },
    });
    const pendingAmount = pendingOrders.reduce((sum, o) => sum + computeTotals(o.items, o.adjustments).total_amount, 0);

    // 2. Revenue Trend (last 7 days)
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
    const recentOrders = await prisma.order.findMany({
      where: scoped({ status: { in: REVENUE_STATUSES }, date: { gte: sevenDaysAgo } }),
      select: { date: true, invoices: { select: { bill_amount: true, credit_amount: true } } },
    });
    
    const trendMap = new Map<string, number>();
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      trendMap.set(d.toISOString().split('T')[0], 0);
    }
    
    recentOrders.forEach(o => {
      const d = o.date.toISOString().split('T')[0];
      if (trendMap.has(d)) {
        trendMap.set(d, trendMap.get(d)! + billedTotal(o));
      }
    });
    
    const revenueTrend = Array.from(trendMap.entries()).map(([date, revenue]) => ({ date, revenue }));

    // 3. Status Breakdown
    const active_orders = await prisma.order.count({ where: scoped({ status: "Active" }) });
    const pending_orders = await prisma.order.count({ where: scoped({ status: "Pending" }) });
    const completed_orders = await prisma.order.count({ where: scoped({ status: { in: CLOSED_STATUSES } }) });
    const statusBreakdown = [
      { name: "Active", count: active_orders },
      { name: "Pending", count: pending_orders },
      { name: "Completed", count: completed_orders },
    ];

    // 4. Performance Leaderboard. Grouped in memory: the revenue lives on each order's
    // invoices, and Prisma cannot group by a column on one model while summing another's.
    const closedForBoard = await prisma.order.findMany({
      where: scoped({ status: { in: CLOSED_STATUSES } }),
      select: { creator_name: true, invoices: { select: { bill_amount: true, credit_amount: true } } },
    });
    const board = new Map<string, { ordersCompleted: number; revenueGenerated: number }>();
    for (const o of closedForBoard) {
      const cur = board.get(o.creator_name) ?? { ordersCompleted: 0, revenueGenerated: 0 };
      cur.ordersCompleted += 1;
      cur.revenueGenerated += billedTotal(o);
      board.set(o.creator_name, cur);
    }
    const performanceLeaderboard = [...board.entries()]
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.ordersCompleted - a.ordersCompleted)
      .slice(0, 5);

    // 5. Cycle time (average working days), the same figure as Admin Reports
    const completedOrdersList = await prisma.order.findMany({
      where: scoped({ status: { in: CLOSED_STATUSES } }),
      select: CLOSED_ORDER_DATES,
    });

    return res.status(200).json({
      avg_cycle_days: averageCycleDays(completedOrdersList),
      pendingAmount,
      revenueTrend,
      statusBreakdown,
      performanceLeaderboard,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const getCsmDashboard = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const { from, to } = req.query as { from?: string; to?: string };

    const dateFilter: any = {};
    if (from) dateFilter.gte = new Date(from);
    if (to) {
      const toDate = new Date(to);
      toDate.setHours(23, 59, 59, 999);
      dateFilter.lte = toDate;
    }

    const baseWhere: any = { ...NOT_CANCELLED };
    if (user.role === "CSM") baseWhere.created_by = csmFilter(user.id);
    if (Object.keys(dateFilter).length) baseWhere.date = dateFilter;
    if (req.fy) baseWhere.AND = [fyOrderWhere(req.fy)];

    const orderInclude = {
      items: {
        include: { assignments: true },
      },
      stores: {
        select: { id: true, s_no: true, store_name: true, location: true, installed_at: true, installed_by: true, no_printing: true },
        orderBy: { s_no: "asc" as const },
      },
      invoices: true,
      // For what the client still has to pay, and who a cash order is for (owner, 2027-01-01).
      adjustments: { where: { status: "Approved" as const } },
      payments: { select: { amount: true } },
      cashCustomer: { select: { name: true, phone: true } },
    };

    const openOrders = await prisma.order.findMany({
      where: { ...baseWhere, status: { in: OPEN_STATUSES } },
      include: orderInclude,
    });

    const completedOrders = await prisma.order.findMany({
      where: { ...baseWhere, status: { in: CLOSED_STATUSES } },
      include: orderInclude,
    });

    type StageKey = "unassigned" | "production" | "installation" | "billing" | "payment";
    const stageMap: Record<StageKey, any[]> = {
      unassigned: [],
      production: [],
      installation: [],
      billing: [],
      payment: [],
    };

    const now = new Date();

    // Counted in the total, as the list behind it shows them, but with no value (owner, 2027-01-01).
    const cancelled = await prisma.order.count({ where: { ...baseWhere, cancelled_at: { not: null } } });

    for (const order of openOrders) {
      const items = countedLines(order.items ?? []);
      const assignedItems = givenLines(order);
      const hasProduction = assignedItems.length > 0;
      const totalAmount = items.reduce((s: number, i: any) => s + Number(i.amount), 0);
      const totalQty = items.reduce((s: number, i: any) => s + Number(i.qty), 0);

      let stageKey: StageKey;
      let stageSince: Date;

      if (order.status === "BillingCompleted" || order.status === "Pending") {
        stageKey = "payment";
        stageSince = new Date(rollupOrder(order).billing_completed_at ?? order.updated_at);
      } else if (order.status === "Installed") {
        stageKey = "billing";
        stageSince = new Date(rollupOrder(order).installed_at ?? order.updated_at);
      } else {
        // Active
        // A direct-install store (no printing) waits on installation, not on production.
        if (!hasProduction && !awaitsDirectInstall(order)) {
          // Nobody has been given any of its items yet. Accounts may bill it straight away.
          stageKey = "unassigned";
          stageSince = order.created_at;
        } else if (assignedItems.every((i: any) => i.production_completed)) {
          stageKey = "installation";
          const lp = lastProducedAt(order);
          stageSince = lp ?? order.created_at;
        } else {
          stageKey = "production";
          const times = assignedItems
            .flatMap((i: any) => [i.machine_assigned_at, ...(i.assignments ?? []).map((a: any) => a.assigned_at)])
            .filter(Boolean)
            .map((d: any) => new Date(d).getTime());
          stageSince = times.length ? new Date(Math.max(...times)) : order.created_at;
        }
      }

      const daysInStage = businessDaysBetween(stageSince, now);
      const owed = stageKey === "payment" ? billingFigures(order) : null;

      stageMap[stageKey].push({
        id: order.id,
        order_no: order.order_no,
        csm_id: order.created_by,
        csm_name: order.creator_name,
        client_name: order.client_name,
        store_name: storeLabelOf(order),
        store_count: order.stores?.length ?? 1,
        status: order.status,
        total_amount: totalAmount,
        total_qty: totalQty,
        days_in_stage: daysInStage,
        stage_since: stageSince.toISOString(),
        ...(owed && {
          // Only what is on its bills: work not billed yet is not late.
          due: Math.max(0, Math.round((owed.billed + owed.tax - owed.credited - owed.received) * 100) / 100),
          bills: order.invoices.map((i) => i.invoice_no),
          person: order.cashCustomer,
        }),
      });
    }

    const completedList = completedOrders.map((order) => {
      const items = countedLines(order.items ?? []);
      const totalAmount = items.reduce((s: number, i: any) => s + Number(i.amount), 0);
      const totalQty = items.reduce((s: number, i: any) => s + Number(i.qty), 0);
      const lp = lastProducedAt(order);

      const roll = rollupOrder(order);
      const endDate = roll.payment_received_at ?? order.updated_at;

      const productionDays = lp
        ? businessDaysBetween(order.created_at, lp)
        : null;
      const installationDays =
        lp && roll.installed_at ? businessDaysBetween(lp, roll.installed_at) : null;
      const billingDays =
        roll.installed_at && roll.billing_completed_at
          ? businessDaysBetween(roll.installed_at, roll.billing_completed_at)
          : null;
      const paymentDays =
        roll.billing_completed_at && endDate
          ? businessDaysBetween(roll.billing_completed_at, new Date(endDate))
          : null;
      const totalDays = businessDaysBetween(order.created_at, new Date(endDate));

      return {
        id: order.id,
        order_no: order.order_no,
        csm_id: order.created_by,
        csm_name: order.creator_name,
        client_name: order.client_name,
        store_name: storeLabelOf(order),
        store_count: order.stores?.length ?? 1,
        total_amount: totalAmount,
        total_qty: totalQty,
        production_days: productionDays,
        installation_days: installationDays,
        billing_days: billingDays,
        payment_days: paymentDays,
        total_days: totalDays,
      };
    });

    const buildStageSummary = (orders: any[]) => ({
      count: orders.length,
      amount: orders.reduce((s: number, o: any) => s + o.total_amount, 0),
      qty: orders.reduce((s: number, o: any) => s + o.total_qty, 0),
    });

    const allOrders = [...openOrders, ...completedOrders];
    const allItems = allOrders.flatMap((o) => countedLines(o.items ?? []));

    return res.status(200).json({
      summary: {
        total_orders: allOrders.length + cancelled,
        cancelled_orders: cancelled,
        total_amount: allItems.reduce((s, i: any) => s + Number(i.amount), 0),
        total_qty: allItems.reduce((s, i: any) => s + Number(i.qty), 0),
      },
      stages: {
        unassigned: buildStageSummary(stageMap.unassigned),
        production: buildStageSummary(stageMap.production),
        installation: buildStageSummary(stageMap.installation),
        billing: buildStageSummary(stageMap.billing),
        payment: buildStageSummary(stageMap.payment),
        completed: {
          count: completedList.length,
          amount: completedList.reduce((s, o) => s + o.total_amount, 0),
          qty: completedList.reduce((s, o) => s + o.total_qty, 0),
        },
      },
      stage_orders: {
        unassigned: stageMap.unassigned,
        production: stageMap.production,
        installation: stageMap.installation,
        billing: stageMap.billing,
        payment: stageMap.payment,
        completed: completedList,
      },
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

export const getProdManagerDashboard = async (req: Request, res: Response) => {
  try {
    const now = new Date();

    // All active orders with items and assignments
    const orders = await prisma.order.findMany({
      where: withFy({ status: "Active" }, req.fy),
      include: {
        items: {
          where: PRINTABLE,
          include: {
            assignments: {
              include: { user: { select: { id: true, name: true } } },
            },
            machine: { select: { name: true } },
            parts: { select: { machine: { select: { name: true } } }, orderBy: { machine_id: "asc" } },
            orderStore: { select: { no_printing: true } },
          },
        },
      },
    });

    const allAssignments: Array<{ assignment: any; item: any; order: any }> = [];
    let totalSftPending = 0;
    let totalSftCompleted = 0;
    let totalItemsPending = 0;
    let totalItemsCompleted = 0;
    let totalItemsUnassigned = 0;
    let totalItemsFlagged = 0;

    for (const order of orders) {
      for (const item of order.items) {
        const sft = Number(item.total_sft);
        if (item.is_flagged) totalItemsFlagged++;
        if (item.production_completed) {
          totalSftCompleted += sft;
          totalItemsCompleted++;
        } else if (item.assignments.length > 0 || (item.machine_id && !item.returned_at)) {
          totalSftPending += sft;
          totalItemsPending++;
        } else if (!item.orderStore.no_printing) {
          totalItemsUnassigned++;
        }
        for (const assignment of item.assignments) {
          allAssignments.push({ assignment, item, order });
        }
      }
    }

    // Per-team stats
    const teamMap = new Map<number, {
      user_id: number;
      name: string;
      assigned_items: number;
      completed_items: number;
      pending_sft: number;
      completed_sft: number;
    }>();

    for (const { assignment, item } of allAssignments) {
      const uid = assignment.user_id;
      if (!teamMap.has(uid)) {
        teamMap.set(uid, {
          user_id: uid,
          name: assignment.user?.name ?? `User #${uid}`,
          assigned_items: 0,
          completed_items: 0,
          pending_sft: 0,
          completed_sft: 0,
        });
      }
      const t = teamMap.get(uid)!;
      t.assigned_items++;
      const sft = Number(item.total_sft);
      if (assignment.completed) {
        t.completed_items++;
        t.completed_sft += sft;
      } else {
        t.pending_sft += sft;
      }
    }

    const teamStats = Array.from(teamMap.values()).map((t) => ({
      ...t,
      pending_sft: Math.round(t.pending_sft * 100) / 100,
      completed_sft: Math.round(t.completed_sft * 100) / 100,
      completion_rate: t.assigned_items > 0
        ? Math.round((t.completed_items / t.assigned_items) * 100)
        : 0,
    })).sort((a, b) => b.pending_sft - a.pending_sft);

    // Pending items: on a machine or with an operator, and not made yet
    const pendingItems: any[] = [];
    for (const order of orders) {
      for (const item of order.items) {
        if (item.production_completed) continue;
        if (item.assignments.length === 0 && (!item.machine_id || item.returned_at || item.orderStore.no_printing)) continue;
        const earliestAssigned = item.assignments
          .map((a: any) => new Date(a.assigned_at).getTime())
          .reduce((min: number, t: number) => Math.min(min, t), Infinity);
        const since = item.machine_assigned_at ?? (Number.isFinite(earliestAssigned) ? new Date(earliestAssigned) : order.created_at);

        pendingItems.push({
          order_id: order.id,
          item_id: item.id,
          order_no: order.order_no,
          csm_id: order.created_by,
          csm_name: order.creator_name,
          client_name: order.client_name,
          item_s_no: item.s_no,
          media: item.media,
          total_sft: Number(item.total_sft),
          is_flagged: item.is_flagged,
          assigned_to: item.assignments.map((a: any) => ({
            name: a.user?.name ?? `#${a.user_id}`,
            completed: a.completed,
          })),
          machine: item.parts.map((p) => p.machine.name).join(" + ") || (item.machine?.name ?? null),
          assigned_at: since,
          days_since_assigned: businessDaysBetween(since, now),
        });
      }
    }
    pendingItems.sort((a, b) => b.assigned_at.getTime() - a.assigned_at.getTime());

    return res.status(200).json({
      summary: {
        total_active_orders: orders.length,
        total_sft_pending: Math.round(totalSftPending * 100) / 100,
        total_sft_completed: Math.round(totalSftCompleted * 100) / 100,
        total_items_pending: totalItemsPending,
        total_items_completed: totalItemsCompleted,
        total_items_unassigned: totalItemsUnassigned,
        total_items_flagged: totalItemsFlagged,
      },
      team_stats: teamStats,
      pending_items: pendingItems,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/* ─── Accountant Dashboard ─────────────────────────────────────── */
/**
 * GET /api/dashboard/accountant — the four things Accounts works from (role review D5,
 * 2026-12-11):
 *  - Ready to bill: produced and installed (or with no production), no bill yet;
 *  - Short-billed: open orders whose bills do not yet add up to the order value;
 *  - Overdue: bills unpaid past the client's credit days;
 *  - Today's collections: payments dated today.
 * The order-date range narrows the first two; overdue and today are as they stand now.
 */
export const getAccountantDashboard = async (req: Request, res: Response) => {
  try {
    const { from, to } = req.query as { from?: string; to?: string };
    const now = new Date();

    const dateFilter: any = {};
    if (from) dateFilter.gte = new Date(from);
    if (to) {
      const toDate = new Date(to);
      toDate.setHours(23, 59, 59, 999);
      dateFilter.lte = toDate;
    }
    const baseWhere: any = {};
    if (Object.keys(dateFilter).length) baseWhere.date = dateFilter;
    if (req.fy) baseWhere.AND = [fyOrderWhere(req.fy)];

    const include = {
      items: { include: { assignments: { select: { id: true } } } },
      adjustments: { where: { status: "Approved" as const } },
      stores: { select: { id: true, store_name: true, installed_at: true, installed_by: true, invoice_id: true }, orderBy: { s_no: "asc" as const } },
      invoices: true,
    };
    const monthStart = istMonthStart(now);
    const lastMonthStart = istMonthStart(new Date(monthStart.getTime() - 86_400_000));
    const [installed, billedOpen, overdue, today, notBilled, extras, thisMonth, lastMonth, unpaid, credit] = await Promise.all([
      // Anything installed and nothing billed: a part-installed order may be billed by amount.
      prisma.order.findMany({
        where: { ...baseWhere, status: { notIn: ["Completed", "PaymentReceived"] }, invoices: { none: {} }, OR: [{ stores: { some: { installed_at: { not: null } } } }, { items: { some: { installed_at: { not: null } } } }, { advance_limit: { gt: 0 } }] },
        include,
      }),
      prisma.order.findMany({ where: { ...baseWhere, status: { in: ["Installed", "Pending", "BillingCompleted"] }, invoices: { some: {} } }, include }),
      overdueBills(now).then((bills) => overdueInFy(bills, req.fy)),
      todaysCollections(now),
      notBilledNames(),
      accountsExtras(now, req.fy),
      collectedBetween(monthStart, new Date(now.getTime() + 86_400_000)),
      collectedBetween(lastMonthStart, monthStart),
      prisma.invoice.findMany({ where: { order: { status: { not: "Completed" } } }, select: { bill_amount: true, tax_amount: true, ...CREDIT_FIELDS, amount_received: true, billing_date: true, created_at: true, is_cash: true, invoice_no: true, order: { select: { client_name: true } } } }),
      prisma.client.findMany({ select: { name: true, credit_days: true } }),
    ]);

    const row = (o: (typeof installed)[number]) => {
      const f = billingFigures(o);
      return {
        id: o.id,
        order_no: o.order_no,
        csm_id: o.created_by,
        csm_name: o.creator_name,
        client_name: o.client_name,
        store_name: storeLabelOf(o),
        store_count: o.stores?.length ?? 0,
        status: o.status,
        total_amount: f.value,
        billed: f.billed,
        received: f.received,
        left_to_bill: f.left_to_bill,
      };
    };

    // Ready to bill: installed, nothing billed yet. Only installed stores bill (owner,
    // 2026-12-20), so an order with nothing printed waits for its install tick too.
    // A cash customer's order is billed by the system when every store is installed, so it is
    // not listed before then; one fully installed with no bill (from before cash bills) is.
    const ready = installed
      .filter(
        (o) =>
          !systemBills(o, notBilled.has(o.client_name.toLowerCase())) &&
          authorisedRoom(o) >= 0.005,
      )
      .map((o) => {
        const installedAt = rollupOrder(o).installed_at ?? o.stores.find((s) => s.installed_at)?.installed_at ?? o.items.find((i) => i.installed_at)?.installed_at ?? null;
        const since = installedAt ?? o.created_at;
        // What may be billed now: the installed part of a part-installed order.
        return { ...row(o), total_amount: authorisedRoom(o), days_waiting: businessDaysBetween(since, now), stage_since: since.toISOString() };
      })
      .sort((a, b) => b.stage_since.localeCompare(a.stage_since));

    // Short-billed: some bills, but less than the order is worth.
    const short = billedOpen
      .map((o) => {
        const lastBill = o.invoices.reduce<Date | null>((m, i) => {
          const d = i.billing_date ?? i.created_at;
          return !m || d > m ? d : m;
        }, null);
        return { ...row(o), last_billed_at: lastBill?.toISOString() ?? null, days_since_billed: lastBill ? businessDaysBetween(lastBill, now) : 0 };
      })
      .filter((r) => r.left_to_bill >= 0.005)
      .sort((a, b) => (b.last_billed_at ?? "").localeCompare(a.last_billed_at ?? ""));

    const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;

    // What clients owe on bills, by how late it is (owner, 2026-12-22).
    const creditOf = new Map(credit.map((c) => [c.name.toLowerCase(), c.credit_days]));
    const ageing = { not_due: 0, d30: 0, d60: 0, over60: 0 };
    for (const i of unpaid) {
      const due = billPayable(i) - Number(i.amount_received ?? 0);
      if (due < 0.005) continue;
      const days = creditDaysOf(i, creditOf.get(i.order.client_name.toLowerCase()));
      const late = Math.floor((now.getTime() + IST_OFFSET_MS) / 86_400_000) - Math.floor(((i.billing_date ?? i.created_at).getTime() + IST_OFFSET_MS) / 86_400_000) - days;
      ageing[late <= 0 ? "not_due" : late <= 30 ? "d30" : late <= 60 ? "d60" : "over60"] += due;
    }
    // A cash or No Bill order is owed from the day it is made, as Receivables counts it.
    for (const o of await unbilledCashOrders()) ageing.not_due += o.figures.short;
    for (const k of Object.keys(ageing) as (keyof typeof ageing)[]) ageing[k] = Math.round(ageing[k] * 100) / 100;

    return res.status(200).json({
      ageing,
      collected: { today: sum(today.map((t) => t.amount)), month: thisMonth, last_month: lastMonth },
      ...extras,
      summary: {
        overdue_orders: new Set(overdue.map((b) => b.order_id)).size,
        advance_count: extras.advances.length,
        advance_amount: sum(extras.advances.map((a) => a.amount)),
        bills_to_make: extras.bills_to_make,
        ready_count: ready.length,
        ready_amount: sum(ready.map((r) => r.total_amount)),
        short_count: short.length,
        short_left: sum(short.map((r) => r.left_to_bill)),
        overdue_count: overdue.length,
        overdue_amount: sum(overdue.map((b) => b.outstanding)),
        today_count: today.length,
        today_amount: sum(today.map((t) => t.amount)),
      },
      ready_to_bill: ready,
      short_billed: short,
      overdue,
      today,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const IST_OFFSET_MS = 5.5 * 3_600_000;
/** The first instant of this month in India, as a UTC Date. */
function istMonthStart(now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_OFFSET_MS);
}

/**
 * GET /api/dashboard/admin-waiting — the top of the Admin's dashboard (role review D4,
 * 2026-12-11): every approval waiting on the Admin, then the money. Not cached, so a decision
 * taken elsewhere shows at once.
 */
export const getAdminWaiting = async (req: Request, res: Response) => {
  try {
    const data = await adminWaitingData();
    // Pay is the Admin's to answer; the Operations Head does not see pay (owner, 2026-12-30).
    if (!req.user!.view_only) {
      const [advances, payroll] = await Promise.all([
        prisma.salaryAdvance.count({ where: { status: "PENDING" } }),
        prisma.payrollMonth.count({ where: { status: "REVIEW" } }),
      ]);
      data.waiting.push(
        { key: "salary_advances", label: "Salary advances", count: advances, to: "/payroll?tab=advances" },
        { key: "payroll", label: "Payroll to approve", count: payroll, to: "/payroll" },
      );
    }
    return res.json(data);
  } catch (err) {
    console.error("getAdminWaiting", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** Every approval waiting on the Admin, then this month's money. Shared with the Operations Head. */
async function adminWaitingData() {
  const monthStart = istMonthStart();
  const [changes, adjustments, lossRemarks, rateCardClients, blocks, lumpSums, payments, closeShort, billed, collected, overdue, names, locations, clientAsks, chatGroups, lowRates, creditNotes, csmDays, csmLeaves, attendanceAsks] =
    await Promise.all([
    prisma.changeRequest.count({ where: { status: "PENDING" } }),
    prisma.orderAdjustment.count({ where: { status: "Requested" } }),
    // Remarks, and the reprints and warranty jobs decided with them (owner, 2026-12-29).
    prisma.orderItem.count({ where: WAITING_REMARK }),
    // One per client card waiting (2026-12-20), not one per rate.
    prisma.rateCard.groupBy({ by: ["client_id"], where: { status: "PENDING" } }),
    prisma.orderBlockException.count({ where: { status: "PENDING" } }),
    prisma.lumpSumRequest.count({ where: { status: "Requested" } }),
    prisma.paymentRequest.count({ where: { status: "ADMIN_REVIEW" } }),
    prisma.closeRequest.count({ where: { status: "Requested" } }),
    prisma.invoice.aggregate({ where: { billing_date: { gte: monthStart } }, _sum: { bill_amount: true, tax_amount: true, credit_amount: true, credit_tax: true } }),
    collectedBetween(monthStart, new Date(Date.now() + 86_400_000)),
    overdueBills(),
    prisma.masterNameRequest.count({ where: { status: "PENDING", waits_for_id: null } }),
    prisma.area.count({ where: { is_active: true, needs_confirmation: true } }),
    // A CSM's ask to borrow a client is the client's CSM's to answer; the admin steps in when
    // that CSM is gone or has not answered in a day (2026-12-20).
    prisma.clientAccessRequest.count({
      where: {
        status: "PENDING",
        OR: [{ owner_id: null }, { owner: { is_active: false } }, { created_at: { lt: new Date(Date.now() - 86_400_000) } }],
      },
    }),
    prisma.chatRoom.count({ where: { kind: "GROUP", status: "PENDING" } }),
    // One per order (2026-12-28), not one per line.
    prisma.orderItem.groupBy({ by: ["order_id"], where: { low_rate_state: "PENDING", order: NOT_CANCELLED } }),
    prisma.creditNote.count({ where: { status: "REQUESTED" } }),
    prisma.csmDayRequest.count({ where: { status: "PENDING" } }),
    prisma.csmLeave.count({ where: CSM_LEAVE_WAITING }),
    prisma.attendanceRequest.count({ where: { status: "PENDING" } }),
  ]);
  const rateCards = rateCardClients.length;
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    waiting: [
      { key: "change_requests", label: "Change requests", count: changes + adjustments + lossRemarks, to: "/admin/approvals?tab=change_requests" },
      { key: "rate_cards", label: "Rate cards", count: rateCards, to: "/admin/rate-cards?view=waiting" },
      { key: "low_rates", label: "Rates below the allowed rate", count: lowRates.length, to: "/admin/approvals?tab=low_rates" },
      { key: "order_blocks", label: "Order block exceptions", count: blocks, to: "/admin/order-blocks" },
      { key: "client_access", label: "Client access asks", count: clientAsks, to: "/admin/approvals?tab=client_access" },
      { key: "lump_sums", label: "Lump-sum orders", count: lumpSums, to: "/admin/lump-sum" },
      { key: "credit_notes", label: "Credit notes", count: creditNotes, to: "/admin/approvals?tab=credit_notes" },
      { key: "csm_requests", label: "Attendance, leave, visits and no-uniform days", count: csmDays + csmLeaves + attendanceAsks, to: "/admin/approvals?tab=other" },
      { key: "payments", label: "Payment requests", count: payments, to: "/admin/payments" },
      { key: "close_short", label: "Close-short requests", count: closeShort, to: "/admin/orders" },
      { key: "names", label: "New names", count: names, to: "/admin/master-library?tab=requests" },
      { key: "locations", label: "Locations to confirm", count: locations, to: "/admin/master-library?tab=locations" },
      { key: "chat_groups", label: "Chat groups", count: chatGroups, to: "/admin/approvals?tab=chat_groups" },
    ],
    money: {
      billed_month: round(billPayable(billed._sum)),
      collected_month: round(collected),
      overdue_count: overdue.length,
      overdue_total: round(overdue.reduce((s, b) => s + b.outstanding, 0)),
      overdue_clients: new Set(overdue.map((b) => b.client_name)).size,
    },
  };
}

/** Field-job statuses, in the order the overview lists them. */
const JOB_STATUS_ORDER = ["ASSIGNED", "STARTED", "HOLD", "COMPLETED", "CANCELLED"] as const;

/**
 * GET /api/dashboard/ops-head — the Operations Head's overview (change list 2026-12-12 C4): the
 * order pipeline of the picked year, the money, today's field work, and what waits on the Admin.
 * View only: every count links to the page that holds the detail.
 */
export const getOpsHeadOverview = async (req: Request, res: Response) => {
  try {
    const today = new Date(`${todayIST()}T00:00:00.000Z`);
    const onToday = { start_date: { lte: today }, end_date: { gte: today } };
    /** The date of the oldest item in a queue, so the overview can show how long it has waited. */
    const oldest = (r: { _min: object }, field = "created_at") =>
      (r._min as Record<string, Date | null>)[field]?.toISOString() ?? null;
    const prq = (status: "ADMIN_REVIEW" | "CCM_REVIEW" | "PAYMENT_PENDING" | "PAID") =>
      prisma.paymentRequest.aggregate({ where: { status }, _count: { _all: true }, _min: { status_changed_at: true } });
    const [ages, ccm, accounts, allocation, onLeave] = await Promise.all([
      Promise.all([
        prisma.changeRequest.aggregate({ where: { status: "PENDING" }, _min: { created_at: true } }),
        prisma.rateCard.aggregate({ where: { status: "PENDING" }, _min: { created_at: true } }),
        prisma.orderBlockException.aggregate({ where: { status: "PENDING" }, _min: { created_at: true } }),
        prisma.lumpSumRequest.aggregate({ where: { status: "Requested" }, _min: { created_at: true } }),
        prq("ADMIN_REVIEW"),
        prisma.closeRequest.aggregate({ where: { status: "Requested" }, _min: { created_at: true } }),
      ]),
      Promise.all([prq("CCM_REVIEW"), prq("PAYMENT_PENDING"), prq("PAID")]),
      prisma.order.aggregate({ where: { status: "Installed" }, _count: { _all: true }, _min: { updated_at: true } }),
      Promise.all([
        prisma.leaveRecord.aggregate({ where: { status: "PENDING" }, _count: { _all: true }, _min: { created_at: true } }),
        prisma.overtimeEntry.aggregate({ where: { status: "PENDING" }, _count: { _all: true }, _min: { created_at: true } }),
        prisma.customJobRequest.aggregate({ where: { status: "PENDING" }, _count: { _all: true }, _min: { created_at: true } }),
      ]),
      prisma.leaveRecord.findMany({
        where: { status: "APPROVED", from_date: { lte: today }, to_date: { gte: today } },
        distinct: ["user_id"],
        select: { user_id: true },
      }),
    ]);
    // Line-level asks (amount changes, loss remarks) keep no date of their own, so the change
    // requests' age is that of the oldest whole request.
    const adminAge: Record<string, string | null> = {
      change_requests: oldest(ages[0]),
      rate_cards: oldest(ages[1]),
      order_blocks: oldest(ages[2]),
      lump_sums: oldest(ages[3]),
      payments: oldest(ages[4], "status_changed_at"),
      close_short: oldest(ages[5]),
    };
    const [admin, byStatus, jobs, people] = await Promise.all([
      adminWaitingData(),
      prisma.order.groupBy({ by: ["status"], where: withFy(NOT_CANCELLED, req.fy), _count: { _all: true } }),
      prisma.workJob.groupBy({ by: ["status"], where: onToday, _count: { _all: true } }),
      prisma.workJobMember.findMany({
        where: { ...onToday, job: { ...onToday, status: { in: ["ASSIGNED", "STARTED", "HOLD"] } } },
        distinct: ["user_id"],
        select: { user_id: true },
      }),
    ]);
    const countOf = (rows: { status: string; _count: { _all: number } }[], status: string) =>
      rows.find((r) => r.status === status)?._count._all ?? 0;
    return res.json({
      pipeline: ORDER_PIPELINE.map((p) => ({ ...p, count: countOf(byStatus, p.status) })),
      field_today: {
        date: todayIST(),
        jobs: JOB_STATUS_ORDER.map((status) => ({ status, count: countOf(jobs, status) })),
        people_out: people.length,
        on_leave: onLeave.length,
      },
      // What waits on whom, with the oldest item's date so the age shows (C4).
      queues: [
        {
          who: "Admin",
          items: admin.waiting.map((w) => ({ ...w, oldest: adminAge[w.key] ?? null })),
        },
        {
          who: "Cost Control",
          items: [
            { key: "ccm_review", label: "Payment requests to review", count: ccm[0]._count._all, oldest: oldest(ccm[0], "status_changed_at"), to: "/admin/reports" },
            { key: "payouts", label: "Approved, waiting to be paid", count: ccm[1]._count._all, oldest: oldest(ccm[1], "status_changed_at"), to: "/admin/reports" },
            { key: "to_close", label: "Paid, waiting to be closed", count: ccm[2]._count._all, oldest: oldest(ccm[2], "status_changed_at"), to: "/admin/reports" },
          ],
        },
        {
          who: "Accounts",
          items: [{ key: "ready_to_bill", label: "Installed, ready to bill", count: accounts._count._all, oldest: oldest(accounts, "updated_at"), to: "/admin/orders" }],
        },
        {
          who: "Production Manager",
          items: [
            // The Operations Head's overview only: waiting leave is never a figure for the Admin (owner, 2026-12-29).
            ...(req.user!.view_only ? [{ key: "leave", label: "Leave requests", count: allocation[0]._count._all, oldest: oldest(allocation[0]), to: "/admin/leave" }] : []),
            { key: "overtime", label: "Overtime entries", count: allocation[1]._count._all, oldest: oldest(allocation[1]), to: "/admin/overtime" },
            { key: "custom_jobs", label: "Custom job requests", count: allocation[2]._count._all, oldest: oldest(allocation[2]), to: "/admin/jobs" },
          ],
        },
      ],
      money: admin.money,
    });
  } catch (err) {
    console.error("getOpsHeadOverview", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/** The order statuses in pipeline order, as the overview names them. */
const ORDER_PIPELINE = [
  { status: "Active", label: "In production and installation" },
  { status: "Installed", label: "Installed, ready to bill" },
  { status: "Pending", label: "Billed short or part paid" },
  { status: "BillingCompleted", label: "Billed, awaiting payment" },
  { status: "PaymentReceived", label: "Paid" },
  { status: "Completed", label: "Closed" },
] as const;
