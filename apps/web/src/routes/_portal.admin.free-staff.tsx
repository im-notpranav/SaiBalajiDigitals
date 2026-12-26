import { createFileRoute } from "@tanstack/react-router";
import { FreeStaffView } from "@/components/allocation/FreeStaffView";

export const Route = createFileRoute("/_portal/admin/free-staff")({
  head: () => ({ meta: [{ title: "Free Staff — SBD CRM" }] }),
  validateSearch: (search: Record<string, unknown>): { date?: string } => ({
    date:
      typeof search.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(search.date)
        ? search.date
        : undefined,
  }),
  component: FreeStaffPage,
});

/** Who is free on a day, for the managers to book. */
function FreeStaffPage() {
  return <FreeStaffView initialDate={Route.useSearch().date} />;
}
