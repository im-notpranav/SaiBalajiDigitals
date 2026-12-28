import { createFileRoute } from "@tanstack/react-router";
import { MovedToLibrary } from "@/components/master-library/MovedToLibrary";

export const Route = createFileRoute("/_portal/admin/import")({
  head: () => ({ meta: [{ title: "Bulk Import — SBD BMS" }] }),
  component: Page,
});

/** Moved into Master Library (owner, 2026-12-27); the super admin alone has it. */
function Page() {
  return <MovedToLibrary tab="import" />;
}
