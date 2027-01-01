import { createFileRoute, redirect } from "@tanstack/react-router";

/** CSMs are on the one attendance page since 2027-01-01. Saved links still come here. */
export const Route = createFileRoute("/_portal/admin/csm-attendance")({
  beforeLoad: () => {
    throw redirect({ to: "/admin/attendance", search: { tab: "month" }, replace: true });
  },
});
