import { NameText } from "@/components/common/NameText";
import { SumInput } from "@/components/ui/sum-input";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { format, formatDistanceToNowStrict } from "date-fns";
import { Inbox, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { decideLowRates, fetchLowRates, rejectLowRates, type DecidedLowRate, type LowRateOrder } from "@/api/rateCards";
import { AnswerDialog, answered, SendBackButton, type Answer } from "@/components/approvals/AnswerDialog";
import { ClientName } from "@/components/common/ClientName";
import { Size } from "@/components/common/Size";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { friendlyError } from "@/lib/friendly-error";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";

type Line = LowRateOrder["lines"][number];
type Decide = (orderId: number, body: { rates: { id: number; rate: number }[]; note: string | null }) => Promise<unknown>;
type Refuse = (orderId: number, note: string, back: boolean) => Promise<unknown>;

const amountAt = (l: Line, rate: number) => Math.round((l.per_piece ? l.qty : l.total_sft) * rate * 100) / 100;

/** Orders with a rate below the allowed rate, the oldest first (owner, 2026-12-28). */
export function LowRates({ onDone }: { onDone: () => void }) {
  const { data, isPending, error, refetch } = useQuery({ queryKey: ["low-rates"], queryFn: fetchLowRates, refetchInterval: 60_000 });
  if (isPending) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  return (
    <div className="grid gap-3">
      {data.orders.length === 0 && <EmptyState icon={Inbox} title="No low rate waiting" description="An order a CSM makes below the allowed rate shows here." />}
      {data.orders.map((o) => (
        <section key={o.order.id} className="surface-panel p-3 sm:p-4">
          <LowRateReview order={o} decide={decideLowRates} refuse={rejectLowRates} onDone={() => { void refetch(); onDone(); }} link />
        </section>
      ))}
      {data.decided.length > 0 && <Decided rows={data.decided} />}
    </div>
  );
}

/** The last low rates answered, and by whom (owner, 2027-01-02). */
function Decided({ rows }: { rows: DecidedLowRate[] }) {
  return (
    <section className="surface-panel p-3 sm:p-4" aria-labelledby="low-rates-decided">
      <h2 id="low-rates-decided" className="text-sm font-semibold">Decided</h2>
      <ul className="mt-2 divide-y border-t text-sm">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2">
            <span className="min-w-0">
              <Link to="/admin/orders/$id" params={{ id: String(r.order.id) }} className="font-mono font-semibold text-primary underline-offset-4 hover:underline">{r.order.order_no}</Link>
              <span className="ml-2"><ClientName name={r.order.client_name} /></span>
              <span className="block text-xs text-muted-foreground"><NameText>{r.media}</NameText>, {r.store}, line {r.s_no}</span>
            </span>
            <span className="text-right">
              <span className="font-medium tabular-nums">{r.asked != null && r.asked !== r.rate && <span className="mr-1.5 text-muted-foreground line-through">{inr(r.asked)}</span>}{inr(r.rate)}</span>
              <span className={cn("block text-xs", r.approved ? "text-success" : "text-orange-700 dark:text-orange-400")}>
                {r.approved ? "Approved by" : "Rate changed by"} {r.decided_by?.name ?? "someone no longer here"}{r.decided_at && `, ${format(new Date(r.decided_at), "dd MMM yyyy")}`}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One order's low rates: keep each typed rate or type another. The Super Admin also sees the minimum. */
export function LowRateReview({ order: o, decide, refuse, onDone, link = false }: { order: LowRateOrder; decide: Decide; refuse: Refuse; onDone: () => void; link?: boolean }) {
  const [rates, setRates] = useState<Record<number, string>>({});
  const [note, setNote] = useState("");
  const [answering, setAnswering] = useState<Answer | null>(null);
  const who = o.by.map((b) => b.name).join(", ") || "The CSM";
  const seesMinimum = o.lines.some((l) => l.standard != null);
  const typed = (l: Line) => rates[l.id] ?? String(l.rate);
  const valid = (l: Line) => /^\d+(\.\d{1,2})?$/.test(typed(l).trim()) && Number(typed(l)) > 0;
  const changed = o.lines.filter((l) => valid(l) && Number(typed(l)) !== l.rate);
  const setAll = (pick: (l: Line) => number) => setRates(Object.fromEntries(o.lines.map((l) => [l.id, String(pick(l))])));
  const save = useMutation({
    mutationFn: () => decide(o.order.id, { rates: o.lines.map((l) => ({ id: l.id, rate: Number(typed(l)) })), note: note.trim() || null }),
    onSuccess: () => {
      toast.success(changed.length ? `${o.order.order_no}: rate changed` : `${o.order.order_no}: rate approved`, { description: "The CSM is told. The order can be billed now." });
      onDone();
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  const answer = useMutation({
    mutationFn: (text: string) => refuse(o.order.id, text, answering === "back"),
    onSuccess: () => {
      toast.success(answered(answering!, who));
      setAnswering(null);
      onDone();
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  const busy = save.isPending || answer.isPending;
  return (
    <>
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (o.lines.every(valid) && !save.isPending) save.mutate();
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          {link ? (
            <Link to="/admin/orders/$id" params={{ id: String(o.order.id) }} className="font-mono font-semibold text-primary underline-offset-4 hover:underline">{o.order.order_no}</Link>
          ) : (
            <span className="font-mono font-semibold">{o.order.order_no}</span>
          )}
          <span className="ml-2"><ClientName name={o.order.client_name} /></span>
          <p className="text-xs text-muted-foreground">
            {o.by.map((b) => b.name).join(", ") || "A CSM"} · {formatDistanceToNowStrict(new Date(o.since), { addSuffix: true })}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {seesMinimum && <Button type="button" size="sm" variant="outline" onClick={() => setAll((l) => l.standard ?? l.rate)}>Use minimum rates</Button>}
          {changed.length > 0 && <Button type="button" size="sm" variant="ghost" onClick={() => setRates({})}>Keep typed rates</Button>}
        </div>
      </div>
      <p className="rounded-lg border-l-4 border-orange-500 bg-orange-500/10 px-3 py-2 text-sm">
        <span className="font-semibold">Reason: </span>
        {o.reason ?? "None written. This order was made before a reason was asked for."}
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Line item</TableHead>
            <TableHead className="hidden text-right sm:table-cell">Size (in)</TableHead>
            <TableHead className="hidden text-right sm:table-cell">Qty</TableHead>
            {seesMinimum && <TableHead className="text-right">Minimum</TableHead>}
            <TableHead className="hidden text-right sm:table-cell">Client&rsquo;s rate</TableHead>
            <TableHead className="text-right">CSM typed</TableHead>
            <TableHead className="text-right">Your rate</TableHead>
            <TableHead className="text-right">Amount</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {o.lines.map((l) => {
            const rate = valid(l) ? Number(typed(l)) : null;
            return (
              <TableRow key={l.id}>
                <TableCell>
                  <span className="font-medium"><NameText>{l.media}</NameText></span>
                  <span className="block text-xs text-muted-foreground">{l.store}, line {l.s_no}</span>
                  <span className="block text-xs text-muted-foreground sm:hidden"><Size w={l.width} h={l.height} />, qty {l.qty}</span>
                </TableCell>
                <TableCell className="hidden text-right sm:table-cell"><Size w={l.width} h={l.height} /></TableCell>
                <TableCell className="hidden text-right tabular-nums sm:table-cell">{l.qty}</TableCell>
                {seesMinimum && <TableCell className="whitespace-nowrap text-right tabular-nums">{l.standard == null ? "—" : inr(l.standard)}<span className="text-xs text-muted-foreground"> / {l.per_piece ? "piece" : "sft"}</span></TableCell>}
                <TableCell className="hidden text-right tabular-nums sm:table-cell">{l.card != null ? inr(l.card) : <span className="text-muted-foreground">None</span>}</TableCell>
                <TableCell className="text-right font-semibold tabular-nums text-orange-600 dark:text-orange-400">{inr(l.rate)}</TableCell>
                <TableCell className="text-right">
                  <SumInput
                    aria-label={`Your rate for ${l.media}, line ${l.s_no}`}
                    aria-invalid={rate == null}
                    value={typed(l)}
                    onValue={(v) => setRates((r) => ({ ...r, [l.id]: v }))}
                    className="ml-auto h-9 w-24 text-right tabular-nums"
                  />
                </TableCell>
                <TableCell className="whitespace-nowrap text-right tabular-nums">
                  {rate == null ? "—" : inr(amountAt(l, rate))}
                  {rate != null && rate !== l.rate && <span className="block text-xs text-muted-foreground line-through">{inr(l.amount)}</span>}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <div data-actions="" className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Note for the CSM (optional)" aria-label="Note for the CSM" className="min-w-48 flex-1" />
        <Button type="button" variant="outline" className="shrink-0" disabled={busy} onClick={() => setAnswering("reject")}><X className="mr-1.5 h-4 w-4" aria-hidden /> Reject</Button>
        <SendBackButton className="shrink-0" disabled={busy} onClick={() => setAnswering("back")} />
        <Button type="submit" disabled={busy || !o.lines.every(valid)} className={cn("shrink-0")}>
          {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {changed.length ? `Save ${changed.length} changed rate${changed.length === 1 ? "" : "s"}` : `Approve typed rate${o.lines.length === 1 ? "" : "s"}`}
        </Button>
      </div>
    </form>
    {answering && (
      <AnswerDialog how={answering} what={`the rates on ${o.order.order_no}`} who={who} busy={answer.isPending} onSend={(text) => answer.mutate(text)} onClose={() => setAnswering(null)}>
        <p className="text-sm">{answering === "back" ? "The lines take the allowed rate until the CSM sends it again." : "The lines take the allowed rate."}</p>
      </AnswerDialog>
    )}
    </>
  );
}
