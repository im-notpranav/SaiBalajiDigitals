import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { LibrarySearch } from "@/components/master-library/LibrarySearch";
import { ChangeQueue } from "@/components/change-requests/ChangeQueue";

export const Route = createFileRoute("/_portal/admin/change-requests")({
  head: () => ({ meta: [{ title: "Change Requests — SBD CRM" }] }),
  component: ChangeRequestsPage,
});

function ChangeRequestsPage() {
  return (
    <>
      <PageHeader
        title="Change Requests"
        description="What CSMs have asked to change on their orders. Click a request to compare it with the order. Nothing applies until you approve it."
        crumbs={[{ label: "Orders" }, { label: "Change Requests" }]}
        actions={<LibrarySearch />}
      />
      <ChangeQueue />
    </>
  );
}
