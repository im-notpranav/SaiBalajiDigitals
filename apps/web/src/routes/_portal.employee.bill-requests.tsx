import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import type { BillRequestView } from "@/api/accounts";
import { BillRequestTable, NotRequestedTable, toBillQuery, useBillRequests } from "@/components/billing/BillRequests";
import { ViewTabs } from "@/components/common/ViewTabs";
import { PageHeader } from "@/components/layout/PageHeader";

type View = "ask" | BillRequestView;
const VIEWS: { key: View; label: string }[] = [
  { key: "ask", label: "To request" },
  { key: "open", label: "With Accounts" },
  { key: "done", label: "Done" },
];

export const Route = createFileRoute("/_portal/employee/bill-requests")({
  validateSearch: (s: Record<string, unknown>): { view?: View } => (VIEWS.some((v) => v.key === s.view) ? { view: s.view as View } : {}),
  head: () => ({ meta: [{ title: "Bill Requests — SBD CRM" }] }),
  component: BillRequestsPage,
});

/** The CSM asks Accounts for the bills of installed work (owner, 2026-12-24). */
function BillRequestsPage() {
  const { view = "ask" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { data } = useBillRequests("open");
  const toBill = useQuery(toBillQuery);
  return (
    <>
      <PageHeader
        title="Bill Requests"
        description="Once a line is installed, ask Accounts for its bill. They make it and it shows on the order."
        crumbs={[{ label: "CSM" }, { label: "Bill Requests" }]}
      />
      <ViewTabs
        label="Bill requests"
        views={VIEWS}
        value={view}
        counts={{ ask: toBill.data?.orders.filter((r) => !r.request_id).length, ...data?.counts }}
        onChange={(v) => navigate({ search: { view: v }, replace: true })}
        className="mb-4"
      />
      {view === "ask" ? (
        <NotRequestedTable as="csm" onOpen={(id) => navigate({ to: "/employee/orders/$id", params: { id: String(id) } })} />
      ) : (
        <BillRequestTable key={view} view={view} as="csm" />
      )}
    </>
  );
}
