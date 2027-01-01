import { createFileRoute } from "@tanstack/react-router";
import { MyDays } from "@/components/csm/MyDays";
import { daySearch } from "@/lib/attendance-month";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/employee/attendance")({
  head: () => ({ meta: [{ title: "My Attendance — SBD BMS" }] }),
  validateSearch: daySearch,
  component: Page,
});

function Page() {
  const { day } = Route.useSearch();
  return (
    <>
      <PageHeader title="My Attendance" description="Ask for visits and no-uniform days, and log in and out with a photo at each approved visit." crumbs={[{ label: "My Attendance" }]} />
      <MyDays key={day} openDay={day} />
    </>
  );
}
