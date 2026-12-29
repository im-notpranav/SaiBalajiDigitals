import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { ViewTabs } from "@/components/common/ViewTabs";
import { PageHeader } from "@/components/layout/PageHeader";
import { MyQueue } from "@/components/production/MyQueue";
import { SelectLines } from "@/components/production/SelectLines";
import { useMyQueue } from "@/components/production/my-work";

export const Route = createFileRoute("/_portal/production/queue")({
  head: () => ({ meta: [{ title: "My Queue — SBD BMS" }] }),
  /** Finished lines are not in the queue: they are on the Completed page (owner, 2026-12-25). */
  validateSearch: (search: Record<string, unknown>): { filter?: "flagged" } => ({
    filter: search.filter === "flagged" ? "flagged" : undefined,
  }),
  component: ProductionQueue,
});

function ProductionQueue() {
  const { filter } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { data } = useMyQueue();
  const [view, setView] = useState<"mine" | "select">("mine");

  return (
    <>
      <PageHeader
        title="My Queue"
        description="Every line on your machines or given to you. Mark each complete when it is made."
        crumbs={[{ label: "Production", to: "/production/dashboard" }, { label: "Queue" }]}
      />
      <div className="mb-4">
        <ViewTabs
          label="Queue"
          views={[
            { key: "mine", label: "My queue" },
            { key: "select", label: "Select and print" },
          ]}
          value={view}
          counts={{ mine: data?.lines.length }}
          onChange={setView}
        />
      </div>
      {view === "select" ? (
        <SelectLines />
      ) : (
        <MyQueue held={filter === "flagged"} onHeld={(on) => navigate({ search: { filter: on ? "flagged" : undefined }, replace: true })} />
      )}
    </>
  );
}
