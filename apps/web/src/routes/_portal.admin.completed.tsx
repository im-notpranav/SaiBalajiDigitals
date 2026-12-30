import { BranchTag } from "@/components/orders/BranchTag";
import { createFileRoute } from "@tanstack/react-router";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { fetchWorkJobs, formatJobDates, jobPlace } from "@/api/allocation";
import { teamLine } from "@/components/allocation/JobBits";
import { ClientName } from "@/components/common/ClientName";
import { useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { ScrollTable } from "@/components/dashboard/DashboardBits";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { useAuth } from "@/lib/auth-store";
import { useFy } from "@/lib/fy";
import { PageHeader } from "@/components/layout/PageHeader";
import { CompletedOrders } from "@/components/orders/CompletedOrders";
import { parseOrdersSearch } from "@/components/orders/orders-search";

export const Route = createFileRoute("/_portal/admin/completed")({
  head: () => ({ meta: [{ title: "Completed — SBD BMS" }] }),
  validateSearch: parseOrdersSearch,
  component: AdminCompleted,
});

/** Orders finished (for the Production Manager, fully installed) and field jobs completed. */
function AdminCompleted() {
  const search = Route.useSearch();
  const manager = useAuth().user?.role === "OPERATION_MANAGER";
  const [view, setView] = useState<"orders" | "jobs">("orders");
  return (
    <>
      <PageHeader
        title="Completed"
        description={manager ? "Orders with every store installed, and field jobs done." : "Orders paid in full or closed, and field jobs done."}
        crumbs={[{ label: "Orders" }, { label: "Completed" }]}
      />
      <ViewTabs
        label="Completed"
        className="mb-4"
        views={[
          { key: "orders", label: "Orders" },
          { key: "jobs", label: "Field jobs" },
        ]}
        value={view}
        onChange={setView}
      />
      {view === "orders" ? (
        <CompletedOrders search={search} showAmount={!manager} canExport rowLink={(o) => ({ to: "/admin/orders/$id", params: { id: String(o.id) } })} />
      ) : (
        <CompletedJobs />
      )}
    </>
  );
}

const TH = "px-4 py-2.5 text-left font-medium text-muted-foreground";

/** Every field job completed in the financial year shown, the newest first. */
function CompletedJobs() {
  const fy = useFy();
  const filters = { from: fy.from, to: fy.to, status: "COMPLETED" };
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["work-jobs", "list", filters],
    queryFn: () => fetchWorkJobs(filters),
  });
  const t = useTableTools(
    useMemo(() => [...(data?.jobs ?? [])].reverse(), [data]),
    {
      Order: (j) => j.order?.order_no ?? "No order",
      Client: (j) => j.order?.client_name ?? "",
      Dates: { date: (j) => j.start_date },
      Team: (j) => [...(j.sub_vendor ? [j.sub_vendor.name] : []), ...j.members.map((m) => m.name)],
      "Done by": (j) => j.completed_by?.name ?? "",
    },
    { more: (j) => `${j.work_details ?? ""} ${jobPlace(j) ?? ""}`, placeholder: "Search order, client, place or person" },
  );
  if (isLoading) return <LoadingState label="Loading jobs…" />;
  if (!data) return <ErrorState title="Couldn't load the jobs" error={error} onRetry={() => refetch()} />;
  return (
    <>
      <div className="mb-3">{t.bar}</div>
      <div className="overflow-hidden rounded-xl border">
        <ScrollTable label="Completed field jobs">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-blue-500/5">
                <th scope="col" className={TH}>Order{t.filter("Order")}</th>
                <th scope="col" className={TH}>Client{t.filter("Client")}</th>
                <th scope="col" className={TH}>Dates{t.filter("Dates")}</th>
                <th scope="col" className={TH}>Work</th>
                <th scope="col" className={TH}>Team{t.filter("Team")}</th>
                <th scope="col" className={TH}>Done by{t.filter("Done by")}</th>
              </tr>
            </thead>
            <tbody>
              {t.rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-muted-foreground">
                    {t.narrowed ? "No job matches." : "No field job completed yet."}
                  </td>
                </tr>
              )}
              {t.rows.map((j) => (
                <tr key={j.id} className="border-b last:border-0">
                  <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs font-semibold">
                    {j.order ? (
                      <Link to="/admin/orders/$id" params={{ id: String(j.order.id) }} className="text-primary hover:underline">
                        {j.order.order_no}<BranchTag of={j.order} />
                      </Link>
                    ) : (
                      "No order"
                    )}
                  </td>
                  <td className="px-4 py-2.5">{j.order && <ClientName name={j.order.client_name} />}</td>
                  <td className="whitespace-nowrap px-4 py-2.5">{formatJobDates(j.start_date, j.end_date)}</td>
                  <td className="px-4 py-2.5">
                    {j.work_details ?? "—"}
                    <div className="text-xs text-muted-foreground">{jobPlace(j)}</div>
                  </td>
                  <td className="px-4 py-2.5">{teamLine(j)}</td>
                  <td className="px-4 py-2.5">{j.completed_by?.name ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </div>
    </>
  );
}
