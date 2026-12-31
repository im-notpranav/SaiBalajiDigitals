import { NameText } from "@/components/common/NameText";
import { uploadSubmitted } from "@/components/uploads/useSheetFix";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/layout/PageHeader";
import { createOrder } from "@/api/orders";
import { fetchLead } from "@/api/leads";
import { fetchOfficeTicket } from "@/api/clientRequests";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { OrderForm } from "@/components/orders/OrderForm";
import { MASTER_KIND_LABELS, missingNamesOf, type MissingName } from "@/api/nameRequests";
import { saveFormDraft } from "@/api/drafts";
import { AutoCreateBox } from "@/components/drafts/Drafts";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { CreateOrderInput } from "@sb-oms/shared-types";
import { friendlyError } from "@/lib/friendly-error";
import { useAuth } from "@/lib/auth-store";

/** `?lead=5` makes the order of that lead, which is then converted; `?request=5` is for that client request. */
export const Route = createFileRoute("/_portal/employee/new-order")({
  head: () => ({ meta: [{ title: "New Order — SBD BMS" }] }),
  validateSearch: (search: Record<string, unknown>): { lead?: number; request?: number } => ({
    request: Number(search.request) > 0 ? Number(search.request) : undefined,
    lead: Number(search.lead) > 0 ? Number(search.lead) : undefined,
  }),
  component: NewOrder,
});

function NewOrder() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { lead: leadId, request: requestId } = Route.useSearch();
  const qc = useQueryClient();
  const lead = useQuery({ queryKey: ["lead", leadId], queryFn: () => fetchLead(leadId!), enabled: !!leadId, staleTime: 60_000 });
  const request = useQuery({ queryKey: ["office-ticket", requestId], queryFn: () => fetchOfficeTicket(requestId!), enabled: !!requestId, staleTime: 60_000 });
  const [saving, setSaving] = useState(false);
  /** An order that names something not approved yet: offered as a draft. */
  const [waiting, setWaiting] = useState<{ payload: CreateOrderInput; missing: MissingName[] } | null>(null);
  const [auto, setAuto] = useState(true);

  const submit = async (form: CreateOrderInput) => {
    const payload: CreateOrderInput = leadId ? { ...form, lead_id: leadId } : requestId ? { ...form, request_id: requestId } : form;
    setSaving(true);
    try {
      const res = await createOrder(payload);
      uploadSubmitted("ORDER_FORM");
      toast.success(`Order ${res.order.order_no} created`, { description: lead.data ? `Lead ${lead.data.lead_no} is converted.` : "Order was saved successfully." });
      if (requestId && !leadId) {
        void qc.invalidateQueries({ queryKey: ["office-ticket", requestId] });
        return navigate({ to: "/employee/client-requests/$id", params: { id: String(requestId) } });
      }
      if (!leadId) return navigate({ to: "/employee/orders" });
      void qc.invalidateQueries({ queryKey: ["leads"] });
      void qc.invalidateQueries({ queryKey: ["lead", leadId] });
      navigate({ to: "/employee/leads/$id", params: { id: String(leadId) } });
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
      {leadId && lead.data && (
        <div className="mb-4 rounded-xl border border-primary/40 bg-primary/10 p-3 text-sm">
          <p>
            Order for lead{" "}
            <Link to="/employee/leads/$id" params={{ id: String(leadId) }} className="font-semibold text-primary underline-offset-2 hover:underline">
              {lead.data.lead_no}
            </Link>
            : <span className="font-semibold">{lead.data.company_name}</span>, {lead.data.contact_name}, {lead.data.mobile}, <NameText>{lead.data.area_name}</NameText>
          </p>
          <p className="mt-1 whitespace-pre-line text-muted-foreground">{lead.data.requirements}</p>
          <p className="mt-1 text-xs text-muted-foreground">If the company is not in the Client list yet, type its name there and ask for it. Submitting the order converts the lead.</p>
        </div>
      )}
      {requestId && request.data && (
        <div className="mb-4 rounded-xl border border-primary/40 bg-primary/10 p-3 text-sm">
          <p>
            Order for client request{" "}
            <Link to="/employee/client-requests/$id" params={{ id: String(requestId) }} className="font-semibold text-primary underline-offset-2 hover:underline">
              {request.data.ticket_no}
            </Link>
            : <span className="font-semibold"><NameText>{request.data.client.name}</NameText></span>, {request.data.kind_label}
            {request.data.store_name && `, ${request.data.store_name}`}
          </p>
          <p className="mt-1 whitespace-pre-line text-muted-foreground">{request.data.description}</p>
        </div>
      )}
      {requestId && !request.data ? (
        request.error ? <ErrorState error={request.error} onRetry={() => request.refetch()} /> : <LoadingState label="Loading the request…" />
      ) : leadId && !lead.data ? (
        lead.error ? <ErrorState error={lead.error} onRetry={() => lead.refetch()} /> : <LoadingState label="Loading the lead…" />
      ) : (
      <OrderForm start={request.data && { client_name: request.data.client.name, store_name: request.data.store_name ?? "", location: request.data.area_name ?? "" }} onSubmit={submit} isSubmitting={saving} userRole={user?.role} />
      )}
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
