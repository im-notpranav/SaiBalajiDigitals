import { createFileRoute } from "@tanstack/react-router";
import { DraftsPage } from "@/components/drafts/Drafts";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/employee/drafts")({
  head: () => ({ meta: [{ title: "Drafts — SBD CRM" }] }),
  component: () => (
    <>
      <PageHeader title="Drafts" description="Orders and rate cards waiting for the admin to approve a name. Nothing needs uploading again." crumbs={[{ label: "CSM" }, { label: "Drafts" }]} />
      <DraftsPage />
    </>
  ),
});
