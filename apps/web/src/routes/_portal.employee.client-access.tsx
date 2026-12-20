import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { CsmClientAccess } from "@/components/client-access/ClientAccess";

/** Borrowing another CSM's client for one order (change list 2026-12-20 C). */
export const Route = createFileRoute("/_portal/employee/client-access")({
  head: () => ({ meta: [{ title: "Client Access — SBD CRM" }] }),
  component: () => (
    <>
      <PageHeader
        title="Client Access"
        description="Ask another CSM for one order on their client, and answer asks for yours."
        crumbs={[{ label: "Client Access" }]}
      />
      <CsmClientAccess />
    </>
  ),
});
