import { createFileRoute } from "@tanstack/react-router";
import { AttendancePage, attendanceSearch } from "@/components/attendance/AttendancePage";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/cost-control/attendance")({
  head: () => ({ meta: [{ title: "Attendance — SBD BMS" }] }),
  validateSearch: attendanceSearch,
  component: Page,
});

function Page() {
  const navigate = Route.useNavigate();
  return (
    <>
      <PageHeader title="Attendance" description="Everyone's punch in and punch out, from the office machine or the phone. Pick a person to see their calendar." crumbs={[{ label: "Cost Control" }, { label: "Attendance" }]} />
      <AttendancePage search={Route.useSearch()} onSearch={(search) => navigate({ search, replace: true })} canReview overtime />
    </>
  );
}
