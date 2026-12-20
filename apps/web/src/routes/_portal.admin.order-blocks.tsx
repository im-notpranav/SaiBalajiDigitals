import { ClientName } from "@/components/common/ClientName";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { format, formatDistanceToNowStrict } from "date-fns";
import { Check, CircleDollarSign, Clock, LockOpen, Loader2, Lock, Search, X } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  approveBlockException,
  blockReasonText,
  clearHoldRelease,
  releaseText,
  setHoldRelease,
  fetchBlockExceptions,
  fetchClientBlockSettings,
  rejectBlockException,
  updateClientBlockSettings,
  type BlockException,
  type ClientBlockSettings,
} from "@/api/orderBlocks";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { isViewOnly, useAuth } from "@/lib/auth-store";

export const Route = createFileRoute("/_portal/admin/order-blocks")({
  head: () => ({ meta: [{ title: "Order Blocks — SBD CRM" }] }),
  component: OrderBlocksPage,
});

type Tab = "PENDING" | "DECIDED" | "CLIENTS";
const TABS: { id: Tab; label: string }[] = [
  { id: "PENDING", label: "Waiting" },
  { id: "DECIDED", label: "Decided" },
  { id: "CLIENTS", label: "Client settings" },
];

/**
 * Order-number blocks: CSMs' requests to open one order for a client on hold, and each
 * client's block settings (on/off, days for an open order, days for an unpaid bill).
 */
function OrderBlocksPage() {
  const [tab, setTab] = useState<Tab>("PENDING");
  // Same query the Waiting tab uses, so its count shows on the tab without a second call.
  const waiting = useQuery({ queryKey: ["order-blocks", "exceptions", "pending"], queryFn: () => fetchBlockExceptions("PENDING") });
  const waitingCount = (waiting.data?.exceptions ?? []).filter((r) => r.status === "PENDING").length;
  return (
    <>
      <PageHeader
        title="Order Blocks"
        description="A client with an order open too long or a bill unpaid too long takes no new order from a CSM until you allow one."
        crumbs={[{ label: "Automated System" }, { label: "Order Blocks" }]}
      />
      <div className="mb-4 inline-flex rounded-lg bg-muted p-1 text-sm" role="tablist" aria-label="Order blocks">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cn("rounded-md px-4 py-1.5 font-medium", tab === t.id ? "bg-background shadow-sm" : "text-muted-foreground")}
          >
            {t.label}
            {t.id === "PENDING" && waitingCount > 0 && (
              <span className="ml-1.5 rounded-full bg-warning/20 px-1.5 text-[11px] font-semibold tabular-nums text-warning">{waitingCount}</span>
            )}
          </button>
        ))}
      </div>
      {tab === "CLIENTS" ? <ClientSettings /> : <Exceptions decided={tab === "DECIDED"} />}
    </>
  );
}

const CARD_EDGE: Record<string, string> = {
  PENDING: "border-l-warning",
  APPROVED: "border-l-success",
  REJECTED: "border-l-destructive",
};

const STATUS_STYLE: Record<string, string> = {
  PENDING: "bg-warning/15 text-warning",
  APPROVED: "bg-success/15 text-success",
  REJECTED: "bg-destructive/10 text-destructive",
};

function Exceptions({ decided }: { decided: boolean }) {
  const viewOnly = isViewOnly(useAuth().user?.role);
  const [deciding, setDeciding] = useState<{ row: BlockException; approve: boolean } | null>(null);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["order-blocks", "exceptions", decided ? "decided" : "pending"],
    queryFn: () => fetchBlockExceptions(decided ? undefined : "PENDING"),
  });
  const rows = (data?.exceptions ?? []).filter((r) => (decided ? r.status !== "PENDING" : r.status === "PENDING"));

  if (isLoading) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (rows.length === 0)
    return <EmptyState icon={Lock} title={decided ? "Nothing decided yet" : "No requests waiting"} description={decided ? undefined : "CSMs ask here when a client on hold needs an order."} />;

  return (
    <div className="grid gap-3">
      {rows.map((r) => (
        <div key={r.id} className={cn("surface-panel border-l-4 p-4", CARD_EDGE[r.status])}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold"><ClientName name={r.client_name} /></span>
                <span className={cn("rounded px-1.5 py-0.5 text-xs font-medium", STATUS_STYLE[r.status])}>
                  {r.status === "APPROVED" ? (r.used_order_no ? `Used on ${r.used_order_no}` : r.expired ? "Allowed, expired unused" : "Allowed") : r.status === "REJECTED" ? "Refused" : "Waiting"}
                </span>
              </div>
              <p className="mt-1 text-sm">"{r.reason}"</p>
              {r.reasons && r.reasons.length > 0 && (
                <ul className="mt-2 space-y-1 rounded-lg border bg-muted/20 p-2 text-xs">
                  <li className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Why the client is on hold</li>
                  {r.reasons.slice(0, 6).map((b) => (
                    <li key={`${b.kind}-${b.order_id}-${b.invoice_no ?? ""}`} className="flex items-center gap-1.5">
                      {b.kind === "PENDING_ORDER" ? (
                        <Clock className="h-3.5 w-3.5 shrink-0 text-warning" aria-label="Open order" />
                      ) : (
                        <CircleDollarSign className="h-3.5 w-3.5 shrink-0 text-destructive" aria-label="Unpaid invoice" />
                      )}
                      <Link to="/admin/orders/$id" params={{ id: String(b.order_id) }} className="underline-offset-2 hover:underline">
                        {blockReasonText(b)}
                      </Link>
                    </li>
                  ))}
                  {r.reasons.length > 6 && <li>and {r.reasons.length - 6} more</li>}
                </ul>
              )}
              {r.decision_note && <p className="mt-1 text-sm text-muted-foreground">Note: {r.decision_note}</p>}
              <p className="mt-1 text-xs text-muted-foreground">
                {r.requester?.name ?? "A CSM"} ·{" "}
                <span title={format(new Date(r.created_at), "d MMM yyyy, h:mm a")}>{formatDistanceToNowStrict(new Date(r.created_at), { addSuffix: true })}</span>
                {r.decided_at && ` · decided by ${r.decider?.name ?? "the admin"} ${format(new Date(r.decided_at), "d MMM")}`}
              </p>
            </div>
            {!viewOnly && r.status === "PENDING" && (
              <div className="flex shrink-0 gap-2">
                <Button size="sm" variant="outline" onClick={() => setDeciding({ row: r, approve: false })}>
                  <X className="mr-1.5 h-4 w-4" /> Refuse
                </Button>
                <Button size="sm" onClick={() => setDeciding({ row: r, approve: true })}>
                  <Check className="mr-1.5 h-4 w-4" /> Allow one order
                </Button>
              </div>
            )}
          </div>
        </div>
      ))}
      <DecideDialog deciding={deciding} onClose={() => setDeciding(null)} />
    </div>
  );
}

function DecideDialog({ deciding, onClose }: { deciding: { row: BlockException; approve: boolean } | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const [openedFor, setOpenedFor] = useState<typeof deciding>(null);
  if (deciding && openedFor !== deciding) {
    setOpenedFor(deciding);
    setNote("");
  }
  const shown = deciding ?? openedFor;
  const go = useMutation({
    mutationFn: () => (shown!.approve ? approveBlockException(shown!.row.id, note.trim()) : rejectBlockException(shown!.row.id, note.trim())),
    onSuccess: () => {
      toast.success(shown!.approve ? "Allowed. The CSM has been told." : "Refused. The CSM has been told.");
      qc.invalidateQueries({ queryKey: ["order-blocks"] });
      onClose();
    },
    onError: (err) => toast.error(friendlyError(err, "Could not save")),
  });
  const needNote = !!shown && !shown.approve;
  return (
    <Dialog open={!!deciding} onOpenChange={(o) => !o && !go.isPending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{shown?.approve ? "Allow one order" : "Refuse the exception"}</DialogTitle>
          <DialogDescription>
            {shown?.approve
              ? `${shown.row.requester?.name ?? "The CSM"} may open one order for ${shown.row.client_name} within 7 days.`
              : `${shown?.row.client_name} stays on hold for ${shown?.row.requester?.name ?? "the CSM"}.`}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <Label htmlFor="ob-note">{needNote ? "Reason" : "Note (optional)"}</Label>
          <Textarea id="ob-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} className="min-h-[80px]" autoFocus />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={go.isPending}>Cancel</Button>
          <Button disabled={go.isPending || (needNote && !note.trim())} onClick={() => go.mutate()}>
            {go.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {shown?.approve ? "Allow" : "Refuse"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ClientSettings() {
  const [q, setQ] = useState("");
  const [show, setShow] = useState<"all" | "on" | "off">("all");
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["order-blocks", "clients"], queryFn: fetchClientBlockSettings });
  const all = data?.clients ?? [];
  const onCount = all.filter((c) => c.block_orders).length;
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return all.filter(
      (c) => (show === "all" || (show === "on") === c.block_orders) && (!s || `${c.name} ${c.code ?? ""}`.toLowerCase().includes(s)),
    );
  }, [all, q, show]);

  if (isLoading) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;

  return (
    <div className="surface-panel overflow-hidden">
      <div className="flex flex-col gap-2 border-b p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search clients" className="pl-8" aria-label="Search clients" />
        </div>
        <div className="inline-flex rounded-lg bg-muted p-0.5 text-xs" role="radiogroup" aria-label="Which clients">
          {([
            ["all", `All ${all.length}`],
            ["on", `Blocking on ${onCount}`],
            ["off", `Off ${all.length - onCount}`],
          ] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={show === k}
              onClick={() => setShow(k)}
              className={cn("rounded-md px-2.5 py-1 font-medium", show === k ? "bg-background shadow-sm" : "text-muted-foreground")}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <p className="border-b bg-muted/20 px-3 py-1.5 text-xs text-muted-foreground">
        Days of 0 switch that block off. Each change saves as you leave the box. Release lets every CSM of the client open orders while it is on hold.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2">Client</th>
              <th className="px-3 py-2">Block on</th>
              <th className="px-3 py-2" title="An order still open this many days after its order date holds the client">Open order, days</th>
              <th className="px-3 py-2" title="An invoice still unpaid this many days after its invoice date holds the client">Unpaid bill, days</th>
              <th className="min-w-[15rem] px-3 py-2" title="Let new orders through the hold for a number of orders, until a date, or both">Release</th>
              <th className="w-16 px-3 py-2"><span className="sr-only">Saved</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 400).map((c) => (
              <ClientRow key={c.id} client={c} />
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">No clients match.</p>}
      </div>
    </div>
  );
}

function ClientRow({ client }: { client: ClientBlockSettings }) {
  const qc = useQueryClient();
  const viewOnly = isViewOnly(useAuth().user?.role);
  const [pending, setPending] = useState(String(client.pending_block_days));
  const [payment, setPayment] = useState(String(client.payment_block_days));
  const [savedAt, setSavedAt] = useState(0);
  const save = useMutation({
    mutationFn: (data: Parameters<typeof updateClientBlockSettings>[1]) => updateClientBlockSettings(client.id, data),
    onSuccess: (res) => {
      qc.setQueryData<{ clients: ClientBlockSettings[] }>(["order-blocks", "clients"], (old) =>
        old ? { clients: old.clients.map((c) => (c.id === res.client.id ? res.client : c)) } : old,
      );
      setSavedAt(Date.now());
      setTimeout(() => setSavedAt(0), 2000);
    },
    onError: (err) => {
      setPending(String(client.pending_block_days));
      setPayment(String(client.payment_block_days));
      toast.error(friendlyError(err, "Could not save"));
    },
  });
  const [releasing, setReleasing] = useState(false);
  const put = (c: ClientBlockSettings) =>
    qc.setQueryData<{ clients: ClientBlockSettings[] }>(["order-blocks", "clients"], (old) =>
      old ? { clients: old.clients.map((x) => (x.id === c.id ? c : x)) } : old,
    );
  const end = useMutation({
    mutationFn: () => clearHoldRelease(client.id),
    onSuccess: (res) => {
      put(res.client);
      toast.success(`Release ended for ${client.name}`);
    },
    onError: (err) => toast.error(friendlyError(err, "Could not end the release")),
  });
  const commit = (field: "pending_block_days" | "payment_block_days", text: string) => {
    const n = Number(text);
    if (!Number.isInteger(n) || n < 0 || n > 3650) {
      toast.error("Days must be a whole number from 0 to 3650.");
      if (field === "pending_block_days") setPending(String(client.pending_block_days));
      else setPayment(String(client.payment_block_days));
      return;
    }
    if (n !== client[field]) save.mutate({ [field]: n });
  };
  return (
    <tr className={cn("border-t", !client.block_orders && "text-muted-foreground")}>
      <td className="px-3 py-1.5">
        <div className="font-medium">{client.name}</div>
        <div className="text-xs text-muted-foreground">
          {client.code && <span className="font-mono">{client.code}</span>}
          {client.code && " · "}
          {client.csmUser ? client.csmUser.name : "Any CSM"}
        </div>
      </td>
      <td className="px-3 py-1.5">
        <Switch checked={client.block_orders} disabled={viewOnly || save.isPending} onCheckedChange={(v) => save.mutate({ block_orders: v })} aria-label={`Block orders for ${client.name}`} />
      </td>
      <td className="px-3 py-1.5">
        <Input
          type="number"
          min={0}
          className="h-8 w-24"
          value={pending}
          disabled={viewOnly || !client.block_orders}
          onChange={(e) => setPending(e.target.value)}
          onBlur={() => commit("pending_block_days", pending)}
          aria-label={`Open-order days for ${client.name}`}
        />
      </td>
      <td className="px-3 py-1.5">
        <Input
          type="number"
          min={0}
          className="h-8 w-24"
          value={payment}
          disabled={viewOnly || !client.block_orders}
          onChange={(e) => setPayment(e.target.value)}
          onBlur={() => commit("payment_block_days", payment)}
          aria-label={`Unpaid-bill days for ${client.name}`}
        />
      </td>
      <td className="whitespace-nowrap px-3 py-1.5 text-xs">
        {client.release ? (
          <div className="flex items-center gap-1">
            <span className="inline-flex items-center gap-1 rounded-md bg-success/10 px-1.5 py-0.5 font-medium text-success" title={client.release.note ?? undefined}>
              <LockOpen className="h-3 w-3" aria-hidden /> {releaseText(client.release)}
            </span>
            {!viewOnly && (
              <>
                <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setReleasing(true)}>Change</Button>
                <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-destructive" disabled={end.isPending} onClick={() => end.mutate()}>End</Button>
              </>
            )}
          </div>
        ) : viewOnly ? (
          <span className="text-muted-foreground">None</span>
        ) : (
          <Button variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={!client.block_orders} onClick={() => setReleasing(true)} title={client.block_orders ? undefined : "Blocking is off for this client"}>
            <LockOpen className="mr-1 h-3 w-3" aria-hidden /> Release
          </Button>
        )}
        {releasing && <ReleaseDialog client={client} onClose={() => setReleasing(false)} onSaved={put} />}
      </td>
      <td className="px-3 py-1.5 text-xs" aria-live="polite">
        {save.isPending ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-label="Saving" />
        ) : savedAt ? (
          <span className="inline-flex items-center gap-1 text-success">
            <Check className="h-3.5 w-3.5" aria-hidden /> Saved
          </span>
        ) : null}
      </td>
    </tr>
  );
}

/** Today in India as YYYY-MM-DD, the first day a release may run to. */
const todayIST = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

function ReleaseDialog({ client, onClose, onSaved }: { client: ClientBlockSettings; onClose: () => void; onSaved: (c: ClientBlockSettings) => void }) {
  const r = client.release;
  const [orders, setOrders] = useState(r?.orders_left != null ? String(r.orders_left) : "");
  const [until, setUntil] = useState(r?.until ? new Date(new Date(r.until).getTime() + 5.5 * 3600_000).toISOString().slice(0, 10) : "");
  const [note, setNote] = useState(r?.note ?? "");
  const n = orders.trim() === "" ? null : Number(orders);
  const badCount = n !== null && (!Number.isInteger(n) || n < 1 || n > 1000);
  const empty = n === null && !until;
  const save = useMutation({
    mutationFn: () => setHoldRelease(client.id, { orders: n, until: until || null, note: note.trim() || null }),
    onSuccess: (res) => {
      onSaved(res.client);
      toast.success(`Hold released for ${client.name}`, { description: res.client.csmUser ? `${res.client.csmUser.name} has been told.` : undefined });
      onClose();
    },
    onError: (err) => toast.error(friendlyError(err, "Could not release the hold")),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Release the hold on {client.name}</DialogTitle>
          <DialogDescription>
            Every CSM of this client may open new orders while it is on hold: for a number of orders, until a date, or both (whichever runs out first).
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="rel-orders">Number of orders</Label>
            <Input id="rel-orders" type="number" min={1} max={1000} value={orders} onChange={(e) => setOrders(e.target.value)} placeholder="No limit" aria-invalid={badCount} />
            {badCount && <p className="text-xs text-destructive">A whole number from 1 to 1000.</p>}
          </div>
          <div className="grid gap-2">
            <Label htmlFor="rel-until">Last day</Label>
            <Input id="rel-until" type="date" min={todayIST()} value={until} onChange={(e) => setUntil(e.target.value)} />
          </div>
          <div className="grid gap-2 sm:col-span-2">
            <Label htmlFor="rel-note">Note <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Textarea id="rel-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} placeholder="e.g. Payment promised by Friday" />
          </div>
        </div>
        {empty && <p className="text-xs text-muted-foreground">Give a number of orders, a last day, or both.</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={empty || badCount || save.isPending}>
            {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} Release
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
