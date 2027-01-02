import { createFileRoute, Link } from "@tanstack/react-router";
import { lazy, Suspense, useMemo, useState } from "react";
import { GiveJobButton } from "@/components/day-sheet/GiveJobButton";
import { todayIst } from "@/components/day-sheet/days";
import { LatePayments } from "@/components/dashboard/LatePayments";
import { OmPendingBoard } from "@/components/dashboard/OmPendingBoard";
import {
  ArrowRight,
  CalendarIcon,
  Clock,
  Factory,
  Hash,
  IndianRupee,
  TrendingUp,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { format } from "date-fns";
import { useQuery } from "@tanstack/react-query";
import { LiveBalances } from "@/components/payments/BankBalances";
import { KpiCard } from "@/components/kpi/KpiCard";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { PageTabs, usePageTab } from "@/components/common/PageTabs";
import { fetchAdminDashboard, fetchCsmDashboard, fetchOverdueReport } from "@/api/dashboard";
import { fetchWaitingOrderCount } from "@/api/orders";
import { inr } from "@/lib/format";
import { isOverseer, useAuth } from "@/lib/auth-store";
import { PaymentOverviewCard } from "@/components/payments/PaymentDashboard";
import { AllocationOverviewCard } from "@/components/allocation/AllocationOverview";
import { TopClientsPanel } from "@/components/csm/TopClients";
import { AdminMoneyCards, AdminWaitingStrip, useWaitingCount } from "@/components/dashboard/AdminWaiting";
import {
  AgingLegend,
  AttentionList,
  DashboardGuide,
  DateRangeControl,
  STAGE_AGING,
  SectionHeading,
  formatCurrency,
  scrollToSection,
  useDateRange,
  type AttentionItem,
} from "@/components/dashboard/DashboardBits";
import {
  FiguresSwitch,
  PipelineStages,
  type OrderRoutes,
  type StageKey,
  type ViewMode,
} from "@/components/dashboard/PipelineStages";

export const Route = createFileRoute("/_portal/admin/dashboard")({
  head: () => ({ meta: [{ title: "Dashboard — SBD BMS" }] }),
  component: AdminDashboard,
});

const ProductionManagerDashboard = lazy(() =>
  import("@/components/dashboard/ProductionManagerDashboard").then((m) => ({ default: m.ProductionManagerDashboard })),
);

const OVERDUE_SECTION = "client-payment-overdue";

/** Rupee axis ticks that stay readable from a few hundred up to lakhs. */
function rupeeTick(v: number) {
  if (v >= 100000) return `₹${(v / 100000).toFixed(v % 100000 === 0 ? 0 : 1)}L`;
  if (v >= 1000) return `₹${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}k`;
  return `₹${v}`;
}

const dayLabel = (iso: string) => format(new Date(`${iso}T00:00:00`), "dd MMM");

const TABS = ["orders", "money", "overview", "team"] as const;

/**
 * The Admin's home, in tabs (owner, 2026-12-30). Orders opens first: the pending ones, then all of
 * them, then the payments clients owe (owner, 2027-01-01). What waits on the Admin is in Overview,
 * with its count on the tab. Active users and per-CSM performance live in Reports.
 */
function AdminDashboard() {
  const { user } = useAuth();
  // The Production Manager shares this address but has a dashboard of their own, with no money.
  if (user?.role === "OPERATION_MANAGER") {
    return (
      <Suspense fallback={<LoadingState />}>
        <ProductionManagerDashboard />
      </Suspense>
    );
  }
  // This page's figures are the Admin's alone, and the API refuses them to anyone else.
  if (user && user.role !== "ADMIN" && !isOverseer(user.role)) {
    return (
      <PageHeader
        title="Dashboard"
        description="This page is for the Admin. Use the menu for your own pages."
        crumbs={[{ label: "Dashboard" }]}
      />
    );
  }
  return <AdminDashboardBody />;
}

function AdminDashboardBody() {
  const { user } = useAuth();
  const [tab, setTab] = usePageTab(TABS);
  const waitingOnMe = useWaitingCount();
  const { range, setRange, from, to, widen } = useDateRange();
  const [viewMode, setViewMode] = useState<ViewMode>("amount");
  const [expanded, setExpanded] = useState<StageKey | null>(null);

  const { data: dash, isLoading, error, refetch } = useQuery({
    queryKey: ["csm-dashboard", "admin", from, to],
    queryFn: () => fetchCsmDashboard(from, to),
  });
  const { data: adminDash } = useQuery({
    queryKey: ["adminDashboard"],
    queryFn: fetchAdminDashboard,
  });

  const routes: OrderRoutes = { order: "/admin/orders/$id", list: "/admin/orders", from, to };
  const stageOrders = dash?.stage_orders;

  const overduePayments = useMemo(
    // One whose bills are all paid, with more still to bill, owes nothing now.
    () => (stageOrders?.payment ?? []).filter((o) => o.days_in_stage > STAGE_AGING.severe && o.due !== 0),
    [stageOrders?.payment],
  );

  // Every open order, whatever the dates above, so an old order stuck for weeks can't hide
  // behind the date filter. Same report, and the same cache, as the Overdue Orders page.
  const { data: overdueReport } = useQuery({
    queryKey: ["overdue-report", STAGE_AGING.severe],
    queryFn: () => fetchOverdueReport(STAGE_AGING.severe),
  });
  const stuck = overdueReport?.count ?? 0;
  // Allotted orders whose CSM hasn't added a store or an item yet, over every open order.
  const { data: waitingCount = 0 } = useQuery({
    queryKey: ["orders", "waiting-count"],
    queryFn: fetchWaitingOrderCount,
  });

  const openStage = (key: StageKey) => {
    setExpanded(key);
    scrollToSection(`stage-${key}-orders`);
  };

  const attention: AttentionItem[] = [];
  if (stuck > 0) {
    attention.push({
      key: "stuck",
      tone: "warning",
      title: `${stuck} ${stuck === 1 ? "order has" : "orders have"} waited over ${STAGE_AGING.severe} working days in one stage`,
      detail: "Counted across every open order.",
      cta: "See overdue orders",
      to: "/admin/overdue",
      search: { days: STAGE_AGING.severe },
    });
  }
  if (overduePayments.length > 0) {
    attention.push({
      key: "client-payment",
      tone: "danger",
      title: `${overduePayments.length} client ${overduePayments.length === 1 ? "payment is" : "payments are"} late`,
      detail: `Invoiced more than ${STAGE_AGING.severe} working days ago and not paid yet.`,
      cta: "See which",
      onClick: () => {
        setTab("orders");
        // Once the tab's own content is on the page.
        setTimeout(() => scrollToSection(OVERDUE_SECTION), 50);
      },
    });
  }
  if (waitingCount > 0) {
    attention.push({
      key: "allotted-waiting",
      tone: "info",
      title: `${waitingCount} allotted ${waitingCount === 1 ? "order is" : "orders are"} waiting for the CSM`,
      detail: "No stores or items added yet, so production can't start.",
      cta: "See which",
      to: "/admin/orders",
      search: { section: "active", waiting: true },
    });
  }

  const trend = adminDash?.revenueTrend ?? [];
  const trendTotal = trend.reduce((sum, p) => sum + p.revenue, 0);

  const dates = `${format(range.from, "dd MMM yyyy")} to ${format(range.to, "dd MMM yyyy")}`;
  const unpaid = dash?.stages.payment;

  return (
    <>
      <PageHeader
        title={isOverseer(user?.role) ? "Dashboard" : "Admin Dashboard"}
        actions={user?.role === "ADMIN" && <GiveJobButton day={todayIst()} />}
        help={
          <DashboardGuide>
            <p>
              <strong>All orders:</strong> covers orders dated in the range you choose. Every order sits in one of six
              stages. “Not assigned” means nobody has been given any of its production work yet; Accounts can bill those
              straight away. Click a stage to see its orders, then click an order to open it. Amount / Quantity switches
              these figures between rupees and pieces. It changes no data.
            </p>
            <p>
              <strong>Pending orders:</strong> every open order, whatever its date. Simple is one line for each
              CSM; click it to see the orders. Detailed lists every order, with search, filters and its next step.
            </p>
            <p>
              <strong>Client payments pending:</strong> the clients who are late to pay, the oldest first, for orders in
              the same dates. Click a client to see the orders and bills.
            </p>
            <p>
              <strong>Money:</strong> bank balances, payment requests, what was invoiced in the last 7 days, and the top clients.
            </p>
            <p>
              <strong>Overview:</strong> every approval that needs your decision, with the money below it. Click a
              number to act on it.
            </p>
            <p>
              <strong>Team:</strong> today’s field work and people.
            </p>
            <p>
              <strong>Active users and CSM performance</strong> are in Reports.
            </p>
            <AgingLegend />
          </DashboardGuide>
        }
      />
      <PageTabs
        label="Dashboard"
        tabs={[
          { key: "orders", label: "Orders" },
          { key: "money", label: "Money" },
          { key: "overview", label: "Overview", count: waitingOnMe },
          { key: "team", label: "Team" },
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === "orders" && (
        <div className="grid gap-6">
          {isLoading ? (
            <LoadingState label="Loading all orders…" />
          ) : !dash ? (
            <ErrorState title="Couldn't load all orders" error={error} onRetry={() => refetch()} />
          ) : (
            <section aria-labelledby="all-orders-heading">
              <SectionHeading
                id="all-orders-heading"
                title="All orders"
                description={`Orders dated ${dates}.`}
                action={
                  <div className="flex flex-wrap items-center gap-2">
                    <FiguresSwitch value={viewMode} onChange={setViewMode} />
                    <DateRangeControl range={range} onChange={setRange} />
                  </div>
                }
              />
              <div className="grid gap-6">
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <KpiCard
                    label="Total Orders"
                    value={dash.summary.total_orders}
                    icon={Factory}
                    accent="primary"
                    hint={dash.summary.cancelled_orders ? `Dated in this range, ${dash.summary.cancelled_orders} cancelled` : "Dated in this range"}
                    cta="Open the list"
                    to="/admin/orders"
                    search={{ section: "all", from, to }}
                  />
                  <KpiCard
                    label={viewMode === "amount" ? "Total Amount" : "Total Quantity"}
                    value={viewMode === "amount" ? formatCurrency(dash.summary.total_amount) : dash.summary.total_qty}
                    icon={viewMode === "amount" ? IndianRupee : Hash}
                    accent="success"
                    hint={viewMode === "amount" ? "Order value, without cancelled orders" : "Pieces, without cancelled orders"}
                    cta="Open reports"
                    to="/admin/reports"
                  />
                  <KpiCard
                    label="Open Orders"
                    value={dash.summary.total_orders - dash.summary.cancelled_orders - (dash.stages.completed?.count ?? 0)}
                    icon={Clock}
                    accent="warning"
                    hint="Not yet paid or closed"
                    cta="Open the list"
                    to="/admin/orders"
                    search={{ section: "active", from, to }}
                  />
                  <KpiCard
                    label="Avg cycle time"
                    value={
                      adminDash?.avg_cycle_days == null
                        ? "—"
                        : `${adminDash.avg_cycle_days} ${adminDash.avg_cycle_days === 1 ? "day" : "days"}`
                    }
                    icon={TrendingUp}
                    accent="orange"
                    hint="Working days to close"
                    cta="See by stage"
                    onClick={() => openStage("completed")}
                  />
                </div>
                {dash.summary.total_orders === 0 && (
                  <EmptyState
                    icon={CalendarIcon}
                    title="No orders dated in this range"
                    description={`Showing ${format(range.from, "dd MMM yyyy")} to ${format(range.to, "dd MMM yyyy")}. Counted by order date.`}
                    action={
                      <Button variant="outline" size="sm" onClick={widen}>
                        Widen to the last 12 months
                      </Button>
                    }
                  />
                )}
              </div>
            </section>
          )}
          <OmPendingBoard />
          {dash && (
            <>
              {dash.summary.total_orders > 0 && (
                <PipelineStages
                  data={dash}
                  viewMode={viewMode}
                  routes={routes}
                  expanded={expanded}
                  onExpand={setExpanded}
                  description={`Orders dated ${dates}.`}
                />
              )}
              <section aria-labelledby="payments-pending-heading">
                <SectionHeading
                  id="payments-pending-heading"
                  title="Client payments pending"
                  description={`${unpaid?.count ?? 0} ${unpaid?.count === 1 ? "order is" : "orders are"} billed and waiting for payment, worth ${formatCurrency(unpaid?.amount ?? 0)} without tax. Orders dated ${dates}.`}
                  action={
                    <Link to="/admin/overdue-bills" className="flex items-center gap-1 py-1 text-sm font-medium text-primary hover:underline">
                      Overdue bills of every date <ArrowRight className="h-4 w-4" aria-hidden />
                    </Link>
                  }
                />
                <LatePayments id={OVERDUE_SECTION} orders={overduePayments} />
              </section>
            </>
          )}
        </div>
      )}

      {tab === "money" && (
        <div className="grid gap-6">
          <LiveBalances canEdit={false} />
          <PaymentOverviewCard />
          <section className="surface-panel p-4" aria-labelledby="trend-heading">
            <SectionHeading
              id="trend-heading"
              title="Invoiced in the last 7 days"
              description={`Invoice value of orders by order date. Total ${inr(trendTotal)}.`}
              action={
                <Link to="/admin/reports" className="flex items-center gap-1 py-1 text-xs font-medium text-primary hover:underline">
                  Open reports <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </Link>
              }
            />
            {trendTotal === 0 ? (
              <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
                Nothing has been invoiced on orders dated in the last 7 days.
              </p>
            ) : (
              <>
                <div className="h-56" aria-hidden>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={trend}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" vertical={false} />
                      <XAxis dataKey="date" stroke="var(--color-muted-foreground)" fontSize={11} tickFormatter={dayLabel} />
                      <YAxis stroke="var(--color-muted-foreground)" fontSize={11} tickFormatter={rupeeTick} width={52} />
                      <Tooltip
                        cursor={{ fill: "var(--color-muted)", opacity: 0.5 }}
                        contentStyle={{ background: "var(--color-card)", border: "1px solid var(--color-border)", borderRadius: 12, fontSize: 12 }}
                        formatter={(v: number) => [inr(v), "Invoiced"]}
                        labelFormatter={(d: string) => dayLabel(d)}
                      />
                      <Bar isAnimationActive={false} dataKey="revenue" fill="var(--color-primary)" radius={[4, 4, 0, 0]} maxBarSize={48} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                {/* The chart's numbers for anyone who can't see the chart. */}
                <table className="sr-only">
                  <caption>Invoiced value by order date, last 7 days</caption>
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Invoiced</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trend.map((p) => (
                      <tr key={p.date}>
                        <td>{dayLabel(p.date)}</td>
                        <td>{inr(p.revenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </section>
          <TopClientsPanel />
        </div>
      )}

      {tab === "overview" && (
        <div className="grid gap-5">
          <AdminWaitingStrip />
          <AttentionList items={attention} />
          <AdminMoneyCards />
        </div>
      )}

      {tab === "team" && <AllocationOverviewCard />}
    </>
  );
}
