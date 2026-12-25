import { uploadSubmitted } from "@/components/uploads/useSheetFix";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/layout/PageHeader";
import { createOrder } from "@/api/orders";
import { OrderForm } from "@/components/orders/OrderForm";
import { MASTER_KIND_LABELS, missingNamesOf, type MissingName } from "@/api/nameRequests";
import { saveFormDraft } from "@/api/drafts";
import { AutoCreateBox } from "@/components/drafts/Drafts";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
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
  /** An order that names something not approved yet: offered as a draft. */
  const [waiting, setWaiting] = useState<{ payload: CreateOrderInput; missing: MissingName[] } | null>(null);
  const [auto, setAuto] = useState(true);

  const submit = async (payload: CreateOrderInput) => {
    setSaving(true);
    try {
      const res = await createOrder(payload);
      uploadSubmitted("ORDER_FORM");
      toast.success(`Order ${res.order.order_no} created`, { description: "Order was saved successfully." });
      navigate({ to: "/employee/orders" });
    } catch (err: any) {
      // A name not in Master Library: the order can wait for it as a draft.
      const missing = missingNamesOf(err);
      if (missing.length) return setWaiting({ payload, missing });
      toast.error("Failed to create order", { description: friendlyError(err) });
    } finally {
      setSaving(false);
    }
  };

  const saveDraft = async () => {
    setSaving(true);
    try {
      await saveFormDraft(waiting!.payload, auto);
      uploadSubmitted("ORDER_FORM");
      toast.success("Saved as a draft");
      navigate({ to: "/employee/drafts" });
    } catch (err) {
      toast.error("Draft not saved", { description: friendlyError(err) });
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
      <Dialog open={!!waiting} onOpenChange={(o) => !o && setWaiting(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Save this order as a draft?</DialogTitle>
            <DialogDescription>These names need the admin's approval first. Nothing you typed is lost.</DialogDescription>
          </DialogHeader>
          <ul className="grid gap-1 text-sm">
            {waiting?.missing.map((m) => (
              <li key={`${m.kind}:${m.name}`}>
                <span className="text-muted-foreground">{MASTER_KIND_LABELS[m.kind]}</span> <span className="font-medium">{m.name}</span>
              </li>
            ))}
          </ul>
          <AutoCreateBox value={auto} onChange={setAuto} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setWaiting(null)}>
              Go back
            </Button>
            <Button disabled={saving} onClick={saveDraft}>
              Save as draft
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
