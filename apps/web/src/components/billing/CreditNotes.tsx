import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { CheckCircle2, FileMinus2, Loader2, Pencil, Plus, X } from "lucide-react";
import { toast } from "sonner";
import {
  decideCreditNote,
  fetchCreditNotes,
  fetchOrderCredits,
  issueCreditNote,
  openNoteFile,
  removeNoteFile,
  type CreditBill,
  type CreditNote,
  type CreditStatus,
  type CreditView,
  type OrderCredits,
} from "@/api/creditNotes";
import { opensInTab } from "@/api/accounts";
import { SENT_BACK, AnswerDialog, answered, SendBackButton, type Answer } from "@/components/approvals/AnswerDialog";
import { SentBackNote } from "@/components/approvals/SentBackNote";
import type { Again } from "@/api/sentBack";
import { ClientName } from "@/components/common/ClientName";
import { useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ScrollTable } from "@/components/dashboard/DashboardBits";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { NameText } from "@/components/common/NameText";
import { BranchTag } from "@/components/orders/BranchTag";
import { OfOrder } from "@/components/orders/OfOrder";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { inr } from "@/lib/format";
import { askConfirm } from "@/lib/title-case";
import { cn } from "@/lib/utils";
import { BillNumber } from "./BillNumber";
import { BillPapersDialog, PapersLine } from "./BillPaperMarks";
import { FileBox } from "./BillPapers";
import { CREDIT_KIND, CreditNoteForm, refreshCredits, sendNoteFiles } from "./CreditNoteForm";

/**
 * Credit notes (owner, 2026-12-30): the CSM asks on the order, the Admin approves, and the
 * Accountant issues it with its number and date. The bill's figures move only when it is issued.
 * The Accountant asks for them too; with the number and date given, approval issues it at once
 * (owner, 2027-01-02).
 */

const STATUS: Record<CreditStatus, { label: string; cls: string }> = {
  REQUESTED: { label: "Waiting for the Admin", cls: "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400" },
  APPROVED: { label: "To be issued", cls: "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-400" },
  ISSUED: { label: "Issued", cls: "border-success/30 bg-success/10 text-success" },
  REJECTED: { label: "Rejected", cls: "border-destructive/30 bg-destructive/10 text-destructive" },
  CANCELLED: { label: "Cancelled", cls: "border-muted bg-muted text-muted-foreground" },
};
const day = (iso: string | null) => (iso ? format(new Date(iso), "dd MMM yyyy") : "–");
/** "2 line items", or "Lump sum". */
const forWhat = (n: CreditNote) => (n.lines.length ? `${n.lines.length} line ${n.lines.length === 1 ? "item" : "items"}` : "Lump sum");
export const CreditStatusTag = ({ status, back }: { status: CreditStatus; back?: boolean }) => (
  <span className={cn("whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium", back ? SENT_BACK.cls : STATUS[status].cls)}>{back ? SENT_BACK.label : STATUS[status].label}</span>
);
/* ------------------------------------------------------------------ on the order */

/** The order's bills with their second copy, GRN and credit notes. */
export function OrderCreditNotes({ orderId }: { orderId: number }) {
  const { user } = useAuth();
  const { data } = useQuery({ queryKey: ["order-credits", orderId], queryFn: () => fetchOrderCredits(orderId) });
  const [asking, setAsking] = useState<CreditBill | null>(null);
  const [papers, setPapers] = useState<CreditBill | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  if (!data?.bills.length) return null;
  // Read from the list, so a file just attached shows in the open note.
  const open = data.bills.flatMap((b) => b.notes).find((n) => n.id === openId);
  const marks = user?.role === "ACCOUNTS" || user?.role === "ADMIN";
  return (
    <section className="surface-panel p-3 sm:p-4" aria-labelledby={`credits-${orderId}`}>
      <h2 id={`credits-${orderId}`} className="text-sm font-semibold">Credit notes and bill papers<OfOrder orderNo={data.order_no} client={data.client_name} person={data.cash_name} /></h2>
      <ul className="mt-2 divide-y border-t text-sm">
        {data.bills.map((b) => (
          <li key={b.id} className="py-3">
            <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
              <div className="min-w-0 flex-1 basis-60">
                <p>
                  <span className="font-semibold">Bill <BillNumber orderId={orderId} invoiceId={b.id} no={b.invoice_no} className="font-semibold" /></span> <span className="tabular-nums">{inr(b.payable)}</span>
                  {b.credited > 0 && <span className="text-xs text-muted-foreground"> after {inr(b.credited)} of credit notes</span>}
                </p>
                <PapersLine of={b} />
              </div>
              <div data-actions="" className="flex flex-wrap gap-2">
                {marks && (
                  <Button size="sm" variant="outline" onClick={() => setPapers(b)}>
                    <Pencil aria-hidden /> 2nd copy and GRN
                  </Button>
                )}
                {b.can_ask && (
                  <Button size="sm" variant="outline" onClick={() => setAsking(b)}>
                    <Plus aria-hidden /> Credit note
                  </Button>
                )}
              </div>
            </div>
            {b.notes.length > 0 && (
              <ul className="mt-2 grid gap-1.5">
                {b.notes.map((n) => (
                  <li key={n.id} {...rowOpen(() => setOpenId(n.id))} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 hover:bg-blue-500/5", ROW_CLASS)}>
                    <FileMinus2 className="h-4 w-4 shrink-0 text-orange-600 dark:text-orange-400" aria-hidden />
                    <span className="font-semibold tabular-nums">{inr(n.total)}</span>
                    <span className="min-w-0 flex-1 basis-40 text-xs text-muted-foreground">
                      {n.issued_at ? `${n.note_no}, ${day(n.issued_on)}. ` : ""}{forWhat(n)}. {CREDIT_KIND[n.kind].label}. <span className="as-typed">{n.reason}</span>
                    </span>
                    <CreditStatusTag status={n.status} back={n.sent_back} />
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {asking && <AskDialog key={asking.id} credits={data} billId={asking.id} onClose={() => setAsking(null)} />}
      {papers && <BillPapersDialog key={papers.id} ids={[papers.id]} title={`Bill ${papers.invoice_no}`} now={papers} onClose={() => setPapers(null)} />}
      {open && <CreditNoteDialog key={`${open.id}-${open.status}`} note={open} onClose={() => setOpenId(null)} />}
    </section>
  );
}

/** One sent back: the same form on the same bill, with what was asked for. */
export function CreditNoteAgain({ back, onClose }: { back: Again<"credit_note">; onClose: () => void }) {
  const { data, error, refetch } = useQuery({ queryKey: ["order-credits", back.ask.order_id], queryFn: () => fetchOrderCredits(back.ask.order_id) });
  if (data?.bills.some((b) => b.id === back.ask.invoice_id)) return <AskDialog credits={data} billId={back.ask.invoice_id} back={back} onClose={onClose} />;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Credit note on bill {back.ask.invoice_no}</DialogTitle>
          <DialogDescription>{back.title}</DialogDescription>
        </DialogHeader>
        {error ? <ErrorState error={error} onRetry={() => refetch()} /> : data ? <p className="text-sm">This bill is no longer on the order. Choose No Longer Needed.</p> : <LoadingState />}
      </DialogContent>
    </Dialog>
  );
}

/** The form in a dialog, as opened from the order and from a request sent back. */
function AskDialog({ credits, billId, back, onClose }: { credits: OrderCredits; billId: number; back?: Again<"credit_note">; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Credit note on bill <span className="as-typed">{credits.bills.find((b) => b.id === billId)?.invoice_no}</span></DialogTitle>
          <DialogDescription>{credits.order_no} · <ClientName name={credits.client_name} person={credits.cash_name} /></DialogDescription>
        </DialogHeader>
        <CreditNoteForm credits={credits} billId={billId} back={back} onDone={onClose} onCancel={onClose} />
      </DialogContent>
    </Dialog>
  );
}

/** The files of a credit note: open, attach while it stands, and take off until it is issued. */
function NoteFiles({ note: n }: { note: CreditNote }) {
  const qc = useQueryClient();
  const add = useMutation({
    mutationFn: (files: File[]) => sendNoteFiles(n.id, files),
    onSuccess: (failed, files) => {
      if (failed.length) toast.error("Not attached", { description: failed.join(" ") });
      if (failed.length < files.length) toast.success("Files attached");
    },
    onSettled: () => refreshCredits(qc),
  });
  const remove = useMutation({
    mutationFn: (id: number) => removeNoteFile(n.id, id),
    onError: (e) => toast.error("Not removed", { description: friendlyError(e) }),
    onSettled: () => refreshCredits(qc),
  });
  if (!n.files.length && !n.can_attach) return null;
  return (
    <FileBox
      label="Files"
      busy={add.isPending || remove.isPending}
      files={n.files.map((f) => ({
        key: f.id,
        name: f.file_name,
        size: f.size_bytes,
        download: !opensInTab(f.mime),
        onOpen: () => openNoteFile(n.id, f).catch((e) => toast.error("Couldn't open the file", { description: friendlyError(e) })),
        onRemove: f.can_remove ? () => askConfirm(`Remove ${f.file_name}?`) && remove.mutate(f.id) : undefined,
      }))}
      onAdd={n.can_attach ? (files) => add.mutate(files) : undefined}
    />
  );
}

/** One credit note with what this person may do on it: approve, issue, reject or cancel. */
export function CreditNoteDialog({ note: n, onClose }: { note: CreditNote; onClose: () => void }) {
  const qc = useQueryClient();
  const today = format(new Date(), "yyyy-MM-dd");
  const [saying, setSaying] = useState<Answer | "cancel" | null>(null);
  const [reason, setReason] = useState("");
  const [no, setNo] = useState(n.note_no ?? "");
  const [on, setOn] = useState(today);
  const [tax, setTax] = useState(String(n.tax_amount));
  const act = useMutation({
    mutationFn: ({ how, text }: { how: "approve" | Answer | "cancel" | "issue"; text?: string }) =>
      how === "issue" ? issueCreditNote(n.id, { note_no: no.trim(), issued_on: on, tax_amount: Number(tax || 0) }) : decideCreditNote(n.id, how, text),
    onSuccess: (_, { how }) => {
      toast.success(how === "reject" || how === "back" ? answered(how, n.asked_by?.name) : { approve: n.note_no ? `Approved. Credit note ${n.note_no} is issued.` : "Approved. Accounts has been told to issue it.", cancel: "Credit note cancelled", issue: `Credit note ${no.trim()} issued` }[how]);
      refreshCredits(qc);
      onClose();
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  const busy = act.isPending;
  // Whoever asked may take it back without a reason; the Admin gives one.
  const needsReason = n.status !== "REQUESTED";
  const settledBy = n.status === "APPROVED" || n.status === "ISSUED" ? "Approved by" : n.sent_back ? "Sent back by" : n.status === "CANCELLED" ? "Cancelled by" : "Rejected by";
  const facts: [string, ReactNode][] = [
    ["Order", n.order.order_no],
    ["CSM", n.order.csm_name],
    ["Bill", <><BillNumber orderId={n.order.id} invoiceId={n.bill.id} no={n.bill.invoice_no} />, {day(n.bill.billing_date)}</>],
    ["Bill amount", `${inr(n.bill.total)}, ${inr(n.bill.received)} received`],
    ["Credit before tax", `${inr(n.amount)}, ${forWhat(n).toLowerCase()}`],
    ["Tax", inr(n.tax_amount)],
    ["The work", CREDIT_KIND[n.kind].about],
    ["Asked by", n.asked_by ? `${n.asked_by.name}, ${day(n.created_at)}` : null],
    [settledBy, n.decided_by ? `${n.decided_by.name}, ${day(n.decided_at)}` : null],
    ["Number given", n.note_no && !n.issued_at ? <><span className="as-typed">{n.note_no}</span>, {day(n.issued_on)}</> : null],
    ["Issued", n.issued_at ? `${n.note_no}, ${day(n.issued_on)}${n.issued_by ? ` by ${n.issued_by.name}` : ""}` : null],
  ];
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">Credit note of {inr(n.total)} <CreditStatusTag status={n.status} back={n.sent_back} /></DialogTitle>
          <DialogDescription><ClientName name={n.order.client_name} /></DialogDescription>
        </DialogHeader>
        <p className="as-typed break-words rounded-lg bg-muted/50 px-3 py-2 text-sm">{n.reason}</p>
        <dl className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-y-1 text-sm">
          {facts.filter(([, v]) => v).map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="break-words font-medium">{v}</dd>
            </div>
          ))}
        </dl>
        {n.lines.length > 0 && (
          <section aria-label="Line items">
            <h3 className="mb-1 text-xs font-semibold">Line items</h3>
            <ul className="divide-y rounded-lg border text-sm">
              {n.lines.map((l) => (
                <li key={l.id} className="flex justify-between gap-3 px-3 py-2">
                  <span className="min-w-0 break-words">
                    <NameText>{l.media}</NameText>
                    {l.store && <span className="block text-xs text-muted-foreground"><NameText>{l.store}</NameText>{l.s_no != null && `, line ${l.s_no}`}</span>}
                  </span>
                  <span className="shrink-0 font-medium tabular-nums">{inr(l.amount)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <NoteFiles note={n} />
        {n.can_decide && n.note_no && <p className="rounded-lg bg-blue-500/10 px-3 py-2 text-sm text-blue-800 dark:text-blue-300">Accounts gave its number and date, so approving issues it at once.</p>}
        {n.decision_note && <p className="as-typed break-words text-sm text-muted-foreground">{n.decision_note}</p>}
        {saying === "cancel" ? (
          <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (!busy && (!needsReason || reason.trim().length >= 3)) act.mutate({ how: "cancel", text: reason.trim() }); }}>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder={needsReason ? "Write the reason" : "Reason (optional)"} aria-label="Reason" autoFocus />
            {n.status === "ISSUED" && <p className="text-xs text-muted-foreground">The bill goes back to its full amount. This is refused when the work is already on another bill.</p>}
            <DialogFooter className="gap-2 sm:space-x-0">
              <Button type="button" variant="ghost" disabled={busy} onClick={() => setSaying(null)}>Back</Button>
              <Button type="submit" variant="destructive" disabled={busy || (needsReason && reason.trim().length < 3)}>Cancel credit note</Button>
            </DialogFooter>
          </form>
        ) : n.can_issue ? (
          <form className="grid gap-3 rounded-xl border p-3" onSubmit={(e) => { e.preventDefault(); if (no.trim() && on && !busy) act.mutate({ how: "issue" }); }}>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="grid gap-1 text-xs font-medium">Credit note number<Input value={no} maxLength={50} onChange={(e) => setNo(e.target.value)} required autoFocus /></label>
              <label className="grid gap-1 text-xs font-medium">Date<Input type="date" max={today} value={on} onChange={(e) => setOn(e.target.value)} required /></label>
              <label className="grid gap-1 text-xs font-medium">Tax (₹)<Input type="number" inputMode="decimal" min="0" step="0.01" value={tax} onChange={(e) => setTax(e.target.value)} /></label>
            </div>
            <DialogFooter data-actions="" className="gap-2 sm:space-x-0">
              <Button type="button" variant="outline" disabled={busy} onClick={() => setSaying("reject")}><X aria-hidden /> Reject</Button>
              <SendBackButton disabled={busy} onClick={() => setSaying("back")} />
              <Button type="submit" disabled={busy || !no.trim() || !on}>{busy ? <Loader2 className="animate-spin" aria-hidden /> : <CheckCircle2 aria-hidden />} Issue {inr(n.amount + Number(tax || 0))}</Button>
            </DialogFooter>
          </form>
        ) : (
          <DialogFooter data-actions="" className="gap-2 sm:space-x-0">
            {n.can_cancel && <Button variant="outline" disabled={busy} onClick={() => setSaying("cancel")}>Cancel credit note</Button>}
            {n.can_decide && <Button variant="outline" disabled={busy} onClick={() => setSaying("reject")}><X aria-hidden /> Reject</Button>}
            {n.can_decide && <SendBackButton disabled={busy} onClick={() => setSaying("back")} />}
            {n.can_decide && <Button disabled={busy} onClick={() => act.mutate({ how: "approve" })}>{busy ? <Loader2 className="animate-spin" aria-hidden /> : <CheckCircle2 aria-hidden />} {n.note_no ? "Approve and Issue" : "Approve"}</Button>}
          </DialogFooter>
        )}
        {(saying === "reject" || saying === "back") && <AnswerDialog how={saying} what="this credit note" who={n.asked_by?.name} busy={busy} onSend={(text) => act.mutate({ how: saying, text })} onClose={() => setSaying(null)} />}
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ the lists */

const TH = "whitespace-nowrap px-4 py-2.5 font-medium text-muted-foreground";
const VIEWS: Record<CreditView, { label: string; empty: string }> = {
  waiting: { label: "Waiting For The Admin", empty: "No credit note waits for the Admin." },
  issue: { label: "To Issue", empty: "No credit note is waiting to be issued." },
  done: { label: "Done", empty: "No credit note yet." },
};

/** Credit notes by where they stand. The Accountant opens on those to issue, the Admin on those to approve. */
export function CreditNotesTable({ views = ["issue", "waiting", "done"] }: { views?: CreditView[] }) {
  const [view, setView] = useState<CreditView>(views[0]!);
  const [openId, setOpenId] = useState<number | null>(null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["credit-notes", view], queryFn: () => fetchCreditNotes(view), refetchInterval: 60_000 });
  const t = useTableTools(
    data?.notes,
    {
      Order: (r) => r.order.order_no,
      CSM: (r) => r.order.csm_name,
      Client: (r) => r.order.client_name,
      Bill: (r) => r.bill.invoice_no,
      For: (r) => CREDIT_KIND[r.kind].label,
      Amount: { number: (r) => r.total, unit: "₹" },
      Asked: { date: (r) => r.created_at },
      "Credit note": (r) => (r.issued_at && r.note_no) || "Not issued",
      Status: (r) => (r.sent_back ? SENT_BACK : STATUS[r.status]).label,
    },
    { more: (r) => `${r.reason} ${r.lines.map((l) => l.media).join(" ")}`, placeholder: "Search order, client, bill or credit note" },
  );
  const open = data?.notes.find((n) => n.id === openId);
  const deciding = (n: CreditNote) => n.can_decide || n.can_issue;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <ViewTabs label="Credit notes" views={views.map((key) => ({ key, label: VIEWS[key].label }))} value={view} counts={data && { waiting: data.counts.waiting, issue: data.counts.issue }} onChange={setView} />
        {t.bar}
      </div>
      {isLoading ? (
        <LoadingState label="Loading credit notes…" />
      ) : !data ? (
        <ErrorState title="Couldn't load the credit notes" error={error} onRetry={() => refetch()} />
      ) : (
        <div className="overflow-hidden rounded-xl border">
          <ScrollTable label="Credit notes">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-blue-500/5">
                  <th scope="col" className={cn(TH, "text-left")}>Order{t.filter("Order")} / CSM{t.filter("CSM")}</th>
                  <th scope="col" className={cn(TH, "text-left")}>Client{t.filter("Client")}</th>
                  <th scope="col" className={cn(TH, "text-left")}>Bill{t.filter("Bill")}</th>
                  <th scope="col" className={cn(TH, "text-left")}>For{t.filter("For")}</th>
                  <th scope="col" className={cn(TH, "text-right")}>Amount{t.filter("Amount")}</th>
                  <th scope="col" className={cn(TH, "text-right")}>Asked{t.filter("Asked")}</th>
                  {view === "done" && <th scope="col" className={cn(TH, "text-left")}>Credit note{t.filter("Credit note")}</th>}
                  <th scope="col" className={cn(TH, "text-right")}>{view === "done" ? <>Status{t.filter("Status")}</> : <span className="sr-only">Action</span>}</th>
                </tr>
              </thead>
              <tbody>
                {t.rows.length === 0 && (
                  <tr><td colSpan={8} className="p-8 text-center text-sm text-muted-foreground">{t.narrowed ? "Nothing matches." : VIEWS[view].empty}</td></tr>
                )}
                {t.rows.map((r) => (
                  <tr key={r.id} data-focus={r.id} {...rowOpen(() => setOpenId(r.id))} className={cn(ROW_CLASS, "border-b transition-colors last:border-0 hover:bg-blue-500/5")}>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <span className="font-mono text-xs font-medium">{r.order.order_no}<BranchTag of={r.order} /></span>
                      <div className="text-[11px] text-muted-foreground">{r.order.csm_name}</div>
                    </td>
                    <td className="px-4 py-2.5 text-xs"><ClientName name={r.order.client_name} /></td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-xs"><BillNumber orderId={r.order.id} invoiceId={r.bill.id} no={r.bill.invoice_no} /><span className="block text-muted-foreground">{day(r.bill.billing_date)}</span></td>
                    <td className="px-4 py-2.5 text-xs">{CREDIT_KIND[r.kind].label}<span className="block text-muted-foreground">{forWhat(r)}{r.files.length > 0 && `, ${r.files.length} ${r.files.length === 1 ? "file" : "files"}`}</span><span className="as-typed block max-w-64 truncate text-muted-foreground" title={r.reason}>{r.reason}</span></td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right font-semibold tabular-nums">{inr(r.total)}<span className="block text-[11px] font-normal text-muted-foreground">{inr(r.amount)} before tax</span></td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs">{day(r.created_at)}</td>
                    {view === "done" && <td className="whitespace-nowrap px-4 py-2.5 text-xs">{r.issued_at ? <>{r.note_no}<span className="block text-muted-foreground">{day(r.issued_on)}</span></> : "–"}</td>}
                    <td className="px-4 py-2.5 text-right">
                      {view === "done" ? <CreditStatusTag status={r.status} back={r.sent_back} /> : <Button size="sm" variant={deciding(r) ? "default" : "outline"} onClick={() => setOpenId(r.id)}>{r.can_issue ? "Issue" : r.can_decide ? "Check" : "Open"}</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
        </div>
      )}
      {open && <CreditNoteDialog key={`${open.id}-${open.status}`} note={open} onClose={() => setOpenId(null)} />}
    </div>
  );
}
