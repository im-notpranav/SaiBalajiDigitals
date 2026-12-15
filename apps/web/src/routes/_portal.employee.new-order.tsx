import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/layout/PageHeader";
import { createOrder } from "@/api/orders";
import { OrderForm } from "@/components/orders/OrderForm";
import { toastMissingNames } from "@/api/nameRequests";
import type { CreateOrderInput } from "@sb-oms/shared-types";
import { friendlyError } from "@/lib/friendly-error";
import { useAuth } from "@/lib/auth-store";

export const Route = createFileRoute("/_portal/employee/new-order")({
  head: () => ({ meta: [{ title: "New Order — SBD CRM" }] }),
  component: NewOrder,
});

function NewOrder() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [saving, setSaving] = useState(false);

  const submit = async (payload: CreateOrderInput) => {
    setSaving(true);
    try {
      const res = await createOrder(payload);
      toast.success(`Order ${res.order.order_no} created`, { description: "Order was saved successfully." });
      navigate({ to: "/employee/orders" });
    } catch (err: any) {
      // A name not in Master Library: say which, and offer to ask the admin for it.
      if (toastMissingNames(err)) return;
      toast.error("Failed to create order", { description: friendlyError(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <PageHeader
        title="New Order"
        description="The order number is given on submit."
        crumbs={[{ label: "Employee" }, { label: "New Order" }]}
        actions={
          <Button asChild variant="outline">
            <Link to="/employee/upload-orders">
              <Upload className="mr-2 h-4 w-4" /> Bulk Upload
            </Link>
          </Button>
        }
      />

      {/* The role turns on the rate card lookup and the client-hold check for new orders. */}
      <OrderForm onSubmit={submit} isSubmitting={saving} userRole={user?.role} />
    </>
  );
}
