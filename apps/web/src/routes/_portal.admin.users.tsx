import { createFileRoute } from "@tanstack/react-router";
import { MovedToLibrary } from "@/components/master-library/MovedToLibrary";
import { UsersPage } from "@/components/users/UsersPage";
import { useAuth } from "@/lib/auth-store";

export const Route = createFileRoute("/_portal/admin/users")({
  head: () => ({ meta: [{ title: "User Management — SBD CRM" }] }),
  component: Page,
});

/** The Admin's list is in Master Library (owner, 2026-12-27); the Operations Head reads it here. */
function Page() {
  return useAuth().user?.role === "ADMIN" ? <MovedToLibrary tab="users" /> : <UsersPage />;
}
