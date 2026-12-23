import { createFileRoute } from "@tanstack/react-router";
import { MyAttendance } from "@/components/attendance/Attendance";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/field/attendance")({
  head: () => ({ meta: [{ title: "Attendance — SBD CRM" }] }),
  component: () => (
    <>
      <PageHeader title="Attendance" description="Log in when you start and log out when you finish." crumbs={[{ label: "My Work", to: "/field/dashboard" }, { label: "Attendance" }]} />
      <MyAttendance />
    </>
  ),
});
