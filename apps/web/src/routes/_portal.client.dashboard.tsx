import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, ClipboardList, IndianRupee, Loader, MessageSquareWarning, ReceiptText, Wrench } from "lucide-react";
import { NoClient, OrderCard, plural } from "@/components/client-portal/ClientOrders";
import { OrderFigures } from "@/components/client-portal/OrderFigures";
import { HappeningNow } from "@/components/client-portal/HappeningNow";
import { OpenRequests, openRequests } from "@/components/client-requests/ClientTickets";
import { ViewTabs } from "@/components/common/ViewTabs";
import { Button } from "@/components/ui/button";
import { KpiCard } from "@/components/kpi/KpiCard";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { fetchClientOrders } from "@/api/clientPortal";
import { inr } from "@/lib/format";

export const Route = createFileRoute("/_portal/client/dashboard")({
  head: () => ({ meta: [{ title: "Dashboard — SBD BMS" }] }),
  component: ClientDashboard,
});

/**
 * The client's orders in a date range, in amount and in quantity (owner, 2026-12-31); the counts as
 * they stand now (2026-12-25), each opening its own page; the stores being worked on
 * today; and New Work: their pending orders and their open requests in two tabs (2026-12-30).
 */
function ClientDashboard() {
  const [tab, setTab] = useState<"orders" | "requests">("orders");
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ["client-portal", "orders", 1, "", "open"],
    queryFn: () => fetchClientOrders(1, "", "open"),
    refetchInterval: 120_000,
  });
  const requests = useQuery({ ...openRequests, enabled: !!data?.client });
  if (isLoading) return <LoadingState label="Loading your orders…" />;
  if (!data) return <ErrorState title="Couldn't load your orders" error={error} onRetry={() => refetch()} />;
  const s = data.summary;

  return (
    <>
      <PageHeader
        title={data.client?.name ?? "Dashboard"}
        description="Your orders with Sai Balaji Digitals, and where each one is."
        actions={
          data.client && (
            <>
              <Button asChild className="rounded-xl">
                <Link to="/client/requests">
                  <Wrench className="mr-1.5 h-4 w-4" /> New request
                </Link>
              </Button>
              <Button asChild variant="outline" className="rounded-xl">
                <Link to="/client/complaints" search={{ add: "complaint" } as never}>
                  <MessageSquareWarning className="mr-1.5 h-4 w-4" /> Raise a complaint
                </Link>
              </Button>
            </>
          )
        }
      />
      {!data.client ? (
        <NoClient />
      ) : (
        <div className="space-y-6">
          <OrderFigures />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <KpiCard label="Pending orders" value={s.in_progress} hint="Not fully installed yet" icon={Loader} accent="info" to="/client/pending" />
            <KpiCard label="Completed orders" value={s.installed} hint={`Of ${plural(s.orders, "order")} in all`} icon={CheckCircle2} accent="success" to="/client/completed" />
            <KpiCard label="In billing" value={s.billing} hint="Installed, waiting for the bill" icon={ReceiptText} accent="orange" to="/client/billing" />
            <KpiCard label="Payments due" value={s.payments} hint={s.payments ? `${inr(s.due)} to pay` : "Nothing to pay"} icon={IndianRupee} accent="orange" to="/client/payments" />
          </div>
          <HappeningNow />
          <section className="space-y-3" aria-labelledby="new-work">
            <h2 id="new-work" className="text-sm font-semibold">
              New work
            </h2>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <ViewTabs
                label="New work"
                views={[
                  { key: "orders", label: "Orders" },
                  { key: "requests", label: "Requests" },
                ]}
                value={tab}
                counts={{ orders: s.in_progress, requests: requests.data?.total }}
                onChange={setTab}
              />
              <Link to={tab === "orders" ? "/client/orders" : "/client/requests"} className="text-sm font-medium text-primary hover:underline">
                {tab === "orders" ? "All orders" : "All requests"}
              </Link>
            </div>
            {tab === "requests" ? (
              <OpenRequests />
            ) : data.orders.length === 0 ? (
              <EmptyState icon={ClipboardList} title="No pending orders" description="A new order shows here until every store is installed." />
            ) : (
              <div className="space-y-2">
                {data.orders.slice(0, 5).map((o) => (
                  <OrderCard key={o.id} order={o} />
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}
