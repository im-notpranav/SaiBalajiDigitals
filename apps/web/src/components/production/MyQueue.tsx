import { NameText } from "@/components/common/NameText";
import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Cog, CornerUpLeft, Flag, Loader2, ShieldCheck, Zap } from "lucide-react";
import { toast } from "sonner";
import { rejectLine, type MyLine } from "@/api/machines";
import { completeOrderItem } from "@/api/orders";
import { ClientName, useShortClient } from "@/components/common/ClientName";
import { Size } from "@/components/common/Size";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { CsmTag } from "@/components/orders/CsmTag";
import { OrderViewToggle, SimpleOrder, storeNo } from "@/components/orders/SimpleOrder";
import { DesignPath } from "@/components/production/DesignPath";
import { MachineParts } from "@/components/production/MachinePicker";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useRowLink } from "@/hooks/useRowLink";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { useOrderView } from "@/lib/use-order-view";
import { cn } from "@/lib/utils";
import { AgeBadge, AssignedAt, NO_FILTERS, WorkFilterBar, anyFilter, lateEdge, lineMatches, useMyQueue } from "./my-work";

/** Orders drawn at once in the detailed view; a very long queue would freeze a phone. */
const ORDERS_SHOWN = 20;
export const lineKey = (l: MyLine) => `${l.id}-${l.machine_id}`;
const chip = (on: boolean) =>
  cn(
    "min-h-9 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    on ? "border-primary bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:text-foreground",
  );

/** Refreshes every list a finished or returned line leaves. */
export function useRefreshWork() {
  const qc = useQueryClient();
  return () => Promise.all([["my-queue"], ["orders"], ["order"], ["production"]].map((queryKey) => qc.invalidateQueries({ queryKey })));
}

/** Urgent, warranty and on hold, with the reasons given. */
export function LineTags({ line: l }: { line: MyLine }) {
  if (!l.urgent && !l.warranty && !l.is_flagged && !l.redo_reason) return null;
  const tag = "inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold";
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
      {l.urgent && <span className={cn(tag, "bg-destructive text-destructive-foreground")}><Zap className="h-3 w-3" aria-hidden /> Urgent</span>}
      {l.warranty && <span className={cn(tag, "bg-info/15 text-info")}><ShieldCheck className="h-3 w-3" aria-hidden /> Under warranty</span>}
      {l.is_flagged && <span className={cn(tag, "bg-destructive/10 text-destructive")}><Flag className="h-3 w-3" aria-hidden /> On hold</span>}
      {l.redo_reason && <span className="text-muted-foreground">Made again: {l.redo_reason}</span>}
      {l.is_flagged && l.flag_reason && <span className="text-muted-foreground">{l.flag_reason}</span>}
    </span>
  );
}

/**
 * The operator's one list (owner, 2026-12-29): work on their machines and work given to them, marked
 * complete directly. Urgent reprints first, then the oldest line, in the order the server sends.
 */
export function MyQueue({ held, onHeld }: { held: boolean; onHeld: (held: boolean) => void }) {
  const { user } = useAuth();
  const short = useShortClient();
  const link = useRowLink();
  const refresh = useRefreshWork();
  const [view, setView] = useOrderView(user?.role);
  const [filters, setFilters] = useState(NO_FILTERS);
  const [machineId, setMachineId] = useState<number | null>(null);
  const [limit, setLimit] = useState(ORDERS_SHOWN);
  const [returning, setReturning] = useState<MyLine | null>(null);
  const { data, isLoading, error, refetch } = useMyQueue();

  const mark = useMutation({
    mutationFn: ({ line, done }: { line: MyLine; done: boolean }) => completeOrderItem(line.order.id, line.id, done, done ? (line.machine_id ?? undefined) : undefined),
    onSuccess: (_res, { line, done }) => {
      if (!done) return void toast.success("Back in your queue");
      toast.success("Marked complete", {
        description: `${line.order.order_no}, ${line.media}`,
        action: { label: "Undo", onClick: () => mark.mutate({ line, done: false }) },
      });
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
    // Also after a refusal: another operator may have completed the line.
    onSettled: refresh,
  });

  const machines = data?.machines ?? [];
  const lines = data?.lines;
  const matching = useMemo(() => (lines ?? []).filter((l) => lineMatches(filters, l, short)), [lines, filters, short]);
  const onMachine = matching.filter((l) => !machineId || l.machine_id === machineId);
  const shown = useMemo(
    () => matching.filter((l) => (!machineId || l.machine_id === machineId) && (!held || l.is_flagged)),
    [matching, machineId, held],
  );
  const orders = useMemo(() => {
    const groups = new Map<number, MyLine[]>();
    for (const l of shown) groups.set(l.order.id, [...(groups.get(l.order.id) ?? []), l]);
    return [...groups.values()];
  }, [shown]);

  if (isLoading) return <LoadingState label="Loading your queue…" />;
  if (!data) return <ErrorState title="Couldn't load your queue" error={error} onRetry={() => refetch()} />;

  const all = data.lines;
  const toggle = <OrderViewToggle value={view} onChange={setView} />;
  const open = (l: MyLine) => link({ to: "/production/orders/$id", params: { id: String(l.order.id) } });
  const orderLink = (l: MyLine) => (
    <Link to="/production/orders/$id" params={{ id: String(l.order.id) }} className="whitespace-nowrap font-mono text-sm font-semibold text-primary hover:underline">
      {l.order.order_no}
    </Link>
  );
  const size = (l: MyLine) => <Size w={l.width_inches} h={l.height_inches} unit="in" />;

  const actions = (l: MyLine) => {
    const saving = mark.isPending && mark.variables?.line.id === l.id && mark.variables.line.machine_id === l.machine_id;
    const what = `${l.media}, line ${l.s_no} of ${l.order.order_no}`;
    return (
      <div data-actions="" className="flex items-center justify-end gap-1.5 max-md:[&>button]:h-11 max-md:[&>button]:flex-1">
        <Button size="sm" variant="ghost" className="text-orange-700 hover:bg-orange-500/10 hover:text-orange-800 dark:text-orange-300" disabled={saving} aria-label={`Send back ${what}`} title="Not yours to do? Send it back to the Production Executive" onClick={() => setReturning(l)}>
          <CornerUpLeft className="mr-1 h-3.5 w-3.5" aria-hidden /> Send back
        </Button>
        <Button size="sm" disabled={saving || l.is_flagged} aria-label={`Mark complete ${what}`} title={l.is_flagged ? "On hold: an admin must clear it first" : undefined} onClick={() => mark.mutate({ line: l, done: true })}>
          {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />} Mark complete
        </Button>
      </div>
    );
  };

  /** The lines: cards on a phone, a table from `md` up. `whole` adds the order and store to each. */
  const table = (rows: MyLine[], whole: boolean) => (
    <>
      <ul className="divide-y md:hidden">
        {rows.map((l) => {
          const { className, ...row } = whole ? open(l) : {};
          return (
            <li key={lineKey(l)} {...row} className={cn("grid gap-1.5 px-2 py-3 text-sm", whole && lateEdge(l.since, false), className)}>
              {whole && (
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    {orderLink(l)} <CsmTag id={l.order.created_by} name={l.order.creator_name} compact />
                    <div className="truncate text-xs text-muted-foreground"><ClientName name={l.order.client_name} /></div>
                    {l.orderStore && <div className="truncate text-xs text-muted-foreground">{storeNo(l.orderStore)} {l.orderStore.store_name}, <NameText>{l.orderStore.location}</NameText></div>}
                  </div>
                  <AgeBadge date={l.since} />
                </div>
              )}
              <div>
                <span className="text-muted-foreground">{l.s_no}. </span>
                <span className="font-medium"><NameText>{l.media}</NameText></span>
                <div className="text-xs tabular-nums text-muted-foreground">
                  {size(l)} · Qty {Number(l.qty)} · {Number(l.total_sft).toFixed(2)} sft{l.machine && ` · ${l.machine.name}`}
                </div>
                <LineTags line={l} />
                <MachineParts parts={l.parts} className="mt-1" />
              </div>
              {whole && <DesignPath path={l.order.design_path} />}
              {actions(l)}
            </li>
          );
        })}
      </ul>
      <div className="hidden md:block">
        <Table>
          <TableHeader>
            <TableRow className="[&>th]:h-9 [&>th]:whitespace-nowrap [&>th]:px-2">
              {whole && <TableHead>Order</TableHead>}
              {whole && <TableHead>Store</TableHead>}
              <TableHead className="w-10 text-center">#</TableHead>
              <TableHead>Media</TableHead>
              <TableHead className="text-right">Size (in)</TableHead>
              <TableHead className="text-right">Qty</TableHead>
              <TableHead className="text-right">Total Sft</TableHead>
              <TableHead>Machine</TableHead>
              <TableHead>Age</TableHead>
              <TableHead className="text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((l) => {
              const { className, ...row } = whole ? open(l) : {};
              return (
                <TableRow key={lineKey(l)} {...row} className={cn("[&>td]:px-2 [&>td]:py-1.5", className)}>
                  {whole && (
                    <TableCell>
                      {orderLink(l)} <CsmTag id={l.order.created_by} name={l.order.creator_name} compact />
                      <div className="text-xs text-muted-foreground"><ClientName name={l.order.client_name} /></div>
                    </TableCell>
                  )}
                  {whole && (
                    <TableCell className="text-xs">
                      {l.orderStore && (
                        <>
                          <span className="font-mono font-semibold text-primary">{storeNo(l.orderStore)}</span> {l.orderStore.store_name}
                          <div className="text-muted-foreground"><NameText>{l.orderStore.location}</NameText></div>
                        </>
                      )}
                    </TableCell>
                  )}
                  <TableCell className="text-center text-muted-foreground">{l.s_no}</TableCell>
                  <TableCell>
                    <span className="font-medium"><NameText>{l.media}</NameText></span>
                    <LineTags line={l} />
                    <MachineParts parts={l.parts} className="mt-1" />
                    {whole && <DesignPath path={l.order.design_path} className="mt-1" />}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-right tabular-nums">{size(l)}</TableCell>
                  <TableCell className="text-right tabular-nums">{Number(l.qty)}</TableCell>
                  <TableCell className="text-right tabular-nums">{Number(l.total_sft).toFixed(2)}</TableCell>
                  <TableCell className="text-xs">{l.machine?.name ?? "Given to you"}</TableCell>
                  <TableCell><AgeBadge date={l.since} /></TableCell>
                  <TableCell>{actions(l)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </>
  );

  return (
    <>
      {machines.length === 0 && (
        <p className="surface-panel mb-4 flex items-center gap-3 p-4 text-sm text-muted-foreground">
          <Cog className="h-5 w-5 shrink-0" aria-hidden /> You have no machine yet. The Production Executive gives each operator their machines; the lines on them then show here.
        </p>
      )}
      {all.length > 0 && <WorkFilterBar value={filters} onChange={setFilters} lines={all} label="Search my queue" />}
      {all.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show lines">
            <button type="button" aria-pressed={!held} onClick={() => onHeld(false)} className={chip(!held)}>
              To do <span className="tabular-nums">({onMachine.length})</span>
            </button>
            <button type="button" aria-pressed={held} onClick={() => onHeld(true)} className={chip(held)}>
              On hold <span className="tabular-nums">({onMachine.filter((l) => l.is_flagged).length})</span>
            </button>
          </div>
          {machines.length > 1 && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Machine">
              {[null, ...machines].map((m) => (
                <button key={m?.id ?? "all"} type="button" aria-pressed={machineId === (m?.id ?? null)} onClick={() => setMachineId(m?.id ?? null)} className={chip(machineId === (m?.id ?? null))}>
                  {m?.name ?? "All machines"} <span className="tabular-nums">({m ? matching.filter((l) => l.machine_id === m.id).length : matching.length})</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {shown.length === 0 ? (
        <EmptyState
          icon={CheckCircle2}
          title={all.length === 0 ? "Nothing left to do" : anyFilter(filters) || machineId ? "No line matches your search and filters" : "None of your lines are on hold"}
        />
      ) : view === "simple" ? (
        <section className="surface-panel overflow-hidden p-0" aria-label="My lines">
          <SimpleOrder asGiven items={shown} storeOf={(l) => l.orderStore ?? undefined} toggle={toggle} table={(rows) => table(rows, true)} />
        </section>
      ) : (
        <div className="space-y-4">
          <div>{toggle}</div>
          {orders.slice(0, limit).map((rows) => {
            const first = rows[0]!;
            const { className, ...row } = open(first);
            const stores = new Map<number, MyLine[]>();
            for (const l of rows) stores.set(l.orderStore?.s_no ?? 0, [...(stores.get(l.orderStore?.s_no ?? 0) ?? []), l]);
            return (
              <section key={first.order.id} className={cn("surface-panel overflow-hidden p-0", lateEdge(first.since, false))} aria-label={`Order ${first.order.order_no}`}>
                <div {...row} className={cn("flex flex-wrap items-start justify-between gap-3 border-b p-3 transition-colors hover:bg-muted/40 sm:p-4", className)}>
                  <div className="min-w-0">
                    {orderLink(first)} <CsmTag id={first.order.created_by} name={first.order.creator_name} withIcon className="text-xs" />
                    <p className="mt-0.5 text-sm text-muted-foreground"><ClientName name={first.order.client_name} /></p>
                    <AssignedAt at={first.given_at} className="mt-1" />
                    <DesignPath path={first.order.design_path} className="mt-2" />
                  </div>
                  <div className="grid justify-items-end gap-1 text-xs">
                    <AgeBadge date={first.since} />
                    <span className="font-semibold tabular-nums">{rows.length} {rows.length === 1 ? "line" : "lines"} to do</span>
                  </div>
                </div>
                {[...stores.entries()].sort(([a], [b]) => a - b).map(([no, list]) => {
                  const s = list[0]!.orderStore;
                  return (
                    <div key={no} className="border-b last:border-0">
                      {s && (
                        <h3 className="bg-blue-500/5 px-3 py-2 text-sm sm:px-4">
                          <span className="font-mono text-xs font-semibold text-primary">{storeNo(s)}</span> <span className="font-medium">{s.store_name}</span>
                          <span className="text-muted-foreground"> · <NameText>{s.location}</NameText></span>
                        </h3>
                      )}
                      <div className="px-1 sm:px-2">{table(list, false)}</div>
                    </div>
                  );
                })}
              </section>
            );
          })}
          {orders.length > limit && (
            <div className="text-center">
              <Button variant="outline" size="sm" onClick={() => setLimit((v) => v + ORDERS_SHOWN)}>
                Show {Math.min(ORDERS_SHOWN, orders.length - limit)} more of {orders.length - limit} orders
              </Button>
            </div>
          )}
        </div>
      )}
      <SendBackDialog line={returning} onClose={() => setReturning(null)} />
    </>
  );
}

/**
 * Sending back a line they can't make: the reason goes to every Production Executive, and the line
 * leaves the machine's queue until it is given to a machine again.
 */
function SendBackDialog({ line, onClose }: { line: MyLine | null; onClose: () => void }) {
  const refresh = useRefreshWork();
  const [reason, setReason] = useState("");
  const close = () => {
    setReason("");
    onClose();
  };
  const send = useMutation({
    mutationFn: (l: MyLine) => rejectLine(l.id, reason.trim(), l.machine_id ?? undefined),
    onSuccess: () => {
      toast.success("Sent back to the Production Executive");
      close();
    },
    onError: (e) => toast.error("Could not send it back", { description: friendlyError(e) }),
    onSettled: refresh,
  });
  const ok = reason.trim().length >= 3;
  return (
    <Dialog open={line !== null} onOpenChange={(o) => !o && !send.isPending && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send this line back?</DialogTitle>
          <DialogDescription>
            {line && `${line.order.order_no}, line ${line.s_no}: ${line.media}. It leaves the ${line.machine ? `${line.machine.name} queue` : "queue"} and the Production Executive is told why.`}
          </DialogDescription>
        </DialogHeader>
        <form
          id="send-back-form"
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (ok && line && !send.isPending) send.mutate(line);
          }}
        >
          <Label htmlFor="send-back-reason">Why can't you do it?</Label>
          <Textarea id="send-back-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Not our media, this is a vinyl job" maxLength={500} rows={3} autoFocus />
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={send.isPending}>Cancel</Button>
          <Button type="submit" form="send-back-form" disabled={!ok || send.isPending}>
            {send.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />} Send back
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
