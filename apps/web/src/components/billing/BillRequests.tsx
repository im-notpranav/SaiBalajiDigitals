import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { addDays, format, formatDistanceToNow } from "date-fns";
import { useState, type FormEvent } from "react";
import { BellRing, CalendarClock, FileText, Hourglass, IndianRupee, Loader2, Paperclip, Receipt, Send, X } from "lucide-react";
import { toast } from "sonner";
import {
  cancelBillRequest,
  confirmBill,
  fetchBillRequests,
  openBillFile,
  promiseBill,
  remindCsms,
  returnBill,
  submitBill,
  uploadBillFile,
  type BillRequest,
  type BillRequestView,
} from "@/api/accounts";
import { ClientName } from "@/components/common/ClientName";
import { useTableTools } from "@/components/common/TableTools";
import { AgingBadge, ScrollTable, formatCurrency } from "@/components/dashboard/DashboardBits";
import { KpiCard } from "@/components/kpi/KpiCard";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

/**
 * Bills asked of a CSM (owner, 2026-12-22). The accountant asks, the CSM sends the bill with its
 * file, and the accountant confirms it or sends it back. A row opens the request.
 */

const TH = "px-4 py-2.5 font-medium text-muted-foreground";
const day = (iso: string | null) => (iso ? format(new Date(iso), "dd MMM yyyy") : "–");
const STATUS: Record<BillRequest["status"], { label: string; cls: string }> = {
  REQUESTED: { label: "Waiting for CSM", cls: "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400" },
  RETURNED: { label: "Sent back", cls: "border-destructive/30 bg-destructive/10 text-destructive" },
  SUBMITTED: { label: "To confirm", cls: "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-400" },
  CONFIRMED: { label: "Billed", cls: "border-success/30 bg-success/10 text-success" },
  CANCELLED: { label: "Withdrawn", cls: "border-muted bg-muted text-muted-foreground" },
};

const lastReminded = (r: BillRequest) => (r.reminded_at ? `${formatDistanceToNow(new Date(r.reminded_at), { addSuffix: true })}${r.remind_count > 1 ? `, ${r.remind_count} times` : ""}` : "Not reminded yet");

export const useBillRequests = (view: BillRequestView) =>
  useQuery({ queryKey: ["bill-requests", view], queryFn: () => fetchBillRequests(view) });

/** Reminds CSMs, one note each, and says what was left out and why. */
export function useRemindCsms(onDone?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids?: number[]) => remindCsms(ids),
    onSuccess: (res) => {
      const why = [
        res.skipped_recent ? `${res.skipped_recent} asked or reminded in the last hour` : "",
        res.promised ? `${res.promised} promised for a later date` : "",
        res.no_csm.length ? `No active CSM: ${res.no_csm.join(", ")}` : "",
      ].filter(Boolean).join(". ") || undefined;
      if (!res.reminded) toast.info("No reminder sent", { description: why ?? "No CSM owes a bill." });
      else toast.success(`Reminded ${res.csms} ${res.csms === 1 ? "CSM" : "CSMs"} about ${res.reminded} ${res.reminded === 1 ? "bill" : "bills"}`, { description: why });
      qc.invalidateQueries({ queryKey: ["bill-requests"] });
      onDone?.();
    },
    onError: (err) => toast.error("Could not send the reminder", { description: friendlyError(err) }),
  });
}

/** The CSM's own words on when the bill comes. */
function PromiseNote({ r }: { r: BillRequest }) {
  if (!r.expected_on) return null;
  return (
    <div className={cn("whitespace-nowrap text-[11px]", r.promise_missed ? "font-semibold text-destructive" : "text-blue-700 dark:text-blue-400")}>
      {r.promise_missed ? "Missed " : "Expected "}{day(r.expected_on)}
    </div>
  );
}

/** `csm` narrows the list to one CSM, as opened from the dashboard. */
export function BillRequestTable({ view, as, csm, onClearCsm }: { view: BillRequestView; as: "csm" | "accounts"; csm?: number; onClearCsm?: () => void }) {
  const { user } = useAuth();
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const remind = useRemindCsms(() => setPicked(new Set()));
  const chase = as === "accounts" && view === "open";
  const { data, isLoading, error, refetch } = useBillRequests(view);
  const [openId, setOpenId] = useState<number | null>(null);
  const scoped = csm ? data?.requests.filter((r) => r.csm_id === csm) : data?.requests;
  const t = useTableTools(
    scoped,
    { Client: (r) => r.client_name, CSM: (r) => r.csm_name, Status: (r) => (r.promise_missed ? "Promise missed" : STATUS[r.status].label) },
    { more: (r) => `${r.order_no} ${r.invoice_no ?? ""}`, placeholder: "Search order, client, CSM or bill number" },
  );
  if (isLoading) return <LoadingState label="Loading bill requests…" />;
  if (!data) return <ErrorState title="Couldn't load bill requests" error={error} onRetry={() => refetch()} />;
  const open = data.requests.find((r) => r.id === openId);
  const all = scoped ?? [];
  // Only what is on screen is reminded, so a filter never hides a ticked bill.
  const chosen = t.rows.filter((r) => picked.has(r.id)).map((r) => r.id);
  const toggle = (id: number) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const everyOne = t.rows.length > 0 && chosen.length === t.rows.length;
  const oldest = all.reduce((m, r) => Math.max(m, r.days_waiting), 0);
  const cols = as === "csm" || chase ? 6 : 7;

  return (
    <div className="space-y-3">
      {chase && (
        <div className="grid grid-cols-2 gap-3 pb-3 sm:gap-4 lg:grid-cols-4">
          <KpiCard label="Bills waiting" value={all.length} icon={Receipt} accent="orange" />
          <KpiCard label="Money held up" value={formatCurrency(all.reduce((s, r) => s + r.can_bill_now, 0))} icon={IndianRupee} accent="primary" />
          <KpiCard label="Oldest wait" value={`${oldest} ${oldest === 1 ? "day" : "days"}`} icon={Hourglass} accent="orange" />
          <KpiCard label="Promises missed" value={all.filter((r) => r.promise_missed).length} icon={CalendarClock} accent="primary" />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {t.bar}
        {csm && (
          <Button size="sm" variant="outline" onClick={onClearCsm}>
            Only {all[0]?.csm_name ?? "one CSM"} <X aria-hidden /><span className="sr-only">Show every CSM</span>
          </Button>
        )}
        {chase && (
          <div className="flex items-center gap-2 sm:ml-auto">
            {chosen.length > 0 && (
              <Button size="sm" variant="outline" disabled={remind.isPending} onClick={() => remind.mutate(chosen)}>
                <Send aria-hidden /> Remind about {chosen.length} selected
              </Button>
            )}
            <Button size="sm" disabled={remind.isPending || !data.requests.length} onClick={() => remind.mutate(undefined)}>
              {remind.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <BellRing aria-hidden />} Remind all CSMs
            </Button>
          </div>
        )}
      </div>
      <div className="overflow-hidden rounded-xl border">
        <ScrollTable label="Bill requests">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-orange-500/5">
                {chase && (
                  <th scope="col" className={cn(TH, "w-10")}>
                    <Checkbox checked={everyOne} onCheckedChange={() => setPicked(everyOne ? new Set() : new Set(t.rows.map((r) => r.id)))} disabled={!t.rows.length} aria-label="Pick every bill shown" />
                  </th>
                )}
                <th scope="col" className={cn(TH, "text-left")}>{chase ? <>Order / CSM {t.filter("CSM")}</> : "Order"}</th>
                <th scope="col" className={cn(TH, "text-left")}>Client {t.filter("Client")}</th>
                {as === "accounts" && !chase && <th scope="col" className={cn(TH, "text-left")}>CSM {t.filter("CSM")}</th>}
                {!chase && <th scope="col" className={cn(TH, "text-left")}>Bill</th>}
                <th scope="col" className={cn(TH, "text-right")}>Amount</th>
                <th scope="col" className={cn(TH, "text-right")}>Waiting {chase && t.filter("Status")}</th>
                {!chase && <th scope="col" className={cn(TH, "text-right")}>Status {t.filter("Status")}</th>}
                {chase && <th scope="col" className={cn(TH, "text-right")}>Reminder</th>}
              </tr>
            </thead>
            <tbody>
              {t.rows.length === 0 && (
                <tr>
                  <td colSpan={cols} className="p-8 text-center text-sm text-muted-foreground">
                    {t.narrowed ? "Nothing matches." : view === "open" ? "No bill is being waited for." : view === "submitted" ? "No bill is waiting to be confirmed." : "Nothing here yet."}
                  </td>
                </tr>
              )}
              {t.rows.map((r) => (
                <tr key={r.id} data-focus={r.order_id} {...rowOpen(() => setOpenId(r.id))} className={`${ROW_CLASS} border-b transition-colors last:border-0 hover:bg-orange-500/5`}>
                  {chase && (
                    <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                      <Checkbox checked={picked.has(r.id)} onCheckedChange={() => toggle(r.id)} aria-label={`Pick ${r.order_no} to remind its CSM`} />
                    </td>
                  )}
                  <td className="whitespace-nowrap px-4 py-2.5">
                    <button type="button" className="font-mono text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      {r.order_no}
                    </button>
                    <div className="text-[11px] text-muted-foreground">
                      {chase && <><span className="font-medium text-foreground">{r.csm_name}</span> · </>}Asked {day(r.created_at)}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-xs"><ClientName name={r.client_name} />
                    {as === "csm" && r.csm_id !== user?.id && <div className="text-[11px] text-muted-foreground">For {r.csm_name}</div>}
                  </td>
                  {as === "accounts" && !chase && <td className="px-4 py-2.5 text-xs">{r.csm_name}</td>}
                  {!chase && <td className="px-4 py-2.5 text-xs">{r.invoice_no ?? "–"}</td>}
                  <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs font-semibold tabular-nums">{formatCurrency(r.bill_amount ?? r.can_bill_now)}</td>
                  <td className="px-4 py-2.5 text-right">
                    <AgingBadge days={r.days_waiting} />
                    {chase && r.status === "RETURNED" && <div className="mt-0.5 text-[11px] font-medium text-destructive">Sent back</div>}
                    {chase && <PromiseNote r={r} />}
                  </td>
                  {!chase && (
                    <td className="px-4 py-2.5 text-right">
                      <span className={cn("whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium", STATUS[r.status].cls)}>{STATUS[r.status].label}</span>
                      {view === "open" && <PromiseNote r={r} />}
                    </td>
                  )}
                  {chase && (
                    <td className="whitespace-nowrap px-4 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                      <Button size="sm" variant="outline" disabled={remind.isPending} onClick={() => remind.mutate([r.id])} aria-label={`Remind ${r.csm_name} about ${r.order_no}`}>Remind</Button>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">{lastReminded(r)}</div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </div>
      {open && <RequestDialog key={open.id} request={open} as={as} onClose={() => setOpenId(null)} />}
    </div>
  );
}

function RequestDialog({ request: r, as, onClose }: { request: BillRequest; as: "csm" | "accounts"; onClose: () => void }) {
  const qc = useQueryClient();
  const done = (message: string) => {
    toast.success(message);
    for (const key of ["bill-requests", "billing-to-bill", "billing-bills", "accountant-dashboard", "orders", "order", "order-payments"]) qc.invalidateQueries({ queryKey: [key] });
    onClose();
  };
  const failed = (err: unknown) => toast.error("Not saved", { description: friendlyError(err) });
  const mayFill = as === "csm" && (r.status === "REQUESTED" || r.status === "RETURNED");

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Bill for {r.order_no}</DialogTitle>
          <DialogDescription>
            <ClientName name={r.client_name} /> · {formatCurrency(r.can_bill_now)} can be billed now, of {formatCurrency(r.order_value)}
          </DialogDescription>
        </DialogHeader>
        {r.asked_note && <p className="rounded-lg bg-muted/50 px-3 py-2 text-sm">{r.asked_by}: {r.asked_note}</p>}
        {r.return_reason && r.status === "RETURNED" && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">Sent back: {r.return_reason}</p>}
        {r.expected_on && (r.status === "REQUESTED" || r.status === "RETURNED") && (
          <p className={cn("rounded-lg px-3 py-2 text-sm", r.promise_missed ? "bg-destructive/10 text-destructive" : "bg-blue-500/10 text-blue-700 dark:text-blue-400")}>
            {r.promise_missed ? "Was expected" : "Expected"} {day(r.expected_on)}: {r.delay_reason}
          </p>
        )}
        {mayFill ? (
          <>
            <SendForm r={r} onDone={() => done("Bill sent to Accounts")} onError={failed} />
            <PromiseForm r={r} onDone={() => done("Accounts has been told")} onError={failed} />
          </>
        ) : <Decide r={r} as={as} done={done} failed={failed} />}
      </DialogContent>
    </Dialog>
  );
}

function SendForm({ r, onDone, onError }: { r: BillRequest; onDone: () => void; onError: (e: unknown) => void }) {
  const today = format(new Date(), "yyyy-MM-dd");
  const [no, setNo] = useState(r.invoice_no ?? "");
  const [amount, setAmount] = useState(String(r.bill_amount ?? r.can_bill_now));
  const [on, setOn] = useState(r.billing_date ? format(new Date(r.billing_date), "yyyy-MM-dd") : today);
  const [stores, setStores] = useState<number[]>(r.store_ids);
  const [file, setFile] = useState<File | null>(null);
  const free = r.stores.filter((s) => s.installed_at && s.invoice_id == null);
  const send = useMutation({
    mutationFn: async () => {
      if (file) await uploadBillFile(r.id, file);
      await submitBill(r.id, { invoice_no: no.trim(), bill_amount: Number(amount), billing_date: on, store_ids: stores });
    },
    onSuccess: onDone,
    onError,
  });
  const over = Number(amount) > r.can_bill_now + 0.005;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!over && (file || r.file_name)) send.mutate();
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="space-y-1 text-xs font-medium">Bill number<Input value={no} onChange={(e) => setNo(e.target.value)} maxLength={50} required autoFocus /></label>
        <label className="space-y-1 text-xs font-medium">Amount (₹)<Input type="number" step="0.01" min="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required aria-invalid={over} /></label>
        <label className="space-y-1 text-xs font-medium">Bill date<Input type="date" max={today} value={on} onChange={(e) => setOn(e.target.value)} required /></label>
      </div>
      {over && <p className="text-xs text-destructive">Only {formatCurrency(r.can_bill_now)} can be billed now.</p>}
      {free.length > 0 && (
        <fieldset className="space-y-1">
          <legend className="mb-1 text-xs font-medium">Stores on this bill (optional)</legend>
          <div className="max-h-40 space-y-0.5 overflow-y-auto rounded-lg border p-1.5">
            {free.map((s) => (
              <label key={s.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted">
                <Checkbox checked={stores.includes(s.id)} onCheckedChange={() => setStores((c) => (c.includes(s.id) ? c.filter((x) => x !== s.id) : [...c, s.id]))} />
                <span className="min-w-0 flex-1 truncate">{s.store_name}</span>
                <span className="text-xs text-muted-foreground">{s.location}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed px-3 py-3 text-sm hover:bg-muted/40 focus-within:ring-2 focus-within:ring-ring">
        <Paperclip className="h-4 w-4 text-primary" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{file?.name ?? r.file_name ?? "Attach the bill (PDF or photo, up to 5 MB)"}</span>
        <input type="file" accept="application/pdf,image/*" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </label>
      <DialogFooter>
        <Button type="submit" disabled={send.isPending || over || (!file && !r.file_name)}>
          {send.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : <Send className="mr-2 h-4 w-4" aria-hidden />} Send to Accounts
        </Button>
      </DialogFooter>
    </form>
  );
}

/** For a bill that is not ready: the CSM says when it will come, and why. */
function PromiseForm({ r, onDone, onError }: { r: BillRequest; onDone: () => void; onError: (e: unknown) => void }) {
  const [shown, setShown] = useState(false);
  const [on, setOn] = useState(r.promise_missed ? "" : (r.expected_on ?? ""));
  const [reason, setReason] = useState(r.delay_reason ?? "");
  const save = useMutation({ mutationFn: () => promiseBill(r.id, { expected_on: on, reason: reason.trim() }), onSuccess: onDone, onError });
  if (!shown)
    return (
      <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => setShown(true)}>
        <CalendarClock aria-hidden /> {r.expected_on ? "Change the expected date" : "Bill not ready? Say when it will come"}
      </Button>
    );
  return (
    <form
      className="space-y-3 rounded-lg border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
        <label className="space-y-1 text-xs font-medium">Bill will come on<Input type="date" min={format(new Date(), "yyyy-MM-dd")} max={format(addDays(new Date(), 30), "yyyy-MM-dd")} value={on} onChange={(e) => setOn(e.target.value)} required autoFocus /></label>
        <label className="space-y-1 text-xs font-medium">Why not now?<Input value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={300} placeholder="Client PO pending" required /></label>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">Daily reminders stop until this date.</p>
        <Button type="submit" size="sm" variant="outline" disabled={save.isPending || !on || reason.trim().length < 3}>Tell Accounts</Button>
      </div>
    </form>
  );
}

function Decide({ r, as, done, failed }: { r: BillRequest; as: "csm" | "accounts"; done: (m: string) => void; failed: (e: unknown) => void }) {
  const [reason, setReason] = useState<string | null>(null);
  const confirm = useMutation({ mutationFn: () => confirmBill(r.id), onSuccess: () => done(`Bill ${r.invoice_no} raised`), onError: failed });
  const back = useMutation({ mutationFn: () => returnBill(r.id, reason!.trim()), onSuccess: () => done("Sent back to the CSM"), onError: failed });
  const cancel = useMutation({ mutationFn: () => cancelBillRequest(r.id), onSuccess: () => done("Request withdrawn"), onError: failed });
  const busy = confirm.isPending || back.isPending || cancel.isPending;
  const names = r.stores.filter((s) => r.store_ids.includes(s.id)).map((s) => s.store_name);
  const rows: [string, string][] = [
    ["CSM", r.csm_name],
    ["Asked on", day(r.created_at)],
    ...(as === "accounts" && (r.status === "REQUESTED" || r.status === "RETURNED") ? ([["Reminder", lastReminded(r)]] as [string, string][]) : []),
    ...(r.invoice_no ? ([["Bill number", r.invoice_no], ["Amount", formatCurrency(r.bill_amount ?? 0)], ["Bill date", day(r.billing_date)], ["Stores", names.join(", ") || "None named"]] as [string, string][]) : []),
  ];
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-[7rem_1fr] gap-y-2 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="font-medium">{v}</dd>
          </div>
        ))}
      </dl>
      {r.file_name && (
        <Button variant="outline" size="sm" onClick={() => openBillFile(r.id).catch(failed)}>
          <FileText className="mr-2 h-4 w-4" aria-hidden /> {r.file_name}
        </Button>
      )}
      {as === "accounts" && r.status === "SUBMITTED" && reason !== null && (
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="What needs to change?" aria-label="What needs to change?" autoFocus />
      )}
      {as === "accounts" && (
        <DialogFooter>
          {r.status === "SUBMITTED" ? (
            reason === null ? (
              <>
                <Button variant="outline" disabled={busy} onClick={() => setReason("")}>Send back</Button>
                <Button disabled={busy} onClick={() => confirm.mutate()} autoFocus>Confirm bill</Button>
              </>
            ) : (
              <>
                <Button variant="ghost" disabled={busy} onClick={() => setReason(null)}>Cancel</Button>
                <Button variant="destructive" disabled={busy || reason.trim().length < 3} onClick={() => back.mutate()}>Send back</Button>
              </>
            )
          ) : r.status === "REQUESTED" || r.status === "RETURNED" ? (
            <Button variant="outline" disabled={busy} onClick={() => cancel.mutate()}>Withdraw request</Button>
          ) : null}
        </DialogFooter>
      )}
    </div>
  );
}
