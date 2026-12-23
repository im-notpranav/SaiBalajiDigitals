import { lazy, Suspense } from "react";
import { useQuery } from "@tanstack/react-query";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { fetchOrder } from "@/api/orders";

const OrderDetail = lazy(() => import("@/components/orders/OrderDetail").then((m) => ({ default: m.OrderDetail })));

/**
 * The order behind a payment request, read only, over the request (owner, 2026-12-23): closing it
 * leaves the reviewer back at the decision.
 */
export function OrderPeek({ order, onClose }: { order: { id: number; order_no: string } | null; onClose: () => void }) {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["order", String(order?.id)],
    queryFn: () => fetchOrder(order!.id),
    enabled: !!order,
  });
  return (
    <Dialog open={!!order} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[94dvh] gap-3 overflow-y-auto p-3 sm:max-w-5xl sm:p-5">
        <DialogHeader>
          <DialogTitle>Order {order?.order_no}</DialogTitle>
          <DialogDescription className="sr-only">Stores, line items and progress, to read only.</DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <LoadingState label="Loading the order…" />
        ) : error || !data?.order ? (
          <ErrorState title="Couldn't load the order" error={error} onRetry={() => refetch()} />
        ) : (
          <Suspense fallback={<LoadingState label="Loading the order…" />}>
            <OrderDetail order={data.order} />
          </Suspense>
        )}
        <DialogFooter>
          <Button onClick={onClose}>Back to the Request</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
