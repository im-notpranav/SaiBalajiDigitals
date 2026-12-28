import { createFileRoute } from "@tanstack/react-router";
import { FieldStaffPage } from "@/components/allocation/FieldStaffPage";
import { MovedToLibrary } from "@/components/master-library/MovedToLibrary";
import { useAuth } from "@/lib/auth-store";

export const Route = createFileRoute("/_portal/admin/field-staff")({
  head: () => ({ meta: [{ title: "Field Staff — SBD BMS" }] }),
  component: Page,
});

/** The Admin's list is in Master Library (owner, 2026-12-27); others keep it here. */
function Page() {
  return useAuth().user?.role === "ADMIN" ? <MovedToLibrary tab="field-staff" /> : <FieldStaffPage />;
}
