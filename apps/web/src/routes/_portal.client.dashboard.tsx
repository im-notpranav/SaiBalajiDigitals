import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ClipboardList, IndianRupee, Loader, MessageSquareWarning, ReceiptText, Wrench } from "lucide-react";
import { NoClient, OrderCard, plural } from "@/components/client-portal/ClientOrders";
import { Button } from "@/components/ui/button";
import { KpiCard } from "@/components/kpi/KpiCard";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { fetchClientOrders } from "@/api/clientPortal";
import { inr } from "@/lib/format";

export const Route = createFileRoute("/_portal/client/dashboard")({
  head: () => ({ meta: [{ title: "Dashboard — SBD CRM" }] }),
  component: ClientDashboard,
});

/** The client's counts (owner, 2026-12-25), each opening its own page, and their latest orders. */
function ClientDashboard() {
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ["client-portal", "orders", 1, "", "all"],
    queryFn: () => fetchClientOrders(1, "", "all"),
    refetchInterval: 120_000,
  });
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
                <Link to="/client/requests" search={{ add: "request" } as never}>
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
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <KpiCard label="Orders" value={s.orders} hint={`${plural(s.stores, "store")} in all`} icon={ClipboardList} to="/client/orders" />
            <KpiCard label="In progress" value={s.in_progress} hint="Not fully installed yet" icon={Loader} accent="info" to="/client/in-progress" />
            <KpiCard label="In billing" value={s.billing} hint="Installed, waiting for the bill" icon={ReceiptText} accent="orange" to="/client/billing" />
            <KpiCard label="Payments due" value={s.payments} hint={s.payments ? `${inr(s.due)} to pay` : "Nothing to pay"} icon={IndianRupee} accent="orange" to="/client/payments" />
          </div>
          {data.orders.length > 0 && (
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">Latest orders</h2>
                <Link to="/client/orders" className="text-sm font-medium text-primary hover:underline">
                  All orders
                </Link>
              </div>
              {data.orders.slice(0, 5).map((o) => (
                <OrderCard key={o.id} order={o} />
              ))}
            </section>
          )}
        </div>
      )}
    </>
  );
}
