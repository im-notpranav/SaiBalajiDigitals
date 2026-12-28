import { createFileRoute } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth-store";
import { ArrowLeft } from "lucide-react";
import { RegistersPage } from "@/components/reports/RegistersPage";
import { ReportsPage } from "@/components/reports/ReportsPage";
import { Button } from "@/components/ui/button";
import { parseReportsSearch } from "@/components/reports/search";

export const Route = createFileRoute("/_portal/admin/reports")({
  head: () => ({ meta: [{ title: "Reports — SBD CRM" }] }),
  validateSearch: parseReportsSearch,
  component: AdminReports,
});

/**
 * The registers for the admins and the Operations Head (owner, 2026-12-28), with the older tabs
 * behind "More reports". The Production Manager keeps the older tabs, without money.
 */
function AdminReports() {
  const navigate = Route.useNavigate();
  const { user } = useAuth();
  // The Production Manager sees no money, so not the tabs the API refuses them.
  const noMoney = user?.role === "OPERATION_MANAGER";
  const search = Route.useSearch();
  if (!noMoney && !search.tab)
    return (
      <RegistersPage
        search={search}
        onSearch={(next) => navigate({ search: next, replace: !next.tab })}
        isSuper={user?.role === "ADMIN" && !!user.is_super_admin}
        seesAttendance={user?.role === "ADMIN"}
      />
    );
  return (
    <ReportsPage
      actions={
        !noMoney && (
          <Button variant="outline" className="rounded-xl" onClick={() => navigate({ search: {} })}>
            <ArrowLeft className="mr-2 h-4 w-4" /> Main reports
          </Button>
        )
      }
      tabs={
        noMoney
          ? ["orders", "csm", "production", "printing", "delay", "allocation", "masters", "system"]
          : ["orders", "pending", "outstanding", "money", "turnover", "csm", "production", "printing", "wastage", "loss", "delay", "allocation", "payments", "masters", "system"]
      }
      search={search}
      onSearch={(search) => navigate({ search, replace: true })}
      title={noMoney ? "Reports" : "More reports"}
      description="Orders, money, people, field work, payment requests and the Master Library, for any dates."
      crumbs={[{ label: "Reports" }, { label: "Reports" }]}
      orderLink={(id) => ({ to: "/admin/orders/$id", params: { id: String(id) } })}
    />
  );
}
