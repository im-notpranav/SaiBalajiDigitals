import { createFileRoute } from "@tanstack/react-router";
import { AttendanceReview } from "@/components/attendance/Attendance";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/cost-control/attendance")({
  head: () => ({ meta: [{ title: "Attendance — SBD CRM" }] }),
  component: () => (
    <>
      <PageHeader title="Attendance" description="Login and logout of pasters, helpers and drivers, with photo and place." crumbs={[{ label: "Cost Control" }, { label: "Attendance" }]} />
      <AttendanceReview canReview />
    </>
  ),
});
