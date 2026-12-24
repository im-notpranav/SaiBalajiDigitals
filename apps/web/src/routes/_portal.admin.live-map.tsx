import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { LiveMap } from "@/components/tracking/LiveMap";

export const Route = createFileRoute("/_portal/admin/live-map")({
  head: () => ({ meta: [{ title: "Live Map — SBD CRM" }] }),
  component: () => (
    <>
      <PageHeader
        title="Live Map"
        description="Where pasters, helpers and drivers are while they are logged in."
        crumbs={[{ label: "Work Allocation" }, { label: "Live Map" }]}
      />
      <LiveMap />
    </>
  ),
});
