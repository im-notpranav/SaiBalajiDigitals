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
        description={viewOnly ? "Overtime of all staff. View only." : "Overtime logged on the phone, and late or day-off work from the office machine. Open one to check it, then approve or reject it."}
        crumbs={[{ label: "Work Allocation" }, { label: "Overtime" }]}
      />
      <OvertimeRegister />
    </>
  );
}
