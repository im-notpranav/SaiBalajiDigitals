import { createFileRoute, Link } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { RoutePlanForm } from "@/components/allocation/RoutePlanForm";
import { isViewOnly, useAuth } from "@/lib/auth-store";

export const Route = createFileRoute("/_portal/admin/route-plan")({
  head: () => ({ meta: [{ title: "Route Plan — SBD OMS" }] }),
  component: RoutePlanPage,
});

/** Route Plan (D19, was "Plan a day"): one team, one day, several orders in visit order. */
function RoutePlanPage() {
  const viewOnly = isViewOnly(useAuth().user?.role);
  return (
    <>
      <PageHeader
        title="Route Plan"
        description="One team, one day, several orders, visited in the order you set."
        crumbs={[{ label: "Work Allocation" }, { label: "Route Plan" }]}
      />
      {viewOnly ? (
        <div className="surface-panel p-4 text-sm text-muted-foreground">
          Route Plan only books new work, and your access is view only. Planned work shows on the{" "}
          <Link to="/admin/board" className="font-medium text-primary underline-offset-2 hover:underline">
            Daily Board
          </Link>{" "}
          and the{" "}
          <Link to="/admin/grid" className="font-medium text-primary underline-offset-2 hover:underline">
            Weekly Grid
          </Link>
          .
        </div>
      ) : (
        <RoutePlanForm />
      )}
    </>
  );
}
