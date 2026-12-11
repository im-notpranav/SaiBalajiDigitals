import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { RoutePlanForm } from "@/components/allocation/RoutePlanForm";

export const Route = createFileRoute("/_portal/admin/route-plan")({
  head: () => ({ meta: [{ title: "Route Plan — SBD OMS" }] }),
  component: RoutePlanPage,
});

/** Route Plan (D19, was "Plan a day"): one team, one day, several orders in visit order. */
function RoutePlanPage() {
  return (
    <>
      <PageHeader
        title="Route Plan"
        description="One team, one day, several orders, visited in the order you set."
        crumbs={[{ label: "Work Allocation" }, { label: "Route Plan" }]}
      />
      <RoutePlanForm />
    </>
  );
}
