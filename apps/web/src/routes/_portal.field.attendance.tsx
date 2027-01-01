import { createFileRoute } from "@tanstack/react-router";
import { MyAttendance } from "@/components/attendance/Attendance";
import { daySearch } from "@/lib/attendance-month";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/field/attendance")({
  head: () => ({ meta: [{ title: "Attendance — SBD BMS" }] }),
  validateSearch: daySearch,
  component: Page,
});

function Page() {
  const { day } = Route.useSearch();
  return (
    <>
      <PageHeader title="Attendance" description="Log in when you start and log out when you finish." crumbs={[{ label: "My Work", to: "/field/dashboard" }, { label: "Attendance" }]} />
      <MyAttendance key={day} openDay={day} />
    </>
  );
}
