import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { QuotationEditor } from "@/components/quotation/Quotations";

/** A new quotation; `?recces=1,2` fills the lines from those Recces' measurements, `?lead=5` is for that lead. */
export const Route = createFileRoute("/_portal/employee/quotations_/new")({
  head: () => ({ meta: [{ title: "New quotation — SBD CRM" }] }),
  validateSearch: (search: Record<string, unknown>): { recces?: string; lead?: number } => ({
    lead: Number(search.lead) > 0 ? Number(search.lead) : undefined,
    recces:
      typeof search.recces === "string" || typeof search.recces === "number"
        ? String(search.recces)
        : undefined,
  }),
  component: NewQuotation,
});

function NewQuotation() {
  const { recces, lead } = Route.useSearch();
  const ids = (recces ?? "")
    .split(",")
    .map(Number)
    .filter((n: number) => Number.isInteger(n) && n > 0);
  return (
    <>
      <PageHeader
        title="New quotation"
        description={
          ids.length
            ? "Lines are taken from the picked Recces' measurements. Check the rates before saving."
            : "Add the lines, or upload them from Excel."
        }
        crumbs={[{ label: "Quotations", to: "/employee/quotations" }, { label: "New" }]}
      />
      <QuotationEditor base="/employee" recceIds={ids.length ? ids : undefined} leadId={lead} />
    </>
  );
}
