import { createFileRoute } from "@tanstack/react-router";
import { MovedToLibrary } from "@/components/master-library/MovedToLibrary";

export const Route = createFileRoute("/_portal/admin/client-logins")({
  head: () => ({ meta: [{ title: "Client Logins — SBD BMS" }] }),
  component: Page,
});

/** Moved into Master Library (owner, 2026-12-27); the Admin alone has it. */
function Page() {
  return <MovedToLibrary tab="client-logins" />;
}
