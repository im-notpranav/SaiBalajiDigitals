import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { PaymentReviewQueue } from "@/components/payments/PaymentPages";
import { BlockedRequesters } from "@/components/payments/BillBlock";
import { useAuth } from "@/lib/auth-store";

export const Route = createFileRoute("/_portal/admin/payments")({
  head: () => ({ meta: [{ title: "Payment Requests — SBD OMS" }] }),
  component: AdminPayments,
});

/** The Admin approves no-bill requests before they reach Cost Control. */
function AdminPayments() {
  const { user } = useAuth();
  // The admin section is shared with the Operation Manager, who has no part in payments.
  // The Operations Head sees the Admin's queue; the API offers them no actions on it.
  if (user?.role !== "ADMIN" && user?.role !== "OPERATIONS_HEAD") {
    return (
      <PageHeader
        title="Payment Requests"
        description="Handled by the Admin and Cost Control."
        crumbs={[{ label: "Payment Request" }, { label: "Requests" }]}
      />
    );
  }
  return (
    <PaymentReviewQueue
      title="Payment Requests"
      description="Requests waiting for your approval."
      crumbs={[{ label: "Payment Request" }, { label: "Requests" }]}
      guide={<BlockedRequesters />}
    />
  );
}
