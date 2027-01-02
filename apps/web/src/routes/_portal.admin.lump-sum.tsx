import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { LumpSumPage } from "@/components/orders/LumpSum";
import { isOverseer, useAuth } from "@/lib/auth-store";

export const Route = createFileRoute("/_portal/admin/lump-sum")({
  head: () => ({ meta: [{ title: "Lump-Sum Orders — SBD BMS" }] }),
  component: AdminLumpSum,
});

/** The admin approves lump-sum orders (D17); the Operation Manager shares this section but not this step. */
function AdminLumpSum() {
  const { user } = useAuth();
  // The Operations Head sees every request, with no Approve or New buttons (change list 2026-12-12 C).
  if (isOverseer(user?.role)) return <LumpSumPage admin viewOnly />;
  if (user?.role !== "ADMIN") {
    return <PageHeader title="Lump-Sum Orders" description="Approved by the Admin." crumbs={[{ label: "Orders" }, { label: "Lump sum" }]} />;
  }
  return <LumpSumPage admin />;
}
