import { createFileRoute } from "@tanstack/react-router";
import type { BillRequestView } from "@/api/accounts";
import { BillRequestTable, useBillRequests } from "@/components/billing/BillRequests";
import { ViewTabs } from "@/components/common/ViewTabs";
import { PageHeader } from "@/components/layout/PageHeader";

const VIEWS: { key: BillRequestView; label: string }[] = [
  { key: "open", label: "To send" },
  { key: "submitted", label: "With Accounts" },
  { key: "done", label: "Done" },
];

export const Route = createFileRoute("/_portal/employee/bill-requests")({
  validateSearch: (s: Record<string, unknown>): { view?: BillRequestView } => (VIEWS.some((v) => v.key === s.view) ? { view: s.view as BillRequestView } : {}),
  head: () => ({ meta: [{ title: "Bill Requests — SBD CRM" }] }),
  component: BillRequestsPage,
});

/** The bills Accounts is waiting for from this CSM (owner, 2026-12-22). */
function BillRequestsPage() {
  const { view = "open" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { data } = useBillRequests(view);
  return (
    <>
      <PageHeader
        title="Bill Requests"
        description="Accounts asks for these bills. Open one, enter the bill and attach it."
        crumbs={[{ label: "CSM" }, { label: "Bill Requests" }]}
      />
      <ViewTabs label="Bill requests" views={VIEWS} value={view} counts={data?.counts} onChange={(v) => navigate({ search: { view: v }, replace: true })} className="mb-4" />
      <BillRequestTable view={view} as="csm" />
    </>
  );
}
