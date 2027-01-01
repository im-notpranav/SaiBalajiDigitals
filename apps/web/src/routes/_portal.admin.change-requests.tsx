import { createFileRoute, redirect } from "@tanstack/react-router";

/** Change requests are one of the kinds on the Approvals page (owner, 2027-01-01). Old links still open there. */
export const Route = createFileRoute("/_portal/admin/change-requests")({
  validateSearch: (s: Record<string, unknown>): { order?: number } => ({ order: Number(s.order) > 0 ? Number(s.order) : undefined }),
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/admin/approvals", search: { tab: "change_requests", order: search.order }, replace: true });
  },
});
