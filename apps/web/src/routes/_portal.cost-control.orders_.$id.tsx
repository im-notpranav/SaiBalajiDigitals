import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { OrderDetail } from "@/components/orders/OrderDetail";
import { fetchOrder } from "@/api/orders";

export const Route = createFileRoute("/_portal/cost-control/orders_/$id")({
  head: () => ({ meta: [{ title: "Order Details — SBD CRM" }] }),
  component: CostControlOrder,
});

/** The order behind a payment request, to read only and without order amounts. */
function CostControlOrder() {
  const { id } = Route.useParams();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["order", id],
    queryFn: () => fetchOrder(Number(id)),
  });

  if (isLoading) return <LoadingState label="Loading the order…" />;
  if (error || !data?.order) return <ErrorState title="Couldn't load the order" error={error} onRetry={() => refetch()} />;
  return (
    <>
      <PageHeader
        title={`Order ${data.order.order_no}`}
        description="Stores, line items and progress."
        crumbs={[{ label: "Cost Control", to: "/cost-control/dashboard" }, { label: "Order" }]}
      />
      <OrderDetail order={data.order} />
    </>
  );
}
