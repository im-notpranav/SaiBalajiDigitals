import { createFileRoute } from "@tanstack/react-router";
import { AttendancePage, attendanceTab, type AttendanceTab } from "@/components/attendance/AttendancePage";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/cost-control/attendance")({
  head: () => ({ meta: [{ title: "Attendance — SBD CRM" }] }),
  validateSearch: (search: Record<string, unknown>): { tab?: AttendanceTab } => ({ tab: attendanceTab(search.tab) }),
  component: Page,
});

function Page() {

  const navigate = Route.useNavigate();
  return (
    <>
      <PageHeader title="Attendance" description="Login and logout of pasters, helpers and drivers, their approved overtime, and the monthly report." crumbs={[{ label: "Cost Control" }, { label: "Attendance" }]} />
      <AttendancePage tab={Route.useSearch().tab} onTab={(tab) => navigate({ search: { tab }, replace: true })} canReview overtime />
    </>
  );
}
