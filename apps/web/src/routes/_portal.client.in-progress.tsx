import { createFileRoute, redirect } from "@tanstack/react-router";

/** Pending Orders since 2026-12-30; old links still open it. */
export const Route = createFileRoute("/_portal/client/in-progress")({
  beforeLoad: () => {
    throw redirect({ to: "/client/pending", replace: true });
  },
});
