import { createFileRoute } from "@tanstack/react-router";
import { AttendanceReview } from "@/components/attendance/Attendance";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/admin/attendance")({
  head: () => ({ meta: [{ title: "Attendance — SBD CRM" }] }),
  component: () => (
    <>
      <PageHeader title="Attendance" description="Login and logout of pasters, helpers and drivers. Cost Control reviews them." crumbs={[{ label: "Work Allocation" }, { label: "Attendance" }]} />
      <AttendanceReview />
    </>
  ),
});
