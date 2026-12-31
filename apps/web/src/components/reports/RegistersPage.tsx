import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Banknote, CalendarCheck2, ClipboardCheck, ClipboardList, Coins, Download, FileCheck2, Gift, LayoutGrid, Loader2, Lock, Printer, ReceiptText, Target, TrendingUp, WalletCards, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { downloadRegister, emailRegister, fetchRegister, type RegisterName, type RegisterQuery } from "@/api/registers";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmailExportDialog } from "@/components/orders/EmailExportDialog";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { friendlyError } from "@/lib/friendly-error";
import { useFy } from "@/lib/fy";
import { cn } from "@/lib/utils";
import { AttendanceRegisterView } from "./AttendanceRegister";
import { BookTotals, BookView } from "./BookView";
import { ClientDashboard, ClientsView, CustomerPage, OverdueView, PendingReport } from "./book-dashboards";
import { ProductionCosts } from "./ProductionCosts";
import { ProfitLossView } from "./ProfitLoss";
import { ReportFilters } from "./ReportFilters";
import { ClosedView, OrderRegisterView, ReceivablesView, UnbilledView } from "./registers";
import type { RegisterTab, RegisterView, ReportsSearch } from "./search";

/** The Reports menu (owner, 2026-12-28). The older tabs are behind "More reports". */
const INFO: Record<RegisterTab, { label: string; about: string; icon: LucideIcon; takes: "dates" | "now" | "month" | "none"; superOnly?: boolean }> = {
  orders: { label: "Order Register", about: "Every order made in these dates, in every case, with its status today.", icon: ClipboardList, takes: "dates" },
  unbilled: { label: "Pending Orders", about: "Orders with a number whose bill is not made yet, or not for all of it. As of now.", icon: ReceiptText, takes: "now" },
  receivables: { label: "Outstanding", about: "Bills made but not fully paid, by how long ago they were billed. As of now.", icon: Banknote, takes: "now" },
  closed: { label: "Closed Orders", about: "Every order closed in these dates: paid, free of cost, reprint, warranty, merged and the rest.", icon: FileCheck2, takes: "dates" },
  loss: { label: "Loss Orders", about: "Orders closed in these dates with work nobody paid for: free of cost, reprint, warranty, sample and the rest.", icon: Gift, takes: "dates" },
  expenses: { label: "Expenses", about: "Money paid out on payment requests in these dates, what was spent of it, and what is audited.", icon: WalletCards, takes: "dates" },
  printing: { label: "Printing", about: "Every line printed in these dates, on which machine and by whom.", icon: Printer, takes: "dates" },
  targets: { label: "CSM Targets", about: "Each CSM's billing against the target in these months, and the incentive. Bills before GST, less credit notes.", icon: Target, takes: "dates" },
  review: { label: "CSM Monthly Review", about: "Billing, credit notes and wastage of the month. Money to collect, pending work, 2nd copies and GRNs are as of today.", icon: ClipboardCheck, takes: "month" },
  attendance: { label: "Attendance Register", about: "The field team, a month at a time.", icon: CalendarCheck2, takes: "month" },
  profit: { label: "Profit & Loss", about: "Orders closed in these dates. Only you can open this.", icon: TrendingUp, takes: "dates", superOnly: true },
  costs: { label: "Production costs", about: "", icon: Coins, takes: "none", superOnly: true },
};
/** The ways to see each report. The first is the one it opens on. */
const VIEWS: Partial<Record<RegisterTab, [RegisterView, string][]>> = {
  orders: [["simple", "Simple"], ["detailed", "Detailed"], ["overview", "Status"]],
  unbilled: [["report", "CSM Report"], ["simple", "Simple"], ["detailed", "Detailed"], ["overview", "Work Progress"]],
  receivables: [["dashboard", "Dashboard"], ["clients", "Clients"], ["overdue", "Overdue 60+"], ["customer", "Customer Page"], ["simple", "Simple"], ["detailed", "Detailed"], ["overview", "Due Dates"]],
  closed: [["simple", "Simple"], ["detailed", "Detailed"], ["overview", "How They Closed"]],
  loss: [["simple", "Simple"], ["detailed", "Detailed"], ["totals", "Totals"]],
  expenses: [["simple", "Simple"], ["detailed", "Detailed"], ["totals", "Totals And Banks"]],
  printing: [["simple", "Simple"], ["detailed", "Detailed"], ["totals", "Totals"]],
  targets: [["simple", "Simple"], ["detailed", "Month By Month"], ["totals", "Quarters And Top 10"]],
  review: [["simple", "Simple"], ["detailed", "By Client"], ["totals", "Top 10 And Outstanding"]],
};
/** Which rows of the owner's formats a view stands on; the overviews have figures of their own. */
const ROWS: Record<RegisterView, RegisterQuery["view"]> = { simple: "simple", report: "simple", totals: "simple", detailed: "detailed", dashboard: "detailed", clients: "detailed", overdue: "detailed", customer: "detailed", overview: undefined };
const thisMonth = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);
/** The review meeting is about the month that is over. */
const lastMonth = () => {
  const d = new Date(`${thisMonth()}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};

export function RegistersPage({ search, onSearch, isSuper, seesAttendance }: { search: ReportsSearch; onSearch: (next: ReportsSearch) => void; isSuper: boolean; seesAttendance: boolean }) {
  const tabs = (Object.keys(INFO) as RegisterTab[]).filter((k) => (isSuper || !INFO[k].superOnly) && (seesAttendance || k !== "attendance"));
  const tab = search.report && tabs.includes(search.report) ? search.report : "orders";
  const info = INFO[tab];
  const fy = useFy();
  const set = (next: Partial<ReportsSearch>) => onSearch({ ...search, ...next, tab: undefined });
  const views = VIEWS[tab];
  const view = views?.find(([v]) => v === search.view)?.[0] ?? views?.[0][0];
  // These two are about CSMs: a client filter would have nothing to narrow.
  const csmOnly = tab === "targets" || tab === "review";
  const month = search.month ?? (tab === "review" ? lastMonth() : thisMonth());
  const people = csmOnly || info.takes === "dates" || info.takes === "now";
  const query: RegisterQuery = {
    ...(info.takes === "dates" ? { from: search.from ?? fy.from, to: search.to ?? fy.lastDay } : {}),
    ...(info.takes === "month" ? { month } : {}),
    ...(people ? { csm: search.csm, client: csmOnly ? undefined : search.client } : {}),
    ...(view && ROWS[view] ? { view: ROWS[view] } : {}),
  };
  const name = tab as RegisterName;
  const { data, isLoading, isFetching, error, refetch } = useQuery<any>({
    queryKey: ["register", tab, query],
    queryFn: () => fetchRegister(name, query),
    enabled: tab !== "costs",
    // Profit figures leave the browser's memory with the page.
    gcTime: tab === "profit" ? 0 : undefined,
    placeholderData: (prev: unknown, prevQuery: any) => (prevQuery?.queryKey[1] === tab && prevQuery?.queryKey[2]?.view === query.view ? prev : undefined),
  });
  const [saving, setSaving] = useState(false);
  const download = async () => {
    setSaving(true);
    try {
      await downloadRegister(name, query);
    } catch (e) {
      toast.error("Couldn't build the Excel file", { description: friendlyError(e) });
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <PageHeader
        title="Reports"
        description={info.about || undefined}
        actions={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => onSearch({ tab: "orders" })}>
              <LayoutGrid className="mr-2 h-4 w-4" /> More reports
            </Button>
            {tab !== "costs" && tab !== "profit" && <EmailExportDialog key={tab} report={info.label} send={(mail) => emailRegister(name, query, mail)} />}
            {tab !== "costs" && (
              <Button className="rounded-xl" onClick={download} disabled={saving || isLoading}>
                {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />} Download Excel
              </Button>
            )}
          </>
        }
      />
      <div role="tablist" aria-label="Report" className="mb-4 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] md:flex-wrap">
        {tabs.map((k) => {
          const { icon: Icon, label, superOnly } = INFO[k];
          const on = k === tab;
          return (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={on}
              tabIndex={on ? 0 : -1}
              onClick={() => set({ report: k, view: undefined })}
              className={cn(
                "flex min-h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                on ? "border-[#1d6ff2] bg-[#1d6ff2] text-white" : "bg-card hover:border-[#1d6ff2]",
              )}
            >
              <Icon className={cn("h-4 w-4 shrink-0", !on && (superOnly ? "text-[#ff7a00]" : "text-[#1d6ff2]"))} aria-hidden />
              {label}
              {superOnly && <Lock className="h-3.5 w-3.5 shrink-0 opacity-70" aria-label="Only you" />}
            </button>
          );
        })}
      </div>
      {info.takes !== "none" && (
        <section className="mb-4" aria-label="Filters">
          <div className="grid grid-cols-2 gap-3 md:flex md:flex-wrap md:items-end">
            {people && <ReportFilters search={search} onSearch={set} dates={info.takes === "dates"} csm client={!csmOnly} />}
            {info.takes === "month" && (
              <label className="col-span-2 grid gap-1.5 md:w-52">
                <span className="text-xs font-semibold text-muted-foreground">Month</span>
                <Input type="month" value={month} max={thisMonth()} onChange={(e) => e.target.value && set({ month: e.target.value })} />
              </label>
            )}
            {(search.csm || search.client || search.from || search.to || search.month) && (
              <Button variant="ghost" size="sm" onClick={() => onSearch({ report: tab, view: search.view })}>
                Reset
              </Button>
            )}
            {isFetching && !isLoading && <Loader2 className="h-4 w-4 animate-spin self-center text-muted-foreground" aria-label="Updating" />}
          </div>
        </section>
      )}
      {views && (
        <div role="group" aria-label="View" className="mb-4 inline-flex max-w-full flex-wrap gap-1 rounded-xl bg-[#1d6ff2]/[0.08] p-1">
          {views.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={key === view}
              onClick={() => set({ report: tab, view: key })}
              className={cn(
                "min-h-9 rounded-lg px-3.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                key === view ? "bg-[#ff7a00] text-white" : "hover:bg-[#1d6ff2]/15",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {tab === "costs" ? (
        <ProductionCosts />
      ) : isLoading ? (
        <LoadingState label="Loading the report…" />
      ) : error && !data ? (
        <ErrorState title="Couldn't load this report" error={error} onRetry={() => refetch()} />
      ) : data ? (
        <div className={cn("transition-opacity", isFetching && "opacity-60")}>
          {(view === "simple" || view === "detailed") && <BookView key={`${tab}-${view}`} name={name} simple={view === "simple"} data={data} isSuper={isSuper} />}
          {view === "totals" && <BookTotals data={data} />}
          {view === "report" && <PendingReport data={data} />}
          {view === "dashboard" && <ClientDashboard data={data} />}
          {view === "clients" && <ClientsView data={data} />}
          {view === "overdue" && <OverdueView data={data} />}
          {view === "customer" && <CustomerPage data={data} />}
          {view === "overview" && tab === "orders" && <OrderRegisterView data={data} />}
          {view === "overview" && tab === "unbilled" && <UnbilledView data={data} />}
          {view === "overview" && tab === "receivables" && <ReceivablesView data={data} />}
          {view === "overview" && tab === "closed" && <ClosedView data={data} />}
          {tab === "attendance" && <AttendanceRegisterView data={data} />}
          {tab === "profit" && <ProfitLossView data={data} onCosts={() => set({ report: "costs" })} />}
        </div>
      ) : null}
    </>
  );
}
