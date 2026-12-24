import { ClientName, useShortClient } from "@/components/common/ClientName";
import { MachineParts } from "@/components/production/MachinePicker";
import { DesignPath } from "@/components/production/DesignPath";
import { AgeBadge, AssignedAt, NO_FILTERS, WorkFilterBar, ageMatches, lateEdge, whoMatches, type WorkFilters } from "@/components/production/my-work";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Cog, Loader2, PlayCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CsmTag } from "@/components/orders/CsmTag";
import { fetchMyMachineQueue, lineSize, rejectLine, startLine, type MachineLine } from "@/api/machines";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { Link } from "@tanstack/react-router";
import { useRowLink } from "@/hooks/useRowLink";

/** Cards drawn at once; hundreds of them freeze a phone. */
const PAGE = 24;

/**
 * The operator's machine queue: lines waiting on any of their machines. Starting one takes it (it joins
 * "my queue"); rejecting sends it to the Production Manager with the reason.
 */
export function MachineQueuePanel({ filters: shared }: {
  /** The page's own search and filters. Left out, the panel shows its own. */
  filters?: WorkFilters;
}) {
  const [own, setOwn] = useState(NO_FILTERS);
  const filters = shared ?? own;
  const [limit, setLimit] = useState(PAGE);
  const linkProps = useRowLink();
  const short = useShortClient();
  /** One of the operator's machines, or all of them. */
  const [machineId, setMachineId] = useState<number | null>(null);
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState<MachineLine | null>(null);
  const [reason, setReason] = useState("");
  const { data, isLoading } = useQuery({ queryKey: ["machine-queue"], queryFn: fetchMyMachineQueue, refetchInterval: 30_000 });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["machine-queue"] });
    qc.invalidateQueries({ queryKey: ["orders"] });
    qc.invalidateQueries({ queryKey: ["production"] });
  };
  const start = useMutation({
    mutationFn: (l: MachineLine) => startLine(l.id, l.machine_id ?? undefined),
    onSuccess: () => {
      refresh();
      toast.success("Line is yours", { description: "It is now in your queue. Mark it finished there." });
    },
    onError: (e) => {
      refresh();
      toast.error("Not started", { description: friendlyError(e) });
    },
  });
  const reject = useMutation({
    mutationFn: (v: { line: MachineLine; reason: string }) => rejectLine(v.line.id, v.reason, v.line.machine_id ?? undefined),
    onSuccess: () => {
      refresh();
      setRejecting(null);
      toast.success("Sent to the Production Executive");
    },
    onError: (e) => toast.error("Not sent", { description: friendlyError(e) }),
  });

  if (isLoading) return null;
  if (!data?.machines?.length) {
    return (
      <section className="surface-panel mb-6 flex items-center gap-3 p-4 text-sm text-muted-foreground">
        <Cog className="h-5 w-5" aria-hidden /> You have no machine yet. The Production Executive gives each operator their machines; lines for them then wait here.
      </section>
    );
  }
  const machines = data.machines;
  const machineName = (id: number | null) => machines.find((m) => m.id === id)?.name ?? "machine";
  const needle = filters.q.trim().toLowerCase();
  const matching = data.lines.filter(
    (l) =>
      (filters.media === "all" || l.media === filters.media) &&
      ageMatches(filters.age, l.order.date) &&
      whoMatches(filters, l.order) &&
      (!needle ||
        [l.order.order_no, l.order.client_name, short(l.order.client_name), l.order.creator_name, l.media, l.orderStore?.store_name, l.orderStore?.location].some((v) =>
          (v ?? "").toLowerCase().includes(needle),
        )),
  );
  const lines = machineId ? matching.filter((l) => l.machine_id === machineId) : matching;
  return (
    <section className="surface-panel mb-6 p-3 sm:p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Cog className="h-4 w-4 text-primary" aria-hidden /> {machines.length === 1 ? `${machines[0]!.name} queue` : "Machine queue"}
          <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-bold text-primary">{lines.length}</span>
        </h2>
        <p className="text-xs text-muted-foreground">The first operator to start a line takes it.</p>
      </div>
      {!shared && data.lines.length > 0 && <WorkFilterBar value={own} onChange={setOwn} orders={[]} label="Search the machine queue" />}
      {machines.length > 1 && (
        <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Machine">
          {[null, ...machines.map((m) => m.id)].map((id) => (
            <button
              key={id ?? "all"}
              type="button"
              aria-pressed={machineId === id}
              onClick={() => setMachineId(id)}
              className={cn(
                "min-h-8 rounded-full border px-3 text-xs font-medium transition-colors",
                machineId === id ? "border-primary bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:text-foreground",
              )}
            >
              {id ? machineName(id) : "All machines"}{" "}
              <span className="tabular-nums">({id ? matching.filter((l) => l.machine_id === id).length : matching.length})</span>
            </button>
          ))}
        </div>
      )}
      {lines.length === 0 ? (
        <p className="text-sm text-muted-foreground">{data.lines.length > lines.length ? "No waiting line matches." : "Nothing waiting on your machines."}</p>
      ) : (
        <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
          {lines.slice(0, limit).map((l) => {
            const { className: linkClass, ...open } = linkProps({ to: "/production/orders/$id", params: { id: String(l.order.id) } });
            return (
              <li key={`${l.id}-${l.machine_id}`} {...open} className={cn("grid gap-2 rounded-xl border bg-card p-3 transition-colors hover:border-primary/40", lateEdge(l.order.date, false), linkClass)}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <Link to="/production/orders/$id" params={{ id: String(l.order.id) }} className="font-mono text-sm font-semibold text-primary hover:underline">
                        {l.order.order_no}
                      </Link>
                      <CsmTag id={l.order.created_by} name={l.order.creator_name} compact />
                    </div>
                    <div className="truncate text-xs text-muted-foreground" title={l.order.client_name}>
                      <ClientName name={l.order.client_name} />
                      {l.orderStore ? ` · ${l.orderStore.store_name}` : ""}
                    </div>
                  </div>
                  <AgeBadge date={l.order.date} />
                </div>
                <div className="text-sm">
                  <span className="font-medium">{l.media}</span>{" "}
                  <span className="whitespace-nowrap tabular-nums text-muted-foreground">
                    <span className="whitespace-nowrap">{lineSize(l)}</span> · {Number(l.total_sft).toFixed(2)} sft
                  </span>
                  {machines.length > 1 && <span className="ml-1.5 rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">{machineName(l.machine_id)}</span>}
                </div>
                <MachineParts parts={l.parts} />
                <AssignedAt at={l.machine_assigned_at} />
                <DesignPath path={l.order.design_path} />
                <div data-actions="" className="flex gap-2">
                  <Button size="sm" className="flex-1" disabled={start.isPending} onClick={() => start.mutate(l)}>
                    {start.isPending && start.variables === l ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <PlayCircle className="mr-1.5 h-4 w-4" />}
                    Start
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setReason("");
                      setRejecting(l);
                    }}
                  >
                    <Ban className="mr-1.5 h-4 w-4" /> Reject
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {lines.length > limit && (
        <div className="pt-3 text-center">
          <Button variant="outline" size="sm" onClick={() => setLimit((n) => n + PAGE)}>
            Show {Math.min(PAGE, lines.length - limit)} more of {lines.length - limit} lines
          </Button>
        </div>
      )}
      <Dialog open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject {rejecting?.media} on {rejecting?.order.order_no}?</DialogTitle>
            <DialogDescription>It leaves the {machineName(rejecting?.machine_id ?? null)} queue and goes to the Production Executive.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="reject-line-reason">Reason *</Label>
            <Textarea id="reject-line-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Needs the UV machine" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejecting(null)}>
              Back
            </Button>
            <Button
              variant="destructive"
              disabled={reject.isPending || reason.trim().length < 3}
              onClick={() => rejecting && reject.mutate({ line: rejecting, reason: reason.trim() })}
            >
              {reject.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
