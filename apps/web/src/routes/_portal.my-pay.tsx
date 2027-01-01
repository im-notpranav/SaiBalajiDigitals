import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { MyPay } from "@/components/payroll/MyPay";

export const Route = createFileRoute("/_portal/my-pay")({
  head: () => ({ meta: [{ title: "My Pay — SBD BMS" }] }),
  component: () => (
    <>
      <PageHeader
        title="My Pay"
        description="Your payslips, advances and loan."
        crumbs={[{ label: "My Pay" }]}
      />
      <MyPay />
    </>
  ),
});
