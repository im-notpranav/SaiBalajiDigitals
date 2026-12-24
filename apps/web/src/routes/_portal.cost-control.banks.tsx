import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { BanksPanel } from "@/components/payments/Banks";

export const Route = createFileRoute("/_portal/cost-control/banks")({
  head: () => ({ meta: [{ title: "Banks — SBD CRM" }] }),
  component: () => (
    <>
      <PageHeader title="Banks" description="Balances, and the accounts payments are made from. A new account needs the Admin's approval." crumbs={[{ label: "Cost Control" }, { label: "Banks" }]} />
      <BanksPanel admin={false} />
    </>
  ),
});
