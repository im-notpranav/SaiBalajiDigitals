import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Copy, Download, Loader2, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import {
  checkCostRows, copyOverheads, downloadCostSheet, fetchCosts, fetchOverheads, previewCostSheet, removeCost, removeOverhead, saveCostRows, saveOverhead, setCost,
  type CostCheck, type CostItem, type Overhead, type OverheadMonth, type TypedCost,
} from "@/api/registers";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { friendlyError } from "@/lib/friendly-error";
import { Panel } from "./parts";
import { RegisterTable } from "./RegisterTable";
import { day, Figures, num, plural, Rs, rs, Sub, Tag } from "./register-parts";

/** What each line item costs to make, and the fixed monthly costs: the Super Admin's alone (owner, 2026-12-28). */

const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const unit = (piece: boolean) => (piece ? "piece" : "sq ft");
const digits = (v: string) => v.replace(/[^\d.]/g, "");
const isRate = (v: string) => /^\d+(\.\d+)?$/.test(v.trim());
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const failed = (e: unknown) => toast.error("Not done", { description: friendlyError(e) });

/** Every page that a cost changes. */
function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all(["production-costs", "overheads", "register", "profit-order"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

export function ProductionCosts() {
  const [view, setView] = useState<"items" | "months">("items");
  return (
    <div className="grid gap-4">
      <ViewTabs label="Costs" value={view} onChange={setView} views={[{ key: "items", label: "Cost of line items" }, { key: "months", label: "Monthly costs" }]} className="justify-self-start" />
      {view === "items" ? <ItemCosts /> : <MonthlyCosts />}
    </div>
  );
}

function ItemCosts() {
  const { data, error, refetch } = useQuery({ queryKey: ["production-costs"], queryFn: fetchCosts, gcTime: 0 });
  const [editing, setEditing] = useState<CostItem | null>(null);
  const [check, setCheck] = useState<CostCheck | null>(null);
  const [missingOnly, setMissingOnly] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const read = useMutation({ mutationFn: previewCostSheet, onSuccess: setCheck, onError: failed });
  const template = useMutation({ mutationFn: downloadCostSheet, onError: failed });
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!data) return <LoadingState label="Loading the costs…" />;
  const missing = data.items.filter((i) => !i.now);
  const rows = (missingOnly ? missing : data.items).slice().sort((a, b) => Number(!!a.now) - Number(!!b.now) || b.lines - a.lines || a.name.localeCompare(b.name));
  return (
    <>
      <Panel
        title="What it costs you to make each line item"
        description="Only you see this page. A cost counts from its date. The first one also covers every order before it."
        actions={
          <div className="flex flex-wrap gap-2" data-actions="">
            <Button variant="outline" onClick={() => template.mutate()} disabled={template.isPending}>
              {template.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />} Download the sheet
            </Button>
            <Button onClick={() => file.current?.click()} disabled={read.isPending}>
              {read.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />} Upload the filled sheet
            </Button>
            <input
              ref={file}
              type="file"
              accept=".xlsx,.xls"
              className="hidden"
              aria-label="Filled cost sheet"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) read.mutate(f);
              }}
            />
          </div>
        }
      >
        <Figures
          items={[
            { label: "Line items", value: num(data.items.length) },
            { label: "With a cost", value: num(data.items.length - missing.length) },
            { label: "Need a cost", value: num(missing.length), note: "Press to see only these", on: missingOnly, onClick: () => setMissingOnly((v) => !v) },
          ]}
        />
      </Panel>
      {check && <CheckRows check={check} onCheck={setCheck} onClose={() => setCheck(null)} />}
      <Panel title={plural(rows.length, "line item")} description="Those without a cost first, then the most used. Press the button at the end of a row to type or change its cost." className="[&_h3]:text-base">
        <RegisterTable
          rows={rows}
          rowKey={(r) => r.id}
          search="Search line item"
          empty="Every line item has a cost."
          filters={{ "Line item": (r) => r.name, "Charged by": (r) => unit(r.per_piece), "Used on": { number: (r) => r.lines }, "Cost to make": { number: (r) => r.now?.rate }, From: { date: (r) => r.now?.from } }}
          columns={[
            { heads: ["Line item"], width: 34, tone: "key", cell: (r) => <><span className="font-semibold">{r.name}</span>{!r.is_active && <Sub>No longer in use</Sub>}</> },
            { heads: ["Charged by"], width: 13, cell: (r) => (r.per_piece ? "Piece" : "Sq ft") },
            { heads: ["Used on"], width: 13, align: "right", cell: (r) => plural(r.lines, "line") },
            { heads: ["Cost to make"], width: 18, align: "right", tone: "money", cell: (r) => (r.now ? <><b className="tabular-nums">₹{num(r.now.rate)}</b><Sub>per {unit(r.now.per_piece)}</Sub></> : <Tag tone="strong">Needed</Tag>) },
            { heads: ["From"], width: 14, cell: (r) => (r.now ? <>{day(r.now.from)}{r.history.length > 1 && <Sub>{plural(r.history.length, "cost")} in all</Sub>}</> : "—") },
            { heads: ["Change"], width: 10, align: "center", cell: (r) => <Button size="sm" variant="outline" onClick={() => setEditing(r)} aria-label={`${r.now ? "Change" : "Type"} the cost of ${r.name}`}>{r.now ? <Pencil className="h-4 w-4" /> : <Plus className="h-4 w-4" />}</Button> },
          ]}
        />
      </Panel>
      {editing && <CostDialog item={data.items.find((i) => i.id === editing.id) ?? editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function CostDialog({ item, onClose }: { item: CostItem; onClose: () => void }) {
  const refresh = useRefresh();
  const [rate, setRate] = useState(item.now ? String(item.now.rate) : "");
  const [from, setFrom] = useState(today());
  const save = useMutation({
    mutationFn: () => setCost(item.id, { rate: Number(rate), from }),
    onSuccess: async () => {
      await refresh();
      toast.success(`Cost of ${item.name} saved`);
      onClose();
    },
    onError: failed,
  });
  const remove = useMutation({ mutationFn: removeCost, onSuccess: refresh, onError: failed });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{item.name}</DialogTitle>
          <DialogDescription>What one {unit(item.per_piece)} costs you to make. Type 0 if it costs nothing.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (isRate(rate) && from) save.mutate();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="cost-rate">Cost (₹ per {unit(item.per_piece)})</Label>
              <Input id="cost-rate" inputMode="decimal" value={rate} onChange={(e) => setRate(digits(e.target.value))} autoFocus />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cost-from">From</Label>
              <Input id="cost-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
          </div>
          {item.history.length > 0 && (
            <ul className="divide-y rounded-lg border text-sm">
              {item.history.map((h) => (
                <li key={h.id} className="flex items-center justify-between gap-3 px-3 py-1.5">
                  <span>From {day(h.from)}</span>
                  <span className="ml-auto font-semibold tabular-nums">₹{num(h.rate)} per {unit(h.per_piece)}</span>
                  <Button type="button" size="icon" variant="ghost" className="h-8 w-8" disabled={remove.isPending} onClick={() => remove.mutate(h.id)} aria-label={`Remove the cost from ${day(h.from)}`}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!isRate(rate) || !from || save.isPending}>Save the cost</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** An uploaded sheet: the good rows wait, and the wrong ones are corrected or removed first. */
function CheckRows({ check, onCheck, onClose }: { check: CostCheck; onCheck: (c: CostCheck) => void; onClose: () => void }) {
  const refresh = useRefresh();
  const [typed, setTyped] = useState<Record<number, Partial<TypedCost>>>({});
  const asTyped = (r: { row: number; media: string; rate: string | number; from: string }): TypedCost => ({ row: r.row, media: r.media, rate: String(r.rate), from: r.from, ...typed[r.row] });
  const recheck = useMutation({
    mutationFn: () => checkCostRows([...check.good, ...check.wrong].map(asTyped)),
    onSuccess: (c) => {
      setTyped({});
      onCheck(c);
    },
    onError: failed,
  });
  const save = useMutation({
    mutationFn: () => saveCostRows(check.good.map(asTyped)),
    onSuccess: async (r) => {
      await refresh();
      toast.success(`${plural(r.saved, "cost")} saved`);
      onClose();
    },
    onError: failed,
  });
  const set = (row: number, key: "media" | "rate" | "from", v: string) => setTyped((t) => ({ ...t, [row]: { ...t[row], [key]: v } }));
  return (
    <>
      {check.wrong.length > 0 && (
        <section aria-label="Fix this" className="rounded-xl border-2 border-destructive bg-destructive/5 p-3 sm:p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-2 font-semibold text-destructive">
              <AlertTriangle className="h-5 w-5" aria-hidden /> Fix this: {plural(check.wrong.length, "row")}. Nothing is saved until each is corrected or removed.
            </p>
            <Button size="sm" onClick={() => recheck.mutate()} disabled={recheck.isPending}>
              {recheck.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Check again
            </Button>
          </div>
          <ul className="grid gap-3">
            {check.wrong.map((r) => {
              const v = asTyped(r);
              return (
                <li key={r.row} className="grid gap-2 rounded-lg border bg-card p-3 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
                  <p className="text-sm font-medium text-destructive sm:col-span-4">Row {r.row}: {r.problem}</p>
                  {(["media", "rate", "from"] as const).map((k) => (
                    <label key={k} className="grid gap-1 text-sm">
                      {{ media: "Line item", rate: "New cost", from: "Valid from (dd-mm-yyyy)" }[k]}
                      <Input value={v[k]} onChange={(e) => set(r.row, k, e.target.value)} />
                    </label>
                  ))}
                  <Button variant="outline" onClick={() => onCheck({ ...check, wrong: check.wrong.filter((x) => x.row !== r.row) })} aria-label={`Remove row ${r.row}`}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <Panel
        title={`${plural(check.good.length, "row")} ready`}
        actions={
          <div className="flex gap-2" data-actions="">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button disabled={!!check.wrong.length || !check.good.length || save.isPending} onClick={() => save.mutate()} title={check.wrong.length ? "Correct the rows in the red Fix this block first." : undefined}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Save {plural(check.good.length, "cost")}
            </Button>
          </div>
        }
      >
        <ul className="grid max-h-72 gap-x-6 overflow-y-auto text-[15px] sm:grid-cols-2">
          {check.good.map((g) => (
            <li key={g.row} className="flex justify-between gap-3 border-b py-1.5">
              <span className="min-w-0 truncate" title={g.media}>{g.media}</span>
              <span className="shrink-0 tabular-nums"><b>₹{num(g.rate)}</b> per {unit(g.per_piece)}, from {day(g.from)}</span>
            </li>
          ))}
        </ul>
      </Panel>
    </>
  );
}

function MonthlyCosts() {
  const refresh = useRefresh();
  const { data, error, refetch } = useQuery({ queryKey: ["overheads"], queryFn: fetchOverheads, gcTime: 0 });
  const [picked, setPicked] = useState<string | null>(null);
  const [editing, setEditing] = useState<Overhead | "new" | null>(null);
  const remove = useMutation({ mutationFn: removeOverhead, onSuccess: refresh, onError: failed });
  const copy = useMutation({
    mutationFn: copyOverheads,
    onSuccess: async (r) => {
      await refresh();
      toast.success(`${plural(r.copied, "cost")} copied`);
    },
    onError: failed,
  });
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!data) return <LoadingState label="Loading the monthly costs…" />;
  const now = today().slice(0, 7);
  const month: OverheadMonth = data.months.find((m) => m.month === (picked ?? now)) ?? data.months[data.months.length - 1]!;
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <Panel title="Months of the year" description="Pick one to type its costs.">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-2" role="group" aria-label="Months">
          {data.months.map((m) => (
            <button
              key={m.month}
              type="button"
              aria-pressed={m.month === month.month}
              onClick={() => setPicked(m.month)}
              className="rounded-lg border p-2.5 text-left hover:border-[#1d6ff2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-[#1d6ff2] aria-pressed:bg-[#1d6ff2]/15"
            >
              <span className="block text-sm">{monthName(m.month)}</span>
              <span className="block font-bold tabular-nums">{rs(m.total)}</span>
            </button>
          ))}
        </div>
      </Panel>
      <Panel
        title={monthName(month.month)}
        description="Salaries, rent, electricity and anything else paid each month."
        className="content-start [&_h3]:text-base"
        actions={
          <div className="flex flex-wrap gap-2" data-actions="">
            <Button variant="outline" onClick={() => copy.mutate(month.month)} disabled={copy.isPending}><Copy className="mr-2 h-4 w-4" /> Copy the month before</Button>
            <Button onClick={() => setEditing("new")}><Plus className="mr-2 h-4 w-4" /> Add a cost</Button>
          </div>
        }
      >
        {month.salary_paid > 0 && (
          <p className="mb-3 rounded-lg border-l-4 border-[#ff7a00] bg-[#ff7a00]/10 px-3 py-2 text-sm">
            {rs(month.salary_paid)} of salary was paid through payment requests this month and is counted already. Type only the salaries paid in other ways.
          </p>
        )}
        {month.rows.length === 0 && <p className="py-8 text-center text-muted-foreground">Nothing typed for this month.</p>}
        <ul className="divide-y text-[15px]">
          {month.rows.map((r) => (
            <li key={r.id} className="flex items-center gap-2 py-2">
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{r.label}</p>
                {r.note && <Sub>{r.note}</Sub>}
              </div>
              <Rs v={r.amount} strong />
              <Button size="icon" variant="ghost" onClick={() => setEditing(r)} aria-label={`Change ${r.label}`}><Pencil className="h-4 w-4" /></Button>
              <Button size="icon" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate(r.id)} aria-label={`Remove ${r.label}`}><Trash2 className="h-4 w-4" /></Button>
            </li>
          ))}
        </ul>
        {month.rows.length > 0 && <p className="mt-2 flex justify-between rounded-lg bg-[#ff7a00]/15 px-3 py-2 font-bold"><span>Total</span><span className="tabular-nums">{rs(month.total)}</span></p>}
      </Panel>
      {editing && <OverheadDialog month={month.month} cost={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function OverheadDialog({ month, cost, onClose }: { month: string; cost: Overhead | null; onClose: () => void }) {
  const refresh = useRefresh();
  const [label, setLabel] = useState(cost?.label ?? "");
  const [amount, setAmount] = useState(cost ? String(cost.amount) : "");
  const [note, setNote] = useState(cost?.note ?? "");
  const ready = label.trim().length >= 2 && isRate(amount) && Number(amount) > 0;
  const save = useMutation({
    mutationFn: () => saveOverhead(cost?.id ?? null, { month, label: label.trim(), amount: Number(amount), note: note.trim() || null }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
    onError: failed,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{cost ? "Change the cost" : "Add a cost"}</DialogTitle>
          <DialogDescription>{monthName(month)}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) save.mutate();
          }}
        >
          <div className="grid gap-1.5"><Label htmlFor="oh-label">What is it?</Label><Input id="oh-label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} placeholder="e.g. Rent" autoFocus /></div>
          <div className="grid gap-1.5"><Label htmlFor="oh-amount">Amount (₹)</Label><Input id="oh-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(digits(e.target.value))} /></div>
          <div className="grid gap-1.5"><Label htmlFor="oh-note">Note (optional)</Label><Input id="oh-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!ready || save.isPending}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
