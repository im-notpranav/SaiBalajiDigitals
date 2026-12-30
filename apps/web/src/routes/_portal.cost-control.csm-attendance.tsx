import { createFileRoute } from "@tanstack/react-router";
import { CsmAttendancePage } from "@/components/csm/CsmAttendancePage";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/cost-control/csm-attendance")({
  head: () => ({ meta: [{ title: "CSM Attendance — SBD BMS" }] }),
  component: () => (
    <>
      <PageHeader title="CSM Attendance" description="Daily logins, visits and leave. Press a CSM to see their calendar." crumbs={[{ label: "CSM Attendance" }]} />
      <CsmAttendancePage />
    </>
  ),
});
