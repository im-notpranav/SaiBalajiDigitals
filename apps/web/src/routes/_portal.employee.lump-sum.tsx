import { createFileRoute } from "@tanstack/react-router";
import { LumpSumPage } from "@/components/orders/LumpSum";

export const Route = createFileRoute("/_portal/employee/lump-sum")({
  head: () => ({ meta: [{ title: "Lump-Sum Orders — SBD OMS" }] }),
  component: () => <LumpSumPage admin={false} />,
});
