import { createFileRoute } from "@tanstack/react-router";
import { FreeStaffView } from "@/components/allocation/FreeStaffView";

/** Who has a job today, and which. */
export const Route = createFileRoute("/_portal/admin/allocated-staff")({
  head: () => ({ meta: [{ title: "Allocated Staff — SBD CRM" }] }),
  component: () => <FreeStaffView allocated />,
});
