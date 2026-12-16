import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { RecceOffice } from "@/components/recce/RecceOffice";
import { RecceTaskUpload } from "@/components/recce/RecceTaskUpload";
import { useAuth } from "@/lib/auth-store";

export const Route = createFileRoute("/_portal/admin/recces")({
  head: () => ({ meta: [{ title: "Recces — SBD CRM" }] }),
  component: Recces,
});

function Recces() {
  const { user } = useAuth();
  return (
    <>
      <PageHeader
        title="Recces"
        description="Store surveys sent in by pasters. Tick several to get one PDF or one Excel file."
        crumbs={[{ label: "Recces" }]}
        actions={user?.role === "ADMIN" ? <RecceTaskUpload /> : undefined}
      />
      <RecceOffice />
    </>
  );
}
