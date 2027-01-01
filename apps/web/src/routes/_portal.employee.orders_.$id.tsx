import { givenLines } from "@/lib/order-stage";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { PageHeader } from "@/components/layout/PageHeader";
import { OrderClientPanel } from "@/components/orders/OrderClientPanel";
import { OrderDetail } from "@/components/orders/OrderDetail";
import { fetchOrder, markStoresInstalled, getFollowUps, createFollowUp } from "@/api/orders";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, Store, PackageCheck, CheckCircle2, MessageSquarePlus, Clock, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/lib/auth-store";
import { formatDistanceToNow } from "date-fns";
import type { OrderItem } from "@sb-oms/shared-types";
import { billingRollup, installedAt } from "@/lib/stores";
import { friendlyError } from "@/lib/friendly-error";
import { RequestChangeButton } from "@/components/orders/RequestChange";
import { reprintableLines } from "@/lib/redo";
import { CancelOrderPanel } from "@/components/orders/CancelOrder";
import { ReopenOrderButton } from "@/components/orders/ReopenOrder";

/** Statuses the edit page opens for: line items can be added until the order is closed (owner, 2026-12-30). */
const EDITABLE = ["Active", "Installed", "BillingCompleted", "Pending"];

export const Route = createFileRoute("/_portal/employee/orders_/$id")({
  head: () => ({ meta: [{ title: "Order Details — SBD BMS" }] }),
  component: OrderDetailEmployee,
});

function OrderDetailEmployee() {
  const { id } = Route.useParams();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [followUpNote, setFollowUpNote] = useState("");

  const { data, isLoading, error } = useQuery({
    queryKey: ["order", id],
    queryFn: () => fetchOrder(Number(id)),
  });

  const installMutation = useMutation({
    mutationFn: async () => {
      const stores: { id: number; installed_at?: string | null }[] = data?.order?.stores ?? [];
      const { installed, skipped } = await markStoresInstalled(Number(id), stores.filter((s) => !s.installed_at).map((s) => s.id));
      if (!installed) throw new Error(skipped.map((s) => s.reason).join(" ") || "Nothing is left to install.");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["order", id] });
      queryClient.invalidateQueries({ queryKey: ["orders"] });
      toast.success("Installation confirmed", { description: "The order is now ready for billing." });
    },
    onError: (err: any) =>
      toast.error("Couldn't mark installed", { description: friendlyError(err) }),
  });

  // Declared before the early returns below: a hook that only runs on the loaded path
  // changes the hook count between renders and tears the component down.
  const { data: followUps = [] } = useQuery({
    queryKey: ["follow-ups", id],
    queryFn: () => getFollowUps(Number(id)),
    enabled: !!(data?.order && billingRollup(data.order).billing_completed_at),
  });

  const followUpMutation = useMutation({
    mutationFn: (note: string) => createFollowUp(Number(id), note),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["follow-ups", id] });
      setFollowUpNote("");
      toast.success("Follow-up note added");
    },
    onError: (err: any) =>
      toast.error("Failed to add note", { description: friendlyError(err) }),
  });

  if (isLoading) {
    return <div className="p-8 flex justify-center"><Loader2 className="animate-spin text-primary w-8 h-8" /></div>;
  }
  if (error || !data?.order) {
    return <div className="p-8 text-destructive">Failed to load order.</div>;
  }

  const order = data.order;

  const assignedItems: OrderItem[] = givenLines(order);
  const hasProduction = assignedItems.length > 0;
  const allProduced = hasProduction && assignedItems.every((i: OrderItem) => i.production_completed || i.installed_at);

  // Installation is the employee's hand-off to billing — only for produced orders.
  // A multi-store order is installed store by store, from the store headings above.
  const storeCount = order.stores?.length ?? 1;
  const lastInstalledAt = installedAt(order);
  const canInstall = hasProduction && allProduced && order.status === "Active" && storeCount <= 1;

  const needsStores =
    (order.store_count ?? order.stores?.length ?? 0) === 0 &&
    ["Active", "Installed", "BillingCompleted", "Pending"].includes(order.status);

  const actions =
    order.status === "Installed" ? (
      <div className="rounded-xl border border-success/30 bg-success/5 p-4 text-sm">
        <div className="flex items-center gap-2 font-semibold text-success">
          <CheckCircle2 className="h-5 w-5" /> Installation confirmed
        </div>
        <p className="mt-1 text-muted-foreground">
          Sent to accounts for billing{lastInstalledAt ? ` on ${new Date(lastInstalledAt).toLocaleDateString("en-IN")}` : ""}.
        </p>
      </div>
    ) : canInstall ? (
      <div className="rounded-xl border border-primary/30 bg-primary/5 p-4">
        <h3 className="mb-1 text-lg font-semibold flex items-center gap-2">
          <PackageCheck className="h-5 w-5 text-primary" /> Confirm Installation
        </h3>
        <p className="mb-4 text-sm text-muted-foreground">
          All production is complete. Confirm the order has been installed to send it to accounts for billing.
        </p>
        <Button onClick={() => installMutation.mutate()} disabled={installMutation.isPending}>
          {installMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Mark as Installed
        </Button>
      </div>
    ) : hasProduction && order.status === "Active" && storeCount > 1 ? (
      <div className="rounded-xl border bg-muted/30 p-4 text-sm text-muted-foreground">
        This order covers {storeCount} stores. Tick the installed ones above and mark them together, even one still in production.
        Accounts is told once the last store is installed.
      </div>
    ) : hasProduction && order.status === "Active" ? (
      <div className="rounded-xl border bg-muted/30 p-4 text-sm text-muted-foreground">
        Work is still in production. If it is already up, mark the store or a line installed above.
      </div>
    ) : null;

  const followUpSection = billingRollup(order).billing_completed_at ? (
    <div className="rounded-xl border bg-card p-4">
      <h3 className="mb-4 flex items-center gap-2 text-sm font-semibold">
        <MessageSquarePlus className="h-4 w-4 text-primary" /> Payment Follow-Up Notes
      </h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!followUpNote.trim()) return;
          followUpMutation.mutate(followUpNote.trim());
        }}
        className="mb-4 flex gap-3"
      >
        <Textarea
          placeholder="Add a follow-up note..."
          rows={2}
          value={followUpNote}
          onChange={(e) => setFollowUpNote(e.target.value)}
          className="flex-1 resize-none"
        />
        <Button
          type="submit"
          size="sm"
          disabled={!followUpNote.trim() || followUpMutation.isPending}
          className="self-end"
        >
          {followUpMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Add"}
        </Button>
      </form>
      {followUps.length === 0 ? (
        <p className="text-xs text-muted-foreground">No follow-up notes yet.</p>
      ) : (
        <div className="space-y-3">
          {followUps.map((fu: any) => (
            <div key={fu.id} className="flex gap-3 border-l-2 border-primary/20 pl-4">
              <div className="flex-1">
                <p className="text-sm text-foreground">{fu.note}</p>
                <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
                  <Clock className="h-3 w-3" />
                  {formatDistanceToNow(new Date(fu.created_at), { addSuffix: true })}
                  {fu.author && (
                    <>
                      <span>·</span>
                      <span className="font-medium">{fu.author.name}</span>
                    </>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  ) : null;

  return (
    <>
      <PageHeader
        title={`Order ${order.order_no}`}
        crumbs={[{ label: "Employee" }, { label: "Orders", to: "/employee/orders" }, { label: "Details" }]}
        actions={
          // An order with no line items has its own "Add Line Items" button just below.
          !needsStores && EDITABLE.includes(order.status) && !order.merged_into_no ? (
            <div className="flex flex-wrap gap-2">
              {order.created_by === user?.id && <RequestChangeButton order={order} />}
              {order.created_by === user?.id && !(order as any).is_lump_sum && (
                <Button asChild variant="outline">
                  <Link to="/employee/edit-order/$id" params={{ id: String(order.id) }} search={{ addLine: true }}>
                    <Plus className="mr-2 h-4 w-4" aria-hidden /> Add Line Item
                  </Link>
                </Button>
              )}
              {!(order as any).is_lump_sum && (
              <Button asChild variant="outline">
                <Link to="/employee/edit-order/$id" params={{ id: String(order.id) }}>
                  <Pencil className="mr-2 h-4 w-4" aria-hidden /> Edit order
                </Link>
              </Button>
              )}
            </div>
          ) : order.created_by === user?.id ? (
            <div className="flex flex-wrap gap-2">
              {reprintableLines(order).length > 0 && <RequestChangeButton order={order} only="Reprint" />}
              {/* Warranty work goes on a closed order, which stays closed (owner, 2026-12-29). */}
              {!needsStores && !order.merged_into_no && !order.cancelled_at && !(order as any).is_lump_sum && <RequestChangeButton order={order} only="UnderWarranty" />}
              <ReopenOrderButton order={order as any} ask />
            </div>
          ) : undefined
        }
      />
      {needsStores && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4 text-sm">
          <div>
            <div className="flex items-center gap-2 font-semibold">
              <Store className="h-4 w-4" aria-hidden /> This order has not been assigned line items
            </div>
            <p className="mt-0.5 text-muted-foreground">
              Add its line items before production can begin.
            </p>
          </div>
          <Button asChild size="sm">
            <Link to="/employee/edit-order/$id" params={{ id: String(order.id) }}>
              Add Line Items
            </Link>
          </Button>
        </div>
      )}
      <OrderDetail order={order} userRole={user?.role} currentUserId={user?.id} related={<OrderClientPanel key={order.id} orderId={order.id} />} actions={<>{actions}{followUpSection}{order.created_by === user?.id && <CancelOrderPanel key={order.id} order={order} ask />}</>} />
    </>
  );
}
