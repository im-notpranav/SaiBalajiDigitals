import { createFileRoute } from "@tanstack/react-router";
import { OvertimeRegister } from "@/components/attendance/Overtime";
import { PageHeader } from "@/components/layout/PageHeader";
import { isViewOnly, useAuth } from "@/lib/auth-store";

export const Route = createFileRoute("/_portal/admin/overtime")({
  head: () => ({ meta: [{ title: "Overtime — SBD BMS" }] }),
  component: OvertimePage,
});

function OvertimePage() {
  const viewOnly = isViewOnly(useAuth().user?.role);
  return (
    <>
      <PageHeader
        title="Overtime"
        description={viewOnly ? "Overtime of field staff. View only." : "Field staff log their own overtime in and out. Open one to check it, then approve or reject it."}
        crumbs={[{ label: "Work Allocation" }, { label: "Overtime" }]}
      />
      <OvertimeRegister />
    </>
  );
}
