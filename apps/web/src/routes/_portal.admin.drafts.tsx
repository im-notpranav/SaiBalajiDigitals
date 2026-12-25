import { createFileRoute } from "@tanstack/react-router";
import { DraftsPage } from "@/components/drafts/Drafts";
import { PageHeader } from "@/components/layout/PageHeader";
import { LibrarySearch } from "@/components/master-library/LibrarySearch";

export const Route = createFileRoute("/_portal/admin/drafts")({
  head: () => ({ meta: [{ title: "Drafts — SBD CRM" }] }),
  component: () => (
    <>
      <PageHeader title="Drafts" description="Your uploads with rows to fix, and uploads that wait for a name to be approved. Approving it in Master Library moves them on." crumbs={[{ label: "Orders" }, { label: "Drafts" }]} actions={<LibrarySearch />} />
      <DraftsPage admin />
    </>
  ),
});
