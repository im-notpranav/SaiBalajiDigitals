import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { ViewTabs } from "@/components/common/ViewTabs";
import { InstallCard } from "@/components/recce/InstallField";
import { fetchInstalls } from "@/api/recces";

export const Route = createFileRoute("/_portal/field/installations")({
  head: () => ({ meta: [{ title: "Installations — SBD BMS" }] }),
  component: FieldInstallations,
});

function FieldInstallations() {
  const [state, setState] = useState<"open" | "done">("open");
  const list = useQuery({
    queryKey: ["installs", "mine", state],
    queryFn: () => fetchInstalls({ state, page_size: 100 }),
  });
  return (
    <>
      <PageHeader
        title="Installations"
        description="Put up the boards, then add an after photo for each measurement."
        crumbs={[{ label: "My Work", to: "/field/dashboard" }, { label: "Installations" }]}
      />
      <div className="mx-auto max-w-3xl space-y-4">
        <ViewTabs
          label="Installations"
          views={[
            { key: "open", label: "To do" },
            { key: "done", label: "Finished" },
          ]}
          value={state}
          onChange={setState}
        />
        {list.isLoading ? (
          <LoadingState />
        ) : list.error ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : list.data!.installs.length === 0 ? (
          <div className="surface-panel p-8 text-center text-sm text-muted-foreground">
            {state === "open" ? "No installations to do." : "No finished installations yet."}
          </div>
        ) : (
          <ul className="surface-panel divide-y overflow-hidden">
            {list.data!.installs.map((r) => (
              <InstallCard key={r.id} r={r} />
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
