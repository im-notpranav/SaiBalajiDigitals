import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { HolidayList } from "@/components/master-library/HolidaysTab";

export const Route = createFileRoute("/_portal/holidays")({
  head: () => ({ meta: [{ title: "Holiday List — SBD BMS" }] }),
  component: () => (
    <>
      <PageHeader
        title="Holiday List"
        description="Days the company is closed. Every Sunday is off too."
        crumbs={[{ label: "Holiday List" }]}
      />
      <HolidayList />
    </>
  ),
});
