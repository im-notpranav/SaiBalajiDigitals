import { NameText } from "@/components/common/NameText";
import { ClientName, useShortClient } from "@/components/common/ClientName";
import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  ArrowLeft,
  Combine,
  FilePenLine,
  GitPullRequestArrow,
  Gift,
  ScanSearch,
  Loader2,
  MessageSquarePlus,
  Minus,
  Plus,
  Printer,
  ShieldCheck,
  Sparkles,
  TestTube2,
  Undo2,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { createOrderAdjustment, fetchOrder } from "@/api/orders";
import { sendAgain, type Again } from "@/api/sentBack";
import { SentBackNote } from "@/components/approvals/SentBackNote";
import type { Order, OrderItem } from "@sb-oms/shared-types";
import { lookupRates, useLineRules } from "@/api/rateCards";
import { lineBillable } from "@/lib/constants";
import { lineSft } from "@/lib/custom-sft";
import { reprintableLines } from "@/lib/redo";
import { MediaCombobox } from "./AutocompleteComboboxes";
import {
  cancelChangeRequest,
  createChangeRequest,
  fetchCombineOptions,
  fetchOrderChangeRequests,
  requestLineRemark,
  type ChangeRequest,
} from "@/api/changeRequests";
import { friendlyError } from "@/lib/friendly-error";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";

type Choice =
  | "edit"
  | "ExtraAmount"
  | "LessAmount"
  | "UnderWarranty"
  | "Reprint"
  | "UrgentReprint"
  | "Sample"
  | "FreeOfCost"
  | "Recce"
  | "combine"
  | "other";

type Group = "order" | "money" | "line" | "more";

const CHOICES: { key: Choice; label: string; hint: string; icon: typeof Plus; group: Group }[] = [
  { key: "edit", label: "Change a saved line", hint: "Rate, size, qty, line item, or remove it. Also client, store, location", icon: FilePenLine, group: "order" },
  { key: "ExtraAmount", label: "Extra Amount", hint: "Charge more on the whole order", icon: Plus, group: "money" },
  { key: "LessAmount", label: "Less Amount", hint: "Charge less on the whole order", icon: Minus, group: "money" },
  { key: "UnderWarranty", label: "Under Warranty", hint: "A line is made and fitted again, free", icon: ShieldCheck, group: "line" },
  { key: "Reprint", label: "Reprint", hint: "Replace a line, even after installation", icon: Printer, group: "line" },
  { key: "UrgentReprint", label: "Urgent Reprint", hint: "Printed first, before the approval", icon: Zap, group: "line" },
  { key: "Sample", label: "Sample", hint: "A line is a free sample", icon: TestTube2, group: "line" },
  { key: "FreeOfCost", label: "Free of Cost", hint: "A line is given free", icon: Gift, group: "line" },
  { key: "Recce", label: "Recce order", hint: "A survey visit, not billed", icon: ScanSearch, group: "line" },
  { key: "combine", label: "Combine orders", hint: "Merge another order of this client", icon: Combine, group: "more" },
  { key: "other", label: "Something else", hint: "Tell the admin in words", icon: MessageSquarePlus, group: "more" },
];

const GROUPS: { key: Group; title: string }[] = [
  { key: "order", title: "Order details" },
  { key: "money", title: "Amount on the whole order" },
  { key: "line", title: "One line item" },
  { key: "more", title: "More" },
];

/**
 * Change Request: the CSM's one place to ask the admin for anything on an order. Saved lines
 * (rate, size, qty, line item, removal) are changed on the order form, which sends them for
 * approval; money, line remarks, combining and anything else are asked for right here. New
 * lines need no approval, so they are not here: the order page and the edit form add them.
 * On the edit form itself, onEditHere replaces the link back to the form.
 */
export function RequestChangeButton({ order, onEditHere, only }: { order: any; onEditHere?: () => void; /** Just this one request, e.g. warranty work on a closed order. */ only?: "UnderWarranty" | "Reprint" }) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<Choice | null>(only ?? null);
  const close = () => {
    setOpen(false);
    setTimeout(() => setChoice(only ?? null), 200);
  };
  const picked = CHOICES.find((c) => c.key === choice);

  return (
    <>
      <Button onClick={() => setOpen(true)} className="gap-2">
        {only === "Reprint" ? <Printer className="h-4 w-4" aria-hidden /> : only ? <ShieldCheck className="h-4 w-4" aria-hidden /> : <Sparkles className="h-4 w-4" aria-hidden />}
        {only === "Reprint" ? "Reprint" : only ? "Warranty Work" : "Change Request"}
      </Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
        <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {choice && !only && (
                <button type="button" onClick={() => setChoice(null)} className="rounded p-1 hover:bg-muted" aria-label="Back to the list">
                  <ArrowLeft className="h-4 w-4" />
                </button>
              )}
              {picked ? picked.label : `Change Request · ${order.order_no}`}
            </DialogTitle>
            <DialogDescription>
              {picked ? "The admin approves or rejects it. You are told either way." : "What do you need changed? The admin approves it before it applies."}
            </DialogDescription>
          </DialogHeader>
          {!choice ? (
            <ChoiceGrid
              order={order}
              onPick={(c) => {
                if (c === "edit" && onEditHere) {
                  close();
                  onEditHere();
                  return;
                }
                setChoice(c);
              }}
            />
          ) : choice === "edit" ? (
            <EditRoute order={order} />
          ) : choice === "ExtraAmount" || choice === "LessAmount" ? (
            <AmountForm order={order} type={choice} onDone={close} />
          ) : choice === "combine" ? (
            <CombineForm order={order} onDone={close} />
          ) : choice === "other" ? (
            <OtherForm order={order} onDone={close} />
          ) : choice === "Reprint" || choice === "UrgentReprint" ? (
            <ReprintForm order={order} urgent={choice === "UrgentReprint"} onDone={close} />
          ) : (
            <LineRemarkForm order={order} type={choice} onDone={close} />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function ChoiceGrid({ onPick, order }: { onPick: (c: Choice) => void; order: any }) {
  const hasLines = (order.items?.length ?? 0) > 0;
  return (
    <div className="space-y-4">
      {GROUPS.map((g) => (
        <section key={g.key}>
          <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{g.title}</h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {CHOICES.filter((c) => c.group === g.key).map((c) => {
              const disabled = ((c.group === "line" || c.key === "edit") && !hasLines) ||
                ((c.key === "Reprint" || c.key === "UrgentReprint") && !reprintableLines(order).length);
              return (
                <button
                  key={c.key}
                  type="button"
                  disabled={disabled}
                  onClick={() => onPick(c.key)}
                  className="flex items-start gap-2.5 rounded-lg border bg-card p-3 text-left transition-colors hover:border-primary/50 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                >
                  <c.icon className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{c.label}</span>
                    <span className="block text-xs text-muted-foreground">{c.hint}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

function EditRoute({ order }: { order: any }) {
  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted-foreground">
        Change what you need on the order form. Changes to saved lines, the client, store names and locations go to the admin with
        your reason. New lines, PO numbers and the order remark save at once.
      </p>
      <Link to="/employee/edit-order/$id" params={{ id: String(order.id) }} className={cn(buttonVariants(), "w-full")}>
        Open the order form
      </Link>
    </div>
  );
}

function ReasonBox({
  value,
  onChange,
  label = "Reason *",
  placeholder = "Why is this needed? The admin decides from this.",
  maxLength = 1000,
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
  placeholder?: string;
  maxLength?: number;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor="rc-reason">{label}</Label>
      <Textarea id="rc-reason" rows={3} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} maxLength={maxLength} />
    </div>
  );
}

function useDone(orderId: number, onDone: () => void, message: string) {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ["order"] });
    qc.invalidateQueries({ queryKey: ["change-requests", orderId] });
    qc.invalidateQueries({ queryKey: ["orders"] });
    toast.success(message, { description: "The admin has been told." });
    onDone();
  };
}

function SendButton({ pending, label = "Send for approval" }: { pending: boolean; label?: string }) {
  return (
    <Button type="submit" className="w-full" disabled={pending}>
      {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} {label}
    </Button>
  );
}

/** One sent back: the form it was asked on, filled in, with what to correct above it (owner, 2027-01-01). */
export function ChangeAgain({ back, onClose }: { back: Again<"change" | "adjustment" | "line_remark">; onClose: () => void }) {
  const { data, error } = useQuery({ queryKey: ["order", String(back.ask.order_id)], queryFn: () => fetchOrder(back.ask.order_id) });
  const order = data?.order;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{back.label} · {back.title}</DialogTitle>
          <DialogDescription>Correct it and send it again.</DialogDescription>
        </DialogHeader>
        <SentBackNote back={back} asked />
        {error ? (
          <p role="alert" className="text-sm text-destructive">{friendlyError(error)}</p>
        ) : !order ? (
          <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
        ) : back.source === "adjustment" ? (
          <AmountForm order={order} type={back.ask.type} back={back} onDone={onClose} />
        ) : back.source === "change" ? (
          back.ask.kind === "COMBINE_ORDERS" ? <CombineForm order={order} back={back} onDone={onClose} /> : <OtherForm order={order} back={back} onDone={onClose} />
        ) : back.ask.type === "Reprint" ? (
          <ReprintForm order={order} initialId={back.ask.item_id} urgent={back.ask.urgent} back={back} onDone={onClose} />
        ) : (
          <LineRemarkForm order={order} type={back.ask.type} back={back} onDone={onClose} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function AmountForm({ order, type, back, onDone }: { order: any; type: "ExtraAmount" | "LessAmount"; back?: Again<"adjustment">; onDone: () => void }) {
  const stores: any[] = order.stores ?? [];
  const [storeId, setStoreId] = useState(String((stores.find((s) => s.id === back?.ask.order_store_id) ?? stores[0])?.id ?? ""));
  const [mode, setMode] = useState<"amount" | "newTotal">("amount");
  const [value, setValue] = useState(back ? String(back.ask.amount) : "");
  const [reason, setReason] = useState(back?.ask.reason ?? "");
  const orderTotal = Number(order.total_amount) || 0;
  const store = stores.find((s) => String(s.id) === storeId);
  const storeTotal = Number(store?.total_amount ?? orderTotal) || 0;
  const typed = Number(value) || 0;
  const figure = type === "LessAmount" && mode === "newTotal" ? Math.max(0, orderTotal - typed) : typed;
  const after = type === "ExtraAmount" ? orderTotal + figure : orderTotal - figure;
  const tooMuch = type === "LessAmount" && figure > storeTotal;
  const done = useDone(order.id, onDone, `${type === "ExtraAmount" ? "Extra" : "Less"} Amount sent for approval`);
  const send = useMutation({
    mutationFn: (): Promise<unknown> => {
      const ask = { order_store_id: Number(storeId), type, amount: Number(figure.toFixed(2)), reason: reason.trim() };
      return back ? sendAgain(back, ask) : createOrderAdjustment(order.id, ask);
    },
    onSuccess: done,
    onError: (e) => toast.error("Not sent", { description: friendlyError(e) }),
  });
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!(figure > 0)) return void toast.error("Enter the amount.");
        if (tooMuch) return void toast.error("That is more than the chosen store's total.");
        if (reason.trim().length < 3) return void toast.error("Give a reason.");
        send.mutate();
      }}
    >
      {stores.length > 1 && (
        <div className="space-y-1.5">
          <Label>Billed with store</Label>
          <Select value={storeId} onValueChange={setStoreId}>
            <SelectTrigger aria-label="Billed with store">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {stores.map((s) => (
                <SelectItem key={s.id} value={String(s.id)}>
                  S{String(s.s_no).padStart(2, "0")} {s.store_name} · <NameText>{s.location}</NameText>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">Invoices go per store, so the amount rides on one store's invoice. Store 1 unless you pick another.</p>
        </div>
      )}
      {type === "LessAmount" && (
        <div className="flex gap-1 rounded-lg bg-muted p-1 text-xs" role="radiogroup" aria-label="How to enter the Less Amount">
          {(["amount", "newTotal"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              onClick={() => setMode(m)}
              className={cn("flex-1 rounded-md px-2 py-1 font-medium", mode === m ? "bg-background shadow-sm" : "text-muted-foreground")}
            >
              {m === "amount" ? "Amount to take off" : "New order total"}
            </button>
          ))}
        </div>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="rc-figure">
          {type === "ExtraAmount" ? "Extra amount (₹) *" : mode === "newTotal" ? "New order total (₹) *" : "Amount to take off (₹) *"}
        </Label>
        <Input id="rc-figure" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value.replace(/[^\d.]/g, ""))} placeholder="0" />
      </div>
      <div className="rounded-lg border bg-muted/30 p-3 text-sm">
        <div className="flex justify-between">
          <span className="text-muted-foreground">Order total now</span>
          <span className="tabular-nums">{inr(orderTotal)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-muted-foreground">{type === "ExtraAmount" ? "Extra Amount" : "Less Amount"}</span>
          <span className={cn("tabular-nums", type === "LessAmount" ? "text-destructive" : "text-emerald-600")}>
            {type === "ExtraAmount" ? "+" : "−"}
            {inr(figure)}
          </span>
        </div>
        <div className="mt-1 flex justify-between border-t pt-1 font-semibold">
          <span>After approval</span>
          <span className="tabular-nums">{inr(Math.max(0, after))}</span>
        </div>
        {tooMuch && <p className="mt-1 text-xs text-destructive">More than the chosen store's total ({inr(storeTotal)}).</p>}
      </div>
      <ReasonBox value={reason} onChange={setReason} />
      <SendButton pending={send.isPending} />
    </form>
  );
}

export function ReprintForm({ order, initialId, urgent = false, back, onDone }: {
  order: Order; initialId?: number; urgent?: boolean; /** One sent back stays on its own line. */ back?: Again<"line_remark">; onDone: () => void;
}) {
  const lines = reprintableLines(order).filter((i) => !back || i.id === back.ask.item_id);
  const [id, setId] = useState(initialId ?? lines[0]?.id);
  const original = lines.find((i) => i.id === id);
  if (!lines.length) return <p className="text-sm text-muted-foreground">No billable line is available for reprint.</p>;
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label>Original line</Label>
        <Select value={original ? String(id) : ""} disabled={!!back} onValueChange={(v) => setId(Number(v))}>
          <SelectTrigger aria-label="Original line"><SelectValue placeholder="Choose a line" /></SelectTrigger>
          <SelectContent>
            {lines.map((i) => {
              const store = order.stores?.find((s) => s.id === i.order_store_id);
              return (
                <SelectItem key={i.id} value={String(i.id)}>
                  {store && `S${String(store.s_no).padStart(2, "0")} · `}#{i.s_no} {i.media}
                  {i.width_inches > 0 && ` · ${i.width_inches} × ${i.height_inches} in`} · Qty {i.qty}{i.installed_at && " · Installed"}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
      </div>
      {original && <ReplacementLine key={original.id} order={order} original={original} urgent={urgent} back={back} onDone={onDone} />}
    </div>
  );
}

function ReplacementLine({ order, original, urgent, back, onDone }: {
  order: Order; original: OrderItem; urgent: boolean; back?: Again<"line_remark">; onDone: () => void;
}) {
  const was = back?.ask.reprint_item;
  const [draft, setDraft] = useState(
    was ? { media: was.media, width: String(was.width_inches || ""), height: String(was.height_inches || ""), qty: String(was.qty), rate: String(was.rate) } : { media: "", width: "", height: "", qty: "1", rate: "" },
  );
  const [rush, setRush] = useState(urgent);
  const [reason, setReason] = useState(back?.ask.reason ?? "");
  const rules = useLineRules();
  const day = order.date?.slice(0, 10);
  const { data } = useQuery({
    queryKey: ["rate-card-lookup", order.client_name.trim().toLowerCase(), day, order.id],
    queryFn: () => lookupRates(order.client_name, day, order.id),
    staleTime: 60_000,
  });
  const perPiece = draft.media === original.media ? !!original.per_piece : rules.perPiece(draft.media);
  const width = Number(draft.width), height = Number(draft.height), qty = Number(draft.qty), rate = Number(draft.rate);
  const units = perPiece ? qty : lineSft(width, height, qty);
  const amount = Number((units * rate).toFixed(2));
  const previous = lineBillable(Number(original.amount), original.remarks, original.adjustment_amount);
  const delta = Number((amount - previous).toFixed(2));
  const closed = order.status === "Completed" || order.status === "PaymentReceived";
  const done = useDone(order.id, onDone, rush ? "Urgent reprint requested" : "Reprint requested");
  const send = useMutation({
    mutationFn: (): Promise<unknown> => {
      const ask = { type: "Reprint" as const, urgent: rush, reason: reason.trim(), reprint_item: { media: draft.media, width_inches: width, height_inches: height, qty, rate } };
      return back ? sendAgain(back, ask) : requestLineRemark(order.id, original.id!, ask);
    },
    onSuccess: done,
    onError: (e) => toast.error("Not sent", { description: friendlyError(e) }),
  });
  const field = (key: "width" | "height" | "qty" | "rate", label: string, optional = false) => (
    <div className="space-y-1">
      <Label htmlFor={`reprint-${key}`}>{label}</Label>
      <Input id={`reprint-${key}`} type="number" inputMode="decimal" min="0.01" max="99999999.99" step="0.01"
        required={!optional} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
    </div>
  );
  return (
    <form className="space-y-4" onSubmit={(e) => {
      e.preventDefault();
      if (!draft.media) return void toast.error("Choose a reprint item or copy the original.");
      if (!!width !== !!height) return void toast.error("Enter both dimensions or leave both empty for a per-piece item.");
      if (!(amount > 0) || amount >= 1e8) return void toast.error("Check the size, quantity and rate.");
      if (reason.trim().length < 3) return void toast.error("Give a reason for the reprint.");
      send.mutate();
    }}>
      <div className="space-y-3 rounded-lg border p-3">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="reprint-media">Reprint line item *</Label>
          <Button type="button" variant="outline" size="sm" onClick={() => setDraft({
            media: original.media, width: String(original.width_inches || ""), height: String(original.height_inches || ""),
            qty: String(original.qty), rate: String(original.rate ?? ""),
          })}>Copy original</Button>
        </div>
        <MediaCombobox id="reprint-media" value={draft.media} onChange={(media) => {
          const card = data?.rates.find((r) => r.media === media);
          setDraft({ ...draft, media, rate: String(media === original.media ? original.rate ?? "" : card?.rate ?? "") });
        }} />
        <div className="grid grid-cols-2 gap-3">
          {field("width", "Width (in)", perPiece)}
          {field("height", "Height (in)", perPiece)}
          {field("qty", "Quantity")}
          {field("rate", perPiece ? "Rate (₹/piece)" : "Rate (₹/sq ft)")}
        </div>
        {perPiece && <p className="text-xs text-muted-foreground">Size is optional for per-piece items.</p>}
        <div className="space-y-1 border-t pt-2 text-sm tabular-nums" aria-live="polite">
          <div className="flex justify-between"><span>Original charge</span><span>{inr(previous)}</span></div>
          <div className="flex justify-between font-medium"><span>Replacement charge</span><span>{amount > 0 ? inr(amount) : "—"}</span></div>
          {amount > 0 && <div className="flex justify-between"><span>Difference</span><span>{delta > 0 ? "+" : ""}{inr(delta)}</span></div>}
        </div>
        <p className="text-xs text-muted-foreground">
          Approval records the original as a loss and bills the replacement.
          {closed && " If the total changes, the order reopens and Accounts gets the difference."}
        </p>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={rush} onChange={(e) => setRush(e.target.checked)} />
        Urgent reprint · Start printing before approval
      </label>
      <ReasonBox value={reason} onChange={setReason} maxLength={500} placeholder="Why does this line need a reprint?" />
      <SendButton pending={send.isPending} label={rush ? "Request urgent reprint" : "Request reprint"} />
    </form>
  );
}

function LineRemarkForm({ order, type, back, onDone }: { order: any; type: string; /** One sent back stays on its own line. */ back?: Again<"line_remark">; onDone: () => void }) {
  const lines = useMemo(() => {
    const stores: any[] = order.stores ?? [];
    return (order.items ?? [])
      // One request on a line at a time. Warranty work is redone only as warranty work.
      .filter((i: any) => back ? i.id === back.ask.item_id : !i.remarks && !i.is_transport && i.redo_state !== "PENDING" && i.redo_state !== "REJECTED" && !(order.items ?? []).some((r: any) => r.redo_of_id === i.id && r.redo_state === "PENDING"))
      .map((i: any) => {
        const s = stores.find((x) => x.id === i.order_store_id);
        const where = s ? `S${String(s.s_no).padStart(2, "0")} · ` : "";
        return { id: i.id as number, label: `${where}${i.s_no}. ${i.media} ${Number(i.width_inches) ? `${i.width_inches}×${i.height_inches} ` : ""}×${i.qty} — ${inr(Number(i.amount) || 0)}` };
      });
  }, [order, back]);
  const effect = type === "UnderWarranty"
    ? "A new line is made at once and waits for approval. It is printed and fitted free, and this order's bill does not change."
    : "Once approved, this line is not billed.";
  const [itemId, setItemId] = useState(String(lines[0]?.id ?? ""));
  const [reason, setReason] = useState(back?.ask.reason ?? "");
  const label = CHOICES.find((c) => c.key === type)?.label ?? "Remark";
  const done = useDone(order.id, onDone, `${label} sent for approval`);
  const send = useMutation({
    mutationFn: (): Promise<unknown> => (back ? sendAgain(back, { type, reason: reason.trim() }) : requestLineRemark(order.id, Number(itemId), { type: type as "Sample", reason: reason.trim() })),
    onSuccess: done,
    onError: (e) => toast.error("Not sent", { description: friendlyError(e) }),
  });
  if (lines.length === 0) return <p className="text-sm text-muted-foreground">{back ? "That line is no longer on the order." : "Every line already has a remark or a request on it."}</p>;
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason.trim().length < 3) return void toast.error("Give a reason.");
        send.mutate();
      }}
    >
      <div className="space-y-1.5">
        <Label>Line item</Label>
        <Select value={itemId} disabled={!!back} onValueChange={setItemId}>
          <SelectTrigger aria-label="Line item">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {lines.map((l: { id: number; label: string }) => (
              <SelectItem key={l.id} value={String(l.id)}>
                {l.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">{effect}</p>
      </div>
      <ReasonBox value={reason} onChange={setReason} />
      <SendButton pending={send.isPending} />
    </form>
  );
}

function CombineForm({ order, back, onDone }: { order: any; back?: Again<"change">; onDone: () => void }) {
  const short = useShortClient();
  const { data, isLoading } = useQuery({ queryKey: ["combine-options", order.id], queryFn: () => fetchCombineOptions(order.id) });
  const options = data?.orders ?? [];
  const [other, setOther] = useState(back?.ask.other_order ? String(back.ask.other_order.id) : "");
  const [reason, setReason] = useState(back?.ask.reason ?? "");
  const done = useDone(order.id, onDone, "Combine request sent");
  const send = useMutation({
    mutationFn: () => createChangeRequest(order.id, { kind: "COMBINE_ORDERS", other_order_id: Number(other), reason: reason.trim(), return_id: back?.id }),
    onSuccess: done,
    onError: (e) => toast.error("Not sent", { description: friendlyError(e) }),
  });
  if (isLoading) return <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />;
  if (options.length === 0) return <p className="text-sm text-muted-foreground"><ClientName name={order.client_name} /> has no other open order without an invoice.</p>;
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!options.some((o) => String(o.id) === other)) return void toast.error("Pick the order to combine.");
        if (reason.trim().length < 3) return void toast.error("Give a reason.");
        send.mutate();
      }}
    >
      <div className="space-y-1.5">
        <Label>Combine into {order.order_no}</Label>
        <Select value={other} onValueChange={setOther}>
          <SelectTrigger aria-label="Order to combine">
            <SelectValue placeholder={`Another ${short(order.client_name)} order`} />
          </SelectTrigger>
          <SelectContent>
            {options.map((o) => (
              <SelectItem key={o.id} value={String(o.id)}>
                {o.order_no} · {o.date ? format(new Date(o.date), "dd MMM") : ""} · {o._count.stores} store{o._count.stores === 1 ? "" : "s"},{" "}
                {o._count.items} line{o._count.items === 1 ? "" : "s"} · {o.creator_name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          Its stores, lines, field work and payment requests move here. That number closes as merged and is never reused.
        </p>
      </div>
      <ReasonBox value={reason} onChange={setReason} />
      <SendButton pending={send.isPending} />
    </form>
  );
}

function OtherForm({ order, back, onDone }: { order: any; back?: Again<"change">; onDone: () => void }) {
  const [reason, setReason] = useState(back?.ask.reason ?? "");
  const done = useDone(order.id, onDone, "Request sent");
  const send = useMutation({
    mutationFn: () => createChangeRequest(order.id, { kind: "OTHER", reason: reason.trim(), return_id: back?.id }),
    onSuccess: done,
    onError: (e) => toast.error("Not sent", { description: friendlyError(e) }),
  });
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason.trim().length < 3) return void toast.error("Say what you need.");
        send.mutate();
      }}
    >
      <ReasonBox value={reason} onChange={setReason} label="What do you need? *" placeholder="Describe the change and why" />
      <SendButton pending={send.isPending} label="Send to admin" />
    </form>
  );
}

export const CHANGE_STATUS_STYLE: Record<string, string> = {
  PENDING: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  Requested: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  APPROVED: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  Approved: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  REJECTED: "bg-destructive/10 text-destructive",
  Rejected: "bg-destructive/10 text-destructive",
  RETURNED: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  CANCELLED: "bg-muted text-muted-foreground",
};
/** RETURNED is how the system names one sent back. */
export const changeStatusLabel = (status: string) => (status === "RETURNED" ? "Sent back" : status.charAt(0) + status.slice(1).toLowerCase());

export const CHANGE_KIND_LABEL: Record<string, string> = {
  LINE_EDIT: "Order change",
  COMBINE_ORDERS: "Combine orders",
  RATE_CHANGE: "Rate change",
  REOPEN: "Reopen order",
  CANCEL_ORDER: "Cancel order",
  OTHER: "Other request",
};

/** The order's change requests: what was asked, and what the admin decided. */
export function ChangeRequestsPanel({ orderId, currentUserId }: { orderId: number; currentUserId?: number }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["change-requests", orderId], queryFn: () => fetchOrderChangeRequests(orderId) });
  const withdraw = useMutation({
    mutationFn: (id: number) => cancelChangeRequest(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["change-requests", orderId] });
      toast.success("Request withdrawn");
    },
    onError: (e) => toast.error("Not withdrawn", { description: friendlyError(e) }),
  });
  const requests: ChangeRequest[] = data?.requests ?? [];
  if (requests.length === 0) return null;
  return (
    <section className="surface-panel p-3 sm:p-4">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
        <GitPullRequestArrow className="h-4 w-4" aria-hidden /> Change requests
      </h2>
      <ul className="divide-y rounded-lg border">
        {requests.map((r) => (
          <li key={r.id} className="grid gap-1 p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{CHANGE_KIND_LABEL[r.kind] ?? r.kind}</span>
              <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase", CHANGE_STATUS_STYLE[r.status])}>{changeStatusLabel(r.status)}</span>
              <span className="text-xs text-muted-foreground">
                {r.requester?.name} · {format(new Date(r.created_at), "dd MMM, h:mm a")}
              </span>
              {r.status === "PENDING" && r.requester?.id === currentUserId && (
                <Button size="sm" variant="ghost" className="ml-auto h-7 text-xs" onClick={() => withdraw.mutate(r.id)} disabled={withdraw.isPending}>
                  <Undo2 className="mr-1 h-3.5 w-3.5" /> Withdraw
                </Button>
              )}
            </div>
            <p className="whitespace-pre-wrap text-xs">{r.summary}</p>
            {r.kind !== "OTHER" && <p className="text-xs text-muted-foreground">Reason: {r.reason}</p>}
            {r.decision_note && (
              <p className="text-xs">
                <span className="font-medium">{r.decider?.name ?? "Admin"}:</span> {r.decision_note}
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
