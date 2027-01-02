import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Check, CircleCheck, Download, HandCoins, Landmark, Loader2, Lock, Paperclip, PiggyBank, Plus, Wallet } from "lucide-react";
import { toast } from "sonner";
import { bookQuery, boxQuery, downloadPetty, modeName, settleEntry, type BoxId, type PettyBox, type PettyClose, type PettyEntry, type PettyOrder, type PettyPayment, type PettyReceived } from "@/api/petty";
import { ClientName } from "@/components/common/ClientName";
import { PageTabs } from "@/components/common/PageTabs";
import { useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ScrollTable } from "@/components/dashboard/DashboardBits";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAddLink } from "@/hooks/useLinkParam";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { inr } from "@/lib/format";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { addUp, showDay, todayIst, usePettySave } from "./bits";
import { EntryDialog } from "./EntryDialog";
import { EntryForm } from "./EntryForm";
import { CloseForm, OpeningForm, ReceiveForm } from "./MoneyForms";

/**
 * One petty cash box (owner, 2027-01-02): what it holds, what waits to be settled, the two books in
 * the owner's columns, and the days closed. The executive works in it; Admin, Cost Control and the
 * Accountant look at the same page.
 */

const TABS = ["settle", "payments", "received", "days"] as const;
export type PettyTab = (typeof TABS)[number];
export interface PettySearch {
  tab?: PettyTab;
  /** The entry that is open. */
  entry?: number;
  /** The day being closed. */
  close?: string;
  from?: string;
  to?: string;
  person?: string;
  view?: "detailed";
  /** Whose box, for those who look at all of them. */
  box?: number;
  add?: string;
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Reads the address; what does not make sense is left out. */
export const pettySearch = (s: Record<string, unknown>): PettySearch => {
  const day = (k: "from" | "to" | "close") => (DAY.test(String(s[k])) ? { [k]: String(s[k]) } : {});
  return {
    ...(TABS.includes(s.tab as PettyTab) && s.tab !== "settle" ? { tab: s.tab as PettyTab } : {}),
    ...(Number(s.entry) > 0 ? { entry: Number(s.entry) } : {}),
    ...(Number(s.box) > 0 ? { box: Number(s.box) } : {}),
    ...day("close"),
    ...day("from"),
    ...day("to"),
    ...(s.person ? { person: String(s.person) } : {}),
    ...(s.view === "detailed" ? { view: "detailed" as const } : {}),
    ...(s.add ? { add: String(s.add) } : {}),
  };
};

const orange = "text-orange-600 dark:text-orange-400";

export function PettyBook({ box, search }: { box: BoxId; search: PettySearch }) {
  const navigate = useNavigate();
  const go = (next: Partial<PettySearch>) => void navigate({ to: ".", search: ((old: PettySearch) => ({ ...old, ...next })) as never, replace: true, resetScroll: false });
  const { data: b, error, refetch } = useQuery(boxQuery(box));
  const [form, setForm] = useState<"give" | "receive" | "opening" | null>(null);
  const [count, setCount] = useState<PettyClose | null>(null);
  const write = !!b?.can_write;
  useAddLink("give", write, () => setForm("give"));
  useAddLink("receive", write, () => setForm("receive"));

  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!b) return <LoadingState />;
  const tab = search.tab ?? "settle";
  // Yesterday and before first: today is closed in the evening.
  const nextClose = b.days_to_close[0] ?? b.today;
  return (
    <>
      <section aria-label="In the box" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Tile label="Cash In Counter" value={inr(b.balances.cash)} icon={Wallet} className="border-yellow-400 bg-yellow-300 text-red-700" />
        <Tile label="UPI And Bank" value={inr(b.balances.bank)} icon={Landmark} className="border-primary/40 bg-primary/10 text-primary" />
        <Tile label="With People" value={inr(b.with_people)} icon={HandCoins} hint={b.open.length ? `${b.open.length} not settled` : "All settled"} className={cn("col-span-2 border-orange-400/50 bg-orange-500/10 lg:col-span-1", orange)} />
      </section>
      {write && (
        <div data-actions="" className="mb-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          <Button data-key="new" className="h-11" onClick={() => setForm("give")}><Plus aria-hidden /> Give Money</Button>
          <Button variant="outline" className="h-11 border-primary/40 text-primary" onClick={() => setForm("receive")}><PiggyBank aria-hidden /> Receive Money</Button>
          <Button variant="outline" className={cn("h-11 border-orange-500/60", orange)} onClick={() => go({ close: nextClose })}><Lock aria-hidden /> Close The Day</Button>
          {!b.has_opening && <Button variant="outline" className="h-11" onClick={() => setForm("opening")}>Opening Balance</Button>}
        </div>
      )}
      <PageTabs
        label="Petty cash"
        tabs={[
          { key: "settle", label: "To Settle", count: b.open.length },
          { key: "payments", label: "Payments" },
          { key: "received", label: "Received" },
          { key: "days", label: "Days", count: b.days_to_close.length },
        ]}
        value={tab}
        onChange={(t) => go({ tab: t === "settle" ? undefined : t })}
      />
      {tab === "settle" && <ToSettle entries={b.open} write={write} onOpen={(id) => go({ entry: id })} />}
      {(tab === "payments" || tab === "received") && <Books box={box} kind={tab} search={search} go={go} today={b.today} canWrite={write} />}
      {tab === "days" && <Days b={b} onClose={(day) => go({ close: day })} onCount={setCount} />}

      {form === "give" && <EntryForm box={box} balances={b.balances} onClose={() => setForm(null)} />}
      {form === "receive" && <ReceiveForm box={box} onClose={() => setForm(null)} />}
      {form === "opening" && <OpeningForm box={box} onClose={() => setForm(null)} />}
      {write && search.close && <CloseForm box={box} day={search.close} onClose={() => go({ close: undefined })} />}
      {count && <CloseForm box={box} day={count.day} close={count} onClose={() => setCount(null)} />}
      {search.entry && <EntryDialog key={search.entry} id={search.entry} box={box} balances={b.balances} onClose={() => go({ entry: undefined })} />}
    </>
  );
}

function Tile({ label, value, hint, icon: Icon, className }: { label: string; value: string; hint?: string; icon: typeof Wallet; className?: string }) {
  return (
    <div className={cn("min-w-0 rounded-xl border p-3 sm:p-4", className)}>
      <p className="flex items-center gap-1.5 text-xs font-semibold sm:text-sm"><Icon className="h-4 w-4 shrink-0" aria-hidden /> {label}</p>
      {/* A long figure gets smaller, never cut. */}
      <p className={cn("mt-1 font-bold tabular-nums", value.length > 11 ? "text-base sm:text-xl" : "text-xl sm:text-2xl")}>{value}</p>
      {hint && <p className="text-xs font-medium">{hint}</p>}
    </div>
  );
}

const OrderCell = ({ order }: { order: PettyOrder | null }) => (order ? <span className="font-semibold text-primary">{order.order_no}</span> : <span className="text-muted-foreground">–</span>);

/** Money still with people, oldest first: spent in full in one tap, anything else in the entry. */
function ToSettle({ entries, write, onOpen }: { entries: PettyEntry[]; write: boolean; onOpen: (id: number) => void }) {
  const full = usePettySave((id: number) => settleEntry(id, { fully_spent: true }), "Settled");
  const t = useTableTools(entries, { Person: (e) => e.person_name, Order: (e) => e.order?.order_no ?? "" }, { more: (e) => `${e.category} ${e.details} ${e.order?.client_name ?? ""}`, placeholder: "Search person, order or details" });
  if (!entries.length) return <EmptyState icon={CircleCheck} title="Nothing to settle" description="Everything given is accounted for." />;
  return (
    <div className="grid gap-3">
      {entries.length > 5 && t.bar}
      <ul className="grid gap-2">
        {t.rows.map((e) => {
          const open = rowOpen(() => onOpen(e.id));
          return (
            <li key={e.id} {...open} className={cn(ROW_CLASS, "surface-panel flex flex-col gap-3 rounded-xl border p-3 hover:bg-muted/40 sm:flex-row sm:items-center")}>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="font-semibold">{e.person_name}{e.extra_people > 0 && <span className={cn("ml-1.5 font-bold", orange)}>+{e.extra_people}</span>}</span>
                  <span className="text-lg font-bold tabular-nums">{inr(e.net)}</span>
                </p>
                <p className="break-words text-sm text-muted-foreground">
                  {showDay(e.day)} · {e.details ? `${e.category}: ${e.details}` : e.category}
                  {e.order && <> · <OrderCell order={e.order} /> <ClientName name={e.order.client_name} /></>}
                </p>
              </div>
              {write && (
                <div data-actions="" className="grid grid-cols-2 gap-2 sm:flex">
                  <Button variant="outline" className={cn("h-11 border-orange-500/60", orange)} disabled={full.isPending} onClick={() => full.mutate(e.id)}>
                    {full.isPending && full.variables === e.id ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />} Fully Spent
                  </Button>
                  <Button className="h-11" onClick={() => onOpen(e.id)}>Settle</Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {!t.rows.length && <p className="p-6 text-center text-sm text-muted-foreground">Nothing matches. Clear the search.</p>}
    </div>
  );
}

const EVERYONE = "everyone";
const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
/** The first and last day of the month before this one. */
const monthBefore = (day: string) => {
  const last = new Date(`${monthStart(day)}T00:00:00Z`);
  last.setUTCDate(0);
  const to = last.toISOString().slice(0, 10);
  return { from: monthStart(to), to };
};

/** The two books in the columns of the owner's sheets, with the same filters as their Excel files. */
function Books({ box, kind, search, go, today, canWrite }: { box: BoxId; kind: "payments" | "received"; search: PettySearch; go: (next: Partial<PettySearch>) => void; today: string; canWrite: boolean }) {
  const from = search.from ?? monthStart(today);
  const to = search.to ?? today;
  const person = search.person;
  const detailed = search.view === "detailed";
  const { data, error, refetch, isFetching } = useQuery({ ...bookQuery(box, { from, to, person }), enabled: from <= to });
  const [edit, setEdit] = useState<PettyReceived | null>(null);
  const [busy, setBusy] = useState(false);
  const download = async (which: "payments" | "received" | "both") => {
    setBusy(true);
    try {
      await downloadPetty(box, { from, to, person, kind: which, view: detailed ? "detailed" : "simple" });
    } catch (e) {
      toast.error("Could not download", { description: friendlyError(e) });
    } finally {
      setBusy(false);
    }
  };
  const last = monthBefore(today);
  const ranges = [
    { label: "Today", from: today, to: today },
    { label: "This Month", from: monthStart(today), to: today },
    { label: "Last Month", ...last },
  ];
  // Someone picked before the dates changed stays in the list, so the filter can be seen and cleared.
  const people = [...new Set([...(data?.people ?? []), ...(person ? [person] : [])])];
  return (
    <div className="grid gap-3">
      <div className="grid grid-cols-2 items-end gap-2 print:hidden sm:flex sm:flex-wrap">
        <div className="grid gap-1"><Label htmlFor="petty-from-day">From</Label><Input id="petty-from-day" type="date" className="h-10" value={from} max={todayIst()} onChange={(e) => e.target.value && go({ from: e.target.value })} /></div>
        <div className="grid gap-1"><Label htmlFor="petty-to-day">To</Label><Input id="petty-to-day" type="date" className="h-10" value={to} max={todayIst()} onChange={(e) => e.target.value && go({ to: e.target.value })} /></div>
        <div className="col-span-2 flex flex-wrap gap-1.5">
          {ranges.map((r) => (
            <Button key={r.label} size="sm" className="h-10" variant={r.from === from && r.to === to ? "default" : "outline"} aria-pressed={r.from === from && r.to === to} onClick={() => go({ from: r.from, to: r.to })}>{r.label}</Button>
          ))}
        </div>
        <div className="col-span-2 grid min-w-44 gap-1">
          <Label htmlFor="petty-who">Person</Label>
          <Select value={person ?? EVERYONE} onValueChange={(v) => go({ person: v === EVERYONE ? undefined : v })}>
            <SelectTrigger id="petty-who" className="h-10"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={EVERYONE}>Everyone</SelectItem>
              {people.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <ViewTabs label="How much to show" className="col-span-2 w-fit" views={[{ key: "simple", label: "Simple" }, { key: "detailed", label: "Detailed" }]} value={detailed ? "detailed" : "simple"} onChange={(v) => go({ view: v === "detailed" ? v : undefined })} />
        <div data-actions="" className="col-span-2 grid grid-cols-2 gap-2 sm:ml-auto sm:flex">
          <Button variant="outline" className="h-10" disabled={busy || from > to} onClick={() => void download(kind)}>{busy ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />} Excel</Button>
          <Button variant="outline" className="h-10" disabled={busy || from > to} onClick={() => void download("both")}>Both Reports</Button>
        </div>
      </div>
      {from > to ? <EmptyState title="The first date is after the last" description="Pick the dates again." /> : error ? <ErrorState error={error} onRetry={() => void refetch()} /> : !data ? <LoadingState /> : (
        <div className={cn("transition-opacity", isFetching && "opacity-70")}>
          {kind === "payments" ? <Payments rows={data.payments} cash={data.closing.cash} bank={data.closing.bank} to={to} detailed={detailed} onOpen={(id) => go({ entry: id })} /> : <Received rows={data.received} detailed={detailed} onOpen={(r) => (r.entry_id ? go({ entry: r.entry_id }) : setEdit(r))} canWrite={canWrite} />}
        </div>
      )}
      {edit && <ReceiveForm box={box} row={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

const mid = "text-center font-bold tabular-nums";
const num = "text-right tabular-nums";

function Payments({ rows, cash, bank, to, detailed, onOpen }: { rows: PettyPayment[]; cash: number; bank: number; to: string; detailed: boolean; onOpen: (entry: number) => void }) {
  const t = useTableTools(
    rows,
    { Date: { date: (r) => r.day }, "Person Name": (r) => r.person_name, "Order Number": (r) => r.order?.order_no ?? "", "Particulars / Details": (r) => r.particulars, Amount: { number: (r) => r.amount, unit: "₹" }, NSD: (r) => r.paid_by ?? "" },
    { more: (r) => `${r.order?.client_name ?? ""} ${r.remarks ?? ""}`, placeholder: "Search person, order or details" },
  );
  const head = (name: string) => <>{name} {t.filter(name)}</>;
  const total = (pick: (r: PettyPayment) => number | null) => inr(addUp(t.rows.map(pick)));
  return (
    <div className="grid gap-3">
      {t.bar}
      <div className="surface-panel overflow-hidden rounded-xl border">
        <ScrollTable label="Payments">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-center">S.No</TableHead>
                <TableHead>{head("Date")}</TableHead>
                <TableHead>{head("Person Name")}</TableHead>
                <TableHead className="text-center">Extra</TableHead>
                <TableHead className="text-center">{head("Order Number")}</TableHead>
                <TableHead>{head("Particulars / Details")}</TableHead>
                <TableHead className="text-right">{head("Amount")}</TableHead>
                <TableHead>{head("NSD")}</TableHead>
                <TableHead>Remarks</TableHead>
                {detailed && ["Client", "Paid In"].map((h) => <TableHead key={h}>{h}</TableHead>)}
                {detailed && ["Given", "Extra Paid", "Returned", "Spent"].map((h) => <TableHead key={h} className="text-right">{h}</TableHead>)}
                {detailed && <TableHead>Status</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {t.rows.map((r, i) => (
                <TableRow key={r.key} {...rowOpen(() => onOpen(r.entry_id))}>
                  <TableCell className={mid}>{i + 1}</TableCell>
                  <TableCell className="whitespace-nowrap">{showDay(r.day)}</TableCell>
                  <TableCell className="font-medium">{r.person_name}</TableCell>
                  <TableCell className={cn(mid, orange)}>{r.extra_people || ""}</TableCell>
                  <TableCell className="text-center"><OrderCell order={r.order} /></TableCell>
                  <TableCell className="min-w-40">{r.particulars} {r.files > 0 && <Paperclip className="inline h-3.5 w-3.5 text-primary" aria-label="Has a bill" />}{!r.settled && <span className={cn("ml-1 whitespace-nowrap text-xs font-semibold", orange)}>Not settled</span>}</TableCell>
                  <TableCell className={cn(num, "font-semibold")}>{inr(r.amount)}</TableCell>
                  <TableCell>{r.paid_by}</TableCell>
                  <TableCell className="min-w-32">{r.remarks}</TableCell>
                  {detailed && (
                    <>
                      <TableCell>{r.order && <ClientName name={r.order.client_name} />}</TableCell>
                      <TableCell>{r.modes}</TableCell>
                      <TableCell className={num}>{inr(r.given)}</TableCell>
                      <TableCell className={num}>{inr(r.extra)}</TableCell>
                      <TableCell className={num}>{r.returned != null && inr(r.returned)}</TableCell>
                      <TableCell className={cn(num, "font-semibold")}>{r.spent != null && inr(r.spent)}</TableCell>
                      <TableCell className={cn("whitespace-nowrap font-medium", r.settled ? "text-primary" : orange)}>{r.settled ? "Settled" : "Not settled"}</TableCell>
                    </>
                  )}
                </TableRow>
              ))}
              {!t.rows.length && <TableRow><TableCell colSpan={detailed ? 16 : 9} className="p-8 text-center text-muted-foreground">{t.narrowed ? "Nothing matches. Clear the search or a filter." : "No payments in these dates."}</TableCell></TableRow>}
            </TableBody>
            <TableFooter>
              <TableRow className="font-bold">
                <TableCell />
                <TableCell colSpan={5}>Total</TableCell>
                <TableCell className={num}>{total((r) => r.amount)}</TableCell>
                <TableCell colSpan={2} />
                {detailed && (
                  <>
                    <TableCell colSpan={2} />
                    <TableCell className={num}>{total((r) => r.given)}</TableCell>
                    <TableCell className={num}>{total((r) => r.extra)}</TableCell>
                    <TableCell className={num}>{total((r) => r.returned)}</TableCell>
                    <TableCell className={num}>{total((r) => r.spent)}</TableCell>
                    <TableCell />
                  </>
                )}
              </TableRow>
            </TableFooter>
          </Table>
        </ScrollTable>
        {/* Outside the table, so both are in sight on a phone however wide the table is. */}
        <p className="flex justify-between gap-x-4 border-t px-3 py-2.5 font-bold sm:hidden"><span>Total</span><span className="tabular-nums">{total((r) => r.amount)}</span></p>
        <p className="flex flex-wrap justify-between gap-x-4 border-t bg-yellow-300 px-3 py-2.5 font-bold text-red-700">
          <span>Cash In Counter, {showDay(to)}</span>
          <span className="tabular-nums">{inr(cash)}</span>
        </p>
        {detailed && <p className="flex flex-wrap justify-between gap-x-4 border-t bg-primary/10 px-3 py-2.5 font-bold text-primary"><span>UPI And Bank, {showDay(to)}</span><span className="tabular-nums">{inr(bank)}</span></p>}
      </div>
    </div>
  );
}

function Received({ rows, detailed, canWrite, onOpen }: { rows: PettyReceived[]; detailed: boolean; canWrite: boolean; onOpen: (r: PettyReceived) => void }) {
  const t = useTableTools(
    rows,
    { Date: { date: (r) => r.day }, "Payment Received From": (r) => r.from, "Order Number": (r) => r.order?.order_no ?? "", Amount: { number: (r) => r.amount, unit: "₹" } },
    { more: (r) => `${r.order?.client_name ?? ""} ${r.note ?? ""} ${r.reference ?? ""}`, placeholder: "Search person, order or note" },
  );
  const head = (name: string) => <>{name} {t.filter(name)}</>;
  return (
    <div className="grid gap-3">
      {t.bar}
      <div className="surface-panel overflow-hidden rounded-xl border">
        <ScrollTable label="Received">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-center">S.No</TableHead>
                <TableHead>{head("Date")}</TableHead>
                <TableHead>{head("Payment Received From")}</TableHead>
                <TableHead className="text-center">{head("Order Number")}</TableHead>
                <TableHead className="text-right">{head("Amount")}</TableHead>
                {detailed && ["Client", "Received In", "Reference", "Note"].map((h) => <TableHead key={h}>{h}</TableHead>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {t.rows.map((r, i) => (
                // What came back from an expense opens that expense; the rest opens to be changed.
                <TableRow key={r.id} {...rowOpen(r.entry_id || canWrite ? () => onOpen(r) : null)}>
                  <TableCell className={mid}>{i + 1}</TableCell>
                  <TableCell className="whitespace-nowrap">{showDay(r.day)}</TableCell>
                  <TableCell className={cn("font-medium", r.kind === "RETURNED" && "text-primary")}>{r.from}</TableCell>
                  <TableCell className="text-center"><OrderCell order={r.order} /></TableCell>
                  <TableCell className={cn(num, "font-semibold")}>{inr(r.amount)}</TableCell>
                  {detailed && (
                    <>
                      <TableCell>{r.order && <ClientName name={r.order.client_name} />}</TableCell>
                      <TableCell>{modeName(r.mode)}</TableCell>
                      <TableCell className="as-typed">{r.reference}</TableCell>
                      <TableCell className="min-w-32">{r.note}</TableCell>
                    </>
                  )}
                </TableRow>
              ))}
              {!t.rows.length && <TableRow><TableCell colSpan={detailed ? 9 : 5} className="p-8 text-center text-muted-foreground">{t.narrowed ? "Nothing matches. Clear the search or a filter." : "Nothing received in these dates."}</TableCell></TableRow>}
            </TableBody>
            <TableFooter>
              <TableRow className="font-bold"><TableCell /><TableCell colSpan={3}>Total</TableCell><TableCell className={num}>{inr(addUp(t.rows.map((r) => r.amount)))}</TableCell>{detailed && <TableCell colSpan={4} />}</TableRow>
            </TableFooter>
          </Table>
        </ScrollTable>
      </div>
    </div>
  );
}

/** Days that wait to be closed, and the ones that are, with the cash counted. */
function Days({ b, onClose, onCount }: { b: PettyBox; onClose: (day: string) => void; onCount: (c: PettyClose) => void }) {
  return (
    <div className="grid gap-4">
      {b.days_to_close.length > 0 && (
        <section aria-label="Days to close" className="rounded-xl border border-orange-500/50 bg-orange-500/5 p-3">
          <h2 className={cn("mb-2 text-sm font-semibold", orange)}>Not Closed Yet</h2>
          <ul className="flex flex-wrap gap-2" data-actions="">
            {b.days_to_close.map((d) => <li key={d}>{b.can_write ? <Button variant="outline" className="h-11 bg-card" onClick={() => onClose(d)}>{showDay(d)}</Button> : <span className="inline-block rounded-md border bg-card px-3 py-2 text-sm">{showDay(d)}</span>}</li>)}
          </ul>
          {b.can_write && b.days_to_close.length > 1 && <p className="mt-2 text-xs text-muted-foreground">Closing a day closes every day before it too.</p>}
        </section>
      )}
      {!b.closes.length ? <EmptyState icon={Lock} title="No day closed yet" description="At the end of the day, count the cash and close it." /> : (
        <div className="surface-panel overflow-hidden rounded-xl border">
          <ScrollTable label="Closed days">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Day</TableHead>
                  {["In The Books", "Counted", "Difference", "UPI And Bank"].map((h) => <TableHead key={h} className="text-right">{h}</TableHead>)}
                  <TableHead>Note</TableHead>
                  <TableHead>Closed By</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {b.closes.map((c) => (
                  <TableRow key={c.id} {...rowOpen(b.is_admin && (() => onCount(c)))}>
                    <TableCell className="whitespace-nowrap font-medium">{showDay(c.day)}</TableCell>
                    <TableCell className={num}>{inr(c.cash_expected)}</TableCell>
                    <TableCell className={num}>{inr(c.cash_counted)}</TableCell>
                    <TableCell className={cn(num, "font-semibold", c.difference !== 0 && "text-destructive")}>{c.difference === 0 ? "None" : `${inr(Math.abs(c.difference))} ${c.difference < 0 ? "short" : "too much"}`}</TableCell>
                    <TableCell className={num}>{inr(c.bank_expected)}</TableCell>
                    <TableCell className="min-w-32">{c.note}</TableCell>
                    <TableCell className="whitespace-nowrap">{c.closed_by}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </ScrollTable>
        </div>
      )}
    </div>
  );
}
