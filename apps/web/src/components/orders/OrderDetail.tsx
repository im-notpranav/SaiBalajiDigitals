import { NameText } from "@/components/common/NameText";
import { BranchTag } from "@/components/orders/BranchTag";
import { CashContactLine } from "@/components/common/CashContact";
import { ClientName, useTakesLinePo } from "@/components/common/ClientName";
import { OrderNotesButton } from "@/components/orders/OrderNotes";
import { CsmCodeSuffix } from "@/components/orders/CsmTag";
import { motion } from "framer-motion";
import { format } from "date-fns";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Flag, MessageSquare, Ban, CheckCircle2, Factory, PackageCheck, Pencil } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { OrderStageBadge } from "./StatusBadge";
import { inr } from "@/lib/format";
import { remarkLabel, LOSS_REMARK_TYPES, isLossRemark, isAmountRemark, remarkNeedsReason, lineBillable, NORMAL_REMARK_LABEL } from "@/lib/constants";
import type { Order, OrderItem, OrderStore, RemarkType } from "@sb-oms/shared-types";
import { completeOrderItem, flagOrderItem, setItemLossRemark, markStoresInstalled, markLineInstalled, rejectInstall, updateStore, updateLinePos, updateOrderDetails, setStorePrinting, removeTransport, type ItemRemarkPayload } from "@/api/orders";
import { AgeBadge, AssignedAt, isMineDone, lateEdge, orderAssignedAt } from "@/components/production/my-work";
import { DesignPath, DesignPathEditor } from "@/components/production/DesignPath";
import { cn } from "@/lib/utils";
import { givenLines } from "@/lib/order-stage";
import { isRedoToFit, isWarranty, redoUnbilled, replacedIds, reprintableLines } from "@/lib/redo";
import { askConfirm } from "@/lib/title-case";
import { RedoTag, WarrantyOpenTag } from "./RedoTag";
import { useFarLocations } from "./Transport";
import { Textarea } from "@/components/ui/textarea";
import { AdjustmentFigure, figureOf, OrderAdjustmentsPanel } from "./OrderAdjustments";
import { ChangeRequestsPanel, ReprintForm } from "./RequestChange";
import { OrderBillAsk, OrderBills } from "@/components/billing/BillRequests";
import { BillTags } from "@/components/billing/BillTags";
import { OrderBillingPanel } from "./OrderBillingPanel";
import { seesAsAdmin } from "@/lib/auth-store";
import { Link } from "@tanstack/react-router";
import { inProduction, StoreCards } from "./StoreCards";
import { OrderViewToggle, SimpleOrder, storeNo } from "./SimpleOrder";
import { Size } from "@/components/common/Size";
import { useOrderView } from "@/lib/use-order-view";
import { MachineParts } from "@/components/production/MachinePicker";
import { useQueryClient } from "@tanstack/react-query";
import { friendlyError } from "@/lib/friendly-error";
import { SendBackButton } from "@/components/approvals/AnswerDialog";
import { sendBackOrderAsk } from "@/api/changeRequests";

export interface OrderDetailProps {
  order: Order | any;
  actions?: React.ReactNode;
  /** Other records filed under this order number (field work, payment requests), shown above the actions. */
  related?: React.ReactNode;
  userRole?: string;
  /** The signed-in user, so per-store install is offered only to the order's creator. */
  currentUserId?: number;
}

export function OrderDetail({ order, actions, related, userRole, currentUserId }: OrderDetailProps) {
  const queryClient = useQueryClient();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["order", order.id.toString()] });

  const isAdmin = userRole === "ADMIN";
  const [view, setView] = useOrderView(userRole);
  const simple = view === "simple";
  /**
   * The operator sees the whole order (owner, 2026-12-23) with their own lines marked, and marks
   * complete those on their machines or given to them, with no start first (2026-12-29). A warranty
   * job is theirs to finish on a closed order too.
   */
  const isOperator = userRole === "PRODUCTION";
  const isMyLine = (i: OrderItem) => isOperator && (!!i.mine || !!i.my_todo);
  const myLines: OrderItem[] = (order.items ?? []).filter(isMyLine);
  const mineLeft = myLines.filter((i) => i.my_todo && !i.is_flagged);
  const isCreator = currentUserId != null && order.created_by === currentUserId;
  const [reprintId, setReprintId] = useState<number | null>(null);
  const reprintable = new Set(userRole === "CSM" && isCreator ? reprintableLines(order).map((i) => i.id) : []);
  /**
   * Installation, store by store or line by line (owner, 2026-12-20): the order's CSM, the
   * Production Manager or an admin. Only installed stores bill.
   */
  const canInstall =
    order.status === "Active" && (isAdmin || userRole === "OPERATION_MANAGER" || (userRole === "CSM" && isCreator));
  /** The CSM and an admin may install work that is still being made; it is closed as finished (owner, 2026-12-25). */
  const canInstallUnmade = canInstall && userRole !== "OPERATION_MANAGER";
  const [unmade, setUnmade] = useState<{ what: string; run: (yes: boolean) => void } | null>(null);
  /** Asks first when the work is still in production. */
  const confirmUnmade = (what: string | null) =>
    what === null ? Promise.resolve(true) : new Promise<boolean>((resolve) => setUnmade({ what, run: (yes) => { setUnmade(null); resolve(yes); } }));
  /** Those who may mark work installed, on a line made again too: its store may be installed, or its order closed. */
  const installer = isAdmin || userRole === "OPERATION_MANAGER" || (userRole === "CSM" && isCreator);
  const replaced = replacedIds(order.items ?? []);
  /** An approved line made again is fitted on its own, by the same people; the line it replaced is not. */
  const canInstallItem = (i: OrderItem, storeInstalled: boolean) =>
    !i.is_transport && !redoUnbilled(i) && !replaced.has(i.id) && (i.redo_state ? installer && isRedoToFit(i) : canInstall && !storeInstalled);
  const lineInProduction = (i: OrderItem) => !i.installed_at && !i.production_completed && ((i.assignments?.length ?? 0) > 0 || !!i.redo_state) && !storeOf(i)?.no_printing;
  /** The CSM sends an installation back, with a reason, until the store is on a bill. */
  const canSendBack = order.status !== "Completed" && (isAdmin || (userRole === "CSM" && isCreator));
  const canSendLineBack = (i: OrderItem, store: OrderStore) => (isWarranty(i) ? isAdmin || (userRole === "CSM" && isCreator) : canSendBack && store.invoice_id == null);
  /** Transportation comes off only when no store is Out of Base City any more. */
  const hasTransport = (order.items ?? []).some((i: OrderItem) => i.is_transport);
  const mayDropTransport = hasTransport && (isAdmin || (userRole === "CSM" && isCreator)) && ["Active", "Installed"].includes(order.status) && !(order.invoices?.length > 0);
  const { data: far } = useFarLocations((order.stores ?? []).map((s: OrderStore) => s.location), mayDropTransport);
  const canDropTransport = mayDropTransport && !!far && far.locations.length === 0;
  const dropTransport = async () => {
    if (!askConfirm("Remove the transportation from this order? No store is Out of Base City.")) return;
    setIsSubmitting(true);
    try {
      await removeTransport(order.id);
      toast.success("Transportation removed");
      refresh();
      queryClient.invalidateQueries({ queryKey: ["orders"] });
    } catch (err: unknown) {
      toast.error("Not removed", { description: friendlyError(err) });
    } finally {
      setIsSubmitting(false);
    }
  };
  const [sendBack, setSendBack] = useState<{ storeId: number; label: string; itemId?: number } | null>(null);
  const storeOf = (item: OrderItem) => (order.stores ?? []).find((s: OrderStore) => s.id === item.order_store_id);

  /** Direct install, no printing (2026-12-13): the order's CSM, the Production Manager or an admin. */
  const canSetPrinting =
    order.status === "Active" && (isAdmin || userRole === "OPERATION_MANAGER" || (userRole === "CSM" && isCreator));
  /** Header fields stay editable until the order is settled — a PO usually arrives late. */
  const canEditHeader =
    (isAdmin || userRole === "CSM") &&
    ["Active", "Installed", "BillingCompleted", "Pending"].includes(order.status);

  /** The API sends operators no PO, so "not set" would be untrue there. */
  const showPo = userRole !== "PRODUCTION";
  /** A PO on each line, for the clients ticked in the Master Library. One already saved always shows. */
  const takesLinePo = useTakesLinePo(order.client_name);
  const showLinePo = showPo && (takesLinePo || (order.items ?? []).some((i: OrderItem) => !!i.po_number));

  /** One line, or every line left. One failing does not undo the ones already saved. */
  const completeMine = async (items: OrderItem[], machineId?: number) => {
    setIsSubmitting(true);
    let saved = 0;
    try {
      for (const item of items) {
        // One press for each of their machines the line is on.
        for (const m of machineId ? [machineId] : (item.my_todo_machines ?? [null])) await completeOrderItem(order.id, item.id!, true, m ?? undefined);
        saved++;
      }
      toast.success(saved === 1 ? "Marked complete" : `${saved} items marked complete`);
    } catch (err: unknown) {
      toast.error(saved ? `Only ${saved} of ${items.length} saved` : "Couldn't mark complete", { description: friendlyError(err) });
    } finally {
      setIsSubmitting(false);
      refresh();
      queryClient.invalidateQueries({ queryKey: ["orders"] });
      queryClient.invalidateQueries({ queryKey: ["my-queue"] });
    }
  };

  /** Every ticked store at once (owner, 2026-12-22). Resolves true when any was marked. */
  const handleInstallStores = async (ids: number[]) => {
    const open = (order.stores ?? []).filter((s: OrderStore) => ids.includes(s.id) && inProduction(s));
    if (!(await confirmUnmade(open.length ? open.map((s: OrderStore) => s.store_name).join(", ") : null))) return false;
    setIsSubmitting(true);
    try {
      const { installed, skipped } = await markStoresInstalled(order.id, ids);
      const left = skipped.map((s) => `${s.store_name}: ${s.reason}`).join(" ");
      if (installed) toast.success(`${installed} ${installed === 1 ? "store" : "stores"} marked installed`, left ? { description: `Left out: ${left}` } : undefined);
      else toast.error("Nothing marked installed", { description: left });
      refresh();
      queryClient.invalidateQueries({ queryKey: ["orders"] });
      return installed > 0;
    } catch (err: unknown) {
      toast.error("Couldn't mark installed", { description: friendlyError(err) });
      return false;
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleInstallLine = async (item: OrderItem) => {
    if (!(await confirmUnmade(lineInProduction(item) ? `Line ${item.s_no} (${item.media})` : null))) return;
    setIsSubmitting(true);
    try {
      const res = await markLineInstalled(order.id, item.id!);
      toast.success(res.store_installed ? `Line ${item.s_no} installed. The store is now installed.` : `Line ${item.s_no} installed`);
      refresh();
      queryClient.invalidateQueries({ queryKey: ["orders"] });
    } catch (err: unknown) {
      toast.error("Couldn't mark installed", { description: friendlyError(err) });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSendBack = async (reason: string) => {
    if (!sendBack) return;
    setIsSubmitting(true);
    try {
      await rejectInstall(order.id, sendBack.storeId, reason, sendBack.itemId);
      toast.success(`${sendBack.label} sent back. The Production Manager is told.`);
      setSendBack(null);
      refresh();
      queryClient.invalidateQueries({ queryKey: ["orders"] });
    } catch (err: unknown) {
      toast.error("Couldn't send it back", { description: friendlyError(err) });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleStorePrinting = async (storeId: number, storeName: string, noPrinting: boolean) => {
    setIsSubmitting(true);
    try {
      await setStorePrinting(order.id, storeId, noPrinting);
      toast.success(noPrinting ? `${storeName} marked direct install` : `${storeName} needs printing again`);
      refresh();
      queryClient.invalidateQueries({ queryKey: ["orders"] });
    } catch (err: any) {
      toast.error("Couldn't change printing", { description: friendlyError(err) });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleStorePo = async (storeId: number, po: string) => {
    setIsSubmitting(true);
    try {
      await updateStore(order.id, storeId, { po_number: po.trim() || null });
      toast.success(po.trim() ? "Store PO saved" : "Store PO cleared");
      refresh();
    } catch (err: any) {
      toast.error("Couldn't save the PO", { description: friendlyError(err) });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleLinePo = async (itemId: number, po: string) => {
    setIsSubmitting(true);
    try {
      await updateLinePos(order.id, [{ id: itemId, po_number: po.trim() || null }]);
      toast.success(po.trim() ? "Line PO saved" : "Line PO cleared");
      refresh();
    } catch (err: unknown) {
      toast.error("Couldn't save the PO", { description: friendlyError(err) });
    } finally {
      setIsSubmitting(false);
    }
  };

  const linePoCell = (item: OrderItem) => (
    <span className="inline-flex items-center whitespace-nowrap">
      {item.po_number || <span className="italic text-muted-foreground">not set</span>}
      {canEditHeader && (takesLinePo || item.po_number) && (
        <PoDialog
          title={`PO for line ${item.s_no}, ${item.media}`}
          description="For this line item only. Blank clears it."
          current={item.po_number ?? ""}
          onSave={(po) => handleLinePo(item.id!, po)}
          isSubmitting={isSubmitting}
          compact
        />
      )}
    </span>
  );

  const handleJobPo = async (po: string) => {
    setIsSubmitting(true);
    try {
      await updateOrderDetails(order.id, { po_number: po.trim() || null });
      toast.success(po.trim() ? "Job PO saved" : "Job PO cleared");
      refresh();
    } catch (err: any) {
      toast.error("Couldn't save the PO", { description: friendlyError(err) });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFlagItem = async (itemId: number, isFlagged: boolean, reason?: string) => {
    setIsSubmitting(true);
    try {
      await flagOrderItem(order.id, itemId, isFlagged, reason);
      toast.success(isFlagged ? "Item flagged" : "Flag removed");
      queryClient.invalidateQueries({ queryKey: ["order", order.id.toString()] });
    } catch (err: any) {
      toast.error("Failed to flag item", { description: err.message });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRejectFlag = async (itemId: number) => {
    setIsSubmitting(true);
    try {
      await flagOrderItem(order.id, itemId, false);
      toast.success("Flag rejected", { description: "The employee has been notified." });
      queryClient.invalidateQueries({ queryKey: ["order", order.id.toString()] });
    } catch (err: any) {
      toast.error("Failed to reject flag", { description: err.message });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSetRemark = async (itemId: number, payload: ItemRemarkPayload) => {
    setIsSubmitting(true);
    try {
      await setItemLossRemark(order.id, itemId, payload);
      toast.success(payload.remarks ? "Remark saved" : "Remark removed");
      queryClient.invalidateQueries({ queryKey: ["change-requests"] });
      queryClient.invalidateQueries({ queryKey: ["order", order.id.toString()] });
      queryClient.invalidateQueries({ queryKey: ["orders"] });
    } catch (err: any) {
      toast.error("Failed to set remark", { description: friendlyError(err) });
    } finally {
      setIsSubmitting(false);
    }
  };

  const hasFinancials = order.items && order.items.length > 0 && order.items[0].rate !== undefined;

  const assignedItems: OrderItem[] = givenLines(order);
  const showProduction = assignedItems.length > 0;
  const producedItems = assignedItems.filter((i: OrderItem) => i.production_completed).length;
  const allProduced = showProduction && producedItems === assignedItems.length;

  const stores: any[] = order.stores ?? [];
  const invoiceById = new Map<number, any>((order.invoices ?? []).map((i: any) => [i.id, i]));
  /** Group under store headings only when the server sent stores carrying their items. */
  const grouped = stores.length > 0 && stores.some((s) => (s.items?.length ?? 0) > 0);
  /** Flag and loss-remark badges for one item; shared by the phone list and the table. */
  const remarksFor = (item: OrderItem) => (
    <div className="space-y-1">
      <RedoTag item={item} lines={order.items ?? []} />
      {item.is_flagged && (
        <div className="inline-flex items-center rounded-md bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
          Flagged
          {item.flag_reason && <span className="ml-1 font-normal opacity-80">({item.flag_reason})</span>}
        </div>
      )}
      {item.remarks && item.remarks_confirmed && (
        <div className="text-xs">
          {isLossRemark(item.remarks) ? (
            <span className="font-medium text-amber-600 dark:text-amber-500">Loss: {remarkLabel(item.remarks)}</span>
          ) : (
            <span className="font-medium text-primary">
              {remarkLabel(item.remarks)}
              {isAmountRemark(item.remarks) && ` ${item.remarks === "ExtraAmount" ? "+" : "−"}${inr(Number(item.adjustment_amount) || 0)}`}
              {item.remarks === "Revised" && item.original_amount != null && ` (was ${inr(Number(item.original_amount))})`}
            </span>
          )}
          {item.remarks_other_text && <div className="text-muted-foreground mt-0.5 whitespace-pre-wrap max-w-[200px] truncate" title={item.remarks_other_text}>{item.remarks_other_text}</div>}
        </div>
      )}
      {item.remarks && !item.remarks_confirmed && (
        <div className="text-xs">
          <span className="inline-flex items-center rounded-md bg-blue-500/10 px-2 py-0.5 font-medium text-blue-600 dark:text-blue-400">
            {isAmountRemark(item.remarks)
              ? `Requested: ${remarkLabel(item.remarks)} ${inr(Number(item.adjustment_amount) || 0)}`
              : `Proposed loss: ${remarkLabel(item.remarks)}`}
          </span>
          <div className="text-muted-foreground mt-0.5">pending admin approval</div>
          {item.remarks_other_text && <div className="text-muted-foreground mt-0.5 whitespace-pre-wrap max-w-[200px] truncate" title={item.remarks_other_text}>{item.remarks_other_text}</div>}
        </div>
      )}
      {item.rate_requested != null && (
        <div className="text-xs">
          <span className="inline-flex items-center rounded-md bg-amber-500/10 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300">
            Rate ₹{Number(item.rate_requested)} asked
          </span>
          <div className="mt-0.5 text-muted-foreground">billed at the rate card until approved</div>
        </div>
      )}
      {!item.is_flagged && !item.remarks && !item.redo_state && !item.is_transport && item.rate_requested == null && (
        <span className="text-muted-foreground">-</span>
      )}
    </div>
  );

  const actionsFor = (item: OrderItem) => {
    const store = storeOf(item);
    return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {isOperator && item.mine && !item.my_todo && isMineDone(item) && (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> Complete
        </span>
      )}
      {isOperator && item.my_todo &&
        (item.my_todo_machines ?? [null]).map((m, _i, all) => (
          <Button
            key={m ?? 0}
            size="sm"
            disabled={isSubmitting || item.is_flagged}
            title={item.is_flagged ? "Flagged items must be resolved by an admin first" : undefined}
            onClick={() => completeMine([item], m ?? undefined)}
          >
            Mark Complete{all.length > 1 && `: ${item.parts?.find((p) => p.machine_id === m)?.machine.name ?? ""}`}
          </Button>
        ))}
      {item.installed_at ? (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-success" title={`Installed ${format(new Date(item.installed_at), "MMM d, yyyy")}`}>
          <PackageCheck className="h-3.5 w-3.5" /> Installed
        </span>
      ) : (
        store &&
        canInstallItem(item, !!store.installed_at) &&
        (userRole !== "OPERATION_MANAGER" || !lineInProduction(item)) && (
          <Button
            size="sm"
            variant="outline"
            className="h-7 rounded-lg px-2 text-xs"
            disabled={isSubmitting}
            title={item.redo_state && store.installed_at ? "Mark this work installed. The store stays as it is." : "Mark this line installed. The store is installed when all its lines are."}
            onClick={() => handleInstallLine(item)}
          >
            Mark installed
          </Button>
        )
      )}
      {reprintable.has(item.id) && (
        <Button type="button" size="sm" variant="outline" className="h-7 rounded-lg px-2 text-xs"
          onClick={() => setReprintId(item.id!)} aria-label={`Reprint line ${item.s_no}, ${item.media}`}>
          Reprint
        </Button>
      )}
      {item.installed_at && store && canSendLineBack(item, store) && !replaced.has(item.id) && (
        <Button
          size="sm"
          variant="ghost"
          className="h-7 rounded-lg px-2 text-xs text-orange-700 hover:text-orange-800 dark:text-orange-300"
          disabled={isSubmitting}
          title="Not installed after all: send this line back with a reason"
          onClick={() => setSendBack({ storeId: store.id, itemId: item.id!, label: `Line ${item.s_no} of ${store.store_name}` })}
        >
          Send back
        </Button>
      )}
      {(userRole === "CSM" || userRole === "ADMIN") && (order.status === "Active" || order.status === "Installed") && (
        <FlagDialog
          item={item}
          onSave={(flagged, reason) => handleFlagItem(item.id!, flagged, reason)}
          isSubmitting={isSubmitting}
        />
      )}
      {userRole === "ADMIN" && item.is_flagged && (
        <Button
          variant="outline"
          size="icon"
          className="h-7 w-7 border-destructive/40 text-destructive hover:bg-destructive/10"
          title="Reject flag"
          onClick={() => handleRejectFlag(item.id!)}
          disabled={isSubmitting}
        >
          <Ban className="h-3.5 w-3.5" />
        </Button>
      )}
      {item.is_transport && canDropTransport && (
        <Button size="sm" variant="ghost" className="h-7 rounded-lg px-2 text-xs text-destructive" disabled={isSubmitting} onClick={dropTransport}>
          Remove
        </Button>
      )}
      {userRole === "ADMIN" && !order.is_lump_sum && !order.merged_into_id && !order.cancelled_at && !item.is_transport && item.redo_state !== "REJECTED" && !(isWarranty(item) && item.redo_state === "APPROVED") &&
        (order.status !== "Completed" || !item.remarks || item.remarks_confirmed) && (
        <RemarkDialog
          item={item}
          closed={order.status === "Completed"}
          onSave={(payload) => handleSetRemark(item.id!, payload)}
          isSubmitting={isSubmitting}
        />
      )}

    </div>
    );
  };

  /** What the line is billed at once its remark is confirmed; proposals stay at the plain amount. */
  const billedAt = (item: OrderItem) =>
    redoUnbilled(item) ? 0 : item.remarks_confirmed ? lineBillable(Number(item.amount) || 0, item.remarks, item.adjustment_amount) : Number(item.amount) || 0;
  const amountCell = (item: OrderItem) => {
    const plain = Number(item.amount) || 0;
    const billed = billedAt(item);
    return billed === plain ? (
      <>{inr(plain)}</>
    ) : (
      <span className="inline-flex flex-col items-end leading-tight">
        <span className="text-xs font-normal text-muted-foreground line-through">{inr(plain)}</span>
        <span>{inr(billed)}</span>
      </span>
    );
  };

  /**
   * A rate below the allowed one that still waits: the order goes on, its bill does not (2026-12-28).
   * Once decided, who decided it (owner, 2027-01-02).
   */
  const lowRateTag = (item: OrderItem) =>
    item.low_rate_state === "APPROVED" || item.low_rate_state === "CHANGED" ? (
      item.low_rate_decider && (
        <span className="block whitespace-nowrap text-xs text-muted-foreground" title={item.low_rate_asked != null ? `The CSM typed ${inr(item.low_rate_asked)}` : undefined}>
          {item.low_rate_state === "APPROVED" ? "Low rate approved by" : "Rate changed by"} {item.low_rate_decider.name}
        </span>
      )
    ) : item.low_rate_state === "PENDING" && (
      <span className="block whitespace-nowrap text-xs font-medium text-orange-600 dark:text-orange-400" title={`Below the allowed rate.${item.low_rate_reason ? ` Reason: ${item.low_rate_reason}.` : ""} The order's bill waits until this is approved.`}>
        Waits for approval
      </span>
    );

  /**
   * The items, shared by the grouped and flat layouts: a stacked list on phones (nine
   * columns don't fit 375px) and the full table from `md` up. Called, not used as a component:
   * one declared in here would be a new component on every render, and the whole table (with any
   * open dialog in it) would be thrown away and built again each time.
   */
  const itemsTable = (items: OrderItem[], withStore?: boolean) => (
    <>
      <ul className="divide-y md:hidden">
        {items?.map((item: OrderItem) => (
          <li key={item.id} className={cn("grid gap-1 px-1.5 py-2.5 text-sm", isMyLine(item) && "border-l-4 border-l-primary bg-primary/5")}>
            {withStore && storeOf(item) && (
              <div className="flex min-w-0 items-center gap-2 text-xs">
                <StoreNo store={storeOf(item)!} />
                <span className="truncate text-muted-foreground">{storeOf(item)!.store_name}, <NameText>{storeOf(item)!.location}</NameText></span>
              </div>
            )}
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <span className="text-muted-foreground">{item.s_no}. </span>
                <span className="font-medium"><NameText>{item.media}</NameText></span>
              </div>
              {hasFinancials && (
                <span className="shrink-0 font-semibold tabular-nums">{amountCell(item)}</span>
              )}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
              {item.is_transport ? (
                <span>{item.qty} km</span>
              ) : (
                <>
                  <Size w={item.width_inches} h={item.height_inches} unit="in" />
                  <span>Qty {item.qty}</span>
                  <span>{(item.total_sft || 0).toFixed(2)} sft</span>
                </>
              )}
              {hasFinancials && <span>@ ₹{item.rate}{item.is_transport ? " per km" : item.per_piece && " per piece"}{lowRateTag(item)}</span>}
            </div>
            {showLinePo && <div className="text-xs">PO: {linePoCell(item)}</div>}
            {showProduction && <ProductionCell item={item} />}
            {(item.is_flagged || item.remarks || item.redo_state || item.is_transport) && remarksFor(item)}
            {userRole && <div className="flex justify-end">{actionsFor(item)}</div>}
          </li>
        ))}
      </ul>
      <div className="hidden md:block">
        <Table>
          <TableHeader>
            <TableRow className="[&>th]:h-9 [&>th]:px-2">
              {withStore && <TableHead className="whitespace-nowrap">Store No.</TableHead>}
              {withStore && <TableHead>Store</TableHead>}
              <TableHead className="w-10 text-center">#</TableHead>
              <TableHead>Media</TableHead>
              {showLinePo && <TableHead className="whitespace-nowrap">Line PO</TableHead>}
              <TableHead className="whitespace-nowrap text-right">Size (in)</TableHead>
              <TableHead className="text-right">Qty</TableHead>
              <TableHead className="whitespace-nowrap text-right">Total Sft</TableHead>
              {hasFinancials && <TableHead className="text-right">Rate (₹)</TableHead>}
              {hasFinancials && <TableHead className="text-right">Amount (₹)</TableHead>}
              {showProduction && <TableHead>Production</TableHead>}
              <TableHead>Remarks / Flags</TableHead>
              {userRole && userRole !== "DESIGNER" && <TableHead className="sticky right-0 bg-card text-right">Actions</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {items?.map((item: OrderItem) => (
              <TableRow key={item.id} className={cn("[&>td]:px-2 [&>td]:py-1.5", isMyLine(item) && "bg-primary/5 shadow-[inset_4px_0_0_var(--primary)]")}>
                {withStore && <TableCell>{storeOf(item) ? <StoreNo store={storeOf(item)!} /> : "—"}</TableCell>}
                {withStore && (
                  <TableCell className="min-w-32 max-w-48">
                    <span className="block truncate font-medium" title={storeOf(item)?.store_name}>{storeOf(item)?.store_name ?? "—"}</span>
                    <span className="block truncate text-xs text-muted-foreground" title={storeOf(item)?.location}><NameText>{storeOf(item)?.location}</NameText></span>
                  </TableCell>
                )}
                <TableCell className="text-center text-muted-foreground">{item.s_no}</TableCell>
                <TableCell className="min-w-36 font-medium"><NameText>{item.media}</NameText></TableCell>
                {showLinePo && <TableCell className="text-xs">{linePoCell(item)}</TableCell>}
                <TableCell className="text-right">{item.is_transport ? "–" : <Size w={item.width_inches} h={item.height_inches} />}</TableCell>
                <TableCell className="whitespace-nowrap text-right">{item.qty}{item.is_transport && " km"}</TableCell>
                <TableCell className="text-right">{item.is_transport ? "–" : (item.total_sft || 0).toFixed(2)}</TableCell>
                {hasFinancials && <TableCell className="text-right">{item.rate}{(item.is_transport || item.per_piece) && <span className="block text-xs text-muted-foreground">{item.is_transport ? "per km" : "per piece"}</span>}{lowRateTag(item)}</TableCell>}
                {hasFinancials && <TableCell className="text-right font-semibold">{amountCell(item)}</TableCell>}
                {showProduction && (
                  <TableCell>
                    <ProductionCell item={item} />
                  </TableCell>
                )}
                <TableCell>
                  {remarksFor(item)}
                </TableCell>
                {userRole && userRole !== "DESIGNER" && (
                  // Stays in sight when a narrow screen scrolls the table sideways.
                  <TableCell className="sticky right-0 bg-card text-right">
                    {actionsFor(item)}
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  );

  /** A store's PO, installation and bill, inside its card. */
  const storeMeta = (store: any) => {
    const invoice = store.invoice_id != null ? invoiceById.get(store.invoice_id) : undefined;
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {showPo && <span>
          PO: {store.po_number || <span className="italic">not set</span>}
          {canEditHeader && (
            <PoDialog
              title={`PO for ${store.store_name}`}
              description="For this store only. Blank clears it."
              current={store.po_number ?? ""}
              onSave={(po) => handleStorePo(store.id, po)}
              isSubmitting={isSubmitting}
              compact
            />
          )}
        </span>}
        <span>
          {store.installed_at
            ? `Installed ${format(new Date(store.installed_at), "MMM d, yyyy")}`
            : "Not yet installed"}
          {store.installed_at && store.installed_auto && (
            <span
              className="ml-1.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-700 dark:text-amber-300"
              title="Marked installed by the system 48 hours after the field job was completed"
            >
              Auto
            </span>
          )}
        </span>
        {invoice && <span>Invoice {invoice.invoice_no}</span>}
        {!store.installed_at && store.install_reject_reason && (
          <span className="rounded bg-orange-500/15 px-1.5 py-0.5 text-orange-800 dark:text-orange-200" title="The CSM sent the installation back">
            Sent back: {store.install_reject_reason}
          </span>
        )}
        {store.no_printing && (
          <span
            className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-sky-700 dark:text-sky-300"
            title="Fitted as it is, with no printing. A field team can be booked before production."
          >
            Direct install
          </span>
        )}
      </div>
    );
  };
  const storeActions = (store: any) => (
    <>
      {canSetPrinting &&
        !store.installed_at &&
        (store.no_printing ||
          !(store.items ?? []).some((i: OrderItem) => (i.assignments?.length ?? 0) > 0)) && (
          <Button
            size="sm"
            variant="ghost"
            className="rounded-lg text-xs"
            disabled={isSubmitting}
            title={
              store.no_printing
                ? "Send this store's lines to printing again"
                : "Its lines are fitted as they are; a field team can be booked before production"
            }
            onClick={() => handleStorePrinting(store.id, store.store_name, !store.no_printing)}
          >
            {store.no_printing ? "Needs printing" : "No printing needed"}
          </Button>
        )}
      {canSendBack &&
        store.invoice_id == null &&
        (store.items ?? []).some((i: OrderItem) => !!i.installed_at || !!store.installed_at) && (
          <Button
            size="sm"
            variant="outline"
            className="rounded-lg border-orange-300 text-orange-700 hover:bg-orange-50 dark:text-orange-300"
            disabled={isSubmitting}
            onClick={() => setSendBack({ storeId: store.id, label: store.store_name })}
          >
            Send back
          </Button>
        )}
    </>
  );

  return (
    <div className="space-y-4">
      {isOperator && myLines.length > 0 && (
        <div className={cn("surface-panel flex flex-wrap items-center justify-between gap-3 p-3 sm:px-4", lateEdge(order.date, mineLeft.length === 0))}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <AssignedAt at={orderAssignedAt(order, currentUserId)} />
            {mineLeft.length > 0 && <AgeBadge date={order.date} />}
          </div>
          {mineLeft.length > 0 ? (
            <Button disabled={isSubmitting} onClick={() => completeMine(mineLeft)}>
              <CheckCircle2 className="mr-1.5 h-4 w-4" aria-hidden />
              {mineLeft.length === 1 ? "Mark My Line Complete" : `Mark My ${mineLeft.length} Lines Complete`}
            </Button>
          ) : (
            <span className="text-sm font-medium text-success">
              {!myLines.some((i) => i.my_todo) ? "Your work on this order is complete" : "Only flagged items are left"}
            </span>
          )}
        </div>
      )}
      {order.cancelled_at && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
          <p>
            <span className="font-semibold text-destructive">Cancelled</span> by {order.canceller?.name ?? "the admin"} on {format(new Date(order.cancelled_at), "dd MMM yyyy, h:mm a")}.{" "}
            <span className="text-muted-foreground">No more work is done on it, and its amount is not counted anywhere.</span>
          </p>
          {order.cancel_reason && (
            <p className="mt-1">
              Reason: <span className="as-typed whitespace-pre-wrap break-words">{order.cancel_reason}</span>
            </p>
          )}
        </div>
      )}
      {order.merged_into_no && (
        <div className="rounded-xl border border-blue-500/30 bg-blue-500/5 p-4 text-sm">
          <span className="font-semibold">Merged into {order.merged_into_no}.</span>{" "}
          <span className="text-muted-foreground">Its stores, lines and work moved there. This number stays closed.</span>
          {order.merged_into_id && userRole && (
            <Link
              to={userRole === "CSM" ? "/employee/orders/$id" : "/admin/orders/$id"}
              params={{ id: String(order.merged_into_id) }}
              className="ml-2 font-medium text-primary underline-offset-2 hover:underline"
            >
              Open {order.merged_into_no}
            </Link>
          )}
        </div>
      )}
      <motion.section
        initial={false}
        animate={{ opacity: 1, y: 0 }}
        className="surface-panel p-3 sm:p-4"
      >
        {/* Wraps on a narrow phone: the notes button and the stage badge drop under the title
            rather than squeezing it onto two lines beside them. */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b pb-2.5">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">Order Details</h2>
          <div className="flex flex-wrap items-center gap-2">
            <OrderNotesButton orderId={order.id} orderNo={order.order_no} count={order.notes_count} size="sm" />
            <WarrantyOpenTag order={order} />
            <BillTags of={order} />
            <OrderStageBadge order={order} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm lg:grid-cols-4 [&>div]:min-w-0 [&>div]:break-words">
          <div>
            <div className="text-xs text-muted-foreground uppercase">Order No</div>
            <div className="font-semibold">{order.order_no}<BranchTag of={order} /></div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground uppercase">Client</div>
            <div className="font-semibold"><ClientName name={order.client_name} person={order.cash_name} /></div>
          </div>
          {order.cash_contact && (
            <div>
              <div className="text-xs text-muted-foreground uppercase">Cash customer</div>
              <CashContactLine contact={order.cash_contact} className="font-semibold" />
            </div>
          )}
          <div>
            <div className="text-xs text-muted-foreground uppercase">
              {stores.length > 1 ? "Stores" : "Store & Location"}
            </div>
            <div className="font-semibold">
              {stores.length > 1
                ? `${stores.length} stores`
                : stores.length === 1
                  ? `${stores[0].store_name} (${stores[0].location})`
                  : "—"}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground uppercase">Date</div>
            <div className="font-semibold">{format(new Date(order.date || order.created_at), "MMM d, yyyy")}</div>
          </div>
          {showPo && <div>
            <div className="text-xs text-muted-foreground uppercase">Job PO Number</div>
            <div className="flex items-center gap-2">
              <span className="font-semibold">{order.po_number || <span className="text-muted-foreground font-normal">Not set</span>}</span>
              {canEditHeader && (
                <PoDialog
                  title="Job PO Number"
                  description="For the whole order. Blank clears it."
                  current={order.po_number ?? ""}
                  onSave={handleJobPo}
                  isSubmitting={isSubmitting}
                />
              )}
            </div>
          </div>}
          {(order.creator || order.creator_name) && (
            <div>
              <div className="text-xs text-muted-foreground uppercase">CSM</div>
              <div className="font-semibold">
                {order.creator?.name ?? order.creator_name}
                <CsmCodeSuffix id={order.created_by} />
              </div>
            </div>
          )}
          {(order.design_path || userRole === "DESIGNER" || isAdmin) && userRole !== "ACCOUNTS" && (
            <div className="col-span-2 lg:col-span-4">
              <div className="mb-1 text-xs text-muted-foreground uppercase">Design files</div>
              {userRole === "DESIGNER" || isAdmin ? <DesignPathEditor order={order} /> : <DesignPath path={order.design_path} />}
            </div>
          )}
          {order.order_remark && (
            <div className="col-span-2 lg:col-span-4">
              <div className="text-xs text-muted-foreground uppercase">Order Remark</div>
              <div className="mt-1 whitespace-pre-wrap text-sm">{order.order_remark}</div>
            </div>
          )}
          {order.remarks && (
            <div>
              <div className="text-xs text-muted-foreground uppercase">Remarks</div>
              <div className="font-semibold">{remarkLabel(order.remarks)}</div>
            </div>
          )}
          {order.remarks_other_text && !order.cancelled_at && (
            <div className="col-span-2 lg:col-span-4">
              <div className="text-xs text-muted-foreground uppercase">Custom Remarks</div>
              <div className="font-semibold text-muted-foreground mt-1 whitespace-pre-wrap">{order.remarks_other_text}</div>
            </div>
          )}
        </div>
      </motion.section>

      {/* Near the top, so a bill is found without looking for it (owner, 2026-12-25). */}
      {/* Bills and their files: the CSM, Accounts, the Admin and the Operations Head only (owner, 2026-12-27). */}
      {hasFinancials && (userRole === "CSM" || userRole === "ACCOUNTS" || seesAsAdmin(userRole)) && <OrderBills order={order} />}

      <motion.section
        initial={false}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.05 }}
        className="surface-panel p-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 sm:px-4">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">{grouped && !simple ? "Stores" : "Line Items"}</h2>
          {showProduction && (
            <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ${allProduced ? "bg-success/15 text-success" : "bg-info/15 text-info"}`}>
              {allProduced ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Factory className="h-3.5 w-3.5" />}
              {allProduced ? "Production complete" : `In production — ${producedItems} of ${assignedItems.length} items done`}
            </span>
          )}
        </div>

        {simple ? (
          <SimpleOrder
            items={order.items ?? []}
            storeOf={storeOf}
            toggle={<OrderViewToggle value={view} onChange={setView} />}
            table={(rows) => itemsTable(rows, stores.length > 0)}
          />
        ) : grouped ? (
          <StoreCards
            viewToggle={<OrderViewToggle value={view} onChange={setView} />}
            stores={stores}
            canInstall={canInstall}
            canInstallUnmade={canInstallUnmade}
            busy={isSubmitting}
            showMoney={hasFinancials}
            onInstall={handleInstallStores}
            meta={storeMeta}
            actions={storeActions}
            items={(store) => itemsTable(store.items ?? [])}
          />
        ) : (
          <>
            <div className="flex px-3 pb-2 sm:px-4"><OrderViewToggle value={view} onChange={setView} /></div>
            {itemsTable(order.items ?? [])}
          </>
        )}

        {hasFinancials && (
          <OrderAdjustmentsPanel order={order} userRole={userRole} isCreator={isCreator} />
        )}

        {hasFinancials && order.total_amount !== undefined && (
          <div className="bg-muted/30 px-4 py-3 flex flex-wrap justify-end gap-x-8 gap-y-3">
            {order.loss_amount ? (
              <div className="text-right">
                <div className="text-xs text-muted-foreground uppercase tracking-wider mb-1">Loss (written off)</div>
                <div className="text-xl font-semibold text-amber-600 dark:text-amber-500">{inr(order.loss_amount)}</div>
              </div>
            ) : null}
            {order.adjustment_amount ? (
              <div className="text-right">
                <div className="text-xs text-muted-foreground uppercase tracking-wider mb-1">Amount changes</div>
                <div className="text-xl font-semibold">
                  {order.adjustment_amount > 0 ? "+" : "−"}{inr(Math.abs(order.adjustment_amount))}
                </div>
              </div>
            ) : null}
            <div className="text-right">
              <div className="text-xs text-muted-foreground uppercase tracking-wider mb-1">
                {order.loss_amount || order.adjustment_amount ? "Billable Total" : "Total Order Value"}
              </div>
              <div className="text-2xl font-bold text-primary">{inr(order.total_amount)}</div>
            </div>
          </div>
        )}
      </motion.section>

      <AlertDialog open={!!unmade} onOpenChange={(o) => { if (!o) unmade?.run(false); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Still in production. Mark installed?</AlertDialogTitle>
            <AlertDialogDescription>
              {unmade?.what} is not finished by the operator yet. Marking it installed closes that work as finished, and the order's history records it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => unmade?.run(true)}>Mark installed</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <SendBackDialog
        target={sendBack?.label ?? null}
        isSubmitting={isSubmitting}
        onClose={() => setSendBack(null)}
        onSend={handleSendBack}
      />

      {(userRole === "CSM" || isAdmin) && <OrderBillAsk order={order} />}
      {hasFinancials && <OrderBillingPanel order={order} userRole={userRole} />}

      {reprintId != null && (
        <Dialog open onOpenChange={(open) => { if (!open) setReprintId(null); }}>
          <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto" aria-describedby={undefined}>
            <DialogHeader><DialogTitle>Reprint · {order.order_no}</DialogTitle></DialogHeader>
            <ReprintForm order={order} initialId={reprintId} onDone={() => setReprintId(null)} />
          </DialogContent>
        </Dialog>
      )}
      {related}

      {/* Not for the Production Manager: requests carry rates and amounts (D2). */}
      {(userRole === "ADMIN" || userRole === "CSM") && (
        <ChangeRequestsPanel orderId={order.id} currentUserId={currentUserId} />
      )}

      {actions && (
        <motion.section
          initial={false}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
          className="surface-panel p-3 sm:p-4"
        >
          {actions}
        </motion.section>
      )}
    </div>
  );
}

/** Why the installation is sent back: the Production Manager reads this. */
function SendBackDialog({
  target, isSubmitting, onClose, onSend,
}: {
  target: string | null;
  isSubmitting: boolean;
  onClose: () => void;
  onSend: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  return (
    <Dialog open={!!target} onOpenChange={(o) => { if (!o) { onClose(); setReason(""); } }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send back: {target}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4 pt-2"
          onSubmit={(e) => { e.preventDefault(); if (reason.trim()) onSend(reason.trim()); }}
        >
          <p className="text-xs text-muted-foreground">
            It stops being installed and cannot be billed until it is marked installed again. The Production Manager is told.
          </p>
          <div className="space-y-2">
            <Label htmlFor="send-back-reason">What is wrong?</Label>
            <Textarea id="send-back-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="e.g. Flex not fixed at the second board" autoFocus />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={isSubmitting || !reason.trim()}>Send back</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * One-field PO editor. A PO usually turns up after the invoice, and reopening the whole
 * order form to type it in is what made people skip it.
 */
function PoDialog({
  title, description, current, onSave, isSubmitting, compact,
}: {
  title: string;
  description: string;
  current: string;
  onSave: (po: string) => void;
  isSubmitting: boolean;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(current);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(value);
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (o) setValue(current); }}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size={compact ? "sm" : "icon"}
          className={compact ? "ml-1 h-5 px-1.5 text-[10px]" : "h-6 w-6"}
          title={current ? "Edit PO number" : "Add PO number"}
        >
          {compact ? (current ? "Edit" : "Add") : <Pencil className="h-3 w-3" />}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4 pt-2">
          <p className="text-xs text-muted-foreground">{description}</p>
          <div className="space-y-2">
            <Label>PO Number</Label>
            <Input aria-label="PO Number" value={value} onChange={(e) => setValue(e.target.value)} placeholder="e.g. 450001234512345" autoFocus />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={isSubmitting}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const StoreNo = ({ store }: { store: OrderStore }) => (
  <span className="whitespace-nowrap rounded-md bg-primary/10 px-1.5 py-0.5 font-mono text-xs font-semibold text-primary">{storeNo(store)}</span>
);

function ProductionCell({ item }: { item: OrderItem }) {
  const assignments = item.assignments ?? [];
  if (assignments.length === 0) {
    if (item.parts?.length) return <MachineParts parts={item.parts} />;
    return <span className="text-xs text-muted-foreground">{item.machine && !item.returned_at ? `Queued on ${item.machine.name}` : "—"}</span>;
  }
  return (
    <div className="space-y-1">
      {item.production_completed ? (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
          <CheckCircle2 className="h-3.5 w-3.5" /> Produced
        </span>
      ) : (
        <span className="text-xs text-muted-foreground">
          {assignments.filter((a) => a.completed).length} of {assignments.length} operators done
        </span>
      )}
      <MachineParts parts={item.parts} />
      <div className="flex flex-wrap gap-1">
        {assignments.map((a) => (
          <span
            key={a.id}
            className={`rounded px-1.5 py-0.5 text-[10px] ${a.completed ? "bg-success/15 text-success" : "bg-muted text-muted-foreground"}`}
            title={a.completed ? "Completed" : "In progress"}
          >
            {a.user?.name ?? `#${a.user_id}`}{a.completed ? " ✓" : ""}
          </span>
        ))}
      </div>
    </div>
  );
}

function FlagDialog({ item, onSave, isSubmitting }: { item: OrderItem, onSave: (f: boolean, r?: string) => void, isSubmitting: boolean }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(item.flag_reason || "");

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) return toast.error("Reason is required");
    onSave(true, reason);
    setOpen(false);
  };

  const handleRemove = () => {
    onSave(false);
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={item.is_flagged ? "destructive" : "outline"} size="icon" className="h-7 w-7" title={item.is_flagged ? "Update Flag" : "Flag Item"}>
          <Flag className="h-3.5 w-3.5" />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{item.is_flagged ? "Update Flag" : "Flag Line Item"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4 pt-2">
          <div className="space-y-2">
            <Label>Reason for flagging *</Label>
            <Input aria-label="Reason for flagging *" value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Dimensions incorrect" />
          </div>
          <DialogFooter className="flex justify-between items-center sm:justify-between">
            {item.is_flagged ? (
              <Button type="button" variant="ghost" className="text-destructive hover:text-destructive hover:bg-destructive/10" onClick={handleRemove} disabled={isSubmitting}>Remove Flag</Button>
            ) : <div />}
            <Button type="submit" disabled={isSubmitting}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Admin: set, confirm or clear a line remark. A CSM's proposal (loss or Extra / Less request)
 * is approved by saving it, changed by picking another, or rejected with a note. Revised is
 * not offered here: it comes from editing the line's size, qty or rate.
 */
function RemarkDialog({ item, closed, onSave, isSubmitting }: { item: OrderItem, /** A closed order takes warranty work only. */ closed: boolean, onSave: (p: ItemRemarkPayload) => void, isSubmitting: boolean }) {
  const queryClient = useQueryClient();
  const [sending, setSending] = useState(false);
  const [open, setOpen] = useState(false);
  const [remark, setRemark] = useState<string>(item.remarks || "none");
  const [reason, setReason] = useState(item.remarks_other_text || "");
  const [figure, setFigure] = useState(item.adjustment_amount != null ? String(item.adjustment_amount) : "");
  const [mode, setMode] = useState<"discount" | "newAmount">("discount");
  const [note, setNote] = useState("");

  const isProposed = !!item.remarks && !item.remarks_confirmed;
  /** A line made again is its own request: approving bills it (or keeps warranty work free), rejecting drops it. */
  const redo = item.redo_state === "PENDING" ? item.redo_kind : null;
  const redoRemark: RemarkType = redo === "WARRANTY" ? "UnderWarranty" : "Reprint";
  const base = Number(item.amount) || 0;
  const reset = () => {
    setRemark(item.remarks || "none");
    setReason(item.remarks_other_text || "");
    setFigure(item.adjustment_amount != null ? String(item.adjustment_amount) : "");
    setMode("discount");
    setNote("");
  };

  const decideRedo = (yes: boolean) => {
    onSave({ remarks: yes ? redoRemark : null, remarks_other_text: yes ? item.redo_reason || null : null, decision_note: note.trim() || null });
    setOpen(false);
  };
  /** Back to the CSM to correct and ask again (owner, 2027-01-01). */
  const sendBack = async () => {
    if (note.trim().length < 3) return toast.error("Write in the note what to correct.");
    setSending(true);
    try {
      await sendBackOrderAsk("line_remark", item.id!, note.trim());
      toast.success("Sent back. They can correct it and send it again.");
      setOpen(false);
      for (const key of ["change-requests", "order", "orders", "approvals", "admin-waiting"]) void queryClient.invalidateQueries({ queryKey: [key] });
    } catch (e) {
      toast.error("Not sent back", { description: friendlyError(e) });
    } finally {
      setSending(false);
    }
  };
  const save = (choice: string | null) => {
    const urgent = choice === "UrgentReprint";
    const r = urgent ? "Reprint" : choice;
    const payload: ItemRemarkPayload = { remarks: r, decision_note: note.trim() || null, ...(urgent && { urgent }) };
    if (r && remarkNeedsReason(r) && !reason.trim()) return toast.error("A reason is required.");
    if (r) payload.remarks_other_text = reason.trim() || null;
    if (isAmountRemark(r)) {
      const amount = figureOf(r as "ExtraAmount" | "LessAmount", base, figure, mode);
      if (!(amount > 0)) return toast.error("Enter the amount.");
      if (r === "LessAmount" && amount > base) return toast.error("A Less Amount cannot be more than the line.");
      payload.adjustment_amount = Number(amount.toFixed(2));
    }
    onSave(payload);
    setOpen(false);
  };

  const picked = remark === "none" ? null : remark;
  /** These make a new line at once, approved in the same step. */
  const makesLine = (picked === "Reprint" || picked === "UrgentReprint" || picked === "UnderWarranty") && picked !== item.remarks;
  const options: { value: string; label: string }[] = [
    ...LOSS_REMARK_TYPES.filter((r) => !closed || r.value === "UnderWarranty").flatMap((r) => (r.value === "Reprint" && !isProposed ? [r, { value: "UrgentReprint", label: "Urgent Reprint" }] : [r])),
    // Extra / Less belong to the whole order; kept here only for a line that already has one.
    ...(isAmountRemark(item.remarks) ? [{ value: item.remarks as RemarkType, label: remarkLabel(item.remarks as RemarkType) }] : []),
    // Kept visible only when the line is already Revised.
    ...(item.remarks === "Revised" ? [{ value: "Revised" as RemarkType, label: "Revised" }] : []),
  ];

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (o) reset(); }}>
      <DialogTrigger asChild>
        <Button
          variant={isProposed || redo ? "default" : item.remarks ? "secondary" : "outline"}
          size="icon"
          className="h-7 w-7"
          title={isProposed || redo ? "Review the CSM's request" : item.remarks ? "Update remark" : "Add remark"}
        >
          <MessageSquare className="h-3.5 w-3.5" />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isProposed || redo ? "Review request" : closed ? "Warranty work" : "Line remark"}</DialogTitle>
        </DialogHeader>
        {redo ? (
          <form className="space-y-4 pt-2" onSubmit={(e) => { e.preventDefault(); decideRedo(true); }}>
            <div className="rounded-md bg-blue-500/10 p-3 text-xs text-blue-700 dark:text-blue-300">
              The CSM asked for <strong>{redo === "WARRANTY" ? "Under Warranty" : redo === "URGENT_REPRINT" ? "Urgent Reprint" : "Reprint"}</strong>
              {item.redo_reason && <> because: <strong className="whitespace-pre-wrap">{item.redo_reason}</strong></>}.{" "}
              {redo === "WARRANTY" ? "Approved, this line is made and fitted free." : `Approval bills ${item.media} at ${inr(base)} and records the original as a loss. A change to a closed order’s total reopens it for Accounts.`}{" "}
              Rejected, it is removed, or kept as wasted if printing has begun.
            </div>
            <div className="space-y-2">
              <Label htmlFor={`redo-${item.id}-note`}>Note to the CSM (needed to send back)</Label>
              <Input id={`redo-${item.id}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Sent with your decision" />
            </div>
            <DialogFooter className="flex-col gap-2 sm:flex-row sm:justify-between">
              <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={isSubmitting || sending} onClick={() => decideRedo(false)}>
                Reject
              </Button>
              <SendBackButton className="sm:ml-auto" disabled={isSubmitting || sending} onClick={() => void sendBack()} />
              <Button type="submit" disabled={isSubmitting || sending}>Approve</Button>
            </DialogFooter>
          </form>
        ) : (
        <form onSubmit={(e) => { e.preventDefault(); save(picked); }} className="space-y-4 pt-2">
          {isProposed && (
            <div className="rounded-md bg-blue-500/10 p-3 text-xs text-blue-700 dark:text-blue-300">
              The CSM asked for <strong>{remarkLabel(item.remarks)}</strong>
              {isAmountRemark(item.remarks) && <> of <strong>{inr(Number(item.adjustment_amount) || 0)}</strong></>}
              {item.remarks_other_text && <> because: <strong className="whitespace-pre-wrap">{item.remarks_other_text}</strong></>}.
              Approve it as it is, change it, or reject it. The line is billed at {inr(base)} until you decide.
            </div>
          )}
          <div className="space-y-2">
            <Label>Remark</Label>
            <Select value={remark} onValueChange={setRemark}>
              <SelectTrigger aria-label="Remark"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none" className="text-muted-foreground italic">{NORMAL_REMARK_LABEL}</SelectItem>
                {options.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {makesLine
                ? picked === "UnderWarranty"
                  ? "A new line is made and fitted free. This line stays as it is."
                  : `A new line is printed${picked === "UrgentReprint" ? " first" : ""} and billed. This line becomes the loss, so the order value stays the same.`
                : isLossRemark(picked)
                ? "Not billed: the whole line is written off."
                : isAmountRemark(picked)
                  ? "Billed with the figure below."
                  : picked === "Revised"
                    ? "Edit the line on the order to change its size, qty or rate."
                    : `Billed at ${inr(base)}.`}
            </p>
          </div>
          {isAmountRemark(picked) && (
            <AdjustmentFigure
              type={picked as "ExtraAmount" | "LessAmount"}
              base={base}
              value={figure}
              onChange={setFigure}
              mode={mode}
              onModeChange={setMode}
              idPrefix={`remark-${item.id}`}
            />
          )}
          {picked && (
            <div className="space-y-2">
              <Label htmlFor={`remark-${item.id}-reason`}>{remarkNeedsReason(picked) ? "Reason *" : "Reason"}</Label>
              <Textarea id={`remark-${item.id}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why" />
            </div>
          )}
          {isProposed && (
            <div className="space-y-2">
              <Label htmlFor={`remark-${item.id}-note`}>Note to the CSM (needed to send back)</Label>
              <Input id={`remark-${item.id}-note`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Sent with your decision" />
            </div>
          )}
          <DialogFooter className="flex-col gap-2 sm:flex-row sm:justify-between">
            {isProposed ? (
              <Button
                type="button"
                variant="ghost"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                disabled={isSubmitting || sending}
                onClick={() => save(null)}
              >
                Reject
              </Button>
            ) : <div />}
            {isProposed && <SendBackButton className="sm:ml-auto" disabled={isSubmitting || sending} onClick={() => void sendBack()} />}
            <Button type="submit" disabled={isSubmitting || sending}>
              {isProposed ? (picked === item.remarks ? "Approve" : picked ? "Save changed" : "Reject") : "Save"}
            </Button>
          </DialogFooter>
        </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
