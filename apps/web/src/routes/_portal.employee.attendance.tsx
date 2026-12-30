import { createFileRoute } from "@tanstack/react-router";
import { MyDays } from "@/components/csm/MyDays";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/employee/attendance")({
  head: () => ({ meta: [{ title: "My Attendance — SBD BMS" }] }),
  component: () => (
    <>
      <PageHeader title="My Attendance" description="Log in and out with a photo each day, and ask for visits and no-uniform days." crumbs={[{ label: "My Attendance" }]} />
      <MyDays />
    </>
  ),
});
