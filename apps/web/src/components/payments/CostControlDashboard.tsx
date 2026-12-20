import { ClientName } from "@/components/common/ClientName";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Banknote, Inbox, Receipt, Search, Wallet } from "lucide-react";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { KpiCard } from "@/components/kpi/KpiCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AgingBadge,
  AgingLegend,
  AttentionList,
  DashboardGuide,
  ScrollTable,
  SectionHeading,
  formatCurrency,
  scrollToSection,
  type AgingThresholds,
  type AttentionItem,
} from "@/components/dashboard/DashboardBits";
import {
  PAYMENT_STATUS_LABELS,
  fetchPaymentDashboard,
  fetchPaymentRequests,
  formatRupees,
  nextStepFor,
  roleLabel,
  type OverdueItem,
  type PaymentRequest,
  type TimerKind,
} from "@/api/payments";
import { PaymentRequestSheet } from "./PaymentRequestSheet";
import { overdueText, workingDays } from "./PaymentTimers";

/**
 * The Cost Control Manager's home (role review D6, 2026-12-11), in the same style as the other
 * dashboards: four money cards, what is overdue, and one table of what to do next. Each card
 * and each overdue line narrows that table instead of opening another page.
 */

type ListParams = NonNullable<Parameters<typeof fetchPaymentRequests>[0]>;

/** The lists the one table can show. The first is what waits on the Cost Control Manager. */
type ListKey =
  | "mine"
  | "CCM_REVIEW"
  | "PAYMENT_PENDING"
  | "PAID"
  | "paid_month"
  | "overdue_mine"
  | "overdue"
  | "bills"
  | "INFO_REQUESTED"
  | "ADMIN_REVIEW"
  | "CLOSED"
  | "ended"
  | "all";

interface ListDef {
  /** In the "Show" picker. */
  label: string;
  /** Above the table. */
  heading: string;
  description: string;
  empty: string;
  params: ListParams;
  /** Narrows what the API returns, for lists it has no filter of its own for. */
  pick?: (r: PaymentRequest) => boolean;
  /** Longest wait first. Finished lists keep the newest first, as the API sends them. */
  oldestFirst?: boolean;
}

const CCM = "COST_CONTROL_MANAGER";

const LISTS: Record<ListKey, ListDef> = {
  mine: {
    label: "Waiting on you",
    heading: "What's next",
    description: "Everything waiting on you, the longest wait first. Click a row to open it.",
    empty: "Nothing is waiting on you.",
    params: { scope: "queue" },
    oldestFirst: true,
  },
  CCM_REVIEW: {
    label: "Waiting for your approval",
    heading: "Waiting for your approval",
    description: "Check each one, then approve it or send it back.",
    empty: "Nothing is waiting for your approval.",
    params: { status: "CCM_REVIEW" },
    oldestFirst: true,
  },
  PAYMENT_PENDING: {
    label: "Approved, to pay",
    heading: "Approved, to pay",
    description: "Approved requests whose money has not gone out yet.",
    empty: "Nothing is waiting to be paid.",
    params: { status: "PAYMENT_PENDING" },
    oldestFirst: true,
  },
  PAID: {
    label: "Paid, to close",
    heading: "Paid, to close",
    description: "Paid requests still open. Close each once its bill is in.",
    empty: "Nothing paid is waiting to be closed.",
    params: { status: "PAID" },
    oldestFirst: true,
  },
  paid_month: {
    label: "Paid this month",
    heading: "Paid this month",
    description: "Requests paid out since the 1st of this month, newest first.",
    empty: "Nothing has been paid out this month.",
    params: { paid: "month" },
  },
  overdue_mine: {
    label: "Overdue on you",
    heading: "Overdue on you",
    description: "Waiting on you past the time limit, the longest wait first.",
    empty: "Nothing waiting on you is overdue.",
    params: { overdue: "1" },
    pick: (r) => r.timers.some((t) => t.overdue && t.owner === CCM),
    oldestFirst: true,
  },
  overdue: {
    label: "Everything overdue",
    heading: "Everything overdue",
    description: "Every request past a time limit, whoever it is waiting on.",
    empty: "Nothing is overdue.",
    params: { overdue: "1" },
    oldestFirst: true,
  },
  bills: {
    label: "Bills missing too long",
    heading: "Bills missing too long",
    description: "A bill was promised and none is attached yet. These can't be closed until one is.",
    empty: "No bill has been missing past the time limit.",
    params: { overdue: "1" },
    pick: (r) => r.timers.some((t) => t.overdue && t.kind === "BILL"),
    oldestFirst: true,
  },
  INFO_REQUESTED: {
    label: "Sent back for details",
    heading: "Sent back for details",
    description: "Returned to the requester. They come back to you once corrected.",
    empty: "Nothing is with a requester for details.",
    params: { status: "INFO_REQUESTED" },
    oldestFirst: true,
  },
  ADMIN_REVIEW: {
    label: "With the Admin",
    heading: "With the Admin",
    description: "Waiting for the Admin's approval before they reach you.",
    empty: "Nothing is waiting for the Admin.",
    params: { status: "ADMIN_REVIEW" },
    oldestFirst: true,
  },
  CLOSED: {
    label: "Closed",
    heading: "Closed",
    description: "Paid and closed, newest first.",
    empty: "No request has been closed yet.",
    params: { status: "CLOSED" },
  },
  ended: {
    label: "Rejected or cancelled",
    heading: "Rejected or cancelled",
    description: "Requests that were turned down or withdrawn, newest first.",
    empty: "No request has been rejected or cancelled.",
    params: { status: "REJECTED,CANCELLED" },
  },
  all: {
    label: "Every request",
    heading: "Every request",
    description: "All payment requests, newest first.",
    empty: "No requests match.",
    params: {},
  },
};

const LIST_ORDER = Object.keys(LISTS) as ListKey[];

/** Links from elsewhere use ?status=<status>, ?overdue=1 or ?paid=month, as the old page did. */
function listFromUrl(): ListKey {
  if (typeof window === "undefined") return "mine";
  const search = new URLSearchParams(window.location.search);
  if (search.get("overdue") === "1") return "overdue";
  if (search.get("paid") === "month") return "paid_month";
  const status = search.get("status");
  if (status && status in PAYMENT_STATUS_LABELS && status in LISTS) return status as ListKey;
  return "mine";
}

/** A request to open straight away, from ?open=<id> (notification and WhatsApp links land here). */
function openFromUrl(): number | null {
  if (typeof window === "undefined") return null;
  const n = Number(new URLSearchParams(window.location.search).get("open"));
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Once that request is closed, drop ?open= so a reload doesn't bring it back. */
function clearOpenFromUrl() {
  if (typeof window === "undefined") return;
  const search = new URLSearchParams(window.location.search);
  if (!search.has("open")) return;
  search.delete("open");
  const rest = search.toString();
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
}

/** The timer for the request's current step; the bill has its own. */
const stepTimer = (r: PaymentRequest) => r.timers.find((t) => t.kind !== "BILL");
const billTimer = (r: PaymentRequest) => r.timers.find((t) => t.kind === "BILL");

function longestWaitFirst(rows: PaymentRequest[]) {
  return [...rows].sort((a, b) => {
    const ta = stepTimer(a);
    const tb = stepTimer(b);
    if (ta && tb) return tb.days - ta.days || ta.since.localeCompare(tb.since);
    if (ta) return -1;
    if (tb) return 1;
    return 0;
  });
}

/** What happens next, said to the Cost Control Manager rather than to the requester. */
function nextStep(r: PaymentRequest): string {
  switch (r.status) {
    case "CCM_REVIEW":
      return "Check it, then approve or send back";
    case "PAYMENT_PENDING":
      return "Pay it to the requester's UPI";
    case "PAID":
      return r.bill_missing ? "Waiting for the bill, then close it" : "Close it";
    case "INFO_REQUESTED":
      return "With the requester for details";
    default:
      return nextStepFor(r);
  }
}

/** Unique requests behind overdue timers of these kinds. */
function countRequests(items: OverdueItem[], kinds: TimerKind[]) {
  return new Set(items.filter((i) => kinds.includes(i.timer.kind)).map((i) => i.id)).size;
}

const SHOWN = 30;
const TABLE_SECTION = "ccm-requests";
const TH = "px-4 py-2.5 font-medium text-muted-foreground";

export function CostControlDashboard() {
  const [list, setList] = useState<ListKey>(listFromUrl);
  const [openId, setOpenId] = useState<number | null>(openFromUrl);
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const dashQuery = useQuery({ queryKey: ["payment-requests", "dashboard"], queryFn: fetchPaymentDashboard });
  const dash = dashQuery.data;

  const def = LISTS[list];
  const params: ListParams = { ...def.params, q: debouncedQ || undefined };
  const listQuery = useQuery({
    queryKey: ["payment-requests", "cost-control", params],
    queryFn: () => fetchPaymentRequests(params),
  });

  const rows = useMemo(() => {
    const all = listQuery.data?.requests ?? [];
    const picked = def.pick ? all.filter(def.pick) : all;
    return def.oldestFirst ? longestWaitFirst(picked) : picked;
  }, [listQuery.data, def]);
  const shown = showAll ? rows : rows.slice(0, SHOWN);

  const threshold = dash?.threshold ?? listQuery.data?.threshold ?? 10;
  // Red once past the overdue limit, amber from half-way there.
  const aging: AgingThresholds = { warn: Math.max(1, Math.floor(threshold / 2)), severe: threshold };

  const show = (key: ListKey) => {
    setList(key);
    setShowAll(false);
    scrollToSection(TABLE_SECTION);
  };

  const attention: AttentionItem[] = [];
  if (dash) {
    const items = dash.overdue.items;
    const onYou = countRequests(items, ["CCM_REVIEW", "PAYMENT", "CLOSE"]);
    const bills = countRequests(items, ["BILL"]);
    const replies = countRequests(items, ["REPLY"]);
    const steps: [TimerKind, string][] = [
      ["CCM_REVIEW", "to approve"],
      ["PAYMENT", "to pay"],
      ["CLOSE", "to close"],
    ];
    const parts = steps
      .map(([kind, what]) => ({ n: countRequests(items, [kind]), what }))
      .filter((p) => p.n > 0)
      .map((p) => `${p.n} ${p.what}`)
      .join(", ");
    if (onYou > 0) {
      attention.push({
        key: "overdue-mine",
        tone: "danger",
        title: `${onYou} ${onYou === 1 ? "request has" : "requests have"} waited on you over ${workingDays(threshold)}`,
        detail: `${parts}. Sundays not counted.`,
        cta: "See which",
        onClick: () => show("overdue_mine"),
      });
    }
    if (bills > 0) {
      attention.push({
        key: "bills",
        tone: "warning",
        title: `${bills} ${bills === 1 ? "bill has" : "bills have"} been missing over ${workingDays(threshold)}`,
        detail: "The requester promised a bill and hasn't attached it. The request can't be closed without it.",
        cta: "See which",
        onClick: () => show("bills"),
      });
    }
    if (replies > 0) {
      attention.push({
        key: "replies",
        tone: "info",
        title: `${replies} ${replies === 1 ? "requester hasn't" : "requesters haven't"} replied in over ${workingDays(threshold)}`,
        detail: "Sent back for details and not corrected yet.",
        cta: "See which",
        onClick: () => show("INFO_REQUESTED"),
      });
    }
  }

  return (
    <>
      <PageHeader
        title="Cost Control Dashboard"
        description="Payment requests to approve, pay and close, and what went out this month."
        crumbs={[{ label: "Dashboard" }]}
      />

      <DashboardGuide>
        <p>
          <strong>The four cards:</strong> the requests at each step that waits on you, and the money paid out this
          month. Click a card to list those requests in the table below.
        </p>
        <p>
          <strong>What&rsquo;s next:</strong> everything waiting on you, the longest wait first. Click a row to open the
          request, then approve, pay or close it there. Use &ldquo;Show&rdquo; or the search box to find any other
          request.
        </p>
        <p>
          <strong>Waiting time</strong> counts working days, Sundays not counted. Past {workingDays(threshold)} a request
          is overdue and shows in red.
        </p>
      </DashboardGuide>

      {dashQuery.isLoading ? (
        <LoadingState className="mb-6" label="Loading dashboard…" />
      ) : !dash ? (
        <ErrorState
          className="mb-6"
          title="Couldn't load the dashboard"
          error={dashQuery.error}
          onRetry={() => dashQuery.refetch()}
        />
      ) : (
        <>
          <AttentionList items={attention} className="mb-6" />

          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <KpiCard
              label="Waiting for your approval"
              value={dash.stages.CCM_REVIEW.count}
              icon={Inbox}
              accent="primary"
              hint={`${formatCurrency(dash.stages.CCM_REVIEW.amount)}${
                dash.stages.CCM_REVIEW.overdue > 0 ? ` · ${dash.stages.CCM_REVIEW.overdue} overdue` : ""
              }`}
              cta="See which"
              onClick={() => show("CCM_REVIEW")}
            />
            <KpiCard
              label="Approved, to pay"
              value={formatCurrency(dash.stages.PAYMENT_PENDING.amount)}
              icon={Wallet}
              accent="warning"
              hint={`${dash.stages.PAYMENT_PENDING.count} ${dash.stages.PAYMENT_PENDING.count === 1 ? "request" : "requests"} to pay`}
              cta="See which"
              onClick={() => show("PAYMENT_PENDING")}
            />
            <KpiCard
              label="Paid, to close"
              value={dash.stages.PAID.count}
              icon={Receipt}
              accent="info"
              hint={`${formatCurrency(dash.stages.PAID.amount)} paid out, not closed yet`}
              cta="See which"
              onClick={() => show("PAID")}
            />
            <KpiCard
              label="Paid this month"
              value={formatCurrency(dash.money.paid_this_month.amount)}
              icon={Banknote}
              accent="success"
              hint={`${dash.money.paid_this_month.count} paid · last month ${formatCurrency(dash.money.paid_last_month.amount)}`}
              cta="See which"
              onClick={() => show("paid_month")}
            />
          </div>
        </>
      )}

      <section id={TABLE_SECTION} className="mt-8 scroll-mt-20" aria-labelledby="ccm-table-heading">
        <SectionHeading id="ccm-table-heading" title={def.heading} description={def.description} />
        <div className="mb-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Search payment requests"
              placeholder="Search by order, client, requester or purpose"
              className="pl-9"
            />
          </div>
          <Select
            value={list}
            onValueChange={(v) => {
              setList(v as ListKey);
              setShowAll(false);
            }}
          >
            <SelectTrigger className="sm:w-60" aria-label="Show">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LIST_ORDER.map((key) => (
                <SelectItem key={key} value={key}>
                  {LISTS[key].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="overflow-hidden rounded-xl border bg-card">
          {listQuery.isLoading ? (
            <LoadingState bare label="Loading requests…" />
          ) : listQuery.error && !listQuery.data ? (
            <ErrorState bare title="Couldn't load requests" error={listQuery.error} onRetry={() => listQuery.refetch()} />
          ) : rows.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted-foreground">
              {debouncedQ ? "No requests match that search." : def.empty}
            </p>
          ) : (
            <>
              <ScrollTable label={def.heading}>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-muted/30">
                      <th scope="col" className={cn(TH, "text-left")}>Order</th>
                      <th scope="col" className={cn(TH, "text-left")}>Requested by</th>
                      <th scope="col" className={cn(TH, "text-right")}>Amount</th>
                      <th scope="col" className={cn(TH, "text-left")}>Next step</th>
                      <th scope="col" className={cn(TH, "text-right")}>Waiting</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((r) => {
                      const step = stepTimer(r);
                      const bill = billTimer(r);
                      return (
                        <tr
                          key={r.id}
                          tabIndex={0}
                          aria-label={`Open request on ${r.order.order_no} from ${r.requester.name}, ${formatRupees(r.amount)}`}
                          onClick={() => setOpenId(r.id)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setOpenId(r.id);
                            }
                          }}
                          className={cn(
                            "cursor-pointer border-b transition-colors last:border-0 hover:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            r.overdue && "bg-destructive/5 hover:bg-destructive/10",
                          )}
                        >
                          <td className="px-4 py-2.5">
                            <div className={cn("whitespace-nowrap font-mono text-xs font-medium", overdueText(r.overdue))}>
                              {r.order.order_no}
                            </div>
                            <div className="max-w-[14rem] truncate text-xs text-muted-foreground" title={r.order.client_name}>
                              <ClientName name={r.order.client_name} />
                            </div>
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="whitespace-nowrap text-xs">{r.requester.name}</div>
                            <div className="text-xs text-muted-foreground">{roleLabel(r.requester.role)}</div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs font-medium tabular-nums">
                            {formatRupees(r.amount)}
                          </td>
                          <td className="px-4 py-2.5 text-xs">
                            <div>{nextStep(r)}</div>
                            {bill && (
                              <div className={cn("whitespace-nowrap", bill.overdue ? overdueText(true) : "text-muted-foreground")}>
                                Bill missing · {workingDays(bill.days)}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            {step ? (
                              <AgingBadge days={step.days} thresholds={aging} />
                            ) : (
                              <span className="text-xs text-muted-foreground">{PAYMENT_STATUS_LABELS[r.status]}</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </ScrollTable>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2">
                <AgingLegend thresholds={aging} />
                {rows.length > SHOWN && (
                  <Button variant="ghost" size="sm" onClick={() => setShowAll((s) => !s)}>
                    {showAll ? `Show the first ${SHOWN}` : `Show all ${rows.length}`}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      </section>

      <PaymentRequestSheet
        requestId={openId}
        onClose={() => {
          setOpenId(null);
          clearOpenFromUrl();
        }}
      />
    </>
  );
}
