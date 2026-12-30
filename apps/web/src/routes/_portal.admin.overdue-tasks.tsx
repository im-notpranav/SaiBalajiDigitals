import { BranchTag } from "@/components/orders/BranchTag";
import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { AlarmClock, BellRing, CheckCircle2, Cog, Loader2, PackageCheck, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { todayIST } from "@/api/allocation";
import { fetchMachines, machinesOfBranch } from "@/api/machines";
import { markStoresInstalled, setItemsMachines } from "@/api/orders";
import { fetchOverdueTasks, remindOverdueTask, type OverdueTask } from "@/api/overdueTasks";
import { JobDialog } from "@/components/allocation/JobDialog";
import { ClientName } from "@/components/common/ClientName";
import { NoMatch, useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { ProductionCompleteDialog } from "@/components/orders/ProductionCompleteDialog";
import { MachinePicker } from "@/components/production/MachinePicker";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { friendlyError } from "@/lib/friendly-error";
import { STAGE_ORDER, STAGE_STYLES } from "@/lib/order-stage";
import { cn } from "@/lib/utils";

type Stage = OverdueTask["stage"];
const STAGES = STAGE_ORDER.filter((s): s is Stage => s !== "completed");

export const Route = createFileRoute("/_portal/admin/overdue-tasks")({
  head: () => ({ meta: [{ title: "Overdue Tasks — SBD BMS" }] }),
  validateSearch: (s: Record<string, unknown>): { stage?: Stage } => ({ stage: STAGES.find((k) => k === s.stage) }),
  component: OverdueTasksPage,
});

const day = (iso: string) => format(new Date(iso), "dd MMM yyyy");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What an order still waits for, in a few words. */
function waitsFor(o: OverdueTask): string {
  if (o.lines_total === 0) return "No stores or lines added yet";
  switch (o.stage) {
    case "unassigned":
      return `${plural(o.lines_no_machine.length, "line")} waiting for a machine`;
    case "production":
      return `${plural(o.lines_to_make, "line")} still to be made`;
    case "installation":
      return `${o.stores_open.length} of ${plural(o.stores_total, "store")} to install${o.open_jobs ? `, ${plural(o.open_jobs, "job")} open` : ", no team assigned"}`;
    case "billing":
      return "Installed, waiting for its bill";
    case "payment":
      return "Billed, waiting for payment";
  }
}

/** Who a reminder goes to, matching the API's own rule. */
const reminds = (o: OverdueTask) => {
  if (o.lines_total === 0 || o.stage === "installation") return "the CSM";
  return o.stage === "billing" || o.stage === "payment" ? "Accounts and the CSM" : "the Production Executive and the CSM";
};

type Action = "machine" | "made" | "team" | "install" | "remind";

/**
 * Orders more than 15 days old and the stage each is stuck in, with that stage's own shortcut on
 * the row (owner, 2026-12-26). Bills and payments belong to Accounts, so there it is a reminder.
 */
function OverdueTasksPage() {
  const { stage } = Route.useSearch();
  const navigate = Route.useNavigate();
  const qc = useQueryClient();
  const [open, setOpen] = useState<{ action: Action; order: OverdueTask } | null>(null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["overdue-tasks"], queryFn: fetchOverdueTasks, refetchInterval: 60_000 });
  const all = data?.orders ?? [];
  const t = useTableTools(
    stage ? all.filter((o) => o.stage === stage) : all,
    {
      Order: (o) => o.order_no,
      Client: (o) => o.client_name,
      CSM: (o) => o.csm,
      Date: { date: (o) => o.date },
      Age: { number: (o) => o.days, unit: "days" },
      Stage: (o) => STAGE_STYLES[o.stage].label,
    },
    { more: (o) => o.locations, placeholder: "Search order, client, CSM or location" },
  );
  const close = () => setOpen(null);
  const done = () => {
    close();
    void qc.invalidateQueries({ queryKey: ["overdue-tasks"] });
    void qc.invalidateQueries({ queryKey: ["orders"] });
  };
  const is = (action: Action) => (open?.action === action ? open.order : null);

  const actions = (order: OverdueTask) => {
    const go = (action: Action) => () => setOpen({ action, order });
    return (
      <div className="flex flex-wrap gap-1.5">
        {order.lines_no_machine.length > 0 && (
          <Button size="sm" variant={order.stage === "unassigned" ? "default" : "outline"} onClick={go("machine")}><Cog aria-hidden /> Give machine</Button>
        )}
        {order.lines_to_make > order.lines_flagged && (
          <Button size="sm" variant={order.stage === "production" ? "default" : "outline"} onClick={go("made")}><CheckCircle2 aria-hidden /> Mark made</Button>
        )}
        {order.stage === "installation" && (
          <>
            <Button size="sm" variant={order.open_jobs ? "outline" : "default"} onClick={go("team")}><UserPlus aria-hidden /> Assign team</Button>
            {order.stores_open.length > 0 && (
              <Button size="sm" variant={order.open_jobs ? "default" : "outline"} onClick={go("install")}><PackageCheck aria-hidden /> Mark installed</Button>
            )}
          </>
        )}
        <Button size="sm" variant={order.stage === "billing" || order.stage === "payment" ? "default" : "outline"} onClick={go("remind")}><BellRing aria-hidden /> Remind</Button>
      </div>
    );
  };
  const orderNo = (o: OverdueTask) => (
    <Link to="/admin/orders/$id" params={{ id: String(o.id) }} className="font-mono text-xs font-semibold text-primary hover:underline">{o.order_no}<BranchTag of={o} /></Link>
  );
  const stageCell = (o: OverdueTask) => (
    <>
      <span className={cn("inline-block whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-medium", STAGE_STYLES[o.stage].badge)}>{STAGE_STYLES[o.stage].label}</span>
      <span className="mt-0.5 block text-xs text-muted-foreground">
        {waitsFor(o)}
        {o.stage_since && `, since ${day(o.stage_since)}`}
      </span>
      {o.lines_flagged > 0 && <span className="block text-xs text-destructive">{plural(o.lines_flagged, "flagged line")} on hold with the Admin</span>}
    </>
  );
  const age = (o: OverdueTask) => (
    <span className={cn("whitespace-nowrap font-semibold tabular-nums", o.days > 30 ? "text-destructive" : "text-brand-orange")}>{o.days}D</span>
  );
  const TH = "whitespace-nowrap px-3 py-2.5 text-left text-xs font-medium text-muted-foreground";
  const TD = "px-3 py-2.5 align-top text-sm";

  return (
    <>
      <PageHeader
        title="Overdue Tasks"
        description={`Open orders more than ${data?.after_days ?? 15} days old, the oldest first, with the stage each is stuck in.`}
        crumbs={[{ label: "Overdue Tasks" }]}
      />
      {isLoading ? (
        <LoadingState />
      ) : !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : all.length === 0 ? (
        <EmptyState icon={AlarmClock} title="Nothing is overdue" description={`No open order is more than ${data.after_days} days old.`} />
      ) : (
        <section className="surface-panel overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b p-3">
            <ViewTabs<Stage | "all">
              label="Stage"
              views={[{ key: "all", label: "All" }, ...STAGES.map((key) => ({ key, label: STAGE_STYLES[key].label }))]}
              value={stage ?? "all"}
              counts={{ all: all.length, ...Object.fromEntries(STAGES.map((s) => [s, all.filter((o) => o.stage === s).length])) }}
              onChange={(k) => navigate({ search: { stage: k === "all" ? undefined : k }, replace: true })}
            />
            <div className="min-w-64 flex-1">{t.bar}</div>
          </div>
          <ul className="divide-y lg:hidden">
            {t.rows.length === 0 && <li className="p-6 text-center text-sm text-muted-foreground">No overdue order here.</li>}
            {t.rows.map((o) => (
              <li key={o.id} className="grid gap-2 p-3 text-sm">
                <div className="flex items-center justify-between gap-2">{orderNo(o)}{age(o)}</div>
                <div className="text-xs text-muted-foreground"><ClientName name={o.client_name} /> · {o.csm} · {day(o.date)}</div>
                <div>{stageCell(o)}</div>
                {actions(o)}
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto lg:block">
            <table className="w-full">
              <thead>
                <tr className="border-b bg-muted/30">
                  {["Order", "Client", "CSM", "Date", "Age", "Stage"].map((h) => <th key={h} className={TH}>{h}{t.filter(h)}</th>)}
                  <th className={TH}>Shortcuts</th>
                </tr>
              </thead>
              <tbody>
                {t.rows.length === 0 && <NoMatch cols={7} />}
                {t.rows.map((o) => (
                  <tr key={o.id} className="border-b last:border-0 hover:bg-muted/20">
                    <td className={TD}>{orderNo(o)}</td>
                    <td className={TD}><ClientName name={o.client_name} /><span className="block max-w-48 truncate text-xs text-muted-foreground" title={o.locations}>{o.locations}</span></td>
                    <td className={TD}>{o.csm}</td>
                    <td className={cn(TD, "whitespace-nowrap")}>{day(o.date)}</td>
                    <td className={TD}>{age(o)}</td>
                    <td className={cn(TD, "min-w-44")}>{stageCell(o)}</td>
                    <td className={TD}>{actions(o)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <ProductionCompleteDialog request={is("made") && [{ order_id: is("made")!.id }]} what={is("made")?.order_no ?? ""} onClose={close} onDone={done} />
      <JobDialog open={!!is("team")} defaultDate={todayIST()} defaultOrderNo={is("team")?.order_no} onClose={done} />
      {is("machine") && <MachineDialog order={is("machine")!} onClose={close} onDone={done} />}
      {is("install") && <InstallDialog order={is("install")!} onClose={close} onDone={done} />}
      {is("remind") && <RemindDialog order={is("remind")!} onClose={close} onDone={done} />}
    </>
  );
}

interface DialogProps {
  order: OverdueTask;
  onClose: () => void;
  onDone: () => void;
}

/** A tick list, everything ticked to begin with. */
function Ticks({ rows, value, onChange }: { rows: { id: number; label: string }[]; value: number[]; onChange: (ids: number[]) => void }) {
  return (
    <ul className="max-h-64 divide-y overflow-y-auto rounded-lg border">
      {rows.map((r) => (
        <li key={r.id}>
          <label className="flex min-h-10 cursor-pointer items-center gap-2.5 px-3 py-2 text-sm hover:bg-muted/40">
            <Checkbox checked={value.includes(r.id)} onCheckedChange={(on) => onChange(on === true ? [...value, r.id] : value.filter((id) => id !== r.id))} />
            {r.label}
          </label>
        </li>
      ))}
    </ul>
  );
}

function MachineDialog({ order, onClose, onDone }: DialogProps) {
  const [lines, setLines] = useState(() => order.lines_no_machine.map((l) => l.id));
  const [machines, setMachines] = useState<number[]>([]);
  const list = useQuery({ queryKey: ["machines"], queryFn: fetchMachines });
  const save = useMutation({
    mutationFn: () => setItemsMachines(order.id, lines, machines),
    onSuccess: (r) => {
      toast.success(`${plural(r.updated, "line")} given to the machine`);
      onDone();
    },
    onError: (err) => toast.error(friendlyError(err, "Could not give the machine")),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Give {order.order_no} a machine</DialogTitle>
          <DialogDescription>The ticked lines go to that machine&apos;s operators.</DialogDescription>
        </DialogHeader>
        <Ticks rows={order.lines_no_machine} value={lines} onChange={setLines} />
        <MachinePicker machines={machinesOfBranch(list.data?.machines ?? [], order.branch_id).filter((m) => m.is_active)} value={machines} onPick={setMachines} disabled={list.isLoading} label="Machine" />
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!lines.length || !machines.length || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="animate-spin" aria-hidden />} Give machine
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function InstallDialog({ order, onClose, onDone }: DialogProps) {
  const [stores, setStores] = useState(() => order.stores_open.map((s) => s.id));
  const save = useMutation({
    mutationFn: () => markStoresInstalled(order.id, stores),
    onSuccess: (r) => {
      const left = r.skipped.map((s) => `${s.store_name}: ${s.reason}`).join(" ");
      if (r.installed) toast.success(`${plural(r.installed, "store")} marked installed`, { description: left || undefined });
      else toast.error("No store was marked installed", { description: left || undefined });
      onDone();
    },
    onError: (err) => toast.error(friendlyError(err, "Could not mark it installed")),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Mark {order.order_no} installed</DialogTitle>
          <DialogDescription>Tick the stores where the work is up. When every store is done, the order moves on to billing.</DialogDescription>
        </DialogHeader>
        <Ticks rows={order.stores_open.map((s) => ({ id: s.id, label: `${s.s_no}. ${s.store_name}, ${s.location}` }))} value={stores} onChange={setStores} />
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!stores.length || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="animate-spin" aria-hidden />} Mark {plural(stores.length, "store")} installed
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RemindDialog({ order, onClose, onDone }: DialogProps) {
  const [message, setMessage] = useState("");
  const save = useMutation({
    mutationFn: () => remindOverdueTask(order.id, message.trim()),
    onSuccess: (r) => {
      toast.success(`Reminder sent to ${r.told.join(" and ")}`);
      onDone();
    },
    onError: (err) => toast.error(friendlyError(err, "Could not send the reminder")),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remind about {order.order_no}</DialogTitle>
          <DialogDescription>Goes to {reminds(order)} as a notification, and is kept in the order&apos;s notes.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="ot-message">Message (optional)</Label>
          <Textarea id="ot-message" value={message} onChange={(e) => setMessage(e.target.value)} maxLength={500} placeholder="e.g. Please finish this today" />
        </div>
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="animate-spin" aria-hidden />} Send reminder
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
