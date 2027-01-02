import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { downloadRegister, emailRegister, fetchRegister, type RegisterName, type RegisterQuery } from "@/api/registers";
import type { ReportTab } from "@/api/reports";
import { PageIndex, PageSwitch } from "@/components/common/PageIndex";
import { PageTabs } from "@/components/common/PageTabs";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmailExportDialog } from "@/components/orders/EmailExportDialog";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { monthSpanLabel, thisAttendanceMonth } from "@/lib/attendance-month";
import { friendlyError } from "@/lib/friendly-error";
import { useFy } from "@/lib/fy";
import { cn } from "@/lib/utils";
import { AttendanceRegisterView } from "./AttendanceRegister";
import { BookTotals, BookView } from "./BookView";
import { ClientDashboard, ClientsView, CustomerPage, OverdueView, PendingReport } from "./book-dashboards";
import { PapersReport } from "./PapersReport";
import { ProductionCosts } from "./ProductionCosts";
import { ProfitLossView } from "./ProfitLoss";
import { REGISTER_INDEX, registerGroups, tabGroups } from "./report-index";
import { ReportFilters } from "./ReportFilters";
import { ClosedView, OrderRegisterView, ReceivablesView, UnbilledView } from "./registers";
import type { RegisterTab, RegisterView, ReportsSearch } from "./search";

/** What each report covers, under its title, and which filter it takes. Names are in report-index. */
const INFO: Record<RegisterTab, { about: string; takes: "dates" | "now" | "month" | "none" }> = {
  orders: { about: "Every order made in these dates, in every case, with its status today.", takes: "dates" },
  unbilled: { about: "Orders with a number whose bill is not made yet, or not for all of it. As of now.", takes: "now" },
  receivables: { about: "Bills made but not fully paid, by how long ago they were billed. As of now.", takes: "now" },
  taxinvoices: { about: "Every bill of these dates, cash bills too. Billed, received and pending are after credit notes.", takes: "dates" },
  papers: { about: "Bills whose signed 2nd invoice or GRN has not come back, by days from the bill's date. As of now. Cash bills are left out.", takes: "now" },
  closed: { about: "Every order closed in these dates: paid, free of cost, reprint, warranty, merged and the rest.", takes: "dates" },
  loss: { about: "Orders closed in these dates with work nobody paid for: free of cost, reprint, warranty, sample and the rest.", takes: "dates" },
  expenses: { about: "Money paid out on payment requests in these dates, what was spent of it, and what is audited.", takes: "dates" },
  printing: { about: "Every line printed in these dates, on which machine and by whom.", takes: "dates" },
  targets: { about: "Each CSM's billing against the target in these months, and the incentive. Bills before GST, less credit notes.", takes: "dates" },
  review: { about: "Billing, credit notes and wastage of the month. Money to collect, pending work, 2nd copies and GRNs are as of today.", takes: "month" },
  attendance: { about: "Everyone, a month at a time, from the 21st to the 20th.", takes: "month" },
  profit: { about: "Orders closed in these dates. Only you can open this.", takes: "dates" },
  costs: { about: "What each line item costs to make, and the fixed costs of each month. Only you can open this.", takes: "none" },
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
  taxinvoices: [["detailed", "Bills"], ["totals", "Totals"]],
  papers: [["simple", "CSM Report"], ["detailed", "All Bills"]],
  review: [["simple", "Simple"], ["detailed", "Detailed"], ["totals", "Top 10 And Outstanding"]],
};
/** Which rows of the owner's formats a view stands on; the overviews have figures of their own. */
const ROWS: Record<RegisterView, RegisterQuery["view"]> = { simple: "simple", report: "simple", totals: "simple", detailed: "detailed", dashboard: "detailed", clients: "detailed", overdue: "detailed", customer: "detailed", overview: undefined };
/** Reports whose names of totals open the lines behind them (owner, 2027-01-02): the lines come with the totals. */
const OPENS: Partial<Record<RegisterTab, { noun: string; yellow?: boolean }>> = { loss: { noun: "line" }, taxinvoices: { noun: "bill", yellow: true } };
const thisMonth = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);
/** The review meeting is about the month that is over. */
const lastMonth = () => {
  const d = new Date(`${thisMonth()}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};

/** The Reports menu (owner, 2026-12-28): the list of reports, or the one that is open. */
export function RegistersPage({ search, onSearch, isSuper, seesAttendance, older }: { search: ReportsSearch; onSearch: (next: ReportsSearch) => void; isSuper: boolean; seesAttendance: boolean; older: ReportTab[] }) {
  const groups = registerGroups((k) => (isSuper || !REGISTER_INDEX[k].onlyYou) && (seesAttendance || k !== "attendance"));
  const open = groups.flatMap((g) => g.items).find((i) => i.key === search.report)?.key;
  return open ? <Register key={open} tab={open} groups={groups} search={search} onSearch={onSearch} isSuper={isSuper} crumb={{ label: "Reports", to: "/admin/reports" }} /> : <ReportList groups={groups} older={older} />;
}

/** Every report by name. The ones from before 2026-12-28 are folded away under them. */
function ReportList({ groups, older }: { groups: ReturnType<typeof registerGroups>; older: ReportTab[] }) {
  return (
    <>
      <PageHeader title="Reports" description="Pick a report. Each one can be downloaded as Excel." />
      <PageIndex groups={groups} searchOf={(report) => ({ report })} />
      <details className="mt-6 border-t pt-4">
        <summary className="min-h-9 cursor-pointer text-sm font-semibold text-primary">More reports ({older.length})</summary>
        <div className="mt-3">
          <PageIndex groups={tabGroups(older)} searchOf={(tab) => ({ tab })} />
        </div>
      </details>
    </>
  );
}

/** The reports that the Accountant and the CSMs open too, from pages of their own (owner, 2027-01-02). */
export const isBillReport = (tab: unknown): tab is "taxinvoices" | "papers" => tab === "taxinvoices" || tab === "papers";

interface RegisterProps {
  tab: RegisterTab;
  search: ReportsSearch;
  onSearch: (next: ReportsSearch) => void;
  isSuper?: boolean;
  /** The page it was opened from. */
  crumb: { label: string; to: string };
  /** The other reports to go to from here, for a page with many. */
  groups?: ReturnType<typeof registerGroups>;
  /** Or that page's own tabs, under the title. */
  tabs?: ReactNode;
  /** A CSM's own bills: there is no one else to pick. */
  own?: boolean;
}
export function Register({ tab, groups, search, onSearch, isSuper = false, crumb, tabs, own }: RegisterProps) {
  const info = INFO[tab];
  const fy = useFy();
  const set = (next: Partial<ReportsSearch>) => onSearch({ ...search, ...next, tab: undefined });
  const views = VIEWS[tab];
  const view = views?.find(([v]) => v === search.view)?.[0] ?? views?.[0][0];
  // These two are about CSMs: a client filter would have nothing to narrow.
  const csmOnly = tab === "targets" || tab === "review";
  // Attendance has months of its own, from the 21st to the 20th.
  const now = tab === "attendance" ? thisAttendanceMonth() : thisMonth();
  const month = search.month ?? (tab === "review" ? lastMonth() : now);
  const people = !own && (csmOnly || info.takes === "dates" || info.takes === "now");
  // These views pick a CSM or a client themselves. The page's own two show only while one is set.
  const picksItself = tab === "receivables" && (view === "dashboard" || view === "customer") && !search.csm && !search.client;
  const query: RegisterQuery = {
    ...(info.takes === "dates" ? { from: search.from ?? fy.from, to: search.to ?? fy.lastDay } : {}),
    ...(info.takes === "month" ? { month } : {}),
    ...(people ? { csm: search.csm, client: csmOnly ? undefined : search.client } : {}),
    ...(view && ROWS[view] ? { view: OPENS[tab] && view === "totals" ? "detailed" : ROWS[view] } : {}),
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
        title={REGISTER_INDEX[tab].label}
        description={info.about}
        crumbs={[crumb, { label: REGISTER_INDEX[tab].label }]}
        actions={
          <>
            {groups && <PageSwitch label="Open another report" groups={groups} value={tab} onChange={(report) => set({ report, view: undefined })} />}
            {tab !== "costs" && (
              <Button className="rounded-xl" onClick={download} disabled={saving || isLoading}>
                {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />} Excel
              </Button>
            )}
          </>
        }
      />
      {tabs}
      {views && <PageTabs label="Ways to see this report" className="mb-4" tabs={views.map(([key, label]) => ({ key, label }))} value={view!} onChange={(v) => set({ report: tab, view: v })} />}
      {info.takes !== "none" && !picksItself && (people || info.takes !== "now") && (
        <section className="mb-4" aria-label="Filters">
          <div className="grid grid-cols-2 gap-3 md:flex md:flex-wrap md:items-end">
            {(people || info.takes === "dates") && <ReportFilters search={search} onSearch={set} dates={info.takes === "dates"} csm={people} client={people && !csmOnly} />}
            {info.takes === "month" && (
              <label className="col-span-2 grid gap-1.5 md:w-52">
                <span className="text-xs font-semibold text-muted-foreground">Month{tab === "attendance" && `, ${monthSpanLabel(month)}`}</span>
                <Input type="month" value={month} max={now} onChange={(e) => e.target.value && set({ month: e.target.value })} />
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
      {tab === "costs" ? (
        <ProductionCosts />
      ) : isLoading ? (
        <LoadingState label="Loading the report…" />
      ) : error && !data ? (
        <ErrorState title="Couldn't load this report" error={error} onRetry={() => refetch()} />
      ) : data ? (
        <div className={cn("transition-opacity", isFetching && "opacity-60")}>
          {tab === "papers" && view === "simple" && <PapersReport data={data} />}
          {(view === "detailed" || (view === "simple" && tab !== "papers")) && <BookView key={`${tab}-${view}`} name={name} simple={view === "simple"} data={data} isSuper={isSuper} />}
          {view === "totals" && <BookTotals data={data} opens={OPENS[tab]} />}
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
