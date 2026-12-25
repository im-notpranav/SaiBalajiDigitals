import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { RecceOffice } from "@/components/recce/RecceOffice";
import { RecceTaskUpload } from "@/components/recce/RecceTaskUpload";

export const Route = createFileRoute("/_portal/employee/recces")({
  head: () => ({ meta: [{ title: "Recce & Details — SBD CRM" }] }),
  component: Recces,
});

function Recces() {
  return (
    <>
      <PageHeader
        title="Recce & Details"
        description="Store surveys for your clients, sent in by pasters. Tick several to get one PDF or one Excel file."
        crumbs={[{ label: "Recce & Details" }]}
        actions={<RecceTaskUpload />}
      />
      <RecceOffice />
    </>
  );
}
