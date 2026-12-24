import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/layout/PageHeader";
import { OrderDetail } from "@/components/orders/OrderDetail";
import { ErrorState } from "@/components/layout/PageStates";
import { fetchOrder } from "@/api/orders";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/lib/auth-store";

export const Route = createFileRoute("/_portal/production/orders_/$id")({
  head: () => ({ meta: [{ title: "Production Order Details — SBD CRM" }] }),
  component: OrderDetailProduction,
});

function OrderDetailProduction() {
  const { id } = Route.useParams();
  const { user } = useAuth();

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["order", id],
    queryFn: () => fetchOrder(Number(id)),
  });

  if (isLoading) {
    return <div className="p-8 flex justify-center"><Loader2 className="animate-spin text-primary w-8 h-8" /></div>;
  }
  
  if (error || !data?.order) {
    return <ErrorState title="Couldn't open this order" error={error} onRetry={() => refetch()} />;
  }

  return (
    <>
      <PageHeader
        title={`Order ${data.order.order_no}`}
        description="Order details and line items."
        crumbs={[{ label: "Production" }, { label: "My Orders", to: "/production/orders" }, { label: "Details" }]}
      />
      <OrderDetail order={data.order} userRole={user?.role} currentUserId={user?.id} />
    </>
  );
}
