import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { AlertOctagon, Edit, Lock, Download, MoreHorizontal, Plus } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { OrdersFilterBar, OrdersPager, useOrdersFilters } from "@/components/orders/OrdersListFilters";
import { parseOrdersSearch } from "@/components/orders/orders-search";
import { ForceCloseDialog } from "@/components/orders/ForceCloseDialog";
import { OrdersTable } from "@/components/orders/OrdersTable";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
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
        description={readOnly ? undefined : "Edits and closures you make here are kept in the audit log."}
        actions={
          <div className="flex flex-wrap gap-2">
            {!readOnly && (
              <Button className="rounded-xl shadow-soft" onClick={() => setStarting(true)}>
                <Plus className="mr-2 h-4 w-4" /> Allot Order
              </Button>
            )}
            <Button variant="outline" className="rounded-xl" onClick={() => exportOrders(params)}>
              <Download className="mr-2 h-4 w-4" /> Export
            </Button>
            <EmailExportDialog filters={params} section={section} q={debouncedQ || undefined} />
          </div>
        }
      />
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
        action={
          readOnly
            ? undefined
            : (o) => {
                if (o.status === "Completed") return null;
                const closable = o.status === "Pending";
                const forcible = canForce && o.status !== "PaymentReceived";
                return (
                  <div className="flex justify-end gap-1">
                    <Link to="/admin/edit-order/$id" params={{ id: String(o.id) }} className={buttonVariants({ size: "sm", variant: "ghost" })}>
                      <Edit className="h-3.5 w-3.5" aria-hidden /> Edit
                    </Link>
                    {(closable || forcible) && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button size="sm" variant="ghost" className="px-2" aria-label={`More for ${o.order_no}`}>
                            <MoreHorizontal className="h-4 w-4" aria-hidden />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {closable && (
                            <DropdownMenuItem onSelect={() => setClosingOrder(o as Order)}>
                              <Lock className="h-4 w-4" aria-hidden /> Close
                            </DropdownMenuItem>
                          )}
                          {forcible && (
                            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setForcing(o as Order)}>
                              <AlertOctagon className="h-4 w-4" aria-hidden /> Force close
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                );
              }
        }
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
