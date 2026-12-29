import { cn } from "@/lib/utils";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { AlertOctagon, ShieldAlert, Edit, Lock, Download, Plus } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { OrdersFilterBar, OrdersPager, useOrdersFilters } from "@/components/orders/OrdersListFilters";
import { parseOrdersSearch } from "@/components/orders/orders-search";
import { ForceCloseDialog } from "@/components/orders/ForceCloseDialog";
import { OrdersTable } from "@/components/orders/OrdersTable";
import { Button, buttonVariants } from "@/components/ui/button";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchOrders, fetchWaitingOrderCount, closeOrder, exportOrders } from "@/api/orders";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { CloseRemarkFields, EMPTY_CLOSE_REMARK, closeRemarkReady, type CloseRemark } from "@/components/orders/CloseRemarkFields";
import { toast } from "sonner";
import { friendlyError } from "@/lib/friendly-error";
import type { Order } from "@sb-oms/shared-types";
import { useAuth, isReadOnlyRole } from "@/lib/auth-store";
import { EmailExportDialog } from "@/components/orders/EmailExportDialog";
import { StartOrderDialog } from "@/components/orders/StartOrderDialog";

export const Route = createFileRoute("/_portal/admin/orders")({
  head: () => ({ meta: [{ title: "Order Oversight — SBD BMS" }] }),
  validateSearch: parseOrdersSearch,
  component: AdminOrders,
});

function AdminOrders() {
  const { user } = useAuth();
  const readOnly = isReadOnlyRole(user?.role);
  // The Production Manager filters by column, so a page holds as many orders as the API gives.
  const columnFilters = user?.role === "OPERATION_MANAGER";
  const queryClient = useQueryClient();
  const filters = useOrdersFilters(Route.useSearch(), columnFilters ? 200 : undefined);
  const { section, debouncedQ, params } = filters;

  const [starting, setStarting] = useState(false);
  const [closingOrder, setClosingOrder] = useState<Order | null>(null);
  /** Force close writes money off: the Super Admin's alone (owner, 2026-12-29). */
  const canForce = user?.role === "ADMIN" && !!user.is_super_admin;
  const [forcing, setForcing] = useState<Order | null>(null);
  const [closeRemark, setCloseRemark] = useState<CloseRemark>(EMPTY_CLOSE_REMARK);
  const canSubmitClose = closeRemarkReady(closeRemark);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["orders", "admin", params],
    queryFn: () => fetchOrders(params),
    placeholderData: keepPreviousData,
  });
  // Every open allotted order still waiting on its CSM, whatever the search: the chip's count.
  const { data: waitingCount } = useQuery({
    queryKey: ["orders", "waiting-count"],
    queryFn: fetchWaitingOrderCount,
  });

  const handleClose = async () => {
    if (!closingOrder) return;
    try {
      await closeOrder(closingOrder.id, {
        remarks: closeRemark.remarks,
        remarks_other_text: closeRemark.text.trim(),
      });
      toast.success(`Order ${closingOrder.order_no} closed`);
      queryClient.invalidateQueries({ queryKey: ["orders"] });
    } catch (e: any) {
      toast.error(`Failed to close ${closingOrder.order_no}`, { description: friendlyError(e) });
    } finally {
      setClosingOrder(null);
      setCloseRemark(EMPTY_CLOSE_REMARK);
    }
  };

  return (
    <>
      <PageHeader
        title="Order Oversight"
        description="Every order, every status."
        crumbs={[{ label: "Orders" }, { label: "Orders" }]}
        actions={
          <div className="flex flex-wrap gap-2">
            {!readOnly && (
              <Button className="rounded-xl shadow-soft" onClick={() => setStarting(true)}>
                <Plus className="mr-2 h-4 w-4" /> Allot Order
              </Button>
            )}
            <Button variant="secondary" className="rounded-xl shadow-soft" onClick={() => exportOrders(params)}>
              <Download className="mr-2 h-4 w-4" /> Export matching orders
            </Button>
            <EmailExportDialog filters={params} section={section} q={debouncedQ || undefined} />
          </div>
        }
      />
      {!readOnly && (
        <div className="mb-4 rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm text-warning-foreground">
          <ShieldAlert className="mr-2 inline h-4 w-4" />
          <span className="font-semibold">Admin Override:</span> edits and closures here bypass role-restricted flows and are recorded in
          the audit log with a distinct action type.
        </div>
      )}
      
      <OrdersFilterBar
        filters={filters}
        total={data?.pagination?.total || data?.orders?.length || 0}
        shown={data?.orders?.length || 0}
        waiting={{ label: "Allotted, waiting for CSM", count: waitingCount }}
      />
      {columnFilters && (data?.pagination?.total ?? 0) > (data?.orders?.length ?? 0) && (
        <p className="mb-2 text-xs text-muted-foreground">Column filters work on the {data?.orders?.length} orders on this page. Search covers every order.</p>
      )}
      <OrdersTable
        loading={isLoading}
        error={error}
        onRetry={() => refetch()}
        orders={data?.orders || []}
        showCreator
        showAmount={!columnFilters}
        columnFilters={columnFilters}
        rowLink={(o) => ({ to: "/admin/orders/$id", params: { id: String(o.id) } })}
        emptyText={filters.search.waiting ? "No allotted order is waiting for its CSM." : undefined}
        action={(o) => (
          // Words on phones' cards and wide screens; icons between, so the table fits without scrolling.
          <div className="flex justify-end gap-2 md:gap-1 2xl:gap-2">
            <Link to="/admin/orders/$id" params={{ id: String(o.id) }} className={buttonVariants({ size: "sm", variant: "ghost" })}>
              View
            </Link>
            {!readOnly && o.status !== "Completed" && (
              <>
                <Link to="/admin/edit-order/$id" params={{ id: String(o.id) }} title="Edit" className={cn(buttonVariants({ size: "sm", variant: "outline" }), "md:max-2xl:px-2")}>
                  <Edit className="h-3.5 w-3.5" aria-hidden /> <span className="md:max-2xl:sr-only">Edit</span>
                </Link>
                {o.status === "Pending" && (
                  <Button size="sm" variant="outline" title="Close" className="md:max-2xl:px-2" onClick={() => setClosingOrder(o as Order)}>
                    <Lock className="h-3.5 w-3.5" aria-hidden /> <span className="md:max-2xl:sr-only">Close</span>
                  </Button>
                )}
                {canForce && o.status !== "PaymentReceived" && (
                  <Button size="sm" variant="destructive" title="Force close" className="md:max-2xl:px-2" onClick={() => setForcing(o as Order)}>
                    <AlertOctagon className="h-3.5 w-3.5" aria-hidden /> <span className="md:max-2xl:sr-only">Force close</span>
                  </Button>
                )}
              </>
            )}
          </div>
        )}
      />
      <OrdersPager filters={filters} total={data?.pagination?.total || 0} />

      <StartOrderDialog open={starting} onClose={() => setStarting(false)} />

      <ForceCloseDialog order={forcing} onClose={() => setForcing(null)} />

      <AlertDialog open={!!closingOrder} onOpenChange={(open) => !open && setClosingOrder(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close {closingOrder?.order_no}?</AlertDialogTitle>
            <AlertDialogDescription>
              The order is closed and leaves the open lists. The remark is kept in its history.
            </AlertDialogDescription>
          </AlertDialogHeader>
          
          <div className="py-4">
            <CloseRemarkFields value={closeRemark} onChange={setCloseRemark} idPrefix="list-close" />
          </div>

          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleClose} disabled={!canSubmitClose} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Close order
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
