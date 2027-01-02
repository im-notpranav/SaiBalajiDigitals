import { BranchTag } from "@/components/orders/BranchTag";
import { ClientName } from "@/components/common/ClientName";
import { createFileRoute, Link } from "@tanstack/react-router";
import { LinkRow } from "@/components/orders/LinkRow";
import { CsmTag } from "@/components/orders/CsmTag";
import {
  AlarmClock,
  IndianRupee,
  Receipt,
  Scale,
  Store,
  Wallet,
} from "lucide-react";
import { format } from "date-fns";
import { useQuery } from "@tanstack/react-query";
import { fetchToBill } from "@/api/billing";
import { useTableTools } from "@/components/common/TableTools";
import { AdvancesPanel, AgeingPanel, WaitingCsmsPanel } from "@/components/dashboard/AccountsPanels";
import { PageTabs, usePageTab } from "@/components/common/PageTabs";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { GiveJobButton } from "@/components/day-sheet/GiveJobButton";
import { todayIst } from "@/components/day-sheet/days";
import { KpiCard } from "@/components/kpi/KpiCard";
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
  useDateRange,
  type AgingThresholds,
  type AttentionItem,
} from "@/components/dashboard/DashboardBits";

export const Route = createFileRoute("/_portal/accountant/dashboard")({
  head: () => ({ meta: [{ title: "Accountant Dashboard — SBD BMS" }] }),
  component: AccountantDashboard,
});

const BILLING_AGING: AgingThresholds = { warn: 4, severe: 7 };
const PAST_DUE: AgingThresholds = { warn: 7, severe: 30 };

/** The four things Accounts works from (role review D5, 2026-12-11). */
type SectionKey = "ready" | "short" | "overdue" | "today";

const SECTIONS: { key: SectionKey; label: string; means: string; empty: string }[] = [
  { key: "ready", label: "Ready to Bill", means: "Installed, and nothing billed yet.", empty: "Nothing is waiting for a first bill on these dates." },
  { key: "short", label: "Short-Billed", means: "Billed, but the bills do not yet add up to the order value.", empty: "Every billed order on these dates is billed in full." },
  { key: "overdue", label: "Overdue", means: "Bills unpaid past the client's credit days.", empty: "No bill is past its due date." },
  { key: "today", label: "Today's Collections", means: "Payments recorded with today's date.", empty: "No payment has come in today yet." },
];
const TABS = ["overview", "ready", "short", "overdue", "today"] as const;

function AccountantDashboard() {
  const { range, setRange, from, to } = useDateRange();
  const [tab, setTab] = usePageTab(TABS);

  const { data: dash, isLoading, error, refetch } = useQuery({
    queryKey: ["accountant-dashboard", from, to],
    queryFn: () => fetchAccountantDashboard(from, to),
  });

  // The same list Pending Invoicing shows, so the two counts always agree.
  const { data: toBill } = useQuery({ queryKey: ["billing-to-bill"], queryFn: fetchToBill });

  const lists = {
    ready: dash?.ready_to_bill ?? [],
    short: dash?.short_billed ?? [],
    overdue: dash?.overdue ?? [],
    today: dash?.today ?? [],
  };
  const countOf = (key: SectionKey) => lists[key].length;
  const section = SECTIONS.find((s) => s.key === tab);
  // The first two follow the order dates, so they stay: other dates may fill them. An empty one of
  // the others has nothing to open.
  const tabs = SECTIONS.filter((s) => s.key === tab || s.key === "ready" || s.key === "short" || countOf(s.key) > 0);

  return (
    <>
      <PageHeader
        title="Dashboard"
        actions={<GiveJobButton day={todayIst()} />}
        help={
          <DashboardGuide>
            <p>
              <strong>The lists:</strong> an order is Ready to Bill until its first bill. If the bills do not yet add up to
              the order value it is Short-Billed. A bill unpaid past the client&rsquo;s credit days is Overdue.
            </p>
            <p>
              <strong>Dates:</strong> &ldquo;Orders dated&rdquo; narrows Ready to Bill and Short-Billed by order date. Overdue
              and Today&rsquo;s Collections always show everything as it stands now.
            </p>
            <p>
              <strong>Bills and payments</strong> are kept apart. A payment is recorded on the order in Payment Update. It
              pays the oldest bill first, and stays an advance while there is no bill.
            </p>
            <p>
              <strong>Closing short:</strong> if an order will never be paid in full, open it and press &ldquo;Ask to close
              short&rdquo;. The admin approves or rejects.
            </p>
          </DashboardGuide>
        }
      />
      <PageTabs
        label="Dashboard"
        tabs={[{ key: "overview" as const, label: "Overview" }, ...tabs.map((s) => ({ key: s.key, label: s.label, count: countOf(s.key) }))]}
        value={tab}
        onChange={setTab}
        aside={(tab === "ready" || tab === "short") && <DateRangeControl range={range} onChange={setRange} />}
      />

      {isLoading ? (
        <LoadingState label="Loading dashboard…" />
      ) : !dash ? (
        <ErrorState title="Couldn't load the dashboard" error={error} onRetry={() => refetch()} />
      ) : section ? (
        <section aria-label={section.label}>
          <p className="mb-3 text-sm text-muted-foreground">{section.means}</p>
          <div className="overflow-hidden rounded-xl border bg-card">
            {countOf(section.key) === 0 ? (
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
        </section>
      ) : (
        <>
          <AttentionList
            className="mb-5"
            items={([] as AttentionItem[]).concat(
              dash.summary.overdue_count > 0
                ? [
                    {
                      key: "overdue",
                      tone: "danger",
                      title: `${dash.summary.overdue_count} ${dash.summary.overdue_count === 1 ? "bill is" : "bills are"} overdue, ${formatCurrency(dash.summary.overdue_amount)} outstanding`,
                      detail: "Unpaid past the client's credit days.",
                      cta: "See which",
                      onClick: () => setTab("overdue"),
                    },
                  ]
                : []
            ).concat(
              dash.bills_to_make > 0
                ? [
                    {
                      key: "confirm",
                      tone: "info",
                      title: `${dash.bills_to_make} ${dash.bills_to_make === 1 ? "bill is" : "bills are"} requested by CSMs`,
                      detail: "Make each one with its number, amount and file.",
                      cta: "Make them",
                      to: "/accountant/billing",
                      search: { view: "open" },
                    },
                  ]
                : [],
            )}
          />

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <KpiCard
              label="Orders to bill"
              value={toBill?.orders.length ?? "…"}
              icon={Receipt}
              accent="primary"
              hint={toBill ? `${formatCurrency(toBill.total)} can be billed` : undefined}
              cta="Pending Invoicing"
              to="/accountant/billing"
            />
            <KpiCard
              label="Overdue orders"
              value={dash.summary.overdue_orders}
              icon={AlarmClock}
              accent="orange"
              hint={dash.summary.overdue_amount > 0 ? `${formatCurrency(dash.summary.overdue_amount)} past due` : "Nothing past due"}
              cta="See overdue bills"
              to="/accountant/bills"
              search={{ view: "overdue" }}
            />
            <KpiCard
              label="Collected today"
              value={formatCurrency(dash.collected.today)}
              icon={Wallet}
              accent="success"
              hint={`${dash.summary.today_count} payment${dash.summary.today_count === 1 ? "" : "s"}`}
              cta="See payments"
              onClick={() => setTab("today")}
            />
            <KpiCard
              label="Collected this month"
              value={formatCurrency(dash.collected.month)}
              icon={IndianRupee}
              accent="info"
              hint={`${formatCurrency(dash.collected.last_month)} last month`}
              cta="Payment Update"
              to="/accountant/payments"
            />
          </div>

          <div className="mt-6 grid gap-4 lg:grid-cols-3">
            <AgeingPanel ageing={dash.ageing} />
            <WaitingCsmsPanel rows={dash.not_requested} />
            <AdvancesPanel rows={dash.advances} total={dash.summary.advance_amount} />
          </div>

        </>
      )}
    </>
  );
}

function OrderCell({ id, orderNo, csmId, csmName, of }: { id: number; orderNo: string; of: object; csmId?: number | null; csmName?: string }) {
  return (
    <td className="whitespace-nowrap px-4 py-2.5">
      <Link
        to="/accountant/billing/$id"
        params={{ id: String(id) }}
        className="-my-1 inline-block py-1.5 font-mono text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {orderNo}<BranchTag of={of} />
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

function ActionCell({
  id,
  label,
  orderNo,
  icon: Icon,
  to = "/accountant/billing/$id",
}: {
  id: number;
  label: string;
  orderNo: string;
  icon: typeof Receipt;
  to?: "/accountant/billing/$id" | "/accountant/payments/$id";
}) {
  return (
    <td className="whitespace-nowrap px-4 py-2.5 text-right">
      <Link
        to={to}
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
  const t = useTableTools(items, { Order: (r) => r.order_no, Store: (r) => r.store_name, "Order value": { number: (r) => r.total_amount, unit: "₹" }, Waiting: { number: (r) => r.days_waiting, unit: "days" }, Client: (r) => r.client_name, CSM: (r) => r.csm_name ?? "" }, { more: (r) => `${r.order_no} ${r.store_name}`, placeholder: "Search order, client, store or CSM" });
  return (
    <>
    <div className="border-b px-4 py-2.5">{t.bar}</div>
    <ScrollTable label="Ready to bill">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-muted/30">
            <th scope="col" className={cn(TH, "text-left")}>Order{t.filter("Order")} / CSM {t.filter("CSM")}</th>
            <th scope="col" className={cn(TH, "text-left")}>Client {t.filter("Client")}</th>
            <th scope="col" className={cn(TH, "text-left")}>Store{t.filter("Store")}</th>
            <th scope="col" className={cn(TH, "text-right")}>Order value{t.filter("Order value")}</th>
            <th scope="col" className={cn(TH, "text-right")}>Waiting{t.filter("Waiting")}</th>
            <th scope="col" className={TH}><span className="sr-only">Action</span></th>
          </tr>
        </thead>
        <tbody>
          {t.rows.length === 0 && (
            <tr><td colSpan={7} className="p-6 text-center text-sm text-muted-foreground">Nothing matches.</td></tr>
          )}
          {t.rows.map((item) => (
            <LinkRow to="/accountant/billing/$id" params={{ id: String(item.id) }} key={item.id} className="border-b transition-colors last:border-0 hover:bg-muted/20">
              <OrderCell of={item} id={item.id} orderNo={item.order_no} csmId={item.csm_id} csmName={item.csm_name} />
              <td className="px-4 py-2.5 text-xs"><ClientName name={item.client_name} /></td>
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
    </>
  );
}

function ShortTable({ items }: { items: AcctShortItem[] }) {
  const t = useTableTools(items, { Order: (r) => r.order_no, "Order value": { number: (r) => r.total_amount, unit: "₹" }, Billed: { number: (r) => r.billed, unit: "₹" }, "Left to bill": { number: (r) => r.left_to_bill, unit: "₹" }, "Last bill": { date: (r) => r.last_billed_at }, Client: (r) => r.client_name, CSM: (r) => r.csm_name ?? "" }, { more: (r) => r.order_no, placeholder: "Search order, client or CSM" });
  return (
    <>
    <div className="border-b px-4 py-2.5">{t.bar}</div>
    <ScrollTable label="Short-billed">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-muted/30">
            <th scope="col" className={cn(TH, "text-left")}>Order{t.filter("Order")} / CSM {t.filter("CSM")}</th>
            <th scope="col" className={cn(TH, "text-left")}>Client {t.filter("Client")}</th>
            <th scope="col" className={cn(TH, "text-right")}>Order value{t.filter("Order value")}</th>
            <th scope="col" className={cn(TH, "text-right")}>Billed{t.filter("Billed")}</th>
            <th scope="col" className={cn(TH, "text-right")}>Left to bill{t.filter("Left to bill")}</th>
            <th scope="col" className={cn(TH, "text-right")}>Last bill{t.filter("Last bill")}</th>
            <th scope="col" className={TH}><span className="sr-only">Action</span></th>
          </tr>
        </thead>
        <tbody>
          {t.rows.length === 0 && (
            <tr><td colSpan={7} className="p-6 text-center text-sm text-muted-foreground">Nothing matches.</td></tr>
          )}
          {t.rows.map((item) => (
            <LinkRow to="/accountant/billing/$id" params={{ id: String(item.id) }} key={item.id} className="border-b transition-colors last:border-0 hover:bg-muted/20">
              <OrderCell of={item} id={item.id} orderNo={item.order_no} csmId={item.csm_id} csmName={item.csm_name} />
              <td className="px-4 py-2.5 text-xs"><ClientName name={item.client_name} /></td>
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
    </>
  );
}

function OverdueTable({ items }: { items: OverdueBill[] }) {
  const t = useTableTools(items, { Order: (r) => r.order_no, Invoice: (r) => r.invoice_no, Due: { date: (r) => r.due_date }, Outstanding: { number: (r) => r.outstanding, unit: "₹" }, "Past due": { number: (r) => r.days_overdue, unit: "days" }, Client: (r) => r.client_name, CSM: (r) => r.csm_name }, { more: (r) => `${r.order_no} ${r.invoice_no}`, placeholder: "Search order, bill, client or CSM" });
  return (
    <>
    <div className="border-b px-4 py-2.5">{t.bar}</div>
    <ScrollTable label="Overdue">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-red-500/5">
            <th scope="col" className={cn(TH, "text-left")}>Order{t.filter("Order")} / CSM {t.filter("CSM")}</th>
            <th scope="col" className={cn(TH, "text-left")}>Client {t.filter("Client")}</th>
            <th scope="col" className={cn(TH, "text-left")}>Invoice{t.filter("Invoice")}</th>
            <th scope="col" className={cn(TH, "text-right")}>Due{t.filter("Due")}</th>
            <th scope="col" className={cn(TH, "text-right")}>Outstanding{t.filter("Outstanding")}</th>
            <th scope="col" className={cn(TH, "text-right")}>Past due{t.filter("Past due")}</th>
            <th scope="col" className={TH}><span className="sr-only">Action</span></th>
          </tr>
        </thead>
        <tbody>
          {t.rows.length === 0 && (
            <tr><td colSpan={7} className="p-6 text-center text-sm text-muted-foreground">Nothing matches.</td></tr>
          )}
          {t.rows.map((b) => (
            <LinkRow to="/accountant/billing/$id" params={{ id: String(b.order_id) }} key={b.invoice_id} className="border-b transition-colors last:border-0 hover:bg-red-500/5">
              <OrderCell of={b} id={b.order_id} orderNo={b.order_no} csmName={b.csm_name} />
              <td className="px-4 py-2.5 text-xs"><ClientName name={b.client_name} /></td>
              <td className="px-4 py-2.5 text-xs text-muted-foreground">{b.invoice_no}</td>
              <td className="whitespace-nowrap px-4 py-2.5 text-right text-xs text-muted-foreground">
                {format(new Date(b.due_date), "dd MMM yyyy")}
              </td>
              <td className={NUM}>{formatCurrency(b.outstanding)}</td>
              <td className="px-4 py-2.5 text-right">
                <AgingBadge days={b.days_overdue} thresholds={PAST_DUE} />
              </td>
              <ActionCell id={b.order_id} orderNo={b.order_no} label="Record payment" icon={IndianRupee} to="/accountant/payments/$id" />
            </LinkRow>
          ))}
        </tbody>
      </table>
      <AgingLegend thresholds={PAST_DUE} className="border-t px-4 py-2" />
    </ScrollTable>
    </>
  );
}

function TodayTable({ items }: { items: AcctCollection[] }) {
  const t = useTableTools(items, { Order: (r) => r.order_no, "Paid by": (r) => r.method ?? "", Received: { number: (r) => r.amount, unit: "₹" }, Client: (r) => r.client_name, "Recorded by": (r) => r.recorded_by ?? "" }, { more: (r) => `${r.order_no} ${r.method ?? ""}`, placeholder: "Search order, client or person" });
  return (
    <>
    <div className="border-b px-4 py-2.5">{t.bar}</div>
    <ScrollTable label="Today's collections">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-muted/30">
            <th scope="col" className={cn(TH, "text-left")}>Order{t.filter("Order")}</th>
            <th scope="col" className={cn(TH, "text-left")}>Client {t.filter("Client")}</th>
            <th scope="col" className={cn(TH, "text-left")}>Paid by{t.filter("Paid by")}</th>
            <th scope="col" className={cn(TH, "text-right")}>Received{t.filter("Received")}</th>
            <th scope="col" className={cn(TH, "text-left")}>Recorded by {t.filter("Recorded by")}</th>
          </tr>
        </thead>
        <tbody>
          {t.rows.length === 0 && (
            <tr><td colSpan={7} className="p-6 text-center text-sm text-muted-foreground">Nothing matches.</td></tr>
          )}
          {t.rows.map((p) => (
            <LinkRow to="/accountant/payments/$id" params={{ id: String(p.order_id) }} key={p.payment_id} className="border-b transition-colors last:border-0 hover:bg-muted/20">
              <OrderCell of={p} id={p.order_id} orderNo={p.order_no} />
              <td className="px-4 py-2.5 text-xs"><ClientName name={p.client_name} /></td>
              <td className="px-4 py-2.5 text-xs text-muted-foreground">{p.method ?? "—"}</td>
              <td className={cn(NUM, "text-emerald-700 dark:text-emerald-400")}>{formatCurrency(p.amount)}</td>
              <td className="px-4 py-2.5 text-xs text-muted-foreground">{p.recorded_by ?? "—"}</td>
            </LinkRow>
          ))}
        </tbody>
      </table>
    </ScrollTable>
    </>
  );
}
