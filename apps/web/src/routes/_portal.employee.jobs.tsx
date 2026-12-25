import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { HardHat } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { CsmJobCard } from "@/components/allocation/CsmJobCard";
import { CsmJobEditDialog } from "@/components/allocation/CsmJobEditDialog";
import { fetchCsmJobs, type WorkJob } from "@/api/allocation";

export const Route = createFileRoute("/_portal/employee/jobs")({
  head: () => ({ meta: [{ title: "Field Jobs — SBD CRM" }] }),
  component: CsmJobsPage,
});

/** The field jobs a CSM is responsible for: they add the work details and link the order. */
function CsmJobsPage() {
  const [editing, setEditing] = useState<WorkJob | null>(null);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["csm-jobs"],
    queryFn: fetchCsmJobs,
  });

  // Finished jobs are on the Completed page (owner, 2026-12-25).
  const jobs = (data?.jobs ?? []).filter((j) => j.status !== "COMPLETED");

  return (
    <>
      <PageHeader
        title="Field Jobs"
        description="Jobs assigned to you. Add details or link the order."
        crumbs={[{ label: "Field Jobs" }]}
      />
      {isLoading ? (
        <LoadingState label="Loading your jobs…" />
      ) : !data ? (
        <ErrorState title="Couldn't load your jobs" error={error} onRetry={() => refetch()} />
      ) : jobs.length === 0 ? (
        <EmptyState
          icon={HardHat}
          title="No field jobs"
          description="Jobs assigned for you will show here."
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {jobs.map((j) => (
            <CsmJobCard key={j.id} job={j} onEdit={() => setEditing(j)} />
          ))}
        </div>
      )}
      <CsmJobEditDialog job={editing} onClose={() => setEditing(null)} />
    </>
  );
}
