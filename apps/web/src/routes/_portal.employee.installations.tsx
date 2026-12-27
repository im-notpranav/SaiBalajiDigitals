import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { InstallOffice } from "@/components/recce/InstallOffice";

export const Route = createFileRoute("/_portal/employee/installations")({
  head: () => ({ meta: [{ title: "Installations — SBD CRM" }] }),
  // A notification leads to ?open=<recce id>.
  validateSearch: (s: Record<string, unknown>): { open?: number } => {
    const open = Number(s.open);
    return Number.isInteger(open) && open > 0 ? { open } : {};
  },
  component: Installations,
});

function Installations() {
  const { open } = Route.useSearch();
  return (
    <>
      <PageHeader
        title="Installations"
        description="Boards to put up on your clients' Recces: who does it, and the after photos."
        crumbs={[{ label: "Installations" }]}
      />
      <InstallOffice open={open} />
    </>
  );
}
