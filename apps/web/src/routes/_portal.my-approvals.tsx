import { BranchTag } from "@/components/orders/BranchTag";
import { useState } from "react";
import { AnswerDialog, answered, SendBackButton, type Answer } from "@/components/approvals/AnswerDialog";
import { useSentBack } from "@/api/sentBack";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format, formatDistanceToNowStrict } from "date-fns";
import { Check, FileText, Inbox, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { ClientName } from "@/components/common/ClientName";
import { ViewTabs } from "@/components/common/ViewTabs";
import { MyRequests } from "@/components/approvals/RequestLog";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { CoverPicker } from "@/components/csm/Leaves";
import { FilterPill } from "@/components/master-library/shared";
import { AnswerNameDialog, ApproveDialog, type NameDecider } from "@/components/master-library/RequestsTab";
import { CardReview, type CardDecider } from "@/components/rates/WaitingCards";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { approvalKeys, decideApproval, fetchApprovalQueue, fetchStoredNames, useMyApprovals, type ApprovalRow, type LeaveData, type PaymentData } from "@/api/approvals";
import { openFile } from "@/api/accounts";
import type { NameRequest } from "@/api/masterLibrary";
import type { LowRateOrder, WaitingCard } from "@/api/rateCards";
import { LowRateReview } from "@/components/rates/LowRates";
import { rowOpen } from "@/hooks/useRowLink";
import { useAuth, seesAsAdmin } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_portal/my-approvals")({
  head: () => ({ meta: [{ title: "Approvals — SBD BMS" }] }),
  validateSearch: (s: Record<string, unknown>): { view?: "requests"; kind?: string; open?: string; return?: number } => ({
    view: s.view === "requests" ? "requests" : undefined,
    // One of their own, sent back to correct.
    return: Number(s.return) > 0 ? Number(s.return) : undefined,
    kind: typeof s.kind === "string" ? s.kind : undefined,
    open: typeof s.open === "string" ? s.open : undefined,
  }),
  component: MyApprovalsPage,
});

const keyOf = (r: ApprovalRow) => `${r.source}/${r.id}`;

const cardDecider: CardDecider = {
  approve: async (id, data) => {
    const r = await decideApproval("rate_card", id, "approve", data);
    return { approved: r.approved ?? 0, left_out: r.left_out ?? 0 };
  },
  reject: (id, note, back) => decideApproval("rate_card", id, back ? "back" : "reject", { note }),
};

/**
 * For every employee (owner, 2026-12-29): the requests they may approve, and those they sent
 * themself. Only the second shows for someone who approves nothing.
 */
function MyApprovalsPage() {
  const { user } = useAuth();
  const navigate = Route.useNavigate();
  const { view, return: returned } = Route.useSearch();
  const { data: sentBack } = useSentBack();
  // The Admin's own approvals are on their own page.
  const { data, isLoading } = useMyApprovals(user?.role);
  const approver = !!data?.kinds.length;
  const mine = !approver || view === "requests" || !!returned;

  return (
    <>
      <PageHeader
        title="Approvals"
        description={mine ? "Everything you asked for, with its answer." : "Requests waiting for you. The person who asked is told your answer."}
        crumbs={[{ label: "Approvals" }]}
      />
      {isLoading ? (
        <LoadingState />
      ) : (
        <>
          {approver && (
            <ViewTabs
              label="Approvals"
              className="mb-3"
              views={[{ key: "approve", label: "To Approve" }, { key: "requests", label: "My Requests" }]}
              value={mine ? "requests" : "approve"}
              counts={{ approve: data?.total, requests: sentBack?.returns.length || undefined }}
              onChange={(v) => navigate({ search: v === "requests" ? { view: v } : {}, replace: true })}
            />
          )}
          {mine ? <MyRequests open={returned} onOpen={(id) => navigate({ search: { view: "requests", return: id }, replace: true })} /> : <ToApprove />}
        </>
      )}
    </>
  );
}

/**
 * Requests this person may approve (owner, 2026-12-27): the Operations Head, and anyone given a
 * kind in Master Library > Permission. A notification opens its own request here.
 */
function ToApprove() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const navigate = Route.useNavigate();
  const { kind, open } = Route.useSearch();
  const { data, isPending, error, refetch } = useQuery({ queryKey: approvalKeys.queue, queryFn: fetchApprovalQueue, refetchInterval: 60_000 });
  const [how, setHow] = useState<"approve" | Answer>("approve");

  const show = (r: ApprovalRow | null, answer: typeof how = "approve") => {
    setHow(answer);
    navigate({ search: { kind, open: r ? keyOf(r) : undefined }, replace: true });
  };
  const done = () => {
    void qc.invalidateQueries({ queryKey: ["approvals"] });
    void qc.invalidateQueries({ queryKey: ["change-requests"] });
    show(null);
  };

  if (isPending) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;

  const count = (k: string) => data.requests.filter((r) => r.kind === k).length;
  const rows = kind ? data.requests.filter((r) => r.kind === kind) : data.requests;
  const current = open ? data.requests.find((r) => keyOf(r) === open) : undefined;
  const deciding = current && !current.mine ? current : undefined;
  const name = deciding?.source === "name" ? (deciding.data as NameRequest) : null;
  const low = deciding?.source === "low_rate" ? (deciding.data as LowRateOrder) : null;
  const card = deciding?.source === "rate_card" ? (deciding.data as WaitingCard) : null;

  const nameDecider: NameDecider = {
    entries: (k) => ({ queryKey: ["approvals", "names", k], queryFn: () => fetchStoredNames(k) }),
    approve: (id, body) => decideApproval("name", id, "approve", body),
    reject: (id, note, back) => decideApproval("name", id, back ? "back" : "reject", { note }),
    rates: data.sees_money,
    onDone: () => void qc.invalidateQueries({ queryKey: ["approvals"] }),
  };

  return (
    <>
      <div className="surface-panel mb-3 flex flex-wrap items-center gap-1.5 p-3">
        <FilterPill active={!kind} onClick={() => navigate({ search: {}, replace: true })} count={data.requests.length}>All</FilterPill>
        {data.kinds.filter((k) => k.key === kind || count(k.key) > 0).map((k) => (
          <FilterPill key={k.key} active={kind === k.key} onClick={() => navigate({ search: { kind: k.key }, replace: true })} count={count(k.key)}>{k.label}</FilterPill>
        ))}
      </div>
      {open && !current && (
        <p role="status" className="mb-3 rounded-md border bg-muted/40 px-3 py-2 text-sm">That request is no longer waiting. Someone has already decided it, or it was withdrawn.</p>
      )}

      {rows.length === 0 ? (
        <EmptyState icon={Inbox} title="Nothing waiting" description="New requests show here, and you get an alert." />
      ) : (
        <div className="grid gap-2">
          {rows.map((r) => {
            const { className: openClass, ...opens } = rowOpen(!r.mine && (() => show(r)));
            return (
              <div key={keyOf(r)} data-row="" {...opens} className={cn("surface-panel flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:p-4", openClass && "hover:border-primary/40 hover:bg-primary/[0.03]", openClass)}>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">{r.label}</Badge>
                    <span className="font-semibold">{r.title}</span><BranchTag of={r.order} />
                    {r.client && r.client !== r.title && <span className="text-sm text-muted-foreground"><ClientName name={r.client} /></span>}
                    {r.amount != null && <span className="font-semibold tabular-nums text-primary">{inr(r.amount)}</span>}
                  </div>
                  {r.summary && <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-sm">{r.summary}</p>}
                  {r.reason && <p className="mt-1 line-clamp-3 text-sm text-muted-foreground">Reason: {r.reason}</p>}
                  <p className="mt-1 text-xs text-muted-foreground" title={format(new Date(r.created_at), "dd MMM yyyy, HH:mm")}>
                    {r.requester?.name ?? "Someone"} · {formatDistanceToNowStrict(new Date(r.created_at), { addSuffix: true })}
                    {r.mine && " · You asked for this, or it is for you. Someone else must decide it."}
                  </p>
                </div>
                {!r.mine && (
                  <div data-actions="" className="flex shrink-0 flex-wrap gap-2">
                    {r.source === "rate_card" || r.source === "low_rate" ? (
                      <Button size="sm" className="flex-1 sm:flex-none" onClick={() => show(r)}>Review rates</Button>
                    ) : (
                      <>
                        <Button variant="outline" size="sm" className="flex-1 sm:flex-none" onClick={() => show(r, "reject")}><X className="mr-1.5 h-4 w-4" aria-hidden /> Reject</Button>
                        <SendBackButton size="sm" className="flex-1 sm:flex-none" onClick={() => show(r, "back")} />
                        <Button size="sm" className="flex-1 sm:flex-none" onClick={() => show(r)}><Check className="mr-1.5 h-4 w-4" aria-hidden /> Approve</Button>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ApproveDialog request={how === "approve" ? name : null} onClose={() => show(null)} onAnswer={(_, answer) => setHow(answer)} decider={nameDecider} />
      {name && how !== "approve" && <AnswerNameDialog request={name} how={how} onClose={() => show(null)} decider={nameDecider} />}
      {card && (
        <Dialog open onOpenChange={(o) => !o && show(null)}>
          <DialogContent className="max-h-[90dvh] max-w-4xl overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Rate card</DialogTitle>
              <DialogDescription>Untick a rate to leave it out, or correct it before approving.</DialogDescription>
            </DialogHeader>
            <CardReview card={card} isAdmin decider={cardDecider} onDone={done} />
          </DialogContent>
        </Dialog>
      )}
      {low && (
        <Dialog open onOpenChange={(o) => !o && show(null)}>
          <DialogContent className="max-h-[90dvh] max-w-4xl overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Rates below the allowed rate</DialogTitle>
              <DialogDescription>Keep a typed rate to approve it, or set another. The amount follows the rate.</DialogDescription>
            </DialogHeader>
            <LowRateReview order={low} decide={(id, body) => decideApproval("low_rate", id, "approve", body)} refuse={(id, note, back) => decideApproval("low_rate", id, back ? "back" : "reject", { note })} onDone={done} />
          </DialogContent>
        </Dialog>
      )}
      {deciding && !name && !card && !low && (
        <DecideBox key={keyOf(deciding)} row={deciding} how={how} setHow={setHow} compare={seesAsAdmin(user?.role)} onClose={() => show(null)} onDone={done} />
      )}
    </>
  );
}

function DecideBox({
  row,
  how,
  setHow,
  compare,
  onClose,
  onDone,
}: {
  row: ApprovalRow;
  how: "approve" | Answer;
  setHow: (v: Answer) => void;
  /** May open the page that compares the request with its order. */
  compare: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [note, setNote] = useState("");
  const [amount, setAmount] = useState(row.amount != null ? String(row.amount) : "");
  // Only a whole-order amount can be approved at another figure.
  const editable = row.source === "adjustment";
  const leave = row.source === "csm_leave" ? (row.data as LeaveData) : null;
  const [cover, setCover] = useState<number | null>(null);
  const pick = !!leave?.needs_cover;
  const files = row.source === "payment" || row.source === "credit_note" ? (row.data as PaymentData).files : [];
  const decide = useMutation({
    mutationFn: (text: string) => decideApproval(row.source, row.id, how, { note: text.trim() || null, ...(how === "approve" && editable ? { amount: Number(amount) } : {}), ...(how === "approve" && pick && cover ? { cover_id: cover } : {}) }),
    onSuccess: () => {
      toast.success(how === "approve" ? `Approved. ${row.requester?.name ?? "The person who asked"} has been told.` : answered(how, row.requester?.name));
      onDone();
    },
    onError: (e) => toast.error(how === "approve" ? "Not approved" : "Not saved", { description: friendlyError(e) }),
  });

  if (how !== "approve")
    return (
      <AnswerDialog key={how} how={how} what={<>{row.label} · {row.title}</>} who={row.requester?.name} busy={decide.isPending} onSend={(text) => decide.mutate(text)} onClose={onClose}>
        {row.summary && <p className="line-clamp-4 whitespace-pre-wrap text-sm">{row.summary}</p>}
        {row.reason && <p className="whitespace-pre-wrap text-sm text-muted-foreground">Reason: {row.reason}</p>}
      </AnswerDialog>
    );

  return (
    <Dialog open onOpenChange={(o) => !o && !decide.isPending && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Approve {row.label} · {row.title}</DialogTitle>
          <DialogDescription className="whitespace-pre-wrap">{row.summary}</DialogDescription>
        </DialogHeader>
        {row.amount != null && !editable && <p className="text-lg font-semibold tabular-nums">{inr(row.amount)}</p>}
        {row.reason && (
          <p className="whitespace-pre-wrap rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm">
            <span className="font-semibold">Reason{row.requester ? ` from ${row.requester.name}` : ""}:</span> {row.reason}
          </p>
        )}
        {files.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {files.map((f) => (
              <Button key={f.id} type="button" size="sm" variant="outline" className="max-w-full" onClick={() => openFile(f.url, f.mime).catch((e) => toast.error("Could not open the file", { description: friendlyError(e) }))}>
                <FileText className="mr-1.5 h-4 w-4 shrink-0" aria-hidden /> <span className="as-typed truncate">{f.name}</span>
              </Button>
            ))}
          </div>
        )}
        {compare && (row.source === "change" || row.source === "adjustment" || row.source === "line_remark") && (
          <Link to="/admin/change-requests/$source/$id" params={{ source: row.source, id: String(row.id) }} className="text-sm font-medium text-primary underline-offset-4 hover:underline">Compare with the order</Link>
        )}
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (editable && !(Number(amount) > 0)) return void toast.error("Enter the amount.");
            if (pick && !cover) return void toast.error("Pick the CSM who covers the work.");
            decide.mutate(note);
          }}
        >
          {editable && (
            <div className="space-y-1.5">
              <Label htmlFor="my-amount">Amount (₹), change it if needed</Label>
              <Input id="my-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} />
              {row.amount != null && Number(amount) !== row.amount && <p className="text-xs text-muted-foreground">Asked for {inr(row.amount)}.</p>}
            </div>
          )}
          {pick && <CoverPicker from={leave!.from} to={leave!.to} userId={leave!.user_id} value={cover} onChange={setCover} />}
          <div className="space-y-1.5">
            <Label htmlFor="my-note">Note (optional)</Label>
            <Textarea id="my-note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" onClick={() => setHow("reject")} disabled={decide.isPending}><X className="mr-1.5 h-4 w-4" aria-hidden /> Reject</Button>
            <SendBackButton onClick={() => setHow("back")} disabled={decide.isPending} />
            <Button type="submit" disabled={decide.isPending}>
              {decide.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Approve
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
