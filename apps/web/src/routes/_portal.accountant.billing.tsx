import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { BellRing, IndianRupee, Receipt } from "lucide-react";
import type { BillRequestView } from "@/api/accounts";
import { BillRequestTable, NotRequestedTable, toBillQuery, useBillRequests } from "@/components/billing/BillRequests";
import { ViewTabs } from "@/components/common/ViewTabs";
import { formatCurrency } from "@/components/dashboard/DashboardBits";
import { KpiCard } from "@/components/kpi/KpiCard";
import { PageHeader } from "@/components/layout/PageHeader";

type View = "unasked" | BillRequestView;
const VIEWS: { key: View; label: string }[] = [
  { key: "open", label: "Requested" },
  { key: "unasked", label: "Not requested" },
  { key: "done", label: "Done" },
];

export const Route = createFileRoute("/_portal/accountant/billing")({
  validateSearch: (s: Record<string, unknown>): { view?: View; csm?: number } => ({
    ...(VIEWS.some((v) => v.key === s.view) ? { view: s.view as View } : {}),
    ...(Number.isSafeInteger(Number(s.csm)) && Number(s.csm) > 0 ? { csm: Number(s.csm) } : {}),
  }),
  head: () => ({ meta: [{ title: "Pending Invoicing — SBD CRM" }] }),
  component: PendingInvoicing,
});

/**
 * Pending Invoicing (owner, 2026-12-24): the bills CSMs asked for, which the accountant makes
 * here, and the installed orders nobody has asked about, whose CSMs can be reminded. A cash
 * customer's order never shows: the system bills it when installed.
 */
function PendingInvoicing() {
  const { view = "open", csm } = Route.useSearch();
  const navigate = Route.useNavigate();
  const requests = useBillRequests("open");
  const toBill = useQuery(toBillQuery);
  const orders = toBill.data?.orders ?? [];
  const unasked = orders.filter((r) => !r.request_id);

  return (
    <>
      <PageHeader
        title="Pending Invoicing"
        description="Make the bills CSMs asked for, and remind them about the rest."
        crumbs={[{ label: "Accountant" }, { label: "Pending Invoicing" }]}
      />
      <div className="mb-4 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
        <KpiCard label="Bills to make" value={requests.data?.counts.open ?? "…"} icon={Receipt} accent="orange" />
        <KpiCard label="Not requested yet" value={toBill.data ? unasked.length : "…"} icon={BellRing} accent="info" />
        <KpiCard label="Can be billed now" value={toBill.data ? formatCurrency(toBill.data.total) : "…"} icon={IndianRupee} accent="primary" />
      </div>
      <ViewTabs
        label="Pending invoicing"
        views={VIEWS}
        value={view}
        counts={{ ...requests.data?.counts, unasked: toBill.data && unasked.length }}
        onChange={(key) => navigate({ search: { view: key }, replace: true })}
        className="mb-4"
      />
      {view === "unasked" ? (
        <NotRequestedTable
          as="accounts"
          csm={csm}
          onClearCsm={() => navigate({ search: { view }, replace: true })}
          onOpen={(id) => navigate({ to: "/accountant/billing/$id", params: { id: String(id) } })}
        />
      ) : (
        <BillRequestTable key={view} view={view} as="accounts" />
      )}
    </>
  );
}
