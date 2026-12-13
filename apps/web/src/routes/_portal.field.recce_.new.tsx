import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { RecceWizard } from "@/components/recce/RecceWizard";

export const Route = createFileRoute("/_portal/field/recce_/new")({
  head: () => ({ meta: [{ title: "New Recce — SBD OMS" }] }),
  component: NewRecce,
});

function NewRecce() {
  return (
    <>
      <PageHeader
        title="New Recce"
        crumbs={[{ label: "Recce", to: "/field/recce" }, { label: "New" }]}
      />
      <RecceWizard recce={null} />
    </>
  );
}
