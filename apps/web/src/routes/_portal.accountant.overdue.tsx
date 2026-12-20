import { createFileRoute, redirect } from "@tanstack/react-router";

/** Overdue is a view of Requested Bills since 2026-12-20; old links land there. */
export const Route = createFileRoute("/_portal/accountant/overdue")({
  beforeLoad: () => {
    throw redirect({ to: "/accountant/bills", search: { view: "overdue" } });
  },
});
