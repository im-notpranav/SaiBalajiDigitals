import { createFileRoute, Link } from "@tanstack/react-router";
import { LinkRow } from "@/components/orders/LinkRow";
import { CsmTag } from "@/components/orders/CsmTag";
import { useState } from "react";
import {
  AlarmClock,
  ChevronDown,
  ChevronUp,
  IndianRupee,
  Receipt,
  Scale,
  Store,
  Wallet,
} from "lucide-react";
import { format } from "date-fns";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { KpiCard } from "@/components/kpi/KpiCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  fetchAccountantDashboard,
  type AcctCollection,
  type AcctReadyItem,
  type AcctShortItem,
} from "@/api/dashboard";
import type { OverdueBill } from "@/api/billing";
import { cn } from "@/lib/utils";
import {
  AgingBadge,
  AgingLegend,
  AttentionList,
  DashboardGuide,
  DateRangeControl,
  ScrollTable,
  formatCurrency,
  scrollToSection,
  useDateRange,
  type AgingThresholds,
} from "@/components/dashboard/DashboardBits";

export const Route = createFileRoute("/_portal/accountant/dashboard")({
  head: () => ({ meta: [{ title: "Accountant Dashboard — SBD OMS" }] }),
  component: AccountantDashboard,
});

const BILLING_AGING: AgingThresholds = { warn: 4, severe: 7 };
const PAST_DUE: AgingThresholds = { warn: 7, severe: 30 };

/** The four things Accounts works from (role review D5, 2026-12-11). */
type SectionKey = "ready" | "short" | "overdue" | "today";

const SECTIONS: {
  key: SectionKey;
  label: string;
  means: string;
  empty: string;
  icon: typeof Receipt;
  accent: string;
  border: string;
}[] = [
  {
    key: "ready",
    label: "Ready to Bill",
    means: "Installed, or with no production work, and nothing billed yet",
    empty: "Nothing is waiting for a first bill on these dates.",
    icon: Receipt,
    accent: "bg-blue-500/10 text-blue-500",
    border: "border-blue-500/20",
  },
  {
    key: "short",
    label: "Short-Billed",
    means: "Billed, but the bills do not yet add up to the order value",
    empty: "Every billed order on these dates is billed in full.",
    icon: Scale,
    accent: "bg-amber-500/10 text-amber-500",
    border: "border-amber-500/20",
  },
  {
    key: "overdue",
    label: "Overdue",
    means: "Bills unpaid past the client's credit days",
    empty: "No bill is past its due date.",
    icon: AlarmClock,
    accent: "bg-red-500/10 text-red-600 dark:text-red-400",
    border: "border-red-500/30",
  },
  {
    key: "today",
    label: "Today's Collections",
    means: "Payments recorded with today's date",
    empty: "No payment has come in today yet.",
    icon: Wallet,
    accent: "bg-emerald-500/10 text-emerald-600",
    border: "border-emerald-500/20",
  },
];

const sectionId = (key: SectionKey) => `accounts-${key}`;

function AccountantDashboard() {
  const { range, setRange, from, to } = useDateRange();
  // undefined until someone chooses: the first section with anything in it starts open.
  const [chosen, setChosen] = useState<SectionKey | null | undefined>(undefined);

  const { data: dash, isLoading, error, refetch } = useQuery({
    queryKey: ["accountant-dashboard", from, to],
    queryFn: () => fetchAccountantDashboard(from, to),
  });

  const lists = {
    ready: dash?.ready_to_bill ?? [],
    short: dash?.short_billed ?? [],
    overdue: dash?.overdue ?? [],
    today: dash?.today ?? [],
  };
  const countOf = (key: SectionKey) => lists[key].length;
  const firstWithItems = SECTIONS.find((s) => countOf(s.key) > 0)?.key ?? null;
  const expanded = chosen === undefined ? firstWithItems : chosen;

  const openSection = (key: SectionKey) => {
    setChosen(key);
    scrollToSection(sectionId(key));
  };

  return (
    <>
      <PageHeader
        title="Accountant Dashboard"
        description="What to bill, what is short or overdue, and what came in today."
        crumbs={[{ label: "Dashboard" }]}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" className="rounded-xl">
              <Link to="/accountant/overdue">
                <AlarmClock className="mr-2 h-4 w-4" aria-hidden /> Overdue Bills
              </Link>
            </Button>
            <Button asChild className="rounded-xl">
              <Link to="/accountant/billing">
                <Receipt className="mr-2 h-4 w-4" aria-hidden /> Open Billing Queue
              </Link>
            </Button>
          </div>
        }
      />

      <DashboardGuide>
        <p>
          <strong>The four cards:</strong> an order is Ready to Bill until its first bill. If the bills do not yet add up
          to the order value it is Short-Billed. A bill unpaid past the client&rsquo;s credit days is Overdue. Click a card
          to see its list below.
        </p>
        <p>
          <strong>Dates:</strong> &ldquo;Orders dated&rdquo; narrows Ready to Bill and Short-Billed by order date. Overdue
          and Today&rsquo;s Collections always show everything as it stands now.
        </p>
        <p>
          <strong>Closing short:</strong> if an order will never be paid in full, open it and press &ldquo;Ask to close
          short&rdquo;. The admin approves or rejects.
        </p>
      </DashboardGuide>

      <DateRangeControl range={range} onChange={setRange} className="mb-6" />

      {isLoading ? (
        <LoadingState label="Loading dashboard…" />
      ) : !dash ? (
        <ErrorState title="Couldn't load the dashboard" error={error} onRetry={() => refetch()} />
      ) : (
        <>
          <AttentionList
            className="mb-6"
            items={
              dash.summary.overdue_count > 0
                ? [
                    {
                      key: "overdue",
                      tone: "danger",
                      title: `${dash.summary.overdue_count} ${dash.summary.overdue_count === 1 ? "bill is" : "bills are"} overdue, ${formatCurrency(dash.summary.overdue_amount)} outstanding`,
                      detail: "Unpaid past the client's credit days.",
                      cta: "See which",
                      onClick: () => openSection("overdue"),
                    },
                  ]
                : []
            }
          />

          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <KpiCard
              label="Ready to Bill"
              value={dash.summary.ready_count}
              icon={Receipt}
              accent="primary"
              hint={`${formatCurrency(dash.summary.ready_amount)} to bill`}
              cta="See orders"
              onClick={() => openSection("ready")}
            />
            <KpiCard
              label="Short-Billed"
              value={dash.summary.short_count}
              icon={Scale}
              accent="warning"
              hint={`${formatCurrency(dash.summary.short_left)} left to bill`}
              cta="See orders"
              onClick={() => openSection("short")}
            />
            <KpiCard
              label="Overdue"
              value={dash.summary.overdue_count}
              icon={AlarmClock}
              accent="warning"
              hint={
                dash.summary.overdue_amount > 0
                  ? `${formatCurrency(dash.summary.overdue_amount)} past due`
                  : "Nothing past due"
              }
              cta="See bills"
              onClick={() => openSection("overdue")}
            />
            <KpiCard
              label="Today's Collections"
              value={formatCurrency(dash.summary.today_amount)}
              icon={Wallet}
              accent="success"
              hint={`${dash.summary.today_count} payment${dash.summary.today_count === 1 ? "" : "s"} today`}
              cta="See payments"
              onClick={() => openSection("today")}
            />
          </div>

          <div className="mt-8 space-y-4">
            {SECTIONS.map((section) => {
              const open = expanded === section.key;
              const count = countOf(section.key);
              const Icon = section.icon;
              const panel = `${sectionId(section.key)}-panel`;
              return (
                <div
                  key={section.key}
                  id={sectionId(section.key)}
                  className={cn("scroll-mt-20 overflow-hidden rounded-xl border", open && section.border)}
                >
                  <h2>
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-controls={panel}
                      onClick={() => setChosen(open ? null : section.key)}
                      className={cn(
                        "flex min-h-11 w-full items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        open && "border-b",
                      )}
                    >
                      <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", section.accent)}>
                        <Icon className="h-4 w-4" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold">{section.label}</span>
                        <span className="block text-xs font-normal text-muted-foreground">{section.means}</span>
                      </span>
                      <Badge variant="secondary" className="text-xs tabular-nums">
                        {count}
                      </Badge>
                      {open ? (
                        <ChevronUp className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                      ) : (
                        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                      )}
                    </button>
                  </h2>
                  {open && (
                    <div id={panel}>
                      {count === 0 ? (
                        <p className="p-6 text-center text-sm text-muted-foreground">{section.empty}</p>
                      ) : section.key === "ready" ? (
                        <ReadyTable items={lists.ready} />
                      ) : section.key === "short" ? (
                        <ShortTable items={lists.short} />
                      ) : section.key === "overdue" ? (
                        <OverdueTable items={lists.overdue} />
                      ) : (
                        <TodayTable items={lists.today} />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}

function OrderCell({ id, orderNo, csmId, csmName }: { id: number; orderNo: string; csmId?: number | null; csmName?: string }) {
  return (
    <td className="whitespace-nowrap px-4 py-2.5">
      <Link
        to="/accountant/billing/$id"
        params={{ id: String(id) }}
        className="-my-1 inline-block py-1.5 font-mono text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {orderNo}
      </Link>
      {(csmId != null || csmName) && <CsmTag id={csmId} name={csmName} compact className="block" />}
    </td>
  );
}

/** In place of "Bill" for an order with no stores: there is nothing to bill until the CSM adds them. */
function NeedsStoresCell() {
  return (
    <td className="whitespace-nowrap px-4 py-2.5 text-right">
      <span
        title="The CSM has to add this order's stores and items before it can be billed."
        className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400"
      >
        <Store className="h-3 w-3" aria-hidden /> Needs stores
      </span>
    </td>
  );
}

function ActionCell({ id, label, orderNo, icon: Icon }: { id: number; label: string; orderNo: string; icon: typeof Receipt }) {
  return (
    <td className="whitespace-nowrap px-4 py-2.5 text-right">
      <Link
        to="/accountant/billing/$id"
        params={{ id: String(id) }}
        aria-label={`${label}, order ${orderNo}`}
        className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon className="h-3.5 w-3.5" aria-hidden /> {label}
      </Link>
    </td>
  );
}

const TH = "px-4 py-2.5 font-medium text-muted-foreground";
const NUM = "px-4 py-2.5 text-right text-xs font-medium tabular-nums";

function ReadyTable({ items }: { items: AcctReadyItem[] }) {
  return (
    <ScrollTable label="Ready to bill">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-muted/30">
            <th scope="col" className={cn(TH, "text-left")}>Order</th>
            <th scope="col" className={cn(TH, "text-left")}>Client</th>
            <th scope="col" className={cn(TH, "text-left")}>Store</th>
            <th scope="col" className={cn(TH, "text-right")}>Order value</th>
            <th scope="col" className={cn(TH, "text-right")}>Waiting</th>
            <th scope="col" className={TH}><span className="sr-only">Action</span></th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <LinkRow to="/accountant/billing/$id" params={{ id: String(item.id) }} key={item.id} className="border-b transition-colors last:border-0 hover:bg-muted/20">
              <OrderCell id={item.id} orderNo={item.order_no} csmId={item.csm_id} csmName={item.csm_name} />
              <td className="px-4 py-2.5 text-xs">{item.client_name}</td>
              <td className="px-4 py-2.5 text-xs text-muted-foreground">{item.store_name}</td>
              <td className={NUM}>{formatCurrency(item.total_amount)}</td>
              <td className="px-4 py-2.5 text-right">
                <AgingBadge days={item.days_waiting} thresholds={BILLING_AGING} />
              </td>
              {item.store_count === 0 ? <NeedsStoresCell /> : <ActionCell id={item.id} orderNo={item.order_no} label="Bill" icon={Receipt} />}
            </LinkRow>
          ))}
        </tbody>
      </table>
      <AgingLegend thresholds={BILLING_AGING} className="border-t px-4 py-2" />
    </ScrollTable>
  );
}

function ShortTable({ items }: { items: AcctShortItem[] }) {
  return (
    <ScrollTable label="Short-billed">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-muted/30">
            <th scope="col" className={cn(TH, "text-left")}>Order</th>
            <th scope="col" className={cn(TH, "text-left")}>Client</th>
            <th scope="col" className={cn(TH, "text-right")}>Order value</th>
            <th scope="col" className={cn(TH, "text-right")}>Billed</th>
            <th scope="col" className={cn(TH, "text-right")}>Left to bill</th>
            <th scope="col" className={cn(TH, "text-right")}>Last bill</th>
            <th scope="col" className={TH}><span className="sr-only">Action</span></th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <LinkRow to="/accountant/billing/$id" params={{ id: String(item.id) }} key={item.id} className="border-b transition-colors last:border-0 hover:bg-muted/20">
              <OrderCell id={item.id} orderNo={item.order_no} csmId={item.csm_id} csmName={item.csm_name} />
              <td className="px-4 py-2.5 text-xs">{item.client_name}</td>
              <td className={NUM}>{formatCurrency(item.total_amount)}</td>
              <td className={NUM}>{formatCurrency(item.billed)}</td>
              <td className={cn(NUM, "text-amber-700 dark:text-amber-400")}>{formatCurrency(item.left_to_bill)}</td>
              <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs text-muted-foreground">
                {item.last_billed_at ? format(new Date(item.last_billed_at), "dd MMM yyyy") : "—"}
              </td>
              <ActionCell id={item.id} orderNo={item.order_no} label="Bill the rest" icon={Receipt} />
            </LinkRow>
          ))}
        </tbody>
      </table>
    </ScrollTable>
  );
}

function OverdueTable({ items }: { items: OverdueBill[] }) {
  return (
    <ScrollTable label="Overdue">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-red-500/5">
            <th scope="col" className={cn(TH, "text-left")}>Order</th>
            <th scope="col" className={cn(TH, "text-left")}>Client</th>
            <th scope="col" className={cn(TH, "text-left")}>Invoice</th>
            <th scope="col" className={cn(TH, "text-right")}>Due</th>
            <th scope="col" className={cn(TH, "text-right")}>Outstanding</th>
            <th scope="col" className={cn(TH, "text-right")}>Past due</th>
            <th scope="col" className={TH}><span className="sr-only">Action</span></th>
          </tr>
        </thead>
        <tbody>
          {items.map((b) => (
            <LinkRow to="/accountant/billing/$id" params={{ id: String(b.order_id) }} key={b.invoice_id} className="border-b transition-colors last:border-0 hover:bg-red-500/5">
              <OrderCell id={b.order_id} orderNo={b.order_no} csmName={b.csm_name} />
              <td className="px-4 py-2.5 text-xs">{b.client_name}</td>
              <td className="px-4 py-2.5 text-xs text-muted-foreground">{b.invoice_no}</td>
              <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs text-muted-foreground">
                {format(new Date(b.due_date), "dd MMM yyyy")}
              </td>
              <td className={NUM}>{formatCurrency(b.outstanding)}</td>
              <td className="px-4 py-2.5 text-right">
                <AgingBadge days={b.days_overdue} thresholds={PAST_DUE} />
              </td>
              <ActionCell id={b.order_id} orderNo={b.order_no} label="Record payment" icon={IndianRupee} />
            </LinkRow>
          ))}
        </tbody>
      </table>
      <AgingLegend thresholds={PAST_DUE} className="border-t px-4 py-2" />
    </ScrollTable>
  );
}

function TodayTable({ items }: { items: AcctCollection[] }) {
  return (
    <ScrollTable label="Today's collections">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-muted/30">
            <th scope="col" className={cn(TH, "text-left")}>Order</th>
            <th scope="col" className={cn(TH, "text-left")}>Client</th>
            <th scope="col" className={cn(TH, "text-left")}>Invoice</th>
            <th scope="col" className={cn(TH, "text-right")}>Received</th>
            <th scope="col" className={cn(TH, "text-left")}>Recorded by</th>
          </tr>
        </thead>
        <tbody>
          {items.map((t) => (
            <LinkRow to="/accountant/billing/$id" params={{ id: String(t.order_id) }} key={t.invoice_id} className="border-b transition-colors last:border-0 hover:bg-muted/20">
              <OrderCell id={t.order_id} orderNo={t.order_no} />
              <td className="px-4 py-2.5 text-xs">{t.client_name}</td>
              <td className="px-4 py-2.5 text-xs text-muted-foreground">{t.invoice_no}</td>
              <td className={cn(NUM, "text-emerald-700 dark:text-emerald-400")}>{formatCurrency(t.amount)}</td>
              <td className="px-4 py-2.5 text-xs text-muted-foreground">{t.recorded_by ?? "—"}</td>
            </LinkRow>
          ))}
        </tbody>
      </table>
    </ScrollTable>
  );
}
