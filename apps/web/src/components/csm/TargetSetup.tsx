import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { fetchTargetSetup, previewPast, removeTarget, savePast, saveTarget, type PastPreviewRow, type SetupPerson, type TargetBasis } from "@/api/csmTargets";
import { ScrollTable } from "@/components/dashboard/DashboardBits";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { friendlyError } from "@/lib/friendly-error";
import { inr } from "@/lib/format";
import { askConfirm } from "@/lib/title-case";
import { cn } from "@/lib/utils";
import { monthName } from "./Targets";

/** Each CSM's salary and target. The Super Admin's alone (owner, 2026-12-30). */
const TH = "whitespace-nowrap px-4 py-2.5 font-medium text-muted-foreground";
const NUM = "whitespace-nowrap px-4 py-2.5 text-right tabular-nums";
const refresh = (qc: ReturnType<typeof useQueryClient>) => ["csm-target-setup", "csm-targets", "register"].forEach((key) => void qc.invalidateQueries({ queryKey: [key] }));

export function TargetSetup() {
  const qc = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["csm-target-setup"], queryFn: fetchTargetSetup, gcTime: 0 });
  const [open, setOpen] = useState<SetupPerson | null>(null);
  const [sheet, setSheet] = useState<Awaited<ReturnType<typeof previewPast>> | null>(null);
  const read = useMutation({ mutationFn: previewPast, onSuccess: setSheet, onError: (e) => toast.error("Could not read the file", { description: friendlyError(e) }) });
  if (isLoading) return <LoadingState label="Loading targets…" />;
  if (!data) return <ErrorState title="Couldn't load the targets" error={error} onRetry={() => refetch()} />;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-60 flex-1 text-sm text-muted-foreground">The target is the monthly salary times 75, an amount you type, or a number of orders. It carries on each month until you change it. Only you see the salaries.</p>
        <input
          ref={file}
          type="file"
          accept=".xlsx,.xls"
          className="hidden"
          aria-label="Target and incentive Excel file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) read.mutate(f);
          }}
        />
        <Button variant="outline" disabled={read.isPending} onClick={() => file.current?.click()}>{read.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Upload aria-hidden />} Bring in earlier months</Button>
      </div>
      <div className="overflow-hidden rounded-xl border bg-card">
        <ScrollTable label="CSM targets">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-blue-500/5">
                <th scope="col" className={cn(TH, "text-left")}>CSM</th>
                <th scope="col" className={cn(TH, "text-right")}>Monthly salary</th>
                <th scope="col" className={cn(TH, "text-left")}>Target by</th>
                <th scope="col" className={cn(TH, "text-right")}>Monthly target</th>
                <th scope="col" className={cn(TH, "text-left")}>From</th>
              </tr>
            </thead>
            <tbody>
              {!data.people.length && <tr><td colSpan={5} className="p-8 text-center text-muted-foreground">No CSM yet.</td></tr>}
              {data.people.map((p) => (
                <tr key={p.id} {...rowOpen(() => setOpen(p))} className={cn(ROW_CLASS, "border-b last:border-0 hover:bg-blue-500/5")}>
                  <td className="px-4 py-2.5 font-medium">{p.name}{!p.is_active && <span className="ml-2 text-xs text-muted-foreground">Left</span>}</td>
                  <td className={NUM}>{p.now?.salary ? inr(p.now.salary) : "–"}</td>
                  <td className="whitespace-nowrap px-4 py-2.5">{p.now?.target ? basisText(p.now) : "–"}</td>
                  <td className={cn(NUM, "font-semibold")}>{p.now?.target ? goalText(p.now) : <span className="font-normal text-orange-700 dark:text-orange-400">No target</span>}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground">{p.now ? monthName(p.now.from, true) : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </div>
      {open && <TargetDialog key={open.id} p={data.people.find((x) => x.id === open.id) ?? open} month={data.month} onClose={() => setOpen(null)} />}
      {sheet && <PastSheet sheet={sheet} onClose={() => setSheet(null)} onSaved={() => { refresh(qc); setSheet(null); }} />}
    </div>
  );
}

type Entry = NonNullable<SetupPerson["now"]>;
const basisText = (e: Entry) => (e.basis === "SALARY" ? `Salary times ${e.multiplier}` : e.basis === "AMOUNT" ? "Typed amount" : "Number of orders");
const goalText = (e: Entry) => (e.order_target ? `${e.order_target} orders` : inr(e.target));
const BASES: { key: TargetBasis; label: string }[] = [{ key: "SALARY", label: "Salary times" }, { key: "AMOUNT", label: "Typed amount" }, { key: "ORDERS", label: "Number of orders" }];

function TargetDialog({ p, month, onClose }: { p: SetupPerson; month: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [from, setFrom] = useState(month);
  const [salary, setSalary] = useState(p.now?.salary ? String(p.now.salary) : "");
  const [times, setTimes] = useState(String(p.now?.multiplier ?? 75));
  const [basis, setBasis] = useState<TargetBasis>(p.now?.basis ?? "SALARY");
  const [amount, setAmount] = useState(p.now?.basis === "AMOUNT" ? String(p.now.target) : "");
  const [orders, setOrders] = useState(p.now?.order_target ? String(p.now.order_target) : "");
  // Payroll reads the salary from here, so it is asked for whatever the target is made from.
  const ok = !!from && salary !== "" && (basis === "SALARY" ? Number(salary) >= 0 : Number(salary) > 0) && (basis === "AMOUNT" ? Number(amount) > 0 : Number(times) > 0) && (basis !== "ORDERS" || (Number.isInteger(Number(orders)) && Number(orders) > 0));
  const rupees = inr(Math.round(Number(salary) * Number(times) * 100) / 100);
  const save = useMutation({
    mutationFn: () => saveTarget(p.id, { from, salary: Number(salary), multiplier: Number(times) || 75, basis, target: basis === "AMOUNT" ? Number(amount) : null, order_target: basis === "ORDERS" ? Number(orders) : null }),
    onSuccess: ({ target, order_target }) => {
      toast.success(target ? `Target of ${p.name} is ${order_target ? `${order_target} orders` : inr(target)} from ${monthName(from)}` : `${p.name} has no target from ${monthName(from)}`);
      refresh(qc);
      onClose();
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  const remove = useMutation({
    mutationFn: removeTarget,
    onSuccess: () => { toast.success("Removed"); refresh(qc); },
    onError: (e) => toast.error("Not removed", { description: friendlyError(e) }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Target of {p.name}</DialogTitle>
          <DialogDescription>It holds from the month you pick until you set another.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (ok && !save.isPending) save.mutate(); }}>
          <div role="radiogroup" aria-label="Target by" className="grid gap-2 sm:grid-cols-3">
            {BASES.map((b) => (
              <button key={b.key} type="button" role="radio" aria-checked={basis === b.key} onClick={() => setBasis(b.key)} className={cn("min-h-11 rounded-lg border px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", basis === b.key ? "border-[#1d6ff2] bg-[#1d6ff2] text-white" : "bg-card hover:bg-muted")}>{b.label}</button>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs font-medium">From month<Input type="month" value={from} onChange={(e) => setFrom(e.target.value)} required /></label>
            <label className="grid gap-1 text-xs font-medium">Monthly salary (₹)<Input type="number" inputMode="decimal" min="0" step="0.01" value={salary} onChange={(e) => setSalary(e.target.value)} required autoFocus /></label>
            {basis === "AMOUNT" && <label className="grid gap-1 text-xs font-medium">Monthly target (₹)<Input type="number" inputMode="decimal" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required /></label>}
            {basis === "ORDERS" && <label className="grid gap-1 text-xs font-medium">Orders in a month<Input type="number" inputMode="numeric" min="1" step="1" value={orders} onChange={(e) => setOrders(e.target.value)} required /></label>}
            {basis !== "AMOUNT" && <label className="grid gap-1 text-xs font-medium">Times<Input type="number" inputMode="decimal" min="0.01" step="0.01" value={times} onChange={(e) => setTimes(e.target.value)} required /></label>}
          </div>
          <p className="rounded-lg bg-[#1d6ff2]/10 px-3 py-2 text-sm">
            Monthly target: <strong className="tabular-nums">{!ok ? "–" : basis === "ORDERS" ? `${Number(orders)} orders` : basis === "AMOUNT" ? inr(Number(amount)) : rupees}</strong>
            {ok && basis === "SALARY" && Number(salary) === 0 && ". A salary of 0 ends the target."}
            {ok && basis === "ORDERS" && <>. The incentive is on billing above {rupees}. Cancelled, free, general and lump sum orders are not counted.</>}
            {basis === "AMOUNT" && ". The salary is for payroll only."}
          </p>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Close</Button>
            <Button type="submit" disabled={!ok || save.isPending}>{save.isPending && <Loader2 className="animate-spin" aria-hidden />} Save target</Button>
          </DialogFooter>
        </form>
        {p.history.length > 0 && (
          <div>
            <h3 className="mb-1.5 text-sm font-semibold">Set so far</h3>
            <ul className="divide-y border-y text-sm">
              {p.history.map((h) => (
                <li key={h.id} className="flex items-center gap-3 py-2">
                  <span className="min-w-0 flex-1">From {monthName(h.from)}: <strong className="tabular-nums">{h.target ? goalText(h) : "no target"}</strong><span className="block text-xs text-muted-foreground">{h.salary ? (h.basis === "AMOUNT" ? `Salary ${inr(h.salary)}` : `${inr(h.salary)} times ${h.multiplier}`) : ""}{h.set_by && `, by ${h.set_by}`}</span></span>
                  <Button size="icon" variant="ghost" aria-label={`Remove the target from ${monthName(h.from)}`} disabled={remove.isPending} onClick={() => askConfirm(`Remove the target from ${monthName(h.from)}?`) && remove.mutate(h.id)}><Trash2 aria-hidden /></Button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ the earlier months */

type Row = PastPreviewRow;
const lastMonth = () => { const d = new Date(Date.now() + 330 * 60_000); d.setUTCDate(0); return d.toISOString().slice(0, 7); };
/** What is still wrong with a row, looked at again as it is corrected. */
function wrong(r: Row, rows: Row[]): string | null {
  if (!r.name.trim()) return "The CSM's name is missing.";
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(r.month ?? "")) return "Pick the month.";
  if (r.month > lastMonth()) return "Only months that are over can be brought in.";
  if (![r.target, r.billed, r.incentive].every((n) => Number.isFinite(n) && n >= 0)) return "Type the target, billed and incentive amounts.";
  if (rows.some((x) => x !== r && x.month === r.month && x.name.trim().toLowerCase() === r.name.trim().toLowerCase())) return "This CSM has this month twice.";
  return null;
}

/** The owner's file before it is saved: the wrong rows on top, to correct or remove; then the rest. */
function PastSheet({ sheet, onClose, onSaved }: { sheet: { rows: Row[]; people: { id: number; name: string }[] }; onClose: () => void; onSaved: () => void }) {
  const [rows, setRows] = useState(sheet.rows);
  // A row stays in the red block until the person says it is right, so it does not jump away while typing.
  const [fixing, setFixing] = useState(() => new Set(sheet.rows.filter((r) => r.problem || wrong(r, sheet.rows)).map((r) => r.row)));
  const bad = rows.filter((r) => fixing.has(r.row));
  const good = rows.filter((r) => !fixing.has(r.row));
  const names = [...new Set(good.map((r) => r.name))].sort((a, b) => a.localeCompare(b));
  const put = (row: number, next: Partial<Row>) => setRows((xs) => xs.map((r) => (r.row === row ? { ...r, ...next } : r)));
  const drop = (row: number) => { setRows((xs) => xs.filter((r) => r.row !== row)); done(row); };
  const done = (row: number) => setFixing((s) => new Set([...s].filter((n) => n !== row)));
  const save = useMutation({
    mutationFn: () => savePast(good.map(({ row: _row, problem: _problem, saved: _saved, ...r }) => ({ ...r, name: r.name.trim() }))),
    onSuccess: ({ saved }) => { toast.success(`${saved} months saved`); onSaved(); },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  const again = good.filter((r) => r.saved).length;
  const months = [...new Set(good.map((r) => r.month))].sort();
  const amount = (r: Row, key: "target" | "billed" | "incentive", label: string) => (
    <label className="grid gap-1 text-xs font-medium">{label}<Input type="number" min="0" step="0.01" value={Number.isFinite(r[key]) ? r[key] : ""} onChange={(e) => put(r.row, { [key]: e.target.value === "" ? NaN : Number(e.target.value) })} /></label>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Bring in earlier months</DialogTitle>
          <DialogDescription>One line for each CSM and month: target, billed and incentive. No order or bill is made.</DialogDescription>
        </DialogHeader>
        {bad.length > 0 && (
          <section className="grid gap-3 rounded-xl border-2 border-destructive bg-destructive/5 p-3" aria-label="Fix this">
            <h3 className="flex items-center gap-2 font-semibold text-destructive"><AlertTriangle className="h-4 w-4" aria-hidden /> Fix this: {bad.length} {bad.length === 1 ? "row" : "rows"}</h3>
            {bad.map((r) => {
              const why = wrong(r, rows);
              return (
                <div key={r.row} className="grid gap-2 rounded-lg border bg-card p-3">
                  <p className="text-sm"><strong>Row {r.row}</strong>: {why ?? "This row is right now."}</p>
                  <div className="grid gap-2 sm:grid-cols-5">
                    <label className="grid gap-1 text-xs font-medium">CSM<Input value={r.name} onChange={(e) => put(r.row, { name: e.target.value, user_id: sheet.people.find((p) => p.name.toLowerCase() === e.target.value.trim().toLowerCase())?.id ?? null })} /></label>
                    <label className="grid gap-1 text-xs font-medium">Month<Input type="month" max={lastMonth()} value={r.month ?? ""} onChange={(e) => put(r.row, { month: e.target.value })} /></label>
                    {amount(r, "target", "Target")}{amount(r, "billed", "Billed")}{amount(r, "incentive", "Incentive")}
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="ghost" onClick={() => askConfirm(`Remove row ${r.row}?`) && drop(r.row)}>Remove</Button>
                    <Button size="sm" disabled={!!why} onClick={() => done(r.row)}>Use this row</Button>
                  </div>
                </div>
              );
            })}
          </section>
        )}
        {good.length > 0 && (
          <>
            <p className="text-sm"><strong>{good.length}</strong> {good.length === 1 ? "row is" : "rows are"} right, {monthName(months[0]!)} to {monthName(months.at(-1)!)}.{again > 0 && ` ${again} of them were saved before and will be written over.`}</p>
            <div className="overflow-hidden rounded-xl border">
              <ScrollTable label="CSMs in the file">
                <table className="w-full text-sm">
                  <thead><tr className="border-b bg-blue-500/5 text-left"><th scope="col" className={TH}>Name in the file</th><th scope="col" className={cn(TH, "text-right")}>Months</th><th scope="col" className={cn(TH, "text-right")}>Billed</th><th scope="col" className={TH}>Account in the app</th></tr></thead>
                  <tbody>
                    {names.map((n) => {
                      const mine = good.filter((r) => r.name === n);
                      return (
                        <tr key={n} className="border-b last:border-0">
                          <td className="px-4 py-2 font-medium">{n}</td>
                          <td className={NUM}>{mine.length}</td>
                          <td className={NUM}>{inr(mine.reduce((s, r) => s + r.billed, 0))}</td>
                          <td className="px-4 py-2">
                            <select aria-label={`Account of ${n}`} className="h-9 w-full min-w-44 rounded-md border bg-background px-2 text-sm" value={mine[0]!.user_id ?? ""} onChange={(e) => setRows((xs) => xs.map((r) => (r.name === n ? { ...r, user_id: e.target.value ? Number(e.target.value) : null } : r)))}>
                              <option value="">No account</option>
                              {sheet.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </ScrollTable>
            </div>
          </>
        )}
        <DialogFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" disabled={save.isPending} onClick={onClose}>Close</Button>
          <Button disabled={bad.length > 0 || !good.length || save.isPending} onClick={() => save.mutate()}>{save.isPending && <Loader2 className="animate-spin" aria-hidden />} Save {good.length} months</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
