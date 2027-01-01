import { createFileRoute, redirect } from "@tanstack/react-router";

/** CSMs are on the one attendance page since 2027-01-01. Saved links still come here. */
export const Route = createFileRoute("/_portal/cost-control/csm-attendance")({
  beforeLoad: () => {
    throw redirect({ to: "/cost-control/attendance", search: { tab: "month" }, replace: true });
  },
});
