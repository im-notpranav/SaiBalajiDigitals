import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { fetchOrder } from "@/api/orders";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { OrderDetail } from "@/components/orders/OrderDetail";

export const Route = createFileRoute("/_portal/designer/orders_/$id")({
  head: () => ({ meta: [{ title: "Order — SBD CRM" }] }),
  component: DesignerOrder,
});

function DesignerOrder() {
  const { id } = Route.useParams();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["order", id], queryFn: () => fetchOrder(Number(id)) });
  if (isLoading) return <LoadingState label="Loading the order…" />;
  if (!data?.order) return <ErrorState title="Couldn't load the order" error={error} onRetry={() => refetch()} />;
  return (
    <>
      <PageHeader
        title={`Order ${data.order.order_no}`}
        description="Sizes and line items, and where the design files are."
        crumbs={[{ label: "Designer", to: "/designer/dashboard" }, { label: "Orders", to: "/designer/orders" }, { label: data.order.order_no }]}
      />
      <OrderDetail order={data.order} userRole="DESIGNER" />
    </>
  );
}
