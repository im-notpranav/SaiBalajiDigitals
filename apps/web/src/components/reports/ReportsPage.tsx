import { useState, type ComponentType, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useFy } from "@/lib/fy";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmailExportDialog } from "@/components/orders/EmailExportDialog";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { emailReport, exportReport, fetchReport, type ReportQuery, type ReportTab } from "@/api/reports";
import type { RowLinkTarget } from "@/hooks/useRowLink";
import { useAuth } from "@/lib/auth-store";
import { cn } from "@/lib/utils";
import {
  AllocationTab,
  CsmTab,
  MastersTab,
  MoneyTab,
  OrdersTab,
  PaymentsTab,
  ProductionTab,
  SystemTab,
  type TabProps,
} from "./tabs";
import { ReportFilters } from "./ReportFilters";
import type { ReportsSearch } from "./search";
import { DelayTab, LossTab, PrintingTab, TurnoverTab, WastageTab } from "./tabs-extra";
import { OutstandingTab, PendingOrdersTab } from "./tabs-open";

/** What each tab is called, what the dates mean on it, and which filters it takes. */
const TAB_INFO: Record<ReportTab, { label: string; dates: string; csm?: boolean; client?: boolean; operator?: boolean; /** Today's position: no date range. */ now?: boolean; view: ComponentType<TabProps> }> = {
  pending: {
    label: "Pending orders",
    dates: "Every open order not fully billed, as of now.",
    csm: true,
    client: true,
    now: true,
    view: PendingOrdersTab,
  },
  outstanding: {
    label: "Outstanding",
    dates: "Every bill not fully paid, as of now. Ageing counts from the invoice date.",
    csm: true,
    client: true,
    now: true,
    view: OutstandingTab,
  },
  printing: {
    label: "Printing",
    dates: "Lines started or finished between these dates. An operator sees only their own lines.",
    csm: true,
    client: true,
    operator: true,
    view: PrintingTab,
  },
  wastage: {
    label: "Printing wastage",
    dates: "Lines marked Reprint or Sample between these dates.",
    csm: true,
    client: true,
    view: WastageTab,
  },
  loss: {
    label: "Loss",
    dates: "Lines marked as loss between these dates, and orders closed with a loss remark.",
    csm: true,
    client: true,
    view: LossTab,
  },
  turnover: {
    label: "Turnover",
    dates: "Orders raised, invoices billed and payments received between these dates.",
    csm: true,
    client: true,
    view: TurnoverTab,
  },
  delay: {
    label: "Delay",
    dates: "Orders raised between these dates, with the days they spent in each stage.",
    csm: true,
    client: true,
    view: DelayTab,
  },
  orders: {
    label: "Orders",
    dates: "Orders created, and orders closed, between these dates. Open orders and stages are as of now.",
    csm: true,
    client: true,
    view: OrdersTab,
  },
  money: {
    label: "Money",
    dates: "Invoices billed and payments received between these dates. Outstanding and not-billed are as of now.",
    csm: true,
    client: true,
    view: MoneyTab,
  },
  csm: {
    label: "CSMs",
    dates: "Orders each person created between these dates, and field jobs running in them.",
    client: true,
    view: CsmTab,
  },
  production: {
    label: "Production",
    dates: "Items assigned or finished between these dates. Holds and unassigned items are as of now.",
    view: ProductionTab,
  },
  allocation: {
    label: "Field work",
    dates: "Field jobs, leave and overtime on the days between these dates.",
    view: AllocationTab,
  },
  payments: {
    label: "Payment requests",
    dates: "Requests raised, and requests paid, between these dates. Open requests are as of now.",
    csm: true,
    client: true,
    view: PaymentsTab,
  },
  masters: {
    label: "Master Library",
    dates: "Usage is for all time; “in range” counts orders between these dates.",
    view: MastersTab,
  },
  system: {
    label: "System",
    dates: "WhatsApp messages and recorded changes between these dates. Logins are as of now.",
    view: SystemTab,
  },
};

// ---------------------------------------------------------------------------------------

interface ReportsPageProps {
  /** The tabs this portal may see, in order. The API checks the role again. */
  tabs: ReportTab[];
  search: ReportsSearch;
  onSearch: (next: ReportsSearch) => void;
  title: string;
  description: string;
  crumbs: { label: string; to?: string }[];
  /** Left of the Excel button. */
  actions?: ReactNode;
  /** This portal's order page, so report rows open their order. */
  orderLink?: (id: number) => RowLinkTarget | null;
}

export function ReportsPage({ tabs, search, onSearch, title, description, crumbs, actions, orderLink }: ReportsPageProps) {
  // With no dates named, the financial year picked in the top bar (change list 2026-12-12 B).
  const picked = useFy();
  const fy = { from: picked.from, to: picked.lastDay };
  const tab = search.tab && tabs.includes(search.tab) ? search.tab : tabs[0]!;
  const info = TAB_INFO[tab];
  const from = search.from ?? fy.from;
  const to = search.to ?? fy.to;
  const query: ReportQuery = {
    from,
    to,
    csm: info.csm ? search.csm : undefined,
    client: info.client ? search.client : undefined,
    operator: info.operator ? search.operator : undefined,
  };
  const set = (next: Partial<ReportsSearch>) => onSearch({ ...search, ...next });

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["report", tab, query],
    queryFn: () => fetchReport(tab, query),
    // Keep the last figures on screen while new dates load, but never another tab's: each
    // tab's view reads its own shape.
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[1] === tab ? prev : undefined),
  });

  // Printing's own people download their report; sending one out is for the office.
  const role = useAuth().user?.role;
  const mayEmail = role !== undefined && role !== "PRODUCTION" && role !== "PRODUCTION_MANAGER";
  const [exporting, setExporting] = useState(false);
  const download = async () => {
    setExporting(true);
    try {
      await exportReport(tab, query);
    } catch (e: any) {
      toast.error("Couldn't build the Excel file", { description: e?.message });
    } finally {
      setExporting(false);
    }
  };

  const View = info.view;

  return (
    <>
      <PageHeader
        title={title}
        description={description}
        crumbs={crumbs}
        actions={
          <>
          {actions}
          {mayEmail && <EmailExportDialog key={tab} report={info.label} send={(mail) => emailReport(tab, query, mail)} />}
          <Button variant="outline" className="rounded-xl shadow-soft" onClick={download} disabled={exporting || isLoading}>
            {exporting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
            Excel
          </Button>
          </>
        }
      />

      {tabs.length > 1 && (
        <div role="tablist" aria-label="Report" className="mb-4 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] md:flex-wrap">
          {tabs.map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={t === tab}
              onClick={() => set({ tab: t })}
              className={cn(
                "min-h-10 shrink-0 rounded-lg border px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                t === tab
                  ? "border-primary bg-primary text-primary-foreground"
                  : "bg-card hover:border-primary",
              )}
            >
              {TAB_INFO[t].label}
            </button>
          ))}
        </div>
      )}

      <section className="mb-4" aria-label="Filters">
        <div className="grid grid-cols-2 gap-3 md:flex md:flex-wrap md:items-end">
          <ReportFilters search={search} onSearch={set} dates={!info.now} csm={!!info.csm} client={!!info.client} />
          {info.operator && (data?.operators?.length ?? 0) > 0 && (
            <label className="col-span-2 grid gap-1.5 md:col-span-1 md:w-52">
              <span className="text-xs font-semibold text-muted-foreground">Operator</span>
              <Select value={search.operator ? String(search.operator) : "all"} onValueChange={(v) => set({ operator: v === "all" ? undefined : Number(v) })}>
                <SelectTrigger aria-label="Operator">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Every operator</SelectItem>
                  {(data.operators as { id: number; name: string }[]).map((o) => (
                    <SelectItem key={o.id} value={String(o.id)}>
                      {o.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          )}
          {(search.csm || search.client || search.operator || search.from || search.to) && (
            <Button
              variant="ghost"
              size="sm"
              className="col-span-2 md:col-span-1"
              onClick={() => onSearch({ tab: search.tab })}
            >
              Reset
            </Button>
          )}
          {isFetching && !isLoading && <Loader2 className="h-4 w-4 animate-spin self-center text-muted-foreground" aria-label="Updating" />}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">{info.dates}</p>
      </section>

      {isLoading ? (
        <LoadingState label="Loading report…" />
      ) : error && !data ? (
        <ErrorState title="Couldn't load this report" error={error} onRetry={() => refetch()} />
      ) : data ? (
        <div className={cn("transition-opacity", isFetching && "opacity-60")}>
          <View data={data} orderLink={orderLink} />
        </div>
      ) : null}
    </>
  );
}
