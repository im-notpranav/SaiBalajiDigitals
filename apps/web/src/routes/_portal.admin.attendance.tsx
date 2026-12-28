import { createFileRoute } from "@tanstack/react-router";
import { AttendancePage, attendanceTab, type AttendanceTab } from "@/components/attendance/AttendancePage";
import { PageHeader } from "@/components/layout/PageHeader";
import { isViewOnly, useAuth } from "@/lib/auth-store";

export const Route = createFileRoute("/_portal/admin/attendance")({
  head: () => ({ meta: [{ title: "Attendance — SBD BMS" }] }),
  validateSearch: (search: Record<string, unknown>): { tab?: AttendanceTab } => ({ tab: attendanceTab(search.tab) }),
  component: Page,
});

function Page() {
  const role = useAuth().user?.role;
  const navigate = Route.useNavigate();
  return (
    <>
      <PageHeader title="Attendance" description="Login and logout of pasters, helpers and drivers. Enter a missed logout here, or open the monthly report." crumbs={[{ label: "Work Allocation" }, { label: "Attendance" }]} />
      <AttendancePage tab={Route.useSearch().tab} onTab={(tab) => navigate({ search: { tab }, replace: true })} canReview={!isViewOnly(role)} />
    </>
  );
}
