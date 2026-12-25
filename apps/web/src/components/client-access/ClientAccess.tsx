import { useAuth } from "@/lib/auth-store";
import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { toast } from "sonner";
import { Check, KeyRound, Loader2, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, LoadingState } from "@/components/layout/PageStates";
import { ClientName, useShortClient } from "@/components/common/ClientName";
import {
  approveClientAccess,
  askClientAccess,
  cancelClientAccess,
  fetchBorrowableClients,
  fetchClientAccess,
  rejectClientAccess,
  type ClientAccessAsk,
  type ClientAccessStatus,
} from "@/api/clientAccess";
import { friendlyError } from "@/lib/friendly-error";
import { ReviewDialog } from "@/components/common/ReviewDialog";
import { rowOpen } from "@/hooks/useRowLink";
import { cn } from "@/lib/utils";

const STATUS: Record<ClientAccessStatus, { label: string; cls: string }> = {
  PENDING: { label: "Waiting", cls: "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400" },
  APPROVED: { label: "Approved, not used yet", cls: "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-400" },
  USED: { label: "Used", cls: "border-success/30 bg-success/10 text-success" },
  REJECTED: { label: "Turned down", cls: "border-destructive/30 bg-destructive/10 text-destructive" },
  CANCELLED: { label: "Withdrawn", cls: "border-muted bg-muted text-muted-foreground" },
};

const KEY = ["client-access"];

function StatusTag({ s }: { s: ClientAccessStatus }) {
  return <span className={cn("rounded-full border px-2 py-0.5 text-[11px] font-medium", STATUS[s].cls)}>{STATUS[s].label}</span>;
}

/** One ask, with the buttons the viewer may use on it. */
function AskRow({ a, side }: { a: ClientAccessAsk; side: "decide" | "mine" | "history" }) {
  const short = useShortClient();
  const qc = useQueryClient();
  const self = a.requester.id === useAuth().user?.id;
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const done = () => {
    qc.invalidateQueries({ queryKey: KEY });
    qc.invalidateQueries({ queryKey: ["admin-waiting"] });
  };
  const approve = useMutation({
    mutationFn: () => approveClientAccess(a.id),
    onSuccess: () => { toast.success(`${a.requester.name} may open one order for ${short(a.client.name)}`); done(); },
    onError: (e) => toast.error("Could not approve", { description: friendlyError(e) }),
  });
  const reject = useMutation({
    mutationFn: () => rejectClientAccess(a.id, note.trim()),
    onSuccess: () => { toast.success("Turned down. They have been told why."); setRejecting(false); done(); },
    onError: (e) => toast.error("Could not turn it down", { description: friendlyError(e) }),
  });
  const cancel = useMutation({
    mutationFn: () => cancelClientAccess(a.id),
    onSuccess: () => { toast.success("Withdrawn"); done(); },
    onError: (e) => toast.error("Could not withdraw", { description: friendlyError(e) }),
  });
  const busy = approve.isPending || reject.isPending || cancel.isPending;

  const { className: openClass, ...open } = rowOpen(side === "decide" && !self && a.status === "PENDING" && (() => setReviewing(true)));

  return (
    <li data-focus={a.id} {...open} className={cn("flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3 last:border-0", openClass && "transition-colors hover:bg-muted/40", openClass)}>
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm font-medium">
          <ClientName name={a.client.name} />
          <span className="ml-2 align-middle"><StatusTag s={a.status} /></span>
        </p>
        <p className="text-xs text-muted-foreground">
          {side === "mine" ? <>Asked of {a.owner?.name ?? "its CSM"}</> : <>{a.requester.name} asks{a.owner && side === "history" ? ` ${a.owner.name}` : ""}</>}
          {" · "}
          {format(new Date(a.created_at), "dd MMM, h:mm a")}
        </p>
        {a.reason && <p className="text-xs">Reason: {a.reason}</p>}
        {a.decision_note && <p className="text-xs text-muted-foreground">{a.decider?.name ?? "Answer"}: {a.decision_note}</p>}
        {a.usedOrder && (
          <p className="text-xs">
            Used for <span className="font-mono font-medium">{a.usedOrder.order_no}</span>
          </p>
        )}
      </div>
      <div data-actions={side === "decide" ? "" : undefined} className="flex shrink-0 items-center gap-2">
        {side === "decide" && self && <span>Waiting for another reviewer</span>}
        {side === "decide" && !self && a.status === "PENDING" && (
          <>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setRejecting(true)}>
              <X className="mr-1 h-3.5 w-3.5" aria-hidden /> Turn down
            </Button>
            <Button size="sm" disabled={busy} onClick={() => approve.mutate()}>
              {approve.isPending ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" aria-hidden /> : <Check className="mr-1 h-3.5 w-3.5" aria-hidden />}
              Allow one order
            </Button>
          </>
        )}
        {side === "mine" && a.status === "APPROVED" && (
          <Button asChild size="sm">
            <Link to="/employee/new-order">Open the order</Link>
          </Button>
        )}
        {side === "mine" && (a.status === "PENDING" || a.status === "APPROVED") && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => cancel.mutate()}>
            Withdraw
          </Button>
        )}
      </div>
      <ReviewDialog
        open={reviewing}
        title={`One order for ${short(a.client.name)}`}
        description={`${a.requester.name} asks to open one order for this client.`}
        facts={[
          ["Asked by", a.requester.name],
          ["When", format(new Date(a.created_at), "dd MMM, h:mm a")],
          ["Reason", a.reason],
        ]}
        approveLabel="Allow one order"
        rejectLabel="Turn down"
        busy={busy}
        onApprove={() => approve.mutate(undefined, { onSettled: () => setReviewing(false) })}
        onReject={() => {
          setReviewing(false);
          setRejecting(true);
        }}
        onClose={() => setReviewing(false)}
      />
      <Dialog open={rejecting} onOpenChange={setRejecting}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Turn down {a.requester.name}&rsquo;s ask</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={`why-${a.id}`}>Why? They see this.</Label>
            <Textarea id={`why-${a.id}`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. I will raise it myself tomorrow" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejecting(false)}>Cancel</Button>
            <Button disabled={!note.trim() || reject.isPending} onClick={() => reject.mutate()}>
              {reject.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />} Turn down
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </li>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="overflow-hidden rounded-xl border">
      <header className="border-b bg-muted/30 px-4 py-2.5">
        <h2 className="text-sm font-semibold">{title}</h2>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </header>
      {children}
    </section>
  );
}

/** The CSM's form: pick another CSM's client and ask for one order on it. */
function AskForm() {
  const qc = useQueryClient();
  const { data: clients = [], isLoading } = useQuery({ queryKey: [...KEY, "clients"], queryFn: fetchBorrowableClients });
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const shown = useMemo(() => {
    const t = query.trim().toLowerCase();
    if (!t) return [];
    return clients.filter((c) => `${c.name} ${c.short_name ?? ""} ${c.owner?.name ?? ""}`.toLowerCase().includes(t))
      .sort((a, b) => (a.short_name || a.name).localeCompare(b.short_name || b.name, "en", { sensitivity: "base", numeric: true }))
      .slice(0, 8);
  }, [clients, query]);
  const client = clients.find((c) => c.id === picked) ?? null;
  const ask = useMutation({
    mutationFn: () => askClientAccess(picked!, reason.trim()),
    onSuccess: () => {
      toast.success(`Asked ${client?.owner?.name ?? "its CSM"}`, { description: "You are told when they answer." });
      setPicked(null);
      setQuery("");
      setReason("");
      qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => toast.error("Could not send the ask", { description: friendlyError(e) }),
  });

  return (
    <Section title="Ask for a client" hint="Another CSM's client, for one order. Their CSM approves it; the approval ends with that order.">
      <div className="space-y-3 p-4">
        {client ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-sm">
            <span className="font-medium"><ClientName name={client.name} /></span>
            <span className="text-xs text-muted-foreground">CSM {client.owner?.name}</span>
            <Button size="sm" variant="ghost" className="ml-auto h-7" onClick={() => setPicked(null)}>Change</Button>
          </div>
        ) : (
          <div className="relative">
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={isLoading ? "Loading clients…" : "Type a client or short name"}
              aria-label="Find a client"
            />
            {shown.length > 0 && (
              <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg border bg-popover shadow-md">
                {shown.map((c) => (
                  <li key={c.id}>
                    <button type="button" className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => setPicked(c.id)}>
                      <span><ClientName name={c.name} /></span>
                      <span className="text-xs text-muted-foreground">CSM {c.owner?.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why (optional), e.g. their CSM is on leave" aria-label="Reason" maxLength={500} />
        <Button disabled={!picked || ask.isPending} onClick={() => ask.mutate()}>
          {ask.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Send className="mr-1.5 h-4 w-4" aria-hidden />}
          Ask {client?.owner?.name ?? "their CSM"}
        </Button>
      </div>
    </Section>
  );
}

/** The CSM's page: asks for their clients, their own asks, and the form. */
export function CsmClientAccess() {
  const { data, isLoading } = useQuery({ queryKey: KEY, queryFn: fetchClientAccess });
  if (isLoading || !data) return <LoadingState label="Loading…" />;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="space-y-4">
        <Section title="Asked of you" hint="Other CSMs asking for one order on your clients.">
          {data.asked_of_me.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">Nobody has asked for your clients.</p>
          ) : (
            <ul>{data.asked_of_me.map((a) => <AskRow key={a.id} a={a} side="decide" />)}</ul>
          )}
        </Section>
      </div>
      <div className="space-y-4">
        <AskForm />
        <Section title="Your asks">
          {data.my_asks.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">You have not asked for any client.</p>
          ) : (
            <ul>{data.my_asks.map((a) => <AskRow key={a.id} a={a} side="mine" />)}</ul>
          )}
        </Section>
      </div>
    </div>
  );
}

/** The admin's view in Approvals: every waiting ask (answer in the CSM's place), and the last answered. */
export function AdminClientAccess() {
  const { data, isLoading } = useQuery({ queryKey: KEY, queryFn: fetchClientAccess });
  if (isLoading || !data) return <LoadingState label="Loading…" />;
  return (
    <div className="space-y-4">
      {data.asked_of_me.length === 0 ? (
        <EmptyState icon={KeyRound} title="No ask is waiting" description="CSMs asking for one order on another CSM's client show here." />
      ) : (
        <Section title="Waiting" hint="Usually the client's CSM answers. Answer here when they are away.">
          <ul>{data.asked_of_me.map((a) => <AskRow key={a.id} a={a} side="decide" />)}</ul>
        </Section>
      )}
      {data.recent.length > 0 && (
        <Section title="Answered lately">
          <ul>{data.recent.map((a) => <AskRow key={a.id} a={a} side="history" />)}</ul>
        </Section>
      )}
    </div>
  );
}
