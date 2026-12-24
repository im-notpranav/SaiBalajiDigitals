import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Search } from "lucide-react";
import { toast } from "sonner";
import { format } from "date-fns";
import { useTableTools } from "@/components/common/TableTools";
import { exportRows } from "@/lib/export-rows";
import { cn } from "@/lib/utils";
import { ClientName, useShortClient } from "@/components/common/ClientName";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AgingBadge, ScrollTable, formatCurrency, type AgingThresholds } from "@/components/dashboard/DashboardBits";
import {
  PAYMENT_STATUS_LABELS,
  expenseText,
  fetchPaymentDashboard,
  fetchPaymentRequests,
  formatRupees,
  nextStepFor,
  payeeName,
  type PaymentRequest,
} from "@/api/payments";
import { useOpenFromUrl } from "@/lib/use-open-from-url";
import { LiveBalances } from "./BankBalances";
import { PaymentRequestSheet } from "./PaymentRequestSheet";

/**
 * The Cost Control Manager's home, cut down to one job (owner, 2026-12-22): four tiles say what
 * is waiting, one table lists it. A tile or a button above the table picks what the table shows.
 */

type ListParams = NonNullable<Parameters<typeof fetchPaymentRequests>[0]>;
type ListKey = "mine" | "CCM_REVIEW" | "PAYMENT_PENDING" | "PAID" | "overdue" | "paid_month" | "all";

interface ListDef {
  label: string;
  empty: string;
  params: ListParams;
}

const LISTS: Record<ListKey, ListDef> = {
  mine: { label: "Waiting on You", empty: "Nothing is waiting on you.", params: { scope: "queue" } },
  CCM_REVIEW: { label: "To Approve", empty: "Nothing to approve.", params: { status: "CCM_REVIEW" } },
  PAYMENT_PENDING: { label: "To Pay", empty: "Nothing to pay.", params: { status: "PAYMENT_PENDING" } },
  PAID: { label: "To Close", empty: "Nothing to close.", params: { status: "PAID" } },
  overdue: { label: "Overdue", empty: "Nothing is overdue.", params: { overdue: "1" } },
  paid_month: { label: "Paid This Month", empty: "Nothing paid this month.", params: { paid: "month" } },
  all: { label: "All Requests", empty: "No requests yet.", params: {} },
};

/** The lists with no tile of their own. */
const BUTTONS: ListKey[] = ["mine", "paid_month", "all"];

/** Links from elsewhere use ?status=<status>, ?overdue=1 or ?paid=month, as the old page did. */
function listFromUrl(): ListKey {
  if (typeof window === "undefined") return "mine";
  const search = new URLSearchParams(window.location.search);
  if (search.get("overdue") === "1") return "overdue";
  if (search.get("paid") === "month") return "paid_month";
  const status = search.get("status");
  if (!status) return "mine";
  return status in PAYMENT_STATUS_LABELS && status in LISTS ? (status as ListKey) : "all";
}

/** The timer for the request's current step; the bill has its own. */
const stepTimer = (r: PaymentRequest) => r.timers.find((t) => t.kind !== "BILL");

/** What the Cost Control Manager does next, in a word or two. */
function nextStep(r: PaymentRequest): string {
  switch (r.status) {
    case "CCM_REVIEW":
      return "Approve";
    case "PAYMENT_PENDING":
      return "Pay";
    case "PAID":
      return r.expense.can_check ? "Check expenses" : r.bill_missing ? "Bill missing" : r.bill_details_required && !r.expense.accepted_at ? "Expenses awaited" : "Close";
    case "INFO_REQUESTED":
      return "With requester";
    case "CLOSED":
    case "REJECTED":
    case "CANCELLED":
      return PAYMENT_STATUS_LABELS[r.status];
    default:
      return nextStepFor(r);
  }
}

const acceptedText = (r: PaymentRequest) =>
  r.approved_by ? "Yes" : r.status === "REJECTED" || r.status === "CANCELLED" ? "No" : "Waiting";
/** Whether what was spent has been checked. */
const auditText = (r: PaymentRequest) =>
  r.expense.accepted_at ? "Checked" : r.expense.sent_at ? "To check" : r.status === "PAID" && r.bill_details_required ? "Not entered" : "";

const isDone = (r: PaymentRequest) => r.status === "CLOSED" || r.status === "REJECTED" || r.status === "CANCELLED";

const SHOWN = 30;
const TH = "whitespace-nowrap px-3 py-2.5 font-medium text-muted-foreground";

export function CostControlDashboard() {
  const [list, setList] = useState<ListKey>(listFromUrl);
  const [openId, setOpenId] = useOpenFromUrl();
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [showAll, setShowAll] = useState(false);
  const short = useShortClient();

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
  // The newest on top, and what still needs doing above what is finished (owner, 2026-12-24).
  const rows = useMemo(() => {
    const all = listQuery.data?.requests ?? [];
    return [...all].sort((a, b) => Number(isDone(a)) - Number(isDone(b)) || b.created_at.localeCompare(a.created_at));
  }, [listQuery.data]);
  // The columns of the payment sheet the office kept by hand (owner, 2026-12-22).
  const t = useTableTools(rows, {
    Date: { date: (r) => r.created_at },
    Person: payeeName,
    Company: (r) => r.order.client_name,
    Work: expenseText,
    Order: (r) => r.order.order_no,
    CSM: (r) => r.order.creator_name ?? "",
    Amount: { number: (r) => r.amount, unit: "₹" },
    UPI: (r) => r.upi_id ?? "",
    Expenses: { number: (r) => r.expense.amount, unit: "₹" },
    Balance: { number: (r) => r.expense.balance, unit: "₹" },
    Audit: auditText,
    Waiting: { number: (r) => stepTimer(r)?.days, unit: "days" },
    Through: (r) => r.bank?.short_name ?? "",
    Accepted: acceptedText,
    Details: (r) => (r.bill_details_required ? "Required" : "Not required"),
    Status: nextStep,
    "CCM Name": (r) => r.approved_by?.name ?? "",
  });
  const shown = showAll ? t.rows : t.rows.slice(0, SHOWN);
  const saveExcel = () =>
    exportRows(
      `payment-requests-${format(new Date(), "yyyy-MM-dd")}.xlsx`,
      "Payments",
      t.rows.map((r, i) => ({
        "S.No": i + 1,
        Date: format(new Date(r.created_at), "dd-MM-yyyy"),
        "Person Name": payeeName(r),
        "Company Name": short(r.order.client_name),
        "Store Name": r.store_names.join(", "),
        "Work Details": expenseText(r),
        "Order Number": r.order.order_no,
        Through: r.bank?.short_name ?? "",
        Amount: r.amount,
        "UPI Number": r.upi_id ?? "",
        CSM: r.order.creator_name ?? "",
        Accepted: acceptedText(r),
        Paid: r.money.first_paid,
        Added: r.money.extra || "",
        Returned: r.money.returned || "",
        "Order Expense": r.paid_amount,
        Expenses: r.expense.amount,
        Balance: r.expense.balance,
        "Require Details": r.bill_details_required ? "Yes" : "No",
        Status: r.status === "CLOSED" ? "Closed" : PAYMENT_STATUS_LABELS[r.status],
        "CCM Name": r.approved_by?.name ?? "",
        Audit: auditText(r),
      })),
    ).catch(() => toast.error("Could not make the Excel file"));

  const threshold = dash?.threshold ?? listQuery.data?.threshold ?? 10;
  // Red once past the overdue limit, amber from half-way there.
  const aging: AgingThresholds = { warn: Math.max(1, Math.floor(threshold / 2)), severe: threshold };

  const show = (key: ListKey) => {
    setList(key);
    setShowAll(false);
  };

  const tiles: { key: ListKey; count: number; sub: string; tone: string }[] = dash
    ? [
        { key: "CCM_REVIEW", count: dash.stages.CCM_REVIEW.count, sub: formatCurrency(dash.stages.CCM_REVIEW.amount), tone: "text-blue-600 dark:text-blue-400" },
        { key: "PAYMENT_PENDING", count: dash.stages.PAYMENT_PENDING.count, sub: formatCurrency(dash.stages.PAYMENT_PENDING.amount), tone: "text-orange-600 dark:text-orange-400" },
        { key: "PAID", count: dash.stages.PAID.count, sub: formatCurrency(dash.stages.PAID.amount), tone: "text-blue-600 dark:text-blue-400" },
        { key: "overdue", count: new Set(dash.overdue.items.map((i) => i.id)).size, sub: `Over ${threshold} working days`, tone: "text-red-600 dark:text-red-400" },
      ]
    : [];

  return (
    <>
      <PageHeader title="Cost Control" description="Approve, pay and close payment requests." crumbs={[{ label: "Dashboard" }]} />

      {dashQuery.isLoading ? (
        <LoadingState className="mb-4" label="Loading…" />
      ) : !dash ? (
        <ErrorState className="mb-4" title="Couldn't load the totals" error={dashQuery.error} onRetry={() => dashQuery.refetch()} />
      ) : (
        <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {tiles.map((t) => (
            <button
              key={t.key}
              type="button"
              aria-pressed={list === t.key}
              onClick={() => show(list === t.key ? "mine" : t.key)}
              className={cn(
                "rounded-xl border bg-card p-4 text-left transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                list === t.key && "border-primary ring-1 ring-primary",
              )}
            >
              <span className="block text-sm font-medium">{LISTS[t.key].label}</span>
              <span className={cn("mt-1 block text-2xl font-bold tabular-nums", t.tone)}>{t.count}</span>
              <span className="block text-xs text-muted-foreground">{t.sub}</span>
            </button>
          ))}
        </div>
      )}

      <div className="mb-4"><LiveBalances canEdit /></div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        {BUTTONS.map((key) => (
          <Button key={key} size="sm" variant={list === key ? "default" : "outline"} aria-pressed={list === key} onClick={() => show(key)}>
            {LISTS[key].label}
          </Button>
        ))}
        {t.clearFilters}
        <Button size="sm" variant="outline" className="sm:ml-auto" disabled={t.rows.length === 0} onClick={saveExcel}>
          <Download className="mr-1.5 h-4 w-4" aria-hidden /> Excel
        </Button>
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search payment requests" placeholder="Order, client or person" className="pl-9" />
        </div>
      </div>

      <section className="overflow-hidden rounded-xl border bg-card" aria-label={def.label}>
        {listQuery.isLoading ? (
          <LoadingState bare label="Loading requests…" />
        ) : listQuery.error && !listQuery.data ? (
          <ErrorState bare title="Couldn't load requests" error={listQuery.error} onRetry={() => listQuery.refetch()} />
        ) : rows.length === 0 ? (
          <p className="p-8 text-center text-sm text-muted-foreground">{debouncedQ ? "No requests match that search." : def.empty}</p>
        ) : (
          <>
            <ScrollTable label={def.label}>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-blue-500/5 text-left">
                    <th scope="col" className={TH}>S.No</th>
                    <th scope="col" className={TH}>Date{t.filter("Date")}</th>
                    <th scope="col" className={TH}>Person {t.filter("Person")}</th>
                    <th scope="col" className={TH}>Company / Store {t.filter("Company")}</th>
                    <th scope="col" className={TH}>Work details{t.filter("Work")}</th>
                    <th scope="col" className={TH}>Order{t.filter("Order")}</th>
                    <th scope="col" className={TH}>CSM {t.filter("CSM")}</th>
                    <th scope="col" className={cn(TH, "text-right")}>Amount{t.filter("Amount")}</th>
                    <th scope="col" className={TH}>UPI number{t.filter("UPI")}</th>
                    <th scope="col" className={TH}>Accepted {t.filter("Accepted")}</th>
                    <th scope="col" className={TH}>Through {t.filter("Through")}</th>
                    <th scope="col" className={cn(TH, "text-right")}>Expenses{t.filter("Expenses")}</th>
                    <th scope="col" className={cn(TH, "text-right")}>Balance{t.filter("Balance")}</th>
                    <th scope="col" className={TH}>Details {t.filter("Details")}</th>
                    <th scope="col" className={TH}>CCM name {t.filter("CCM Name")}</th>
                    <th scope="col" className={TH}>Audit{t.filter("Audit")}</th>
                    <th scope="col" className={TH}>Next step {t.filter("Status")}</th>
                    <th scope="col" className={cn(TH, "text-right")}>Waiting{t.filter("Waiting")}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 && (
                    <tr>
                      <td colSpan={18} className="p-8 text-center text-muted-foreground">Nothing matches these filters.</td>
                    </tr>
                  )}
                  {shown.map((r, i) => {
                    const step = stepTimer(r);
                    return (
                      <tr key={r.id} {...rowOpen(() => setOpenId(r.id))} className={`${ROW_CLASS} border-b transition-colors last:border-0 hover:bg-blue-500/5`}>
                        <td className="px-3 py-2.5 tabular-nums text-muted-foreground">{i + 1}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-xs">{format(new Date(r.created_at), "dd MMM yyyy")}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 font-medium">
                          {payeeName(r)}
                          {r.payee && <div className="text-xs font-normal text-muted-foreground">Asked by {r.requester.name}</div>}
                        </td>
                        <td className="max-w-[14rem] px-3 py-2.5">
                          <div className="truncate"><ClientName name={r.order.client_name} /></div>
                          <div className="truncate text-xs text-muted-foreground" title={r.store_names.join(", ")}>{r.store_names.join(", ")}</div>
                        </td>
                        <td className="max-w-[14rem] truncate px-3 py-2.5" title={expenseText(r)}>{expenseText(r)}</td>
                        <td className="px-3 py-2.5">
                          <button
                            type="button"
                            onClick={() => setOpenId(r.id)}
                            className="whitespace-nowrap font-mono text-xs font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            aria-label={`Open request on ${r.order.order_no} for ${payeeName(r)}, ${formatRupees(r.amount)}`}
                          >
                            {r.order.order_no}
                          </button>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5">{r.order.creator_name ?? "–"}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums">{formatRupees(r.amount)}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs">{r.upi_id ?? "–"}</td>
                        <td className="px-3 py-2.5">{acceptedText(r)}</td>
                        <td className="whitespace-nowrap px-3 py-2.5">{r.bank?.short_name ?? "–"}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{r.expense.amount == null ? "–" : formatRupees(r.expense.amount)}</td>
                        <td className={cn("whitespace-nowrap px-3 py-2.5 text-right tabular-nums", !!r.expense.balance && "font-semibold text-orange-600 dark:text-orange-400")}>{r.expense.balance == null ? "–" : formatRupees(r.expense.balance)}</td>
                        <td className="whitespace-nowrap px-3 py-2.5">{r.bill_details_required ? "Required" : "Not required"}</td>
                        <td className="whitespace-nowrap px-3 py-2.5">{r.approved_by?.name ?? "–"}</td>
                        <td className="whitespace-nowrap px-3 py-2.5">{auditText(r) || "–"}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 font-medium">{nextStep(r)}</td>
                        <td className="px-3 py-2.5 text-right">{step ? <AgingBadge days={step.days} thresholds={aging} /> : <span className="text-muted-foreground">—</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </ScrollTable>
            {t.rows.length > SHOWN && (
              <div className="border-t px-4 py-2 text-right">
                <Button variant="ghost" size="sm" onClick={() => setShowAll((v) => !v)}>
                  {showAll ? `Show the first ${SHOWN}` : `Show all ${t.rows.length}`}
                </Button>
              </div>
            )}
          </>
        )}
      </section>

      <PaymentRequestSheet
        requestId={openId}
        onClose={() => setOpenId(null)}
      />
    </>
  );
}
