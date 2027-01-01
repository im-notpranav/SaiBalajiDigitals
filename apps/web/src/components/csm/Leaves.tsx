import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { format } from "date-fns";
import { CalendarOff, Check, Loader2, Plus, Users, X } from "lucide-react";
import { toast } from "sonner";
import { askCsmLeave, fetchCovering, fetchCovers, fetchCsmLeaves, moveCsmLeave, type CsmLeave } from "@/api/csmRequests";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { SentBackNote } from "@/components/approvals/SentBackNote";
import type { Again } from "@/api/sentBack";
import { Panel } from "@/components/reports/parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { askConfirm } from "@/lib/title-case";
import { cn } from "@/lib/utils";
import { between, LeavePill, ReasonDialog } from "./bits";

/**
 * A CSM's leave (owner, 2026-12-30): another CSM accepts to cover the work, then the Admin
 * approves. Only then does it count.
 */

const KEYS = ["csm-leaves", "attendance", "csm-attendance", "approvals", "admin-waiting", "csm-covering"];

export function useMoveLeave(onDone?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, how, ...data }: { id: number; how: Parameters<typeof moveCsmLeave>[1]; note?: string | null; cover_id?: number }) => moveCsmLeave(id, how, data),
    onSuccess: (_, { how }) => {
      toast.success({ accept: "Accepted. It is with the Admin now.", refuse: "Refused. The CSM picks someone else.", cover: "Sent to the other CSM", approve: "Leave approved. Both CSMs are told.", reject: "Leave rejected", back: "Sent back. The CSM can correct it and send it again.", cancel: "Leave withdrawn" }[how]);
      onDone?.();
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
    onSettled: () => KEYS.forEach((key) => void qc.invalidateQueries({ queryKey: [key] })),
  });
}

/** The CSMs free to cover these days. */
export function CoverPicker({ from, to, userId, value, not, onChange }: { from: string; to: string; userId?: number; value: number | null; not?: number | null; onChange: (id: number) => void }) {
  const ready = !!from && !!to && from <= to;
  const { data, error, isFetching } = useQuery({ queryKey: ["csm-covers", from, to, userId], queryFn: () => fetchCovers(from, to, userId), enabled: ready });
  const people = (data?.people ?? []).filter((p) => p.id !== not);
  return (
    <fieldset className="grid gap-1.5">
      <legend className="mb-1.5 text-xs font-medium">Who covers the work?</legend>
      {!ready ? <p className="text-sm text-muted-foreground">Pick the days first.</p> : error ? <p className="text-sm text-destructive">{friendlyError(error)}</p> : isFetching && !data ? <p className="text-sm text-muted-foreground">Looking for free CSMs…</p> : !people.length ? <p className="text-sm text-orange-700 dark:text-orange-400">No CSM of the branch is free on these days.</p> : (
        <div className="grid max-h-52 gap-1.5 overflow-y-auto sm:grid-cols-2">
          {people.map((p) => (
            <label key={p.id} className={cn("flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border px-3 text-sm", value === p.id && "border-primary bg-primary/5 font-semibold")}>
              <input type="radio" name="cover" className="h-4 w-4 accent-primary" checked={value === p.id} onChange={() => onChange(p.id)} /> {p.name}
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}

export function MyLeaves() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["csm-leaves"], queryFn: () => fetchCsmLeaves(), refetchInterval: 60_000 });
  const [asking, setAsking] = useState(false);
  if (isLoading) return <LoadingState label="Loading leave…" />;
  if (!data) return <ErrorState error={error} onRetry={() => refetch()} />;
  const toAnswer = data.leaves.filter((l) => l.can_answer);
  const mine = data.leaves.filter((l) => l.mine);
  const cover = data.leaves.filter((l) => !l.mine && !l.can_answer);
  return (
    <div className="grid gap-4">
      <Button className="justify-self-start" onClick={() => setAsking(true)}><Plus aria-hidden /> Ask for leave</Button>
      {toAnswer.length > 0 && (
        <Panel title="Waiting for your answer" description="These CSMs picked you to do their work while they are away." className="border-orange-500/50 [&_h3]:text-base">
          <ul className="grid gap-2">{toAnswer.map((l) => <LeaveRow key={l.id} l={l} />)}</ul>
        </Panel>
      )}
      <Panel title="My leave" className="[&_h3]:text-base">
        {mine.length ? <ul className="grid gap-2">{mine.map((l) => <LeaveRow key={l.id} l={l} />)}</ul> : <EmptyState icon={CalendarOff} title="No leave asked for" description="Pick your days and the CSM who covers your work." />}
      </Panel>
      {cover.length > 0 && <Panel title="Leave I cover" description="On these days you see and do this CSM's work as well as your own." className="[&_h3]:text-base"><ul className="grid gap-2">{cover.map((l) => <LeaveRow key={l.id} l={l} />)}</ul></Panel>}
      {asking && <AskLeave onClose={() => setAsking(false)} />}
    </div>
  );
}

function LeaveRow({ l }: { l: CsmLeave }) {
  const [refusing, setRefusing] = useState(false);
  const [picking, setPicking] = useState(false);
  const [cover, setCover] = useState<number | null>(null);
  const move = useMoveLeave(() => { setRefusing(false); setPicking(false); });
  return (
    <li data-focus={l.id} className={cn("flex flex-wrap items-center gap-3 rounded-xl border p-3 text-sm", l.now && "border-violet-500/50 bg-violet-500/10")}>
      <div className="min-w-0 flex-1 basis-60">
        <p className="font-semibold">{l.mine ? between(l) : `${l.user.name}, ${between(l)}`}{l.urgent && <span className="ml-2 rounded bg-orange-600 px-1.5 py-0.5 text-xs text-white">Urgent</span>}{l.now && <span className="ml-2 text-xs text-violet-700 dark:text-violet-300">Now</span>}</p>
        {l.mine && l.cover && <p className="text-muted-foreground">{l.cover.name} covers the work{l.cover_note && <>: <span className="as-typed">{l.cover_note}</span></>}</p>}
        <p className="as-typed break-words text-xs text-muted-foreground">{l.reason}</p>
        {l.decision_note && <p className="as-typed text-xs">{l.decider?.name}: {l.decision_note}</p>}
      </div>
      <LeavePill of={l} />
      <div data-actions="" className="flex flex-wrap gap-2">
        {l.can_answer && <Button size="sm" variant="outline" disabled={move.isPending} onClick={() => setRefusing(true)}><X aria-hidden /> Refuse</Button>}
        {l.can_answer && <Button size="sm" disabled={move.isPending} onClick={() => move.mutate({ id: l.id, how: "accept" })}><Check aria-hidden /> I will cover</Button>}
        {l.can_pick_cover && <Button size="sm" disabled={move.isPending} onClick={() => setPicking(true)}>Pick another CSM</Button>}
        {l.can_cancel && l.mine && <Button size="sm" variant="outline" disabled={move.isPending} onClick={() => askConfirm("Withdraw this leave?") && move.mutate({ id: l.id, how: "cancel" })}>Withdraw</Button>}
      </div>
      {refusing && <ReasonDialog title={`Refuse to cover ${l.user.name}?`} button="Refuse" busy={move.isPending} onClose={() => setRefusing(false)} onSend={(note) => move.mutate({ id: l.id, how: "refuse", note })} />}
      {picking && (
        <Dialog open onOpenChange={(o) => !o && !move.isPending && setPicking(false)}>
          <DialogContent className="max-w-md">
            <DialogHeader><DialogTitle>Pick another CSM</DialogTitle><DialogDescription>{between(l)}</DialogDescription></DialogHeader>
            <CoverPicker from={l.from_date} to={l.to_date} value={cover} not={l.cover_id} onChange={setCover} />
            <DialogFooter><Button disabled={!cover || move.isPending} onClick={() => move.mutate({ id: l.id, how: "cover", cover_id: cover! })}>Ask this CSM</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </li>
  );
}

export function AskLeave({ back, onClose }: { /** One sent back: its days, reason and cover, who answers afresh. */ back?: Again<"csm_leave">; onClose: () => void }) {
  const qc = useQueryClient();
  const today = format(new Date(), "yyyy-MM-dd");
  const over = !!back && back.ask.to < today;
  const [from, setFrom] = useState(!back || over ? "" : back.ask.from < today ? today : back.ask.from);
  const [to, setTo] = useState(!back || over ? "" : back.ask.to);
  const [reason, setReason] = useState(back?.ask.reason ?? "");
  const [cover, setCover] = useState<number | null>(over ? null : (back?.ask.cover_id ?? null));
  const [urgent, setUrgent] = useState(back?.ask.urgent ?? false);
  const ok = !!from && !!to && from <= to && !!cover && reason.trim().length >= 3;
  const send = useMutation({
    mutationFn: () => askCsmLeave({ from, to, reason: reason.trim(), cover_id: cover!, urgent, return_id: back?.id }),
    onSuccess: ({ leave }) => {
      toast.success(`Sent to ${leave.cover?.name ?? "the other CSM"}`, { description: "After they accept, the Admin approves. Your leave starts only then." });
      KEYS.forEach((key) => void qc.invalidateQueries({ queryKey: [key] }));
      onClose();
    },
    onError: (e) => toast.error("Not sent", { description: friendlyError(e) }),
  });
  // Another set of days may have other people free.
  const days = (f: string, t: string) => { setFrom(f); setTo(t); setCover(null); };
  return (
    <Dialog open onOpenChange={(o) => !o && !send.isPending && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Ask for leave</DialogTitle>
          <DialogDescription>The CSM you pick accepts first, then the Admin approves.</DialogDescription>
        </DialogHeader>
        {back && <SentBackNote back={back} asked />}
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (ok && !send.isPending) send.mutate(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs font-medium">First day<Input type="date" min={today} value={from} onChange={(e) => days(e.target.value, !to || to < e.target.value ? e.target.value : to)} required /></label>
            <label className="grid gap-1 text-xs font-medium">Last day<Input type="date" min={from || today} value={to} onChange={(e) => days(from, e.target.value)} required /></label>
          </div>
          <CoverPicker from={from} to={to} value={cover} onChange={setCover} />
          <label className="grid gap-1 text-xs font-medium">Reason<Textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} required /></label>
          <label className="flex items-start gap-2.5 text-sm"><Checkbox className="mt-0.5" checked={urgent} onCheckedChange={(v) => setUrgent(v === true)} /><span>Urgent<span className="block text-xs text-muted-foreground">The Admin may approve it before the other CSM answers.</span></span></label>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" disabled={send.isPending} onClick={onClose}>Close</Button>
            <Button type="submit" disabled={!ok || send.isPending}>{send.isPending && <Loader2 className="animate-spin" aria-hidden />} Ask</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Above every page of a CSM who covers someone today: why another CSM's orders are in the lists. */
export function CoveringBanner() {
  const isCsm = useAuth().user?.role === "CSM";
  const { data } = useQuery({ queryKey: ["csm-covering"], queryFn: fetchCovering, enabled: isCsm, staleTime: 300_000, refetchInterval: 900_000 });
  if (!isCsm || !data?.covering.length) return null;
  return (
    <div role="status" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-violet-500/40 bg-violet-500/10 px-4 py-2.5 text-sm">
      <Users className="h-4 w-4 shrink-0 text-violet-700 dark:text-violet-300" aria-hidden />
      <span className="min-w-0 flex-1">You are covering <strong>{data.covering.map((c) => c.name).join(" and ")}</strong> today. Their orders and clients are in your lists.</span>
      <Link to="/employee/leave" className="font-medium text-primary hover:underline">See leave</Link>
    </div>
  );
}
