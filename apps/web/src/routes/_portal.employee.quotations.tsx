import { createFileRoute } from "@tanstack/react-router";
import { QuotationListPage } from "@/components/quotation/Quotations";

export const Route = createFileRoute("/_portal/employee/quotations")({
  head: () => ({ meta: [{ title: "Quotations — SBD CRM" }] }),
  component: () => <QuotationListPage base="/employee" />,
});
