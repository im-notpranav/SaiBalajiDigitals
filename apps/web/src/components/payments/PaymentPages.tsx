import { BranchTag } from "@/components/orders/BranchTag";
import { useAddLink } from "@/hooks/useLinkParam";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { ClientName } from "@/components/common/ClientName";
import { useTableTools } from "@/components/common/TableTools";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CsmTag } from "@/components/orders/CsmTag";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Paperclip, Plus, Search, Wallet } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth-store";
import { LibrarySearch } from "@/components/master-library/LibrarySearch";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState, TableStateRow } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { expenseText,
  OPEN_PAYMENT_STATUSES,
  PAYMENT_STATUS_LABELS,
  fetchPaymentRequests,
  formatRupees,
  formatWhen,
  nextStepFor,
  payeeName,
  roleLabel,
  type PaymentRequest,
  type PaymentStatus,
  type PaymentTimer,
} from "@/api/payments";
import { NewPaymentRequestDialog, PaymentStatusBadge } from "./PaymentBits";
import { MyQrPanel } from "./PayQr";
import { PaymentDashboard } from "./PaymentDashboard";
import { FilterChip } from "@/components/dashboard/DashboardBits";
import { TimerChips, overdueText } from "./PaymentTimers";
import { PaymentRequestSheet } from "./PaymentRequestSheet";
import { useOpenFromUrl } from "@/lib/use-open-from-url";
import { MyBillBlockBanner, useMyBillBlock } from "./BillBlock";

type Crumbs = { label: string; to?: string }[];

/** The list a dashboard number links to: ?status=<status>, ?overdue=1 or ?paid=month. */
function listFromUrl(): { status: string | null; overdue: boolean; paidMonth: boolean } {
  if (typeof window === "undefined") return { status: null, overdue: false, paidMonth: false };
  const search = new URLSearchParams(window.location.search);
  const status = search.get("status");
  return {
    status: status && status in PAYMENT_STATUS_LABELS ? status : null,
    overdue: search.get("overdue") === "1",
    paidMonth: search.get("paid") === "month",
  };
}

/* ------------------------------------------------------------------ requester */

/** A CSM's or field staff member's own requests, newest first, with a button to raise one. */
export function MyPaymentRequests({ crumbs }: { crumbs: Crumbs }) {
  const me = useAuth().user;
  const isCsm = me?.role === "CSM";
  const [show, setShow] = useState<"open" | "all">("open");
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useOpenFromUrl();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["payment-requests", "mine"],
    queryFn: () => fetchPaymentRequests(),
  });
  const all = data?.requests ?? [];
  const rows = show === "open" ? all.filter((r) => OPEN_PAYMENT_STATUSES.includes(r.status)) : all;
  const returned = all.filter((r) => r.status === "INFO_REQUESTED").length;
  const { block, held } = useMyBillBlock();
  useAddLink("payment", !held, () => setCreating(true));

  return (
    <>
      <PageHeader
        title="Payment Requests"
        description="Claim work expenses. Paid to your UPI once approved."
        crumbs={crumbs}
        actions={
          <Button
            className="rounded-xl"
            disabled={held}
            title={held ? "Upload the bills still waiting first" : undefined}
            onClick={() => setCreating(true)}
          >
            <Plus className="mr-2 h-4 w-4" /> New Payment Request
          </Button>
        }
      />

      <MyBillBlockBanner block={block} onOpen={setOpenId} />

      {me && !isCsm && <MyQrPanel name={me.name} className="mb-4 max-w-xl" />}

      {returned > 0 && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {returned === 1 ? "1 request was" : `${returned} requests were`} returned to you. Open it
          to correct and resubmit.
        </div>
      )}

      <div className="mb-3 inline-flex rounded-xl border p-1">
        {(["open", "all"] as const).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setShow(s)}
            className={cn(
              "rounded-lg px-3 py-1 text-sm",
              show === s ? "bg-primary text-primary-foreground" : "text-muted-foreground",
            )}
          >
            {s === "open" ? "Open" : "All"}
          </button>
        ))}
      </div>

      {isLoading ? (
        <LoadingState label="Loading your requests…" />
      ) : error && !data ? (
        <ErrorState title="Couldn't load your requests" error={error} onRetry={() => refetch()} />
      ) : rows.length === 0 ? (
        <div className="surface-panel flex flex-col items-center gap-3 p-8 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <Wallet className="h-6 w-6" />
          </div>
          <div className="text-base font-semibold">
            {show === "open" ? "No open requests" : "No requests yet"}
          </div>
          <p className="max-w-sm text-sm text-muted-foreground">
            Use “New Payment Request” to ask for money spent on an order.
            {isCsm
              ? " You can ask while it is still in production, for yourself or for a paster, helper or driver."
              : " Orders open for requests once production is finished."}
          </p>
        </div>
      ) : (
        <div className="grid gap-3">
          {rows.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setOpenId(r.id)}
              className={cn(
                "surface-panel grid gap-1 p-4 text-left transition-colors hover:bg-muted/40",
                r.status === "INFO_REQUESTED" && "border-warning/50",
                r.overdue && "border-destructive/50",
              )}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className={cn("font-mono font-semibold", overdueText(r.overdue))}>
                    {r.order.order_no}<BranchTag of={r.order} />
                  </span>
                  <CsmTag id={r.order.created_by} name={r.order.creator_name} compact />
                  <PaymentStatusBadge status={r.status} />
                </div>
                <span className="text-lg font-semibold tabular-nums">{formatRupees(r.amount)}</span>
              </div>
              <div className="text-sm">{expenseText(r)}</div>
              <div className="text-xs text-muted-foreground">
                {r.payee && `${r.is_mine ? `For ${r.payee.name}` : `Asked by ${r.requester.name}`} · `}
                <ClientName name={r.order.client_name} /> · {formatWhen(r.created_at)}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground">
                {nextStepFor(r)}
                <TimerChips timers={statusTimers(r)} />
                {r.bill_missing && <BillMissing timer={billTimer(r)} />}
              </div>
            </button>
          ))}
        </div>
      )}

      <NewPaymentRequestDialog
        open={creating}
        onClose={() => setCreating(false)}
      />
      <PaymentRequestSheet
        requestId={openId}
        onClose={() => setOpenId(null)}
      />
    </>
  );
}

/* ------------------------------------------------------------------ reviewers */

const ALL = "__all__";
/** Both statuses a request can have once its money has gone out. */
const PAID_OR_CLOSED = "PAID,CLOSED";

const QUEUE_HINTS: Partial<Record<PaymentStatus, string>> = {
  ADMIN_REVIEW: "Waiting for the Admin",
  CCM_REVIEW: "Waiting for your approval",
  PAYMENT_PENDING: "Approved, to be paid",
  PAID: "Paid, to be closed",
};

/**
 * The Admin's and the Cost Control Manager's view: what waits on them (oldest first) and
 * every request, with each order's value against what has been asked for on it.
 */
export function PaymentReviewQueue({
  title,
  description,
  crumbs,
  guide,
}: {
  title: string;
  description: string;
  crumbs: Crumbs;
  /** Shown under the header: how to read the page. */
  guide?: ReactNode;
}) {
  const [linked] = useState(listFromUrl);
  const [tab, setTab] = useState<"queue" | "all">(linked.status || linked.overdue || linked.paidMonth ? "all" : "queue");
  const [status, setStatus] = useState<string>(linked.status ?? ALL);
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [openId, setOpenId] = useOpenFromUrl();
  const [overdueOnly, setOverdueOnly] = useState(linked.overdue);
  /** Only requests paid out since the start of this month, as the "Paid this month" tile counts them. */
  const [paidMonth, setPaidMonth] = useState(linked.paidMonth);
  const tableRef = useRef<HTMLDivElement>(null);
  const scrollToTable = () => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    tableRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  };
  const showInTable = (next: { status?: string; overdue?: boolean; paidMonth?: boolean }) => {
    setTab("all");
    setStatus(next.status ?? ALL);
    setOverdueOnly(next.overdue ?? false);
    setPaidMonth(next.paidMonth ?? false);
    scrollToTable();
  };
  /** What waits on this person, cleared of any other filter so the count on the tile matches. */
  const showQueue = (next?: string) => {
    setTab("queue");
    setStatus(next ?? ALL);
    setOverdueOnly(false);
    setPaidMonth(false);
    scrollToTable();
  };

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const params = {
    scope: tab === "queue" ? ("queue" as const) : undefined,
    status: status === ALL ? undefined : status,
    q: debouncedQ || undefined,
    overdue: overdueOnly ? ("1" as const) : undefined,
    paid: paidMonth ? ("month" as const) : undefined,
  };
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["payment-requests", "review", params],
    queryFn: () => fetchPaymentRequests(params),
  });
  const rows = data?.requests ?? [];
  const t = useTableTools(data?.requests, {
    Order: (r) => r.order.order_no,
    Date: { date: (r) => r.created_at },
    Person: payeeName,
    For: expenseText,
    Amount: { number: (r) => r.amount, unit: "₹" },
    Bill: (r) => (r.bill_missing ? "Bill missing" : fileCount(r) > 0 ? "Files added" : "No files"),
    Status: (r) => PAYMENT_STATUS_LABELS[r.status],
  });
  const queueStatuses = data?.queue_statuses ?? [];

  return (
    <>
      <PageHeader title={title} description={description} crumbs={crumbs} actions={<LibrarySearch />} />
      {guide}

      <PaymentDashboard
        onOpen={setOpenId}
        onStage={(s) => showInTable({ status: s })}
        onOverdueOnly={() => showInTable({ overdue: true })}
        onWaitingOnYou={() => showQueue()}
        onPaid={() => showInTable({ paidMonth: true })}
      />

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        {queueStatuses.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={tab === "queue" && status === s}
            onClick={() => showQueue(s)}
            className={cn(
              "surface-panel p-4 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              tab === "queue" && status === s && "ring-2 ring-primary/40",
            )}
          >
            <div className="text-xs text-muted-foreground">{PAYMENT_STATUS_LABELS[s]}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{data?.counts[s] ?? 0}</div>
            <div className="text-xs text-muted-foreground">
              {formatRupees(data?.amounts[s] ?? 0)} · {QUEUE_HINTS[s]}
            </div>
          </button>
        ))}
      </div>

      <div
        ref={tableRef}
        className="surface-panel mb-4 grid scroll-mt-4 gap-3 p-3 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:items-center"
      >
        <div className="inline-flex rounded-xl border p-1">
          {(["queue", "all"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => {
                setTab(t);
                setStatus(ALL);
                setPaidMonth(false);
              }}
              className={cn(
                "rounded-lg px-3 py-1 text-sm",
                tab === t ? "bg-primary text-primary-foreground" : "text-muted-foreground",
              )}
            >
              {t === "queue" ? "Waiting on me" : "All requests"}
            </button>
          ))}
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search payment requests"
            placeholder="Request no, order, client, requester or purpose"
            className="pl-9"
          />
        </div>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="sm:w-48" aria-label="Filter by status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>
              {tab === "queue" ? "Everything waiting" : "All statuses"}
            </SelectItem>
            {tab === "all" && <SelectItem value={PAID_OR_CLOSED}>Paid or closed</SelectItem>}
            {(tab === "queue"
              ? queueStatuses
              : (Object.keys(PAYMENT_STATUS_LABELS) as PaymentStatus[])
            ).map((s) => (
              <SelectItem key={s} value={s}>
                {PAYMENT_STATUS_LABELS[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <button
          type="button"
          aria-pressed={overdueOnly}
          onClick={() => setOverdueOnly((o) => !o)}
          className={cn(
            "inline-flex h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border px-3 text-sm",
            overdueOnly
              ? "border-destructive/50 bg-destructive/10 font-semibold text-destructive"
              : "text-muted-foreground hover:bg-muted/40",
          )}
          title={`Only requests waiting more than ${data?.threshold ?? 10} working days`}
        >
          <AlertTriangle className="h-4 w-4" />
          Overdue{data ? ` (${data.overdue_count})` : ""}
        </button>
        {paidMonth && (
          <div className="sm:col-span-4">
            <FilterChip label="Paid this month" onClear={() => setPaidMonth(false)} />
          </div>
        )}
      </div>

      {/* Phones: one card per request, like the requester's own list, instead of a
          six-column table that scrolls sideways. Tapping opens the same sheet. */}
      <div className="md:hidden">
        {isLoading ? (
          <LoadingState label="Loading requests…" />
        ) : error && !data ? (
          <ErrorState title="Couldn't load requests" error={error} onRetry={() => refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Wallet}
            title={
              overdueOnly
                ? "Nothing here is overdue."
                : paidMonth
                  ? "Nothing has been paid out this month."
                  : tab === "queue"
                  ? "Nothing is waiting on you."
                  : "No requests match."
            }
          />
        ) : (
          <div className="grid gap-3">
            {rows.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setOpenId(r.id)}
                className={cn(
                  "surface-panel grid gap-1 p-4 text-left transition-colors hover:bg-muted/40",
                  r.overdue && "border-destructive/50",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className={cn("font-mono font-semibold", overdueText(r.overdue))}>
                      {r.order.order_no}<BranchTag of={r.order} />
                    </span>
                    <CsmTag id={r.order.created_by} name={r.order.creator_name} compact />
                    <PaymentStatusBadge status={r.status} />
                  </div>
                  <span className="text-lg font-semibold tabular-nums">{formatRupees(r.amount)}</span>
                </div>
                <div className="line-clamp-2 text-sm">{expenseText(r)}</div>
                <div className="text-xs text-muted-foreground">
                  {r.payee ? `${payeeName(r)} · asked by ${r.requester.name}` : `${r.requester.name} · ${roleLabel(r.requester.role)}`} · {formatWhen(r.created_at)}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {r.order_money?.over_value && (
                    <span className="flex items-center gap-1 text-destructive">
                      <AlertTriangle className="h-3 w-3" /> Over order value
                    </span>
                  )}
                  <TimerChips timers={statusTimers(r)} />
                  {r.bill_missing ? (
                    <BillMissing timer={billTimer(r)} />
                  ) : (
                    fileCount(r) > 0 && (
                      <span className="flex items-center gap-1">
                        <Paperclip className="h-3 w-3" /> {fileCount(r)}
                      </span>
                    )
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="surface-panel hidden overflow-x-auto md:block">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead className="whitespace-nowrap">Order{t.filter("Order")}{t.filter("Date")}</TableHead>
              <TableHead className="whitespace-nowrap">Pay to{t.filter("Person")}</TableHead>
              <TableHead className="whitespace-nowrap">For{t.filter("For")}</TableHead>
              <TableHead className="whitespace-nowrap text-right">Amount{t.filter("Amount")}</TableHead>
              <TableHead className="whitespace-nowrap">Bill{t.filter("Bill")}</TableHead>
              <TableHead className="whitespace-nowrap">Status{t.filter("Status")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading || (error && !data) ? (
              <TableStateRow
                colSpan={6}
                loading={isLoading}
                loadingLabel="Loading requests…"
                error={error}
                onRetry={() => refetch()}
              />
            ) : t.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="p-8 text-center text-muted-foreground">
                  {overdueOnly
                    ? "Nothing here is overdue."
                    : paidMonth
                      ? "Nothing has been paid out this month."
                      : tab === "queue"
                      ? "Nothing is waiting on you."
                      : "No requests match."}
                </TableCell>
              </TableRow>
            ) : (
              t.rows.map((r) => (
                <TableRow
                  key={r.id}
                  {...rowOpen(() => setOpenId(r.id))}
                  className={cn(
                    ROW_CLASS,
                    r.overdue && "bg-destructive/5 hover:bg-destructive/10",
                  )}
                  aria-label={`Open request on ${r.order.order_no} for ${payeeName(r)}, ${formatRupees(r.amount)}`}
                >
                  <TableCell>
                    <div
                      className={cn(
                        "whitespace-nowrap font-mono font-semibold",
                        overdueText(r.overdue),
                      )}
                    >
                      {r.order.order_no}<BranchTag of={r.order} />
                    </div>
                    <CsmTag id={r.order.created_by} name={r.order.creator_name} compact className="block" />
                    <div
                      className="max-w-[12rem] truncate text-xs text-muted-foreground"
                    >
                      <ClientName name={r.order.client_name} />
                    </div>
                    <div className="whitespace-nowrap text-xs text-muted-foreground">
                      {formatWhen(r.created_at)}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="whitespace-nowrap">{payeeName(r)}</div>
                    <div className="text-xs text-muted-foreground">
                      {r.payee ? `Asked by ${r.requester.name}` : roleLabel(r.requester.role)}
                    </div>
                  </TableCell>
                  <TableCell className="max-w-[16rem]">
                    <div className="line-clamp-2 text-sm">{expenseText(r)}</div>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="whitespace-nowrap font-semibold tabular-nums">
                      {formatRupees(r.amount)}
                    </div>
                    {r.order_money?.over_value && (
                      <div
                        className="flex items-center justify-end gap-1 whitespace-nowrap text-xs text-destructive"
                        title={`Asked ${formatRupees(r.order_money.requested)} on an order worth ${formatRupees(r.order_money.order_value)}`}
                      >
                        <AlertTriangle className="h-3 w-3" /> Over order value
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-sm">
                    <div>{r.bill_details_required ? "Need to submit" : "No need"}</div>
                    {r.bill_missing ? (
                      <BillMissing timer={billTimer(r)} />
                    ) : (
                      fileCount(r) > 0 && (
                        <div className="flex items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
                          <Paperclip className="h-3 w-3" /> {fileCount(r)}
                        </div>
                      )
                    )}
                  </TableCell>
                  <TableCell>
                    <PaymentStatusBadge status={r.status} />
                    <TimerChips timers={statusTimers(r)} className="mt-1" />
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <PaymentRequestSheet
        requestId={openId}
        onClose={() => setOpenId(null)}
      />
    </>
  );
}

const fileCount = (r: PaymentRequest) =>
  r.attachment_counts.BILL + r.attachment_counts.PHOTO + r.attachment_counts.RECEIPT;

/** The timer for the request's current status (the bill has its own, shown as BillMissing). */
const statusTimers = (r: PaymentRequest) => r.timers.filter((t) => t.kind !== "BILL");
const billTimer = (r: PaymentRequest) => r.timers.find((t) => t.kind === "BILL");

/**
 * A bill request with no bill on file: it cannot be closed until one is attached. Shows how
 * long the bill has been awaited, red and bold once that is overdue.
 */
function BillMissing({ timer }: { timer?: PaymentTimer }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium",
        timer?.overdue
          ? "border border-destructive/40 bg-destructive/10 font-bold text-destructive"
          : "bg-warning/15 text-warning-foreground",
      )}
      title={timer ? `Bill awaited for ${timer.days} working days` : undefined}
    >
      <AlertTriangle className="h-3 w-3" /> Bill missing{timer ? ` · ${timer.days}D` : ""}
    </span>
  );
}
