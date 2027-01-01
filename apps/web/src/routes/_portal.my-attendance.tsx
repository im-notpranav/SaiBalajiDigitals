import { createFileRoute } from "@tanstack/react-router";
import { OfficeAttendance } from "@/components/attendance/Attendance";
import { daySearch } from "@/lib/attendance-month";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/my-attendance")({
  head: () => ({ meta: [{ title: "My Attendance — SBD BMS" }] }),
  validateSearch: daySearch,
  component: Page,
});

/** Office and production staff. Field staff and CSMs have a page of their own. */
function Page() {
  const { day } = Route.useSearch();
  return (
    <>
      <PageHeader title="My Attendance" description="Your punch in and punch out each day. Press a day to ask the Admin to correct it." crumbs={[{ label: "My Attendance" }]} />
      <OfficeAttendance key={day} openDay={day} />
    </>
  );
}
