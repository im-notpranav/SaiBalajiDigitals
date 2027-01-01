import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { CalendarIcon, Clock, Factory, Hash, IndianRupee, PlusCircle, Truck, Upload, Wallet } from "lucide-react";
import { format } from "date-fns";
import { useQuery } from "@tanstack/react-query";
import { CsmLoginCard } from "@/components/csm/MyDays";
import { KpiCard } from "@/components/kpi/KpiCard";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { fetchCsmDashboard } from "@/api/dashboard";
import { addDays, fetchCsmJobs, todayIST } from "@/api/allocation";
import { OPEN_PAYMENT_STATUSES, fetchPaymentRequests } from "@/api/payments";
import { fetchWaitingOrderCount } from "@/api/orders";
import {
  AgingLegend,
  AttentionList,
  DashboardGuide,
  DateRangeControl,
  formatCurrency,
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

export const Route = createFileRoute("/_portal/employee/dashboard")({
  head: () => ({ meta: [{ title: "My Dashboard — SBD BMS" }] }),
  component: EmployeeDashboard,
});

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

const GUIDE = (
  <DashboardGuide>
    <p>
      <strong>Rows at the top</strong> are things waiting on you. Each one goes straight to where you deal
      with it. No rows means nothing is waiting.
    </p>
    <p>
      <strong>Where orders are:</strong> your orders move left to right through six stages, starting at “Not assigned”
      until production work is given out. Click a stage to see
      its orders, then click an order number to open it.
    </p>
    <p>
      <strong>Dates:</strong> “Orders dated” decides which orders are counted, by their order date. You only see
      orders you created.
    </p>
    <AgingLegend />
  </DashboardGuide>
);

function EmployeeDashboard() {
  const { range, setRange, from, to, widen } = useDateRange();
  const [viewMode, setViewMode] = useState<ViewMode>("amount");
  const [expanded, setExpanded] = useState<StageKey | null>(null);

  const { data: dash, isLoading, error, refetch } = useQuery({
    queryKey: ["csm-dashboard", from, to],
    queryFn: () => fetchCsmDashboard(from, to),
  });
  const { data: jobsData } = useQuery({ queryKey: ["csm-jobs"], queryFn: fetchCsmJobs });
  const { data: requestsData } = useQuery({
    queryKey: ["payment-requests", "mine"],
    queryFn: () => fetchPaymentRequests(),
  });

  const routes: OrderRoutes = { order: "/employee/orders/$id", list: "/employee/orders", from, to };

  const today = todayIST();
  const weekEnd = addDays(today, 6);
  // Old field jobs (already ended) stay off the dashboard: only today's and upcoming ones count.
  const liveJobs = (jobsData?.jobs ?? []).filter(
    (j) => j.status !== "CANCELLED" && j.status !== "COMPLETED" && j.end_date >= today,
  );
  const jobsThisWeek = liveJobs.filter((j) => j.start_date <= weekEnd && j.end_date >= today).length;
  const jobsNeedingDetails = liveJobs.filter((j) => !j.work_details).length;

  const requests = requestsData?.requests ?? [];
  const openRequests = requests.filter((r) => OPEN_PAYMENT_STATUSES.includes(r.status)).length;
  const returnedRequests = requests.filter((r) => r.status === "INFO_REQUESTED").length;

  // An order the Admin allotted has a number and a client, and waits for this person's stores
  // and items. Counted over every open order, not just those dated in the range above, so an
  // allotment can't hide behind the date filter.
  const { data: waitingCount } = useQuery({ queryKey: ["orders", "waiting-count"], queryFn: fetchWaitingOrderCount });
  const needStores = waitingCount ?? 0;

  const attention: AttentionItem[] = [];
  if (returnedRequests > 0) {
    attention.push({
      key: "returned",
      tone: "danger",
      title: `${returnedRequests} payment ${plural(returnedRequests, "request was", "requests were")} sent back to you`,
      detail: "Cost Control or the Admin needs more information before paying.",
      cta: "Correct and send again",
      to: "/employee/payments",
    });
  }
  if (needStores > 0) {
    attention.push({
      key: "stores",
      tone: "warning",
      title: `${needStores} ${plural(needStores, "order is", "orders are")} allotted to you — add line items`,
      detail: "The Admin allotted these orders to you. Production can't begin until they have line items.",
      cta: "Add Line Items",
      to: "/employee/orders",
      search: { section: "active", waiting: true },
    });
  }
  if (jobsNeedingDetails > 0) {
    attention.push({
      key: "job-details",
      tone: "info",
      title: `${jobsNeedingDetails} field ${plural(jobsNeedingDetails, "job needs", "jobs need")} work details`,
      detail: "The field team sees these details on their phones.",
      cta: "Add details",
      to: "/employee/jobs",
    });
  }

  return (
    <>
      <PageHeader
        title="My Dashboard"
        help={GUIDE}
        actions={
          <>
            <Button asChild variant="outline" className="rounded-xl">
              <Link to="/employee/upload-orders">
                <Upload className="mr-2 h-4 w-4" aria-hidden /> Bulk Upload
              </Link>
            </Button>
            <Button asChild className="rounded-xl">
              <Link to="/employee/new-order">
                <PlusCircle className="mr-2 h-4 w-4" aria-hidden /> New order
              </Link>
            </Button>
          </>
        }
      />
      <CsmLoginCard link />

      <AttentionList items={attention} className="mb-5" />

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">My orders</h2>
        <div className="flex flex-wrap items-center gap-2">
          <FiguresSwitch value={viewMode} onChange={setViewMode} />
          <DateRangeControl range={range} onChange={setRange} />
        </div>
      </div>

      {isLoading ? (
        <LoadingState label="Loading dashboard…" />
      ) : !dash ? (
        <ErrorState title="Couldn't load your dashboard" error={error} onRetry={() => refetch()} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            <KpiCard
              label="Total Orders"
              value={dash.summary.total_orders}
              icon={Factory}
              accent="primary"
              hint={dash.summary.cancelled_orders ? `Dated in this range, ${dash.summary.cancelled_orders} cancelled` : "Dated in this range"}
              cta="Open the list"
              to="/employee/orders"
              search={{ section: "all", from, to }}
            />
            <KpiCard
              label={viewMode === "amount" ? "Total Amount" : "Total Quantity"}
              value={viewMode === "amount" ? formatCurrency(dash.summary.total_amount) : dash.summary.total_qty}
              icon={viewMode === "amount" ? IndianRupee : Hash}
              accent="success"
              hint={viewMode === "amount" ? "Order value, without cancelled orders" : "Pieces, without cancelled orders"}
              cta="Open the list"
              to="/employee/orders"
              search={{ section: "all", from, to }}
            />
            <KpiCard
              label="Open Orders"
              value={dash.summary.total_orders - dash.summary.cancelled_orders - (dash.stages.completed?.count ?? 0)}
              icon={Clock}
              accent="warning"
              hint="Not yet paid or closed"
              cta="Open the list"
              to="/employee/orders"
              search={{ section: "active", from, to }}
            />
            {jobsThisWeek > 0 && (
              <KpiCard
                label="Field Jobs"
                value={jobsThisWeek}
                icon={Truck}
                accent="info"
                hint="Running in the next 7 days"
                cta="Open field jobs"
                to="/employee/jobs"
              />
            )}
            {openRequests > 0 && (
              <KpiCard
                label="Payment Requests"
                value={openRequests}
                icon={Wallet}
                accent="orange"
                hint="Yours, still open"
                cta="Open requests"
                to="/employee/payments"
              />
            )}
          </div>

          <div className="mt-6">
            {dash.summary.total_orders === 0 ? (
              <EmptyState
                icon={CalendarIcon}
                title="No orders dated in this range"
                description={`Showing ${format(range.from, "dd MMM yyyy")} to ${format(range.to, "dd MMM yyyy")}. Counted by order date. Only your orders.`}
                action={
                  <Button variant="outline" size="sm" onClick={widen}>
                    Widen to the last 12 months
                  </Button>
                }
              />
            ) : (
              <PipelineStages
                data={dash}
                viewMode={viewMode}
                routes={routes}
                expanded={expanded}
                onExpand={setExpanded}
              />
            )}
          </div>
        </>
      )}
    </>
  );
}
