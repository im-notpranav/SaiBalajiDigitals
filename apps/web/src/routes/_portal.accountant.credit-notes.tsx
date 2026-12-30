import { createFileRoute } from "@tanstack/react-router";
import { CreditNotesTable } from "@/components/billing/CreditNotes";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/accountant/credit-notes")({
  head: () => ({ meta: [{ title: "Credit Notes — SBD BMS" }] }),
  component: () => (
    <>
      <PageHeader title="Credit Notes" description="Issue the credit notes the Admin approved, with their number and date." crumbs={[{ label: "Accountant" }, { label: "Credit Notes" }]} />
      <CreditNotesTable />
    </>
  ),
});
