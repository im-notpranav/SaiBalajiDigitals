import { createFileRoute } from "@tanstack/react-router";
import type { ReportTab } from "@/api/reports";
import { useAuth } from "@/lib/auth-store";
import { RegistersPage } from "@/components/reports/RegistersPage";
import { ReportsPage } from "@/components/reports/ReportsPage";
import { parseReportsSearch } from "@/components/reports/search";

export const Route = createFileRoute("/_portal/admin/reports")({
  head: () => ({ meta: [{ title: "Reports — SBD BMS" }] }),
  validateSearch: parseReportsSearch,
  component: AdminReports,
});

const OLDER: ReportTab[] = ["orders", "pending", "outstanding", "money", "turnover", "csm", "production", "printing", "wastage", "loss", "delay", "allocation", "payments", "masters", "system"];

/**
 * The registers for the admins and the Operations Head (owner, 2026-12-28), with the older tabs
 * behind "More reports". The Production Manager keeps the older tabs, without money. Both open on
 * the list of reports (owner, 2026-12-31).
 */
function AdminReports() {
  const navigate = Route.useNavigate();
  const { user } = useAuth();
  // The Production Manager sees no money, so not the tabs the API refuses them.
  const noMoney = user?.role === "OPERATION_MANAGER";
  const search = Route.useSearch();
  // WhatsApp, changes and logins are about the whole company, not one branch (owner, 2027-01-02).
  const older = user?.role === "BRANCH_MANAGER" ? OLDER.filter((t) => t !== "system") : OLDER;
  if (!noMoney && !search.tab)
    return (
      <RegistersPage
        search={search}
        onSearch={(next) => navigate({ search: next, replace: next.report === search.report })}
        isSuper={user?.role === "ADMIN" && !!user.is_super_admin}
        seesAttendance={user?.role === "ADMIN" || user?.role === "BRANCH_MANAGER"}
        older={older}
      />
    );
  return (
    <ReportsPage
      home="/admin/reports"
      tabs={noMoney ? ["orders", "csm", "production", "printing", "delay", "allocation", "masters", "system"] : older}
      search={search}
      onSearch={(next) => navigate({ search: next, replace: next.tab === search.tab })}
      title="Reports"
      description="Pick a report. Each one can be downloaded as Excel."
      crumbs={[]}
      orderLink={(id) => ({ to: "/admin/orders/$id", params: { id: String(id) } })}
    />
  );
}
