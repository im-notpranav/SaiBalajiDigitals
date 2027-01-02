import { createFileRoute } from "@tanstack/react-router";
import type { ReportTab } from "@/api/reports";
import { PageTabs } from "@/components/common/PageTabs";
import { isBillReport, Register } from "@/components/reports/RegistersPage";
import { REGISTER_INDEX, TAB_INDEX } from "@/components/reports/report-index";
import { ReportsPage } from "@/components/reports/ReportsPage";
import { parseReportsSearch } from "@/components/reports/search";

export const Route = createFileRoute("/_portal/accountant/reports")({
  head: () => ({ meta: [{ title: "Financial Reports — SBD BMS" }] }),
  validateSearch: parseReportsSearch,
  component: Reports,
});

const TABS: ReportTab[] = ["money", "turnover", "payments"];
const BILLS = ["taxinvoices", "papers"] as const;

/**
 * The Money report: billed, received, outstanding and not yet billed. Rows open the billing page.
 * Payments is the payout register, read-only for Accounts (decision D-08).
 * Tax Invoice and Pending 2nd Invoice & GRN are the admins' own registers (owner, 2027-01-02).
 */
function Reports() {
  const navigate = Route.useNavigate();
  const search = Route.useSearch();
  const report = isBillReport(search.report) ? search.report : undefined;
  const tabBar = (
    <PageTabs
      label="Report"
      className="mb-4"
      tabs={[...TABS.map((key) => ({ key, label: TAB_INDEX[key].label })), ...BILLS.map((key) => ({ key, label: REGISTER_INDEX[key].label }))]}
      value={report ?? (search.tab && TABS.includes(search.tab) ? search.tab : TABS[0]!)}
      onChange={(key) => navigate({ search: { from: search.from, to: search.to, csm: search.csm, client: search.client, ...(isBillReport(key) ? { report: key } : { tab: key }) }, replace: true })}
    />
  );
  if (report) return <Register key={report} tab={report} search={search} onSearch={(next) => navigate({ search: next, replace: true })} crumb={{ label: "Reports", to: "/accountant/reports" }} tabs={tabBar} />;
  return (
    <ReportsPage
      tabs={TABS}
      tabBar={tabBar}
      search={search}
      onSearch={(next) => navigate({ search: next, replace: true })}
      title="Financial Reports"
      description="Billed, received, outstanding and not yet billed, and payouts to staff, for any dates."
      crumbs={[{ label: "Accountant" }, { label: "Reports" }]}
      orderLink={(id) => ({ to: "/accountant/billing/$id", params: { id: String(id) } })}
    />
  );
}
