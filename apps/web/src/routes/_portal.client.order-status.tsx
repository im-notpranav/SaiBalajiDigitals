import { createFileRoute } from "@tanstack/react-router";
import type { ClientState } from "@/api/clientPortal";
import { OrderStatusPage } from "@/components/client-portal/OrderStatus";
import { isClientState } from "@/lib/client-state";

const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : undefined);

/** The dashboard's boxes open it with their dates and state: ?state=production&from=2026-10-01&to=2026-12-31. */
export const Route = createFileRoute("/_portal/client/order-status")({
  head: () => ({ meta: [{ title: "Order Status — SBD BMS" }] }),
  validateSearch: (s: Record<string, unknown>): { state?: ClientState; from?: string; to?: string } => ({
    state: isClientState(s.state) ? s.state : undefined,
    from: day(s.from),
    to: day(s.to),
  }),
  component: Page,
});

function Page() {
  return <OrderStatusPage start={Route.useSearch()} />;
}
