import { createFileRoute } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth-store";
import { ReportsPage } from "@/components/reports/ReportsPage";
import { parseReportsSearch } from "@/components/reports/search";

export const Route = createFileRoute("/_portal/admin/reports")({
  head: () => ({ meta: [{ title: "Reports — SBD CRM" }] }),
  validateSearch: parseReportsSearch,
  component: AdminReports,
});

/** Every report, for the admin and the Operation Manager. Rows open the order. */
function AdminReports() {
  const navigate = Route.useNavigate();
  const { user } = useAuth();
  // The Production Manager sees no money, so not the tabs the API refuses them.
  const noMoney = user?.role === "OPERATION_MANAGER";
  return (
    <ReportsPage
      tabs={
        noMoney
          ? ["orders", "csm", "production", "printing", "delay", "allocation", "masters", "system"]
          : ["orders", "pending", "outstanding", "money", "turnover", "csm", "production", "printing", "wastage", "loss", "delay", "allocation", "payments", "masters", "system"]
      }
      search={Route.useSearch()}
      onSearch={(search) => navigate({ search, replace: true })}
      title="Reports"
      description="Orders, money, people, field work, payment requests and the Master Library, for any dates."
      crumbs={[{ label: "Reports" }, { label: "Reports" }]}
      orderLink={(id) => ({ to: "/admin/orders/$id", params: { id: String(id) } })}
    />
  );
}
