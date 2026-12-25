import { createFileRoute, redirect } from "@tanstack/react-router";

/** Machines moved into Master Library (owner, 2026-12-25); old links and bookmarks land on its tab. */
export const Route = createFileRoute("/_portal/admin/machines")({
  beforeLoad: () => {
    throw redirect({ to: "/admin/master-library", search: { tab: "machines" }, replace: true });
  },
});
