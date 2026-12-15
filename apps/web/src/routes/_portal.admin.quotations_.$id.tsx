import { createFileRoute } from "@tanstack/react-router";
import { QuotationDetailPage } from "@/components/quotation/Quotations";

export const Route = createFileRoute("/_portal/admin/quotations_/$id")({
  head: () => ({ meta: [{ title: "Quotation — SBD CRM" }] }),
  component: Quotation,
});

function Quotation() {
  const { id } = Route.useParams();
  return <QuotationDetailPage base="/admin" id={Number(id)} />;
}
