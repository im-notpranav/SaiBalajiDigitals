import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { AlertTriangle, Check, IndianRupee, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { decideIncentive, fetchTargets, payIncentive, settlePast, waiveIncentive, type Slab, type TargetRow } from "@/api/csmTargets";
import { MonthPicker, thisMonth } from "@/components/attendance/Attendance";
import { ScrollTable } from "@/components/dashboard/DashboardBits";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Panel } from "@/components/reports/parts";
import { BLUE, Figures, ORANGE, rs, Tag, type Tone } from "@/components/reports/register-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { friendlyError } from "@/lib/friendly-error";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";
import { DownloadBook } from "./MyReview";
import { filterQuery, isFiltered, matchesTarget, NO_FILTER, TargetFilters } from "./TargetFilters";
import { TopClientsPanel } from "./TopClients";

/**
 * What each CSM billed against their target, and the incentive on what is above it (owner,
 * 2026-12-30). The Admin decides each finished month; a CSM sees their own months only. A target in
 * orders shows how many were made beside the billing, which still gives the incentive (owner, 2027-01-02).
 */

export const monthName = (m: string, short = false) => format(new Date(`${m}-01T00:00:00`), short ? "MMM yyyy" : "MMMM yyyy");
/** "42 of 50 orders", for a target in orders. */
const ordersText = (r: Pick<TargetRow, "orders_done" | "order_target">) => (r.order_target ? `${r.orders_done ?? 0} of ${r.order_target} orders` : null);
const lastDay = (m: string) => `${m}-${new Date(Number(m.slice(0, 4)), Number(m.slice(5)), 0).getDate()}`;
const day = (d: string) => format(new Date(`${d}T00:00:00`), "dd MMM yyyy");

/** What a month's incentive is called; below the target there is nothing to decide. */
export function stateOf(r: TargetRow): { label: string; tone: Tone } {
  const s = r.incentive.state;
  if (r.target === null) return { label: "No Target", tone: "grey" };
  if (s === "PAID") return { label: "Paid", tone: "green" };
  if (s === "ELIGIBLE") return { label: r.incentive.changed ? "Decide Again" : "Eligible", tone: r.incentive.changed ? "strong" : "blue" };
  if (s === "NOT_ELIGIBLE") return { label: "Not Eligible", tone: "grey" };
  if (r.excess <= 0) return { label: r.order_target ? "Billing Below Target" : "Below Target", tone: "grey" };
  return { label: "Not Decided", tone: "orange" };
}

export function Progress({ percent, tall }: { percent: number | null; tall?: boolean }) {
  const p = percent ?? 0;
  return (
    <div className={cn("overflow-hidden rounded-full bg-muted", tall ? "h-4" : "h-2")} role="img" aria-label={percent === null ? "No target" : `${p}% of the target`}>
      <div className="h-full rounded-full" style={{ width: `${Math.min(100, Math.max(p > 0 ? 2 : 0, p))}%`, background: p >= 100 ? BLUE : ORANGE }} />
    </div>
  );
}

/** "Up to ₹1,00,000: 1.5%" and so on, for a person to read. */
export function slabLines(slabs: Slab[]): string[] {
  let from = 0;
  return slabs.map((s) => {
    const line = s.upto === null ? (from ? `Above ${inr(from)}: ${s.percent}%` : `Everything above the target: ${s.percent}%`) : `${from ? `${inr(from)} to` : "Up to"} ${inr(s.upto)}: ${s.percent}%`;
    from = s.upto ?? from;
    return line;
  });
}

const targetsQuery = (month: string) => ({ queryKey: ["csm-targets", month], queryFn: () => fetchTargets(month), refetchOnWindowFocus: true });

/** A row the Admin can still act on: finished, with a target. */
const canOpen = (r: TargetRow, finished: boolean) => (r.past ? r.incentive.state === "OPEN" && r.excess > 0 : finished && r.target !== null);

export function TargetsBoard({ month, onMonth }: { month: string; onMonth: (m: string) => void }) {
  const [open, setOpen] = useState<TargetRow | null>(null);
  const { data, isLoading, error, refetch } = useQuery(targetsQuery(month));
  const [filter, setFilter] = useState(NO_FILTER);
  const filtered = isFiltered(filter);
  const rows = (data?.rows ?? []).filter((r) => matchesTarget(r, filter));
  // The year keeps every month of the people left in the list.
  const year = filtered ? (data?.year ?? []).filter((r) => rows.some((x) => x.name === r.name && x.user_id === r.user_id)) : (data?.year ?? []);
  const inOrders = rows.filter((r) => r.order_target);
  const goal = rows.filter((r) => r.target !== null);
  const sum = (of: (r: TargetRow) => number, xs = rows) => xs.reduce((n, r) => n + of(r), 0);
  const target = sum((r) => r.target!, goal), reached = sum((r) => r.achieved, goal);
  const undecided = (data?.year ?? []).filter((r) => canOpen(r, r.month < thisMonth()) && r.excess > 0 && (r.incentive.state === "OPEN" || r.incentive.changed));
  const back = (data?.year ?? []).filter((r) => r.incentive.to_recover > 0);
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <MonthPicker month={month} onChange={onMonth} />
        {data && !data.can_decide && <p className="text-sm text-muted-foreground">The incentive is decided once the month is over.</p>}
        <div className="sm:ml-auto"><DownloadBook name="targets" query={{ from: `${month}-01`, to: lastDay(month), ...filterQuery(filter) }} /></div>
      </div>
      {data && <TargetFilters value={filter} onChange={setFilter} rows={data.rows} />}
      {isLoading ? (
        <LoadingState label="Loading the targets…" />
      ) : !data ? (
        <ErrorState title="Couldn't load the targets" error={error} onRetry={() => refetch()} />
      ) : (
        <>
          <Figures
            items={[
              { label: "Target", value: rs(target), note: `${goal.length} ${goal.length === 1 ? "CSM" : "CSMs"}` },
              { label: "Achieved", value: rs(reached), note: target ? `${Math.round((reached / target) * 1000) / 10}% of the target` : "no target set" },
              ...(inOrders.length ? [{ label: "Orders made", value: `${sum((r) => r.orders_done ?? 0, inOrders)} of ${sum((r) => r.order_target!, inOrders)}`, note: `${inOrders.length} ${inOrders.length === 1 ? "CSM has" : "CSMs have"} a target in orders` }] : []),
              ...(filtered ? [] : [{ label: "Whole company", value: rs(sum((r) => r.achieved)), note: "bills before GST, less credit notes" }]),
              { label: "Incentive by the slabs", value: rs(sum((r) => r.calculated)), note: `${rs(sum((r) => (r.incentive.state === "PAID" ? r.incentive.amount - r.incentive.recovered : 0)))} paid` },
            ]}
          />
          {(undecided.length > 0 || back.length > 0) && (
            <div className="grid gap-2 rounded-xl border border-[#ff7a00]/40 bg-[#ff7a00]/10 p-3 text-sm" role="status">
              {undecided.length > 0 && <ActLine words={`${undecided.length} ${undecided.length === 1 ? "month is" : "months are"} above target and not decided:`} rows={undecided} onOpen={setOpen} />}
              {back.length > 0 && <ActLine words="Paid too much after credit notes, taken from the next incentive:" rows={back} onOpen={setOpen} amount />}
            </div>
          )}
          <Panel title={monthName(month)} description={data.can_decide ? "Press a CSM to mark the month eligible or not, or to enter the payment." : "The month so far."} className="[&_h3]:text-base">
            {rows.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">{filtered ? "No CSM matches these filters." : "No target and no bill in this month."}</p>
            ) : (
              <MonthTable rows={rows} onOpen={(r) => canOpen(r, data.can_decide) && setOpen(r)} openable={(r) => canOpen(r, data.can_decide)} />
            )}
          </Panel>
          <YearGrid year={year} onMonth={onMonth} month={month} />
          <TopClientsPanel />
          {open && <IncentiveDialog key={open.key} row={open} slabs={data.slabs} onClose={() => setOpen(null)} />}
        </>
      )}
    </div>
  );
}

const ActLine = ({ words, rows, onOpen, amount }: { words: string; rows: TargetRow[]; onOpen: (r: TargetRow) => void; amount?: boolean }) => (
  <div className="flex flex-wrap items-center gap-1.5">
    <AlertTriangle className="h-4 w-4 text-[#ff7a00]" aria-hidden /> <span className="mr-1">{words}</span>
    {rows.map((r) => (
      <button key={r.key} type="button" onClick={() => onOpen(r)} className="rounded-full border border-[#ff7a00]/50 bg-card px-2.5 py-1 text-xs font-semibold hover:bg-[#ff7a00]/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {r.name}, {monthName(r.month, true)}{amount && ` ${rs(r.incentive.to_recover)}`}
      </button>
    ))}
  </div>
);

const TH = "whitespace-nowrap px-3 py-2.5 font-semibold";
const NUM = "whitespace-nowrap px-3 py-3 text-right tabular-nums";
function MonthTable({ rows, onOpen, openable }: { rows: TargetRow[]; onOpen: (r: TargetRow) => void; openable: (r: TargetRow) => boolean }) {
  return (
    <div className="overflow-hidden rounded-xl border border-[#1d6ff2]/30">
      <ScrollTable label="Targets of the month">
        <table className="w-full text-[15px]">
          <thead>
            <tr className="bg-[#1d6ff2] text-sm text-white">
              {/* Its own colour: a phone pins this column over the others with the page's background. */}
              <th scope="col" className={cn(TH, "!bg-[#1d6ff2] text-left")}>CSM</th>
              <th scope="col" className={cn(TH, "text-right")}>Target</th>
              <th scope="col" className={cn(TH, "text-right")}>Achieved</th>
              <th scope="col" className={cn(TH, "text-left")}>Reached</th>
              <th scope="col" className={cn(TH, "text-right")}>Above / Below</th>
              <th scope="col" className={cn(TH, "text-right")}>Incentive</th>
              <th scope="col" className={cn(TH, "text-left")}>Decision</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const s = stateOf(r);
              const can = openable(r);
              return (
                <tr key={r.key} {...rowOpen(can && (() => onOpen(r)))} className={cn("border-b last:border-0", can && [ROW_CLASS, "hover:bg-[#1d6ff2]/5"])}>
                  <td className="px-3 py-3 font-semibold">{r.name}{r.past && <span className="block text-xs font-normal text-muted-foreground">From the Excel file</span>}</td>
                  <td className={NUM}>{r.target === null ? "—" : r.order_target ? <><span className="font-semibold">{r.order_target} orders</span><span className="block text-xs text-muted-foreground">Billing {rs(r.target)}</span></> : rs(r.target)}</td>
                  <td className={cn(NUM, "font-bold")}>{rs(r.achieved)}{r.order_target && <span className="block text-sm font-semibold text-[#1557c4] dark:text-[#7db1ff]">{ordersText(r)}</span>}{r.credit > 0 && <span className="block text-xs font-normal text-muted-foreground">{rs(r.billed)} less {rs(r.credit)}</span>}</td>
                  <td className="min-w-36 px-3 py-3">{r.percent === null ? "—" : <><span className="font-semibold tabular-nums">{r.percent}%</span><Progress percent={r.percent} /></>}</td>
                  <td className={cn(NUM, r.target !== null && (r.achieved >= r.target ? "text-[#1557c4] dark:text-[#7db1ff]" : "text-[#c24e00] dark:text-[#ffa04d]"))}>{r.target === null ? "—" : rs(r.achieved - r.target)}</td>
                  <td className={cn(NUM, "font-semibold")}>{r.target === null ? "—" : rs(r.incentive.id || r.past ? r.incentive.amount : r.calculated)}</td>
                  <td className="px-3 py-3">
                    <Tag tone={s.tone}>{s.label}</Tag>
                    {(r.incentive.reason || r.incentive.paid_on) && <span className="as-typed mt-0.5 block max-w-56 text-xs text-muted-foreground">{[r.incentive.paid_on && `Paid on ${day(r.incentive.paid_on)}`, r.incentive.reason].filter(Boolean).join(". ")}</span>}
                    {r.incentive.recovered > 0 && <span className="block text-xs text-muted-foreground">{rs(r.incentive.recovered)} taken back from it</span>}
                    {r.incentive.to_recover > 0 && <span className="block text-xs font-semibold text-[#c24e00] dark:text-[#ffa04d]">{rs(r.incentive.to_recover)} to recover</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollTable>
    </div>
  );
}

/** The financial year at a glance: a box for each month, filled by how much of the target was reached. */
function YearGrid({ year, month, onMonth }: { year: TargetRow[]; month: string; onMonth: (m: string) => void }) {
  const months = [...new Set(year.map((r) => r.month))];
  const names = [...new Set(year.filter((r) => r.target !== null).map((r) => r.name))].sort((a, b) => a.localeCompare(b));
  if (!names.length) return null;
  return (
    <Panel title="The financial year" description="How much of the target each CSM reached. Press a month to open it." className="[&_h3]:text-base">
      <ScrollTable label="The financial year">
        <table className="w-full border-separate border-spacing-1 text-sm">
          <thead>
            <tr>
              <th scope="col" className="px-2 text-left font-semibold">CSM</th>
              {months.map((m) => (
                <th key={m} scope="col">
                  <button type="button" onClick={() => onMonth(m)} aria-current={m === month} className={cn("w-full whitespace-nowrap rounded-md px-2 py-1 font-semibold hover:bg-[#1d6ff2]/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", m === month && "bg-[#1d6ff2] text-white hover:bg-[#1d6ff2]")}>{monthName(m, true)}</button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {names.map((name) => (
              <tr key={name}>
                <th scope="row" className="whitespace-nowrap px-2 py-1 text-left font-medium">{name}</th>
                {months.map((m) => {
                  const r = year.find((x) => x.name === name && x.month === m);
                  const p = r?.percent ?? null;
                  return (
                    <td key={m} title={r ? `${name}, ${monthName(m)}: ${r.order_target ? `${ordersText(r)}, billing ` : ""}${inr(r.achieved)} of ${r.target ? inr(r.target) : "no target"}` : undefined} className={cn("rounded-md px-2 py-2 text-center font-semibold tabular-nums", p === null ? "bg-muted/40 text-muted-foreground" : p >= 100 ? "bg-[#1d6ff2] text-white" : p >= 75 ? "bg-[#1d6ff2]/20" : p >= 50 ? "bg-[#ff7a00]/20" : "bg-[#ff7a00]/45")}>
                      {p === null ? "—" : `${Math.round(p)}%`}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollTable>
    </Panel>
  );
}

function IncentiveDialog({ row: r, slabs, onClose }: { row: TargetRow; slabs: Slab[]; onClose: () => void }) {
  const qc = useQueryClient();
  const today = format(new Date(), "yyyy-MM-dd");
  const { id, state, to_recover, changed } = r.incentive;
  const decided = state === "ELIGIBLE" || state === "NOT_ELIGIBLE";
  const [deciding, setDeciding] = useState(!r.past && (state === "OPEN" || state === "NONE" || changed));
  const [eligible, setEligible] = useState(state !== "NOT_ELIGIBLE");
  const live = changed || !decided ? undefined : r.incentive.amount;
  const [amount, setAmount] = useState(String(live ?? r.calculated));
  const [reason, setReason] = useState(r.past ? "" : (r.incentive.reason ?? ""));
  const [paidOn, setPaidOn] = useState(today);
  const [waiving, setWaiving] = useState(false);
  // The figures may have moved since the decision, so the calculation then shown is the old one.
  const differs = !changed && Math.abs(Number(amount) - r.calculated) >= 0.005;
  const run = useMutation({
    mutationFn: async (how: "decide" | "pay" | "waive" | "past") => {
      if (how === "pay") return payIncentive(id!, paidOn);
      if (how === "waive") return waiveIncentive(id!, reason.trim());
      if (how === "past") return settlePast(Number(r.key.replace("past-", "")), { eligible, ...(eligible ? { paid: Number(amount) } : {}), reason: reason.trim() || null });
      return decideIncentive({ user_id: r.user_id!, month: r.month, eligible, reason: reason.trim() || null, ...(eligible && !changed ? { amount: Number(amount) } : {}) });
    },
    onSuccess: (_, how) => {
      toast.success(how === "pay" ? "Marked as paid" : how === "waive" ? "Nothing more is taken back for this month" : eligible ? "Marked eligible" : "Marked not eligible");
      for (const key of ["csm-targets", "register"]) void qc.invalidateQueries({ queryKey: [key] });
      onClose();
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  const busy = run.isPending;
  const typed = reason.trim().length >= 3;
  const ok = eligible ? Number(amount) >= 0 && amount !== "" && (r.past ? Number(amount) > 0 : !differs || typed) : r.past || typed;
  const choice = (yes: boolean, label: string) => (
    <button type="button" role="radio" aria-checked={eligible === yes} onClick={() => setEligible(yes)} className={cn("min-h-11 rounded-lg border px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", eligible === yes ? (yes ? "border-[#1d6ff2] bg-[#1d6ff2] text-white" : "border-[#ff7a00] bg-[#ff7a00] text-white") : "bg-card hover:bg-muted")}>{label}</button>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{r.name}, {monthName(r.month)}</DialogTitle>
          <DialogDescription>{r.target === null ? "No target" : `${r.order_target ? `${ordersText(r)}. Billing: ` : ""}${inr(r.achieved)} achieved of ${inr(r.target)}`}</DialogDescription>
        </DialogHeader>
        <Progress percent={r.percent} tall />
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <div className="rounded-lg border p-2.5"><dt className="text-xs text-muted-foreground">{r.order_target ? "Billing above the target" : "Above the target"}</dt><dd className="font-bold tabular-nums">{inr(r.excess)}</dd></div>
          <div className="rounded-lg border p-2.5"><dt className="text-xs text-muted-foreground">{changed ? "Decided on the old figures" : "Incentive by the slabs"}</dt><dd className="font-bold tabular-nums">{inr(r.calculated)}</dd></div>
        </dl>
        {!r.past && <p className="text-xs text-muted-foreground">Slabs today: {slabLines(slabs).join("; ")}.</p>}
        {changed && <p role="status" className="rounded-lg bg-[#ff7a00]/15 px-3 py-2 text-sm">The bills or credit notes of this month changed after it was decided. Decide it again, and the amount is worked out afresh.</p>}

        {deciding || r.past ? (
          <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (ok && !busy) run.mutate(r.past ? "past" : "decide"); }}>
            <div role="radiogroup" aria-label="Incentive" className="grid grid-cols-2 gap-2">{choice(true, r.past ? "Eligible and paid" : "Eligible")}{choice(false, "Not Eligible")}</div>
            {eligible && !changed && (
              <label className="grid gap-1 text-xs font-medium">{r.past ? "Amount paid (₹)" : "Incentive (₹)"}
                <Input type="number" inputMode="decimal" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required />
              </label>
            )}
            <label className="grid gap-1 text-xs font-medium">
              Reason {(!eligible && !r.past) || (eligible && differs && !r.past) ? "(needed)" : "(optional)"}
              <Textarea rows={2} maxLength={400} value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
            <DialogFooter className="gap-2 sm:space-x-0">
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Close</Button>
              <Button type="submit" disabled={!ok || busy}>{busy ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />} Save decision</Button>
            </DialogFooter>
          </form>
        ) : (
          <div className="grid gap-3">
            <p className="flex flex-wrap items-center gap-2 text-sm"><Tag tone={stateOf(r).tone}>{stateOf(r).label}</Tag> <strong className="tabular-nums">{inr(r.incentive.amount)}</strong>
              <span className="text-muted-foreground">{[r.incentive.paid_on && `paid on ${day(r.incentive.paid_on)}`, r.incentive.decided_by && `by ${r.incentive.decided_by}`].filter(Boolean).join(", ")}</span></p>
            {r.incentive.reason && <p className="as-typed rounded-lg bg-muted/50 px-3 py-2 text-sm">{r.incentive.reason}</p>}
            {to_recover > 0 && (
              <div className="grid gap-2 rounded-lg border border-[#ff7a00]/40 bg-[#ff7a00]/10 p-3 text-sm">
                <p><strong>{inr(to_recover)}</strong> was paid too much, because of credit notes made later. It is taken from the next incentive that is paid.</p>
                {waiving ? (
                  <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); if (typed && !busy) run.mutate("waive"); }}>
                    <Textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is it let go?" aria-label="Why is it let go?" autoFocus />
                    <div className="flex justify-end gap-2"><Button type="button" size="sm" variant="ghost" onClick={() => setWaiving(false)}>Back</Button><Button type="submit" size="sm" disabled={!typed || busy}>Do not take it back</Button></div>
                  </form>
                ) : (
                  <Button size="sm" variant="outline" className="justify-self-start" onClick={() => { setReason(""); setWaiving(true); }}>Do not take it back</Button>
                )}
              </div>
            )}
            <DialogFooter data-actions="" className="items-end gap-2 sm:space-x-0">
              {decided && <Button variant="outline" disabled={busy} onClick={() => setDeciding(true)}>Change decision</Button>}
              {state === "ELIGIBLE" && (
                <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (paidOn && !busy) run.mutate("pay"); }}>
                  <label className="grid gap-1 text-xs font-medium">Paid on<Input type="date" max={today} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} required /></label>
                  <Button type="submit" disabled={busy}>{busy ? <Loader2 className="animate-spin" aria-hidden /> : <IndianRupee aria-hidden />} Mark paid</Button>
                </form>
              )}
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** A CSM's own target: this month's progress, then every month of the year. */
export function MyTargets({ month, onMonth }: { month: string; onMonth: (m: string) => void }) {
  const { data, isLoading, error, refetch } = useQuery(targetsQuery(month));
  if (isLoading) return <LoadingState label="Loading your target…" />;
  if (!data) return <ErrorState title="Couldn't load your target" error={error} onRetry={() => refetch()} />;
  const r = data.rows.find((x) => x.target !== null);
  const year = data.year.filter((x) => x.target !== null).reverse();
  const left = r ? r.target! - r.achieved : 0;
  return (
    <div className="grid gap-4">
      <MonthPicker month={month} onChange={onMonth} />
      {!r ? (
        <EmptyState icon={IndianRupee} title="No target for this month" description="The Admin sets it. You are told when it is set." />
      ) : (
        <section className="grid gap-4 rounded-2xl border border-[#1d6ff2]/40 bg-[#1d6ff2]/10 p-4 sm:p-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-sm font-semibold">{r.order_target ? "Orders made" : "Achieved"} in {monthName(month)}</p>
              <p className="text-3xl font-bold tabular-nums text-[#1557c4] sm:text-4xl dark:text-[#7db1ff]">{r.order_target ? r.orders_done : rs(r.achieved)}</p>
              <p className="text-sm text-muted-foreground">{r.order_target ? `of ${r.order_target} orders. Cancelled, free and lump sum orders are not counted.` : `of ${rs(r.target!)}. Bills before GST${r.credit > 0 ? `, less ${rs(r.credit)} of credit notes` : ", less credit notes"}.`}</p>
            </div>
            <p className="text-4xl font-bold tabular-nums">{r.percent}%</p>
          </div>
          <Progress percent={r.percent} tall />
          <Figures items={[
            ...(r.order_target ? [
              r.reached ? { label: "Orders above the target", value: String(r.orders_done! - r.order_target) } : { label: "Orders left to make", value: String(r.order_target - r.orders_done!) },
              { label: "Billed", value: rs(r.achieved), note: left > 0 ? `${rs(left)} more before the incentive starts` : `${rs(-left)} above ${rs(r.target!)}` },
            ] : [left > 0 ? { label: "Left to reach", value: rs(left) } : { label: "Above the target", value: rs(-left) }]),
            { label: "Incentive", value: rs(r.incentive.id || r.past ? r.incentive.amount : r.calculated), note: stateOf(r).label },
            ...(r.incentive.to_recover > 0 ? [{ label: "To be taken back", value: rs(r.incentive.to_recover), note: "after credit notes" }] : []),
          ]} />
          <p className="text-sm text-muted-foreground">On what you bill above {r.order_target ? rs(r.target!) : "the target"}: {slabLines(data.slabs).join("; ")}.</p>
        </section>
      )}
      {year.length > 0 && <Panel title="The financial year" className="[&_h3]:text-base"><MonthTable rows={year.map((x) => ({ ...x, name: monthName(x.month) }))} onOpen={() => {}} openable={() => false} /></Panel>}
      <TopClientsPanel mine />
    </div>
  );
}
