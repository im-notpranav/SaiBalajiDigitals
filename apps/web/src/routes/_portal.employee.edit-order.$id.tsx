import { uploadSubmitted } from "@/components/uploads/useSheetFix";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PageHeader } from "@/components/layout/PageHeader";
import { fetchOrder, updateOrder, updateOrderDetails, updateStore, updateLinePos, changedLinePos, addStore } from "@/api/orders";
import { OrderForm } from "@/components/orders/OrderForm";
import { toastMissingNames } from "@/api/nameRequests";
import type { CreateOrderInput } from "@sb-oms/shared-types";
import { useAuth } from "@/lib/auth-store";
import { Loader2, Plus } from "lucide-react";
import { RequestChangeButton } from "@/components/orders/RequestChange";
import { friendlyError } from "@/lib/friendly-error";
import { personPatch } from "@/lib/cash-customer";
import { createChangeRequest, type LineEditPayload } from "@/api/changeRequests";
import { refreshSentBack, useSentBack, type Again } from "@/api/sentBack";
import { SentBackNote } from "@/components/approvals/SentBackNote";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/**
 * What a CSM's edit asks the admin for: client, store names and locations, and changed or
 * removed saved lines. New lines and new stores are not in it: they save at once.
 */
function essentialChanges(order: any, payload: CreateOrderInput, includeLines: boolean): LineEditPayload {
  const out: LineEditPayload = {};
  if (payload.client_name !== order.client_name) out.client_name = payload.client_name;
  const prevStores = new Map<number, any>((order.stores ?? []).map((s: any) => [s.id, s]));
  const prevItems = new Map<number, any>((order.items ?? []).map((i: any) => [i.id, i]));
  const stores: NonNullable<LineEditPayload["stores"]> = [];
  const items: NonNullable<LineEditPayload["items"]> = [];
  const kept = new Set<number>();
  const plain = (it: any) => ({ media: it.media, width_inches: it.width_inches, height_inches: it.height_inches, qty: it.qty, rate: it.rate });
  for (const s of payload.stores ?? []) {
    if (!s.id) continue;
    const prev = prevStores.get(s.id);
    if (prev && (s.store_name !== prev.store_name || s.location !== prev.location)) {
      stores.push({ id: s.id, store_name: s.store_name, location: s.location });
    }
    for (const it of s.items) {
      if (it.id) kept.add(it.id);
      if (!includeLines) continue;
      if (!it.id) continue;
      const was = prevItems.get(it.id);
      const changed =
        !!was &&
        (was.media !== it.media ||
        Number(was.width_inches) !== it.width_inches ||
        Number(was.height_inches) !== it.height_inches ||
        Number(was.qty) !== it.qty ||
        Number(was.rate) !== it.rate);
      if (changed) items.push({ id: it.id, ...plain(it) });
    }
  }
  if (stores.length) out.stores = stores;
  if (stores.length && payload.transport) out.transport = payload.transport;
  if (items.length) out.items = items;
  if (includeLines) {
    const removed = [...prevItems.keys()].filter((itemId) => !kept.has(itemId));
    if (removed.length) out.remove_item_ids = removed;
  }
  return out;
}

/** New lines on saved stores, and whole new stores: these save straight away. */
function freshLines(payload: CreateOrderInput) {
  const plain = (it: any) => ({
    media: it.media, po_number: it.po_number, width_inches: it.width_inches, height_inches: it.height_inches, qty: it.qty, rate: it.rate,
    // A recce line item is proposed as a Recce order by itself.
    ...(it.remarks === "Recce" && { remarks: it.remarks, remarks_other_text: it.remarks_other_text }),
    ...(it.is_transport && { is_transport: true, transport_km: it.transport_km }),
  });
  const onSaved = (payload.stores ?? []).flatMap((s) => (s.id ? s.items.filter((it) => !it.id).map((it) => ({ ...plain(it), store_id: s.id! })) : []));
  const newStores = (payload.stores ?? [])
    .filter((s) => !s.id)
    .map((s) => ({ store_name: s.store_name, location: s.location, po_number: s.po_number || null, no_printing: s.no_printing, items: s.items.map(plain) }));
  return {
    onSaved,
    newStores,
    count: onSaved.length + newStores.reduce((n, s) => n + s.items.length, 0),
    /** Line items whose typed rate should also go on the client's rate card. */
    rate_card_updates: payload.rate_card_updates ?? [],
    transport: payload.transport ?? null,
  };
}
type Fresh = ReturnType<typeof freshLines>;
type LinePos = ReturnType<typeof changedLinePos>;

function summarise(p: LineEditPayload | null): string {
  if (!p) return "";
  const parts: string[] = [];
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (p.client_name) parts.push("client");
  if (p.stores?.length) parts.push(plural(p.stores.length, "store rename"));
  if (p.new_stores?.length) parts.push(plural(p.new_stores.length, "new store"));
  const changed = p.items?.filter((i) => i.id).length ?? 0;
  const added = (p.items?.length ?? 0) - changed;
  if (changed) parts.push(plural(changed, "changed line"));
  if (added) parts.push(plural(added, "new line"));
  if (p.remove_item_ids?.length) parts.push(plural(p.remove_item_ids.length, "removed line"));
  return parts.length ? `Changes: ${parts.join(", ")}.` : "";
}

/** The saved order with the changes that were asked for on it, as the form then showed it. */
function withAsked(order: any, p: LineEditPayload | null) {
  if (!p) return order;
  const gone = new Set(p.remove_item_ids);
  const lines = new Map((p.items ?? []).filter((i) => i.id).map((i) => [i.id!, i]));
  const stores = new Map((p.stores ?? []).map((s) => [s.id, s]));
  const asked = (items: any[] = []) =>
    items.filter((i) => !gone.has(i.id)).map((i) => {
      const a = lines.get(i.id);
      // Its kilometres stand in the quantity.
      return a ? { ...i, ...a, ...(i.is_transport && { transport_km: a.qty }) } : i;
    });
  return { ...order, client_name: p.client_name ?? order.client_name, transport: p.transport, items: asked(order.items), stores: order.stores?.map((s: any) => ({ ...s, ...stores.get(s.id), items: asked(s.items) })) };
}

export const Route = createFileRoute("/_portal/employee/edit-order/$id")({
  head: () => ({ meta: [{ title: "Edit Order — SBD BMS" }] }),
  // ?addLine=1 comes from an "Add Line Item" shortcut: open with a blank line ready.
  validateSearch: (search: Record<string, unknown>): { addLine?: boolean; return?: number } => ({
    ...(search.addLine === true || search.addLine === 1 || search.addLine === "1" || search.addLine === "true" ? { addLine: true } : {}),
    // ?return=12: a change sent back, opened here to correct and send again (owner, 2027-01-01).
    ...(Number(search.return) > 0 ? { return: Number(search.return) } : {}),
  }),
  component: EditOrderEmployee,
});

/** Header fields and line items both stay open until the order is closed (owner, 2026-12-30). */
const HEADER_EDITABLE = ["Active", "Installed", "BillingCompleted", "Pending"];
const LINE_ITEMS_EDITABLE = HEADER_EDITABLE;

function EditOrderEmployee() {
  const { id } = Route.useParams();
  const { addLine, return: returnId } = Route.useSearch();
  const sentBack = useSentBack(!!returnId);
  const found = sentBack.data?.returns.find((r) => r.id === returnId);
  const back = found?.source === "change" && found.ask?.order_id === Number(id) ? (found as Again<"change">) : undefined;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [saving, setSaving] = useState(false);
  const [pendingRequest, setPendingRequest] = useState<{
    ask: LineEditPayload;
    headerPatch: Record<string, unknown>;
    storePos: { id: number; po: string | null }[];
    linePos: LinePos;
    fresh: Fresh;
  } | null>(null);
  const [addLineSignal, setAddLineSignal] = useState(0);
  const [reason, setReason] = useState("");

  const { data: orderData, isLoading, error } = useQuery({
    queryKey: ["order", id],
    queryFn: () => fetchOrder(Number(id)),
  });

  const order = orderData?.order;
  const draft = useMemo(() => (order && back ? withAsked(order, back.ask.kind === "LINE_EDIT" ? back.ask.payload : null) : undefined), [order, back]);
  const isAdmin = user?.role === "ADMIN";
  const isCreator = order?.created_by === user?.id;
  // Line items stay creator-restricted; header fields do not, so a colleague can enter a
  // PO while the CSM who raised the order is away.
  const lineItemsLocked = !order || !LINE_ITEMS_EDITABLE.includes(order.status) || (!isAdmin && !isCreator);
  // A saved order's essentials change only with the admin's approval.
  const requestMode = !!order && !isAdmin && (order.items?.length ?? 0) > 0;

  const done = (message: string, description: string) => {
    queryClient.invalidateQueries({ queryKey: ["orders"] });
    queryClient.invalidateQueries({ queryKey: ["order", id] });
    queryClient.invalidateQueries({ queryKey: ["change-requests"] });
    uploadSubmitted("ORDER_FORM");
    toast.success(message, { description });
    navigate({ to: "/employee/orders/$id", params: { id } });
  };

  /**
   * Saves what needs no approval: PO numbers, the order remark, new lines and new stores.
   * Saved lines go to updateOrder exactly as they are, so only the new ones are added.
   */
  const saveDirect = async (headerPatch: Record<string, unknown>, storePos: { id: number; po: string | null }[], linePos: LinePos, fresh: Fresh) => {
    if (!order) return;
    const orderId = Number(id);
    if (Object.keys(headerPatch).length > 0) await updateOrderDetails(orderId, headerPatch);
    for (const p of storePos) await updateStore(orderId, p.id, { po_number: p.po });
    if (linePos.length > 0) await updateLinePos(orderId, linePos);
    const added: any[] = [...fresh.onSaved];
    for (const s of fresh.newStores) {
      const created = await addStore(orderId, { store_name: s.store_name, location: s.location, po_number: s.po_number, no_printing: s.no_printing, transport: fresh.transport });
      added.push(...s.items.map((it) => ({ ...it, store_id: created.id })));
    }
    if (added.length > 0) {
      const saved = (order.items ?? []).map((i: any) => ({
        id: i.id,
        media: i.media,
        width_inches: Number(i.width_inches),
        height_inches: Number(i.height_inches),
        qty: Number(i.qty),
        rate: Number(i.rate),
        remarks: i.remarks ?? null,
        remarks_other_text: i.remarks_other_text ?? null,
        adjustment_amount: i.adjustment_amount == null ? null : Number(i.adjustment_amount),
      }));
      await updateOrder(orderId, { items: [...saved, ...added], rate_card_updates: fresh.rate_card_updates } as unknown as CreateOrderInput);
    }
  };

  /** Request mode: new lines, PO numbers and the order remark save now; edits to saved lines wait for approval. */
  const submitRequest = async (payload: CreateOrderInput) => {
    if (!order) return;
    const headerPatch: Record<string, unknown> = {};
    if ((payload.po_number || "") !== (order.po_number || "")) headerPatch.po_number = payload.po_number || null;
    if ((payload.order_remark || "") !== (order.order_remark || "")) headerPatch.order_remark = payload.order_remark || null;
    Object.assign(headerPatch, personPatch(order, payload));
    const prevStores = new Map((order.stores ?? []).map((s) => [s.id, s]));
    const storePos = (payload.stores ?? [])
      .filter((s) => s.id && prevStores.get(s.id) && (s.po_number || "") !== (prevStores.get(s.id)!.po_number || ""))
      .map((s) => ({ id: s.id!, po: s.po_number || null }));
    const linePos = changedLinePos(order, payload);
    const fresh: Fresh = lineItemsLocked ? { onSaved: [], newStores: [], count: 0, rate_card_updates: [], transport: null } : freshLines(payload);
    const ask = essentialChanges(order, payload, !lineItemsLocked);
    if (Object.keys(ask).length > 0) {
      setReason(back?.ask.reason ?? "");
      setPendingRequest({ ask, headerPatch, storePos, linePos, fresh });
      return;
    }
    if (Object.keys(headerPatch).length === 0 && storePos.length === 0 && linePos.length === 0 && fresh.count === 0) return void toast.info("Nothing changed.");
    setSaving(true);
    try {
      await saveDirect(headerPatch, storePos, linePos, fresh);
      done(
        `Order ${order.order_no} updated`,
        fresh.count ? `${fresh.count} new line${fresh.count === 1 ? "" : "s"} added.` : "Your changes are saved.",
      );
    } catch (err: any) {
      if (toastMissingNames(err, { isAdmin })) return;
      toast.error("Failed to update order", { description: friendlyError(err) });
    } finally {
      setSaving(false);
    }
  };

  const sendRequest = async () => {
    if (!order || !pendingRequest) return;
    if (reason.trim().length < 3) return void toast.error("Give a reason for the change.");
    setSaving(true);
    try {
      // The request first: if it is refused, nothing else has been saved yet.
      await createChangeRequest(Number(id), { kind: "LINE_EDIT", reason: reason.trim(), payload: pendingRequest.ask, return_id: back?.id });
      if (back) refreshSentBack(queryClient);
      const { headerPatch, storePos, linePos, fresh } = pendingRequest;
      setPendingRequest(null);
      try {
        await saveDirect(headerPatch, storePos, linePos, fresh);
      } catch (err: any) {
        toast.error("The request was sent, but the new lines or PO did not save", { description: friendlyError(err) });
        queryClient.invalidateQueries({ queryKey: ["order", id] });
        return;
      }
      done(
        "Sent for approval",
        fresh.count
          ? `${fresh.count} new line${fresh.count === 1 ? "" : "s"} saved. The rest applies once the admin approves.`
          : "The admin approves the change before it applies.",
      );
    } catch (err: any) {
      if (toastMissingNames(err, { isAdmin })) return;
      toast.error("Not sent", { description: friendlyError(err) });
    } finally {
      setSaving(false);
    }
  };

  const submit = async (payload: CreateOrderInput) => {
    if (!order) return;
    if (requestMode) return submitRequest(payload);
    setSaving(true);
    try {
      const orderId = Number(id);

      // 1. Order header — client name and the job PO.
      const headerPatch: Record<string, unknown> = {};
      if (payload.client_name !== order.client_name) headerPatch.client_name = payload.client_name;
      if ((payload.po_number || "") !== (order.po_number || "")) headerPatch.po_number = payload.po_number || null;
      if ((payload.order_remark || "") !== (order.order_remark || "")) headerPatch.order_remark = payload.order_remark || null;
      Object.assign(headerPatch, personPatch(order, payload));
      if (Object.keys(headerPatch).length > 0) await updateOrderDetails(orderId, headerPatch);

      // 2. Existing stores — name, location, store PO.
      const existingById = new Map((order.stores ?? []).map((s) => [s.id, s]));
      for (const s of payload.stores ?? []) {
        if (!s.id) continue;
        const prev = existingById.get(s.id);
        if (!prev) continue;
        const patch: Record<string, unknown> = {};
        if (s.store_name !== prev.store_name) patch.store_name = s.store_name;
        if (s.location !== prev.location) patch.location = s.location;
        if ((s.po_number || "") !== (prev.po_number || "")) patch.po_number = s.po_number || null;
        if (Object.keys(patch).length > 0) await updateStore(orderId, s.id, { ...patch, transport: payload.transport });
      }

      const linePos = changedLinePos(order, payload);
      if (linePos.length > 0) await updateLinePos(orderId, linePos);

      // 3. Newly added stores, and the items that belong to them.
      const storeIdFor = new Map<number, number>();
      for (const [idx, s] of (payload.stores ?? []).entries()) {
        if (s.id) { storeIdFor.set(idx, s.id); continue; }
        if (lineItemsLocked) continue; // a new store means new items
        const created = await addStore(orderId, {
          store_name: s.store_name, location: s.location, po_number: s.po_number || null, no_printing: s.no_printing, transport: payload.transport,
        });
        storeIdFor.set(idx, created.id);
      }

      // 4. Line items, each tagged with the store it belongs to.
      if (!lineItemsLocked) {
        const items = (payload.stores ?? []).flatMap((s, idx) =>
          s.items.map((it) => ({ ...it, store_id: storeIdFor.get(idx) }))
        );
        if (items.length > 0) await updateOrder(orderId, { items, rate_card_updates: payload.rate_card_updates } as unknown as CreateOrderInput);
      }

      queryClient.invalidateQueries({ queryKey: ["orders"] });
      queryClient.invalidateQueries({ queryKey: ["order", id] });
      uploadSubmitted("ORDER_FORM");
      toast.success(`Order ${order.order_no} updated`, { description: "Changes saved successfully." });
      navigate({ to: "/employee/orders" });
    } catch (err: any) {
      // A name not in Master Library: say which, and offer to ask the admin for it.
      if (toastMissingNames(err, { isAdmin })) return;
      toast.error("Failed to update order", { description: friendlyError(err) });
    } finally {
      setSaving(false);
    }
  };

  // The form is filled in once, when it opens, so it waits for what was asked.
  if (isLoading || (returnId && !back && !sentBack.isFetchedAfterMount)) {
    return <div className="p-8 flex justify-center"><Loader2 className="animate-spin text-primary w-8 h-8" /></div>;
  }

  if (error || !order) {
    return <div className="p-8 text-destructive">Failed to load order.</div>;
  }

  // Only a fully settled order is closed to editing outright — a PO usually arrives after
  // the invoice, so billing alone no longer locks the whole page.
  if (!isAdmin && !HEADER_EDITABLE.includes(order.status)) {
    return (
      <div className="p-8 text-destructive font-medium">
        This order is settled (status: '{order.status}') and can only be changed by an administrator.
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title={`Edit Order ${order.order_no}`}
        description={
          lineItemsLocked
            ? "Line items are frozen. Client, store, location and PO numbers can still be corrected."
            : "Update the stores, line items or order details."
        }
        crumbs={[{ label: "Employee" }, { label: "Orders", to: "/employee/orders" }, { label: "Edit" }]}
        actions={
          <>
            {!lineItemsLocked && (
              <Button type="button" variant="outline" onClick={() => setAddLineSignal((n) => n + 1)}>
                <Plus className="mr-2 h-4 w-4" aria-hidden /> Add line item
              </Button>
            )}
            {requestMode && isCreator && (
              <RequestChangeButton
                order={order}
                onEditHere={() => toast.info("Change the line on this form", { description: "Then press Save / Send for approval at the side." })}
              />
            )}
          </>
        }
      />

      {returnId && (
        <div className="mb-4">
          {back ? <SentBackNote back={back} asked /> : <p role="status" className="rounded-md border bg-muted/40 px-3 py-2 text-sm">That request was already sent again or dropped.</p>}
        </div>
      )}
      <OrderForm
        defaultValues={order}
        draft={draft}
        onSubmit={submit}
        isSubmitting={saving}
        userRole={user?.role}
        lineItemsLocked={lineItemsLocked}
        startWithNewLine={!!addLine}
        requestMode={requestMode}
        canEditPerson={isAdmin || isCreator}
        addLineSignal={addLineSignal}
      />
      <Dialog open={!!pendingRequest} onOpenChange={(o) => !o && setPendingRequest(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Send for approval</DialogTitle>
            <DialogDescription>
              {summarise(pendingRequest?.ask ?? null)} These wait for the admin; the order keeps its current figures until then.
              {pendingRequest && pendingRequest.fresh.count > 0 &&
                ` Your ${pendingRequest.fresh.count} new line${pendingRequest.fresh.count === 1 ? "" : "s"} save at once.`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="edit-reason">Reason *</Label>
            <Textarea id="edit-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this change needed?" maxLength={1000} autoFocus />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingRequest(null)}>
              Back to the form
            </Button>
            <Button onClick={sendRequest} disabled={saving}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Send for approval
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
