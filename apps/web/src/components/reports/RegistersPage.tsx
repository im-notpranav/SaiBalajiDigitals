import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Banknote, CalendarCheck2, ClipboardList, Coins, Download, FileCheck2, LayoutGrid, Loader2, Lock, ReceiptText, TrendingUp, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { downloadRegister, fetchRegister, type RegisterName, type RegisterQuery } from "@/api/registers";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { friendlyError } from "@/lib/friendly-error";
import { useFy } from "@/lib/fy";
import { cn } from "@/lib/utils";
import { AttendanceRegisterView } from "./AttendanceRegister";
import { ProductionCosts } from "./ProductionCosts";
import { ProfitLossView } from "./ProfitLoss";
import { ReportFilters } from "./ReportFilters";
import { ClosedView, OrderRegisterView, ReceivablesView, UnbilledView } from "./registers";
import type { RegisterTab, ReportsSearch } from "./search";

/** The Reports menu (owner, 2026-12-28). The older tabs are behind "More reports". */
const INFO: Record<RegisterTab, { label: string; about: string; icon: LucideIcon; takes: "dates" | "now" | "month" | "none"; superOnly?: boolean }> = {
  orders: { label: "Order Register", about: "Every order made in these dates, in every case, with its status today.", icon: ClipboardList, takes: "dates" },
  unbilled: { label: "Unbilled Work", about: "Orders with a number whose bill is not made yet, or not for all of it. As of now.", icon: ReceiptText, takes: "now" },
  receivables: { label: "Receivables", about: "Bills made but not fully paid. As of now.", icon: Banknote, takes: "now" },
  closed: { label: "Closed Register", about: "Every order closed in these dates: paid, free of cost, reprint, warranty, merged and the rest.", icon: FileCheck2, takes: "dates" },
  attendance: { label: "Attendance Register", about: "The field team, a month at a time.", icon: CalendarCheck2, takes: "month" },
  profit: { label: "Profit & Loss", about: "Orders closed in these dates. Only you can open this.", icon: TrendingUp, takes: "dates", superOnly: true },
  costs: { label: "Production costs", about: "", icon: Coins, takes: "none", superOnly: true },
};
const thisMonth = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);

export function RegistersPage({ search, onSearch, isSuper, seesAttendance }: { search: ReportsSearch; onSearch: (next: ReportsSearch) => void; isSuper: boolean; seesAttendance: boolean }) {
  const tabs = (Object.keys(INFO) as RegisterTab[]).filter((k) => (isSuper || !INFO[k].superOnly) && (seesAttendance || k !== "attendance"));
  const tab = search.report && tabs.includes(search.report) ? search.report : "orders";
  const info = INFO[tab];
  const fy = useFy();
  const set = (next: Partial<ReportsSearch>) => onSearch({ ...search, ...next, tab: undefined });
  const people = info.takes === "dates" || info.takes === "now";
  const query: RegisterQuery = {
    ...(info.takes === "dates" ? { from: search.from ?? fy.from, to: search.to ?? fy.lastDay } : {}),
    ...(info.takes === "month" ? { month: search.month ?? thisMonth() } : {}),
    ...(people ? { csm: search.csm, client: search.client } : {}),
  };
  const name = tab as RegisterName;
  const { data, isLoading, isFetching, error, refetch } = useQuery<any>({
    queryKey: ["register", tab, query],
    queryFn: () => fetchRegister(name, query),
    enabled: tab !== "costs",
    // Profit figures leave the browser's memory with the page.
    gcTime: tab === "profit" ? 0 : undefined,
    placeholderData: (prev: unknown, prevQuery: any) => (prevQuery?.queryKey[1] === tab ? prev : undefined),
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
        crumbs={[{ label: "Reports" }, { label: info.label }]}
        actions={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => onSearch({ tab: "orders" })}>
              <LayoutGrid className="mr-2 h-4 w-4" /> More reports
            </Button>
            {tab !== "costs" && (
              <Button className="rounded-xl" onClick={download} disabled={saving || isLoading}>
                {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />} Download Excel
              </Button>
            )}
          </>
        }
      />
      <div role="tablist" aria-label="Report" className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-7">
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
              onClick={() => set({ report: k })}
              className={cn(
                "flex min-h-12 items-center gap-2.5 rounded-xl border px-3 py-2 text-left text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                on ? "border-[#1d6ff2] bg-[#1d6ff2] text-white" : "bg-card hover:border-[#1d6ff2]",
              )}
            >
              <Icon className={cn("h-5 w-5 shrink-0", !on && (superOnly ? "text-[#ff7a00]" : "text-[#1d6ff2]"))} aria-hidden />
              <span className="min-w-0 flex-1 leading-tight">{label}</span>
              {superOnly && <Lock className="h-3.5 w-3.5 shrink-0 opacity-70" aria-label="Only you" />}
            </button>
          );
        })}
      </div>
      {info.takes !== "none" && (
        <section className="surface-panel mb-4 p-3 sm:p-4">
          <div className="grid grid-cols-2 gap-3 md:flex md:flex-wrap md:items-end">
            {people && <ReportFilters search={search} onSearch={set} dates={info.takes === "dates"} csm client />}
            {info.takes === "month" && (
              <label className="col-span-2 grid gap-1.5 md:w-52">
                <span className="text-xs font-semibold text-muted-foreground">Month</span>
                <Input type="month" value={search.month ?? thisMonth()} max={thisMonth()} onChange={(e) => e.target.value && set({ month: e.target.value })} />
              </label>
            )}
            {(search.csm || search.client || search.from || search.to || search.month) && (
              <Button variant="ghost" size="sm" onClick={() => onSearch({ report: tab })}>
                Reset
              </Button>
            )}
            {isFetching && !isLoading && <Loader2 className="h-4 w-4 animate-spin self-center text-muted-foreground" aria-label="Updating" />}
          </div>
          <p className="mt-3 text-sm text-muted-foreground">{info.about}</p>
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
          {tab === "orders" && <OrderRegisterView data={data} />}
          {tab === "unbilled" && <UnbilledView data={data} />}
          {tab === "receivables" && <ReceivablesView data={data} />}
          {tab === "closed" && <ClosedView data={data} />}
          {tab === "attendance" && <AttendanceRegisterView data={data} />}
          {tab === "profit" && <ProfitLossView data={data} onCosts={() => set({ report: "costs" })} />}
        </div>
      ) : null}
    </>
  );
}
