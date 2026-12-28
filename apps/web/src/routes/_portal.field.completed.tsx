import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Search } from "lucide-react";
import { useState } from "react";
import { fetchMyCompletedJobs, formatJobDates, jobPlace } from "@/api/allocation";
import { JobStatusBadge } from "@/components/allocation/JobBits";
import { ClientName, useShortClient } from "@/components/common/ClientName";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Input } from "@/components/ui/input";

export const Route = createFileRoute("/_portal/field/completed")({
  head: () => ({ meta: [{ title: "Completed — SBD BMS" }] }),
  component: FieldCompleted,
});

/** The jobs a paster, helper or driver has finished, the newest first. */
function FieldCompleted() {
  const [q, setQ] = useState("");
  const short = useShortClient();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["my", "work-jobs", "done"], queryFn: fetchMyCompletedJobs });
  const needle = q.trim().toLowerCase();
  const jobs = (data?.jobs ?? []).filter(
    (j) =>
      !needle ||
      [j.order?.order_no, j.custom_name, j.order?.client_name, j.order && short(j.order.client_name), j.work_details, jobPlace(j)].some((v) => (v ?? "").toLowerCase().includes(needle)),
  );
  return (
    <>
      <PageHeader title="Completed" description="Jobs you have finished." crumbs={[{ label: "My Work", to: "/field/dashboard" }, { label: "Completed" }]} />
      <div className="relative mb-4 max-w-md">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search completed jobs" placeholder="Order, client or place" className="h-11 pl-9 sm:h-10" />
      </div>
      {isLoading ? (
        <LoadingState label="Loading your jobs…" />
      ) : !data ? (
        <ErrorState title="Couldn't load your jobs" error={error} onRetry={() => refetch()} />
      ) : jobs.length === 0 ? (
        <EmptyState icon={CheckCircle2} title={needle ? "No job matches" : "No job completed yet"} />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {jobs.map((j) => (
            <article key={j.id} className="surface-panel grid content-start gap-1.5 p-4 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-mono font-semibold">{j.order?.order_no ?? j.custom_name ?? "No order"}</div>
                  {j.order && (
                    <div className="text-xs text-muted-foreground">
                      <ClientName name={j.order.client_name} />
                    </div>
                  )}
                </div>
                <JobStatusBadge status={j.status} />
              </div>
              {j.work_details && <p className="break-words font-medium">{j.work_details}</p>}
              <div className="text-xs text-muted-foreground">
                {[formatJobDates(j.start_date, j.end_date), jobPlace(j), ...j.stores.map((s) => s.store_name)].filter(Boolean).join(" · ")}
              </div>
              {j.completion_note && <p className="text-xs text-muted-foreground">“{j.completion_note}”</p>}
            </article>
          ))}
        </div>
      )}
    </>
  );
}
