import { createFileRoute } from "@tanstack/react-router";
import { QuotationDetailPage } from "@/components/quotation/Quotations";

export const Route = createFileRoute("/_portal/employee/quotations_/$id")({
  head: () => ({ meta: [{ title: "Quotation — SBD OMS" }] }),
  component: Quotation,
});

function Quotation() {
  const { id } = Route.useParams();
  return <QuotationDetailPage base="/employee" id={Number(id)} />;
}
