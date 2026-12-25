import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { HardHat } from "lucide-react";
import { useState } from "react";
import { fetchCsmJobs } from "@/api/allocation";
import { CsmJobCard } from "@/components/allocation/CsmJobCard";
import { ViewTabs } from "@/components/common/ViewTabs";
import { EmptyState } from "@/components/layout/PageStates";
import { PageHeader } from "@/components/layout/PageHeader";
import { CompletedOrders } from "@/components/orders/CompletedOrders";
import { parseOrdersSearch } from "@/components/orders/orders-search";

export const Route = createFileRoute("/_portal/employee/completed")({
  head: () => ({ meta: [{ title: "Completed — SBD CRM" }] }),
  validateSearch: parseOrdersSearch,
  component: CsmCompleted,
});

/** A CSM's finished work: orders fully closed, and field jobs done in the last two weeks. */
function CsmCompleted() {
  const search = Route.useSearch();
  const [view, setView] = useState<"orders" | "jobs">("orders");
  const { data } = useQuery({ queryKey: ["csm-jobs"], queryFn: fetchCsmJobs });
  const jobs = (data?.jobs ?? []).filter((j) => j.status === "COMPLETED").reverse();
  return (
    <>
      <PageHeader title="Completed" description="Orders the client has paid in full or that were closed, and field jobs done." crumbs={[{ label: "Employee" }, { label: "Completed" }]} />
      <ViewTabs
        label="Completed"
        className="mb-4"
        views={[
          { key: "orders", label: "Orders" },
          { key: "jobs", label: "Field jobs, last 14 days" },
        ]}
        value={view}
        onChange={setView}
      />
      {view === "orders" ? (
        <CompletedOrders search={search} canExport showCreator={false} rowLink={(o) => ({ to: "/employee/orders/$id", params: { id: String(o.id) } })} />
      ) : jobs.length === 0 ? (
        <EmptyState icon={HardHat} title="No field job completed in the last 14 days" />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {jobs.map((j) => (
            <CsmJobCard key={j.id} job={j} />
          ))}
        </div>
      )}
    </>
  );
}
